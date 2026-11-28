'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Cluster's logic without a car or a cluster: the predictor, the needles, the readouts, the driver's rules for when
 * the layout is on the cluster (with a fake cluster-render that records calls), and the real cluster-render client
 * against a fake service on a Unix socket (the messages as they'd go). Node 8 compatible.
 *
 *   node tests/test_cluster.js
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const EventEmitter = require('events');
const APP = path.join(__dirname, '..', 'apps', 'swc_cluster');
const { Predictor } = require(path.join(APP, 'predict'));
const { Needle } = require(path.join(APP, 'needle'));
const { codes, CHARS } = require(path.join(APP, 'cluster'));
const { Driver, indicated, gearOf, STALE_MS } = require(path.join(APP, 'driver'));
const { ClusterRender } = require(path.join(APP, 'cluster_render_client'));

let failures = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'expected') + ': ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function ok(c, msg) { if (!c) throw new Error(msg || 'expected true'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected') + ' ~' + b + ' (+-' + tol + '), got ' + a); }

/* ---------- predictor ---------- */
test('predict: a steady rise is extrapolated; a steady value stays', () => {
    const p = new Predictor({ tauMs: 80 });
    for (let i = 0; i <= 40; i++) p.add(2000 + i * 50, 1000 + i * 50);      // 1000 rpm/s, 20 samples a second
    near(p.ahead(100), 4000 + 100, 5, '100 ms ahead');
    near(p.interval, 50, 0.5);
    const s = new Predictor();
    for (let i = 0; i < 20; i++) s.add(3000, i * 50);
    eq(s.ahead(100), 3000);
});
test('predict: idle jitter isn\'t amplified (deadband); big jumps are clamped; a gap starts the rate again', () => {
    const p = new Predictor({ deadband: 25, maxDelta: 1500 });
    [800, 810, 795, 805, 800, 812].forEach((v, i) => p.add(v, i * 50));
    eq(p.ahead(100), 812, 'jitter: no change');
    const q = new Predictor({ tauMs: 1, maxDelta: 1500 });
    q.add(1000, 0); q.add(6000, 50);                                          // 100 rpm/ms
    eq(q.ahead(100), 6000 + 1500, 'clamped');
    q.add(6000, 50 + 2000);
    eq(q.rate, 0, 'after a 2 s gap');
    q.add(1, 10);
    eq(q.value, 6000, 'an older sample is skipped');
});

/* ---------- needles ---------- */
function fakeCr() {
    const cr = new EventEmitter();
    cr.calls = [];
    let ref = 0, anim = 0;
    const rec = (op) => function () { cr.calls.push([op].concat(Array.prototype.slice.call(arguments))); };
    ['pixels', 'uniform', 'bind', 'set', 'stop', 'drop', 'close'].forEach((op) => { cr[op] = rec(op); });
    cr.asset = (o) => { cr.calls.push(['asset', o]); return ++ref; };
    cr.effect = (o) => { cr.calls.push(['effect', o]); return ++ref; };
    cr.animate = (r, o) => { cr.calls.push(['animate', r, o]); return o.anim || ++anim; };
    cr.connect = () => { cr.calls.push(['connect']); };
    cr.ready = false; cr.backend = 'id7'; cr.targets = 'map:1088x480,panel:1920x720,hud:800x480';
    cr.count = (op) => cr.calls.filter((c) => c[0] === op).length;
    cr.last = (op) => cr.calls.filter((c) => c[0] === op).pop();
    return cr;
}
test('needle: an animation from where it is to the new angle, replaced each sample', () => {
    const cr = fakeCr(), n = new Needle(cr, 7, { min: 0, max: 8000 });
    eq([n.angleOf(0), n.angleOf(4000), n.angleOf(8000), n.angleOf(9999)], [-135, 0, 135, 135]);
    ok(n.point(4000, 50, 1000));
    eq(cr.last('animate')[2], { property: 'rotate', anim: 0, keys: '0:-135 50:0' });
    const a1 = cr.last('animate')[2];
    n.point(8000, 50, 1025);                     // half way through the first
    eq(cr.last('animate')[2].keys, '0:-67.5 50:135', 'from where the renderer has it now');
    ok(cr.last('animate')[2].anim > 0 && cr.last('animate')[2].anim === n.anim, 'the same animation replaced');
    ok(a1 !== cr.last('animate')[2]);
    eq(n.point(8000.1, 50, 2000), false, 'a change under 0.1 degree is not sent');
    eq(n.sent, 2);
});
test('needle: direct drive sets the angle (and stops the animation)', () => {
    const cr = fakeCr(), n = new Needle(cr, 3, { min: 0, max: 260, drive: () => 'direct' });
    n.anim = 5;
    n.point(130, 50, 0);
    eq(cr.last('stop').slice(1), [3, 5]);
    eq(cr.last('set').slice(1), [3, { rotate: 0 }]);
    eq(cr.count('animate'), 0);
});

/* ---------- readouts, speedometer, gears ---------- */
test('codes: glyph indices, aligned, 8 lanes; unknown characters are spaces', () => {
    const sp = CHARS.indexOf(' ');
    eq(codes('42', 3, 'right'), [sp, 4, 2, sp, sp, sp, sp, sp]);
    eq(codes('D3', 2, 'center'), [CHARS.indexOf('D'), 3, sp, sp, sp, sp, sp, sp]);
    eq(codes('k?h', 3, 'left').slice(0, 3), [CHARS.indexOf('k'), sp, CHARS.indexOf('h')]);
    eq(codes('123456789', 3, 'right').slice(0, 3), [1, 2, 3], 'cut to the cells');
});
test('speedometer: never below the true speed, within ECE R39 (at most 110 % + 4 km/h)', () => {
    for (let v = 0.5; v <= 330; v += 0.5) {
        ['factory', 'more', 'none'].forEach((a) => {
            const s = indicated(v, a);
            ok(s >= v - 1e-9, a + ' at ' + v + ' reads ' + s);
            ok(s <= v * 1.1 + 4, a + ' at ' + v + ' reads ' + s + ' (over the limit)');
        });
    }
    eq(indicated(0, 'factory'), 0);
    near(indicated(100, 'factory'), 104, 1e-9);
});
test('gears: names and wire numbers', () => {
    eq(['G1', 'G8', 'R', 'N_OR_P', 3, 10, 1, 2, 'X'].map(gearOf), [1, 8, -1, 0, 1, 8, -1, 0, undefined]);
});

/* ---------- the driver, with a fake cluster-render ---------- */
function rig(sets) {
    const values = Object.assign({ enabled: true, clusterLayout: 'full', unit: 'kmh', speedMaxKmh: 260, speedMaxMph: 160, tachMax: 8000,
        redline: 7000, lookAhead: 50, drive: 'anim', allowance: 'factory', tankSize: 60 }, sets || {});
    const listeners = [];
    const settings = { get: (k) => values[k], set: (k, v) => { values[k] = v; listeners.forEach((f) => f(k)); }, onChange: (f) => listeners.push(f) };
    const handlers = {};
    const signals = { watch: (iface, inst, h) => { handlers[iface] = Object.assign(handlers[iface] || {}, h); return Promise.resolve({ iface, available: true, shutdown: () => {} }); } };
    const clock = { t: 100000 };
    let cr = null;
    function CR() { cr = fakeCr(); return cr; }
    const panic = [];
    const log = { info: () => {}, warn: () => {}, error: (a, b) => { throw b || new Error(a); } };
    const d = new Driver({ signals, settings, log, dir: APP, onPanic: (f) => panic.push(f), ClusterRender: CR, now: () => clock.t });
    d.start();
    clearInterval(d.timer);            // the test calls sync() itself
    const send = {
        rpm: (rpm) => handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineSpeed2({ actualValueRPMEngineCrankshaft: rpm * 4 }),
        kmh: (kmh) => handlers['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2({ speedVehicleCentreOfGravity: Math.round(kmh * 64) }),
        temp: (c) => handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineTemperature({ temperatureEngineDrive: c + 48 }),
        gear: (g, s) => handlers['de.bmw.infrastructure.VehicleInformation'].statusGearboxDrive({ statusActualGearDrive: g, statusActualStageDrive: s }),
        fuel: (l) => handlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ fluidLevelFuelTank: l }),
    };
    return { d, settings, send, clock, cr: () => cr, ready: () => { cr.ready = true; cr.emit('ready'); }, panic };
}
test('driver: off -> no connection; on without data -> connected, nothing drawn', () => {
    const r = rig({ enabled: false });
    r.d.sync();
    eq(r.cr(), null);
    r.settings.set('enabled', true);
    ok(r.cr() && r.cr().count('connect') === 1);
    r.ready();
    eq(r.cr().count('effect'), 0);
    ok(/live car data/.test(r.d.status().why));
});
test('driver: live data -> the full layout within cluster-render\'s limits; needles animated per sample', () => {
    const r = rig();
    r.d.sync(); r.ready();
    r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), st = r.d.status();
    ok(st.shown, 'shown: ' + st.why);
    const effects = cr.calls.filter((c) => c[0] === 'effect'), assets = cr.calls.filter((c) => c[0] === 'asset');
    ok(effects.every((c) => c[1].target === 'panel'));
    ok(effects.length <= 64, effects.length + ' effect layers');
    ok(assets.length <= 16, assets.length + ' assets');
    const pixelMemory = assets.reduce((s, c) => s + c[1].w * c[1].h * (c[1].format === 'r8' ? 1 : 4) * 2, 0);
    ok(pixelMemory <= 16 * 1024 * 1024, pixelMemory + ' bytes of pixel memory');
    ok(effects.some((c) => c[1].klass === 'ambient' && c[1].w === 1920 && c[1].h === 720), 'an opaque background over the factory gauges');
    const before = cr.count('animate');
    for (let i = 1; i <= 10; i++) { r.clock.t += 50; r.send.rpm(800 + i * 100); }
    eq(cr.count('animate') - before, 10, 'one animation a sample');
    const keys = cr.last('animate')[2].keys.split(' ').map((k) => k.split(':').map(Number));
    eq(keys[1][0], 50, 'over the time between samples');
    // 1800 rpm now, rising 2000 rpm/s (settling): the needle heads past it, by up to (50 + 50 ms) x the rate
    const n = r.d.view.rpm, end = (keys[1][1] + 135) / 270 * 8000;
    ok(end > 1800 && end <= 1800 + 0.1 * 2000 + 1, 'leads the value: ' + end);
    near(n.to, keys[1][1], 0.006, 'the needle keeps where it was sent (to 0.01 degree)');
});
test('driver: readouts: speed as the speedometer shows it, gear, fuel, coolant; nothing resent unchanged', () => {
    const r = rig();
    r.d.sync(); r.ready();
    r.send.rpm(2500); r.send.kmh(100); r.send.gear('G4', 'D'); r.send.fuel(30); r.send.temp(90); r.d.sync();
    const cr = r.cr();
    const uni = (name) => cr.calls.filter((c) => c[0] === 'uniform' && c[2] === name);
    const texts = uni('u_text').map((c) => c[3].slice(0, 3).map((i) => CHARS[i]).join(''));
    ok(texts.indexOf('104') >= 0, 'speed 104 (100 km/h true): ' + JSON.stringify(texts));
    ok(texts.indexOf('D4 ') >= 0, 'gear D4: ' + JSON.stringify(texts));
    ok(uni('u_level').some((c) => c[3][0] === 0.5), 'fuel 30 of 60 l');
    ok(uni('u_level').some((c) => c[3][0] === 0.5), 'coolant 90 C: (90-50)/80');
    const n = cr.calls.length;
    r.d.sync(); r.d.sync();
    eq(cr.calls.length, n, 'nothing new');
    r.send.gear('G4', 'P'); r.d.sync();
    ok(cr.calls.length > n && cr.last('uniform')[2] === 'u_text');
});
test('driver: mph: the 160 mph face and mph readout', () => {
    const r = rig({ unit: 'mph' });
    r.d.sync(); r.ready(); r.send.rpm(2000); r.send.kmh(100); r.d.sync();
    ok(r.d.view.built.speedFace === 'face_mph160' && r.d.view.built.unit === 'mph');
    eq(r.d.status().shownSpeed, Math.round(104 / 1.609344));
});
test('driver: stale data, Stop all, switching off -> layers dropped (the factory cluster back)', () => {
    const r = rig();
    r.d.sync(); r.ready(); r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), made = cr.calls.filter((c) => c[0] === 'effect' || c[0] === 'asset').length;
    r.clock.t += STALE_MS + 1; r.d.sync();
    eq(cr.count('drop'), made, 'every layer and asset dropped when the data stops');
    ok(!r.d.status().shown);
    r.send.rpm(800); r.d.sync();
    ok(r.d.status().shown, 'back with data');
    r.panic.forEach((f) => f(true)); r.d.sync();
    ok(!r.d.status().shown && /Stop all/.test(r.d.status().why));
    r.panic.forEach((f) => f(false)); r.d.sync();
    ok(r.d.status().shown);
    r.settings.set('enabled', false);
    eq(cr.count('close'), 1, 'disconnected');
    ok(!r.d.status().shown);
});
test('driver: layout settings rebuild, the look-ahead doesn\'t; the test layout is one dial in the map window', () => {
    const r = rig();
    r.d.sync(); r.ready(); r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), effects = () => cr.count('effect');
    const e0 = effects();
    r.settings.set('lookAhead', 100);
    eq(effects(), e0, 'no rebuild for the look-ahead');
    r.settings.set('clusterLayout', 'test');
    const made = cr.calls.slice(cr.calls.map((c) => c[0]).lastIndexOf('drop') + 1).filter((c) => c[0] === 'effect');
    ok(made.length > 0 && made.every((c) => c[1].target === 'map'), 'all on the map target');
    eq(r.d.view.speed, null);
    ok(r.d.view.rpm);
});

/* ---------- the real client against a fake service ---------- */
function fakeService(sockPath) {
    const msgs = [];
    const server = net.createServer((s) => {
        let buf = Buffer.alloc(0);
        s.on('data', (d) => {
            buf = Buffer.concat([buf, d]);
            while (buf.length >= 5) {
                const len = buf.readUInt32LE(0);
                if (buf.length < 4 + len) break;
                const type = buf[4], body = buf.slice(5, 4 + len);
                buf = buf.slice(4 + len);
                if (type !== 0x4a) { msgs.push({ frame: type, bytes: body.length }); continue; }
                const m = JSON.parse(body.toString('utf8'));
                msgs.push(m);
                if (m.op === 'hello') {
                    const out = Buffer.from(JSON.stringify({ ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480,panel:1920x720,hud:800x480' }));
                    const head = Buffer.alloc(5); head.writeUInt32LE(out.length + 1, 0); head[4] = 0x4a;
                    s.write(Buffer.concat([head, out]));
                }
            }
        });
        s.on('error', () => {});
    });
    return new Promise((res) => server.listen(sockPath, () => res({ server, msgs })));
}
test('client: the real cluster-render client sends the layout, then one animate per sample', async () => {
    const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'swc-cr-')), 'render.sock');
    const svc = await fakeService(sock);
    const values = { enabled: true, clusterLayout: 'full', unit: 'kmh', speedMaxKmh: 260, tachMax: 8000, redline: 7000, lookAhead: 50, drive: 'anim', allowance: 'factory', tankSize: 60 };
    const handlers = {};
    const d = new Driver({
        signals: { watch: (i, n, h) => { handlers[i] = Object.assign(handlers[i] || {}, h); return Promise.resolve({ available: true }); } },
        settings: { get: (k) => values[k], onChange: () => {} }, log: { info: () => {}, warn: () => {}, error: () => {} },
        dir: APP, ClusterRender, socketPath: sock,
    });
    d.start(); clearInterval(d.timer);
    await new Promise((res) => setTimeout(res, 300));
    ok(d.cr.ready, 'hello answered');
    handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 3200 });
    handlers['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2({ speedVehicleCentreOfGravity: 64 * 50 });
    d.sync();
    for (let i = 1; i <= 5; i++) handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 3200 + i * 400 });
    await new Promise((res) => setTimeout(res, 300));
    const ops = svc.msgs.filter((m) => m.op).map((m) => m.op);
    eq(ops[0], 'hello');
    ok(ops.indexOf('asset') > 0 && ops.indexOf('layer') > 0 && ops.indexOf('bind') > 0, 'assets, layers and binds: ' + ops.slice(0, 12).join(','));
    ok(svc.msgs.some((m) => m.frame === 0x46), 'pixels as frames');
    ok(ops.filter((o) => o === 'animate').length >= 6, 'animates: ' + ops.filter((o) => o === 'animate').length);
    const shaders = svc.msgs.filter((m) => m.op === 'layer' && m.fs);
    ok(shaders.length > 0 && shaders.every((m) => /^#version 100/.test(m.fs) && /precision mediump float/.test(m.fs)), 'GLSL ES 1.00 with precision');
    ok(shaders.every((m) => !/\bu_(mvp|mv|m|v|p|normal)\b/.test(m.fs)), 'no reserved uniform names');
    d.stop();
    svc.server.close();
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();
