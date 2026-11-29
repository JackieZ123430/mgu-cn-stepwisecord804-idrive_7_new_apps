'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Flex Fuel's logic without a car: decoding the DME's replies, picking and polling a source with a fake DME,
 * the fill-up arithmetic and the history's rules. Node 8 compatible.
 *
 *   node tests/test_flex.js
 */
const path = require('path');
const APP = path.join(__dirname, '..', 'apps', 'swc_flex');
const { SOURCES, decode, decodeSupport, EthanolReader, byKey } = require(path.join(APP, 'ethanol'));
const { plan, unitOf, toUnit, toLitres } = require(path.join(APP, 'blend'));
const { History, MAX_GAP } = require(path.join(APP, 'history'));
const { TankLearner, HOLD_MS } = require(path.join(APP, 'tank'));
const { TachReader } = require(path.join(APP, 'tach'));

let failures = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'expected') + ': ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function ok(c, msg) { if (!c) throw new Error(msg || 'not ok'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected') + ' ~' + b + ', got ' + a); }

const D550 = byKey('550D'), OBD = byKey('OBD52');

/** A fake DME: answers per source key, counts the requests. A function answer gets the request count. */
function fakeDme(answers) {
    const asked = { '550D': 0, OBD52: 0, OBD40: 0 };
    const read = (s) => {
        asked[s.key]++;
        const a = answers[s.key];
        const v = typeof a === 'function' ? a(asked[s.key]) : a;
        if (v instanceof Error) return Promise.reject(v);
        return Promise.resolve(v === undefined ? null : v);
    };
    return { read, asked };
}
const ok550 = (x) => [0x62, 0x55, 0x0D, x];
const okObd = (x) => [0x41, 0x52, x];

/* ---------- decode ---------- */
test('decode: 550D and OBD 52 scale x * 100 / 255', () => {
    eq(decode(D550, ok550(0x80)).value, 50.2);
    eq(decode(D550, ok550(0xFF)).value, 100);
    eq(decode(D550, ok550(0)).value, 0);
    eq(decode(OBD, okObd(217)).value, 85.1);
    eq(decode(OBD, okObd(0x80)).raw, '41 52 80');
});
test('decode: refusals, no answer, wrong replies', () => {
    eq(decode(D550, [0x7F, 0x22, 0x31]), { state: 'refused', nrc: 0x31, raw: '7F 22 31' });
    eq(decode(D550, null).state, 'none');
    eq(decode(D550, []).state, 'none');
    eq(decode(D550, [0x62, 0x55, 0x0E, 0x10]).state, 'bad', 'another identifier');
    eq(decode(D550, [0x62, 0x55, 0x0D]).state, 'bad', 'no data byte');
    eq(decode(OBD, [0x41, 0x51, 0x01]).state, 'bad', 'another PID');
});

test('decodeSupport: PID 52 is bit 0x40 of the third byte of 01 40\'s list', () => {
    eq(decodeSupport([0x41, 0x40, 0x00, 0x00, 0x40, 0x00]).pid52, true);
    eq(decodeSupport([0x41, 0x40, 0xFF, 0xFF, 0xBF, 0xFF]).pid52, false, 'every PID but 52');
    eq(decodeSupport([0x41, 0x40, 0x00, 0x00, 0x00, 0x00]), { state: 'ok', pid52: false, raw: '41 40 00 00 00 00' });
    eq(decodeSupport([0x7F, 0x01, 0x12]).state, 'refused');
    eq(decodeSupport([0x41, 0x40, 0x00]).state, 'bad', 'too short');
    eq(decodeSupport(null).state, 'none');
});

/* ---------- the reader ---------- */
test('reader: probes both, auto uses the first that answers', async () => {
    const dme = fakeDme({ '550D': ok550(120), OBD52: okObd(120) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), '550D');
    eq(dme.asked, { '550D': 1, OBD52: 1, OBD40: 1 }, 'probe asks each once, and the PID list');
    near(r.current().value, 47.1, 0.05);
    await r.poll(); await r.poll();
    eq(dme.asked, { '550D': 3, OBD52: 1, OBD40: 1 }, 'then only the one in use');
});
test('reader: auto prefers a source above 0 % (a DME without a sensor reading may answer 0)', async () => {
    const dme = fakeDme({ '550D': ok550(0), OBD52: okObd(110) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), 'OBD52');
    near(r.current().value, 43.1, 0.05);
});
test('reader: only 0 % anywhere is still shown (it may be true)', async () => {
    const r = new EthanolReader(fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: okObd(0) }).read, { prefer: () => 'auto' });
    eq(await r.poll(), 'OBD52');
    eq(r.current().value, 0);
    eq(r.results['550D'].state, 'refused');
});
test('reader: a source that missed the first probe (0 % from the other) is found within 30 s', async () => {
    let t = 0;
    // 550D: no answer at first (the DME just woken), then E9.8; OBD 52: 0 % (the tune doesn't fill it)
    const dme = fakeDme({ '550D': (n) => (n <= 2 ? null : ok550(25)), OBD52: okObd(0) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto', now: () => t });
    eq(await r.poll(), 'OBD52');
    eq(dme.asked['550D'], 2, 'no answer: asked once more in the same probe');
    eq(r.current().value, 0);
    t = 10000; await r.poll();
    eq(dme.asked['550D'], 2, 'not before 30 s');
    t = 31000;
    eq(await r.poll(), '550D', 'probed again while it reads 0 %');
    near(r.current().value, 9.8, 0.05);
    const obd = dme.asked.OBD52;
    t = 120000; await r.poll(); t = 200000; await r.poll();
    eq(dme.asked.OBD52, obd, 'a reading above 0: no more probes, only 550D read');
    eq(dme.asked['550D'], 5);
});
test('reader: nothing answers -> no source, no reading, results say why', async () => {
    const r = new EthanolReader(fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: new Error('link down') }).read, { prefer: () => 'auto' });
    eq(await r.poll(), null);
    eq(r.current(), null);
    eq(r.results.OBD52.state, 'none', 'a throwing link counts as no answer');
});
test('reader: a source asked for in the settings is used, or none', async () => {
    let pref = 'OBD52';
    const dme = fakeDme({ '550D': ok550(100), OBD52: [0x7F, 0x01, 0x12] });
    const r = new EthanolReader(dme.read, { prefer: () => pref });
    eq(await r.poll(), null, 'OBD 52 refuses: not silently swapped for 550D');
    pref = '550D';
    eq(await r.poll(), '550D', 'a changed setting probes again');
});
test('reader: 3 failures in a row -> probes again, and finds the other source', async () => {
    const dme = fakeDme({ '550D': (n) => (n <= 1 ? ok550(100) : null), OBD52: okObd(90) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), '550D');
    for (let i = 0; i < 3; i++) await r.poll();
    eq(r.fails, 3);
    near(r.current().value, 39.2, 0.05, 'the last good value stays');
    await r.poll();
    eq(r.using, 'OBD52');
});
test('reader: a request not sent (cancelled) is no news', async () => {
    const r = new EthanolReader(() => Promise.resolve(undefined), { prefer: () => 'auto' });
    await r.poll();
    eq(r.results, {});
});
test('reader: reprobe() asks every source again', async () => {
    const dme = fakeDme({ '550D': ok550(100), OBD52: okObd(100) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    await r.poll(); r.reprobe(); await r.poll();
    eq(dme.asked, { '550D': 2, OBD52: 2, OBD40: 2 });
});

test('reader: the probe also asks whether the DME lists PID 52; polls don\'t', async () => {
    const dme = fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: okObd(130), OBD40: [0x41, 0x40, 0x00, 0x00, 0x40, 0x00] });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    await r.poll();
    eq([r.support.state, r.support.pid52], ['ok', true]);
    await r.poll(); await r.poll();
    eq(dme.asked.OBD40, 1);
    const quiet = new EthanolReader(fakeDme({ OBD40: new Error('x') }).read, { prefer: () => 'auto' });
    await quiet.poll();
    eq(quiet.support.state, 'none', 'a throwing link: no answer');
});

/* ---------- fill-up ---------- */
function memFs() {
    const files = {};
    return { files, readFileSync: (f) => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; }, writeFileSync: (f, d) => { files[f] = d; } };
}
test('tach: engine off, the needle held at 980 rpm for 1.5 s -> E9.8', () => {
    let t = 0;
    const fs = memFs(), r = new TachReader('/d/tach.json', { fs, now: () => t });
    r.engine('MOTOR_AUS');
    r.rpm(0); t = 300; r.rpm(500); t = 600; r.rpm(980);                 // the needle rising
    t = 1600; eq(r.rpm(985), false, 'not held long enough');
    t = 2200; eq(r.rpm(975), true);
    eq(r.current().value, 9.8);
    eq(JSON.parse(fs.files['/d/tach.json']).value, 9.8, 'kept');
    eq(new TachReader('/d/tach.json', { fs }).load().current().value, 9.8, 'after a restart');
});
test('tach: engine running, standing, cruise held: the needle jumps from the idle to 980 and holds exactly -> E9.8', () => {
    let t = 0;
    const r = new TachReader('/x', { fs: memFs(), now: () => t });
    r.engine('MOTOR_LAEUFT'); r.speed(0);
    [702.25, 698.5, 701, 699.75, 703.5, 700.25].forEach((v) => { r.rpm(v); t += 250; });      // a real idle wanders
    eq(r.current(), null, 'an idle is never E7');
    eq(r.seen, 'engine idling');
    r.rpm(980); t += 500; r.rpm(980); t += 500; eq(r.rpm(980), false, '1 s');
    t += 600; eq(r.rpm(980), true);
    eq(r.current().value, 9.8);
    [701, 698.75, 700.5].forEach((v) => { t += 250; r.rpm(v); });                             // let go: back to idle
    eq(r.current().value, 9.8, 'kept');
});
test('tach: never while driving, starting or with the state unknown; an idle held by chance near itself isn\'t taken', () => {
    let t = 0;
    const r = new TachReader('/x', { fs: memFs(), now: () => t });
    for (; t < 5000; t += 500) r.rpm(980);
    eq([r.current(), r.seen], [null, 'driving'], 'state and speed unknown: nothing');
    r.engine(2); r.speed(50);
    for (; t < 10000; t += 500) r.rpm(2000);
    eq([r.current(), r.seen], [null, 'driving']);
    r.speed(null);
    for (; t < 13000; t += 500) r.rpm(2000);
    eq(r.current(), null, 'speed unknown: as driving');
    r.speed(0);
    r.rpm(700); t += 300; r.rpm(760);                                                          // a 60 rpm step: not a jump
    for (let k = 0; k < 6; k++) { t += 500; r.rpm(760); }
    eq(r.current(), null, 'a small step held exactly is still the engine');
    r.engine('MOTOR_STARTET');
    for (let k = 0; k < 6; k++) { t += 500; r.rpm(3000); }
    eq(r.current(), null, 'starting');
});
test('tach: no engine state from the car: judged as running (a jump, then an exact hold), standing still', () => {
    let t = 0;
    const r = new TachReader('/x', { fs: memFs(), now: () => t });
    r.speed(0);
    [702.25, 698.5, 701].forEach((v) => { r.rpm(v); t += 250; });
    [1020, 1021, 1020, 1020.5, 1020].forEach((v) => { r.rpm(v); t += 450; });
    eq(r.current().value, 10.2);
    eq([r.counts.rpm, r.counts.speed, r.counts.state, r.raw.state], [8, 1, 0, undefined], 'what the car sent, for the page');
    ok(r.trace.length === 8 && r.trace[7][1] === 1020);
});
test('tach: engine off, a needle that keeps moving or rests at 0 gives nothing', () => {
    let t = 0;
    const r = new TachReader('/x', { fs: memFs(), now: () => t });
    r.engine(0);
    [400, 900, 1500, 2600, 3400, 4100].forEach((v) => { r.rpm(v); t += 500; });
    eq(r.current(), null, 'a sweep');
    r.rpm(0); t += 2000; r.rpm(0);
    eq([r.current(), r.seen], [null, 'engine off, needle at rest']);
});
test('plan: reaches the target (60 l tank, 24 l at E49 -> E30 with E85 and E10)', () => {
    const p = plan({ tank: 60, nowL: 24, nowE: 49, target: 30, e85: 85, pump: 10 });
    eq([p.room, p.e85L, p.pumpL, p.result, p.reachable], [36, 3.5, 32.5, 30, true]);
    near((24 * 49 + p.e85L * 85 + p.pumpL * 10) / 60, 30, 0.1, 'the mix');
    eq([p.e85Only, p.pumpOnly], [70.6, 25.6]);
});
test('plan: too much ethanol already / not enough room', () => {
    const hi = plan({ tank: 60, nowL: 40, nowE: 80, target: 30, e85: 85, pump: 10 });
    eq([hi.reachable, hi.e85L, hi.pumpL, hi.result], [false, 0, 20, 56.7]);
    if (!/too much ethanol/.test(hi.why)) throw new Error(hi.why);
    const lo = plan({ tank: 60, nowL: 50, nowE: 10, target: 85, e85: 85, pump: 10 });
    eq([lo.reachable, lo.e85L, lo.pumpL], [false, 10, 0]);
    if (!/not enough room/.test(lo.why)) throw new Error(lo.why);
});
test('plan: full tank, bad settings', () => {
    eq(plan({ tank: 60, nowL: 60, nowE: 30, target: 30, e85: 85, pump: 10 }).why, 'the tank is full');
    eq(plan({ tank: 60, nowL: 80, nowE: 30, target: 30, e85: 85, pump: 10 }).room, 0, 'more than the tank: full');
    eq(plan({ tank: 0, nowL: 0, nowE: 0, target: 30, e85: 85, pump: 10 }).reachable, false);
    eq(plan({ tank: 60, nowL: 10, nowE: 0, target: 30, e85: 10, pump: 10 }).reachable, false, 'E85 not above pump fuel');
});

test('units: litres and US gallons; unknown -> litres', () => {
    const gal = unitOf('gal');
    near(toUnit(3.785411784, gal), 1, 1e-9);
    near(toLitres(15.9, gal), 60.19, 0.01);
    near(toUnit(toLitres(21.9, gal), gal), 21.9, 1e-9, 'round trip');
    eq(unitOf('nope').key, 'l');
    eq([unitOf('l').step, gal.step, gal.dec], [5, 1, 1]);
});
test('plan in US gallons: the same blend as in litres, rounded to 0.1 gal', () => {
    const gal = unitOf('gal'), g = (l) => toUnit(l, gal);
    const L = plan({ tank: 60, nowL: 24, nowE: 49, target: 30, e85: 85, pump: 10 });
    const G = plan({ tank: g(60), nowL: g(24), nowE: 49, target: 30, e85: 85, pump: 10 });
    eq([G.room, G.e85L, G.pumpL], [9.5, 0.9, 8.6]);
    eq([G.result, G.reachable, G.e85Only, G.pumpOnly], [L.result, L.reachable, L.e85Only, L.pumpOnly]);
    near(toLitres(G.e85L, gal), L.e85L, 0.2, 'E85 within the rounding');
    // a 15.6 gal tank (G20) a quarter full of E10, to E50 with 93 (E10) and E85
    const q = plan({ tank: 15.6, nowL: 3.9, nowE: 10, target: 50, e85: 85, pump: 10 });
    near((3.9 * 10 + q.e85L * 85 + q.pumpL * 10) / 15.6, 50, 0.3);
    near(q.e85L + q.pumpL, 11.7, 1e-9, 'the room filled');
});
test('plan: names the pump fuel in why; a nearly full tank (under 1 %) is full in any unit', () => {
    const hi = plan({ tank: 15.6, nowL: 10, nowE: 80, target: 30, e85: 85, pump: 10, pumpName: '93 octane' });
    if (!/93 octane alone/.test(hi.why)) throw new Error(hi.why);
    eq(plan({ tank: 15.6, nowL: 15.5, nowE: 30, target: 30, e85: 85, pump: 10 }).why, 'the tank is full');
    eq(plan({ tank: 15.6, nowL: 15, nowE: 30, target: 30, e85: 85, pump: 10 }).room, 0.6, '0.6 gal still fits');
});

/* ---------- history ---------- */
function memFs() {
    const files = {};
    return { files, readFileSync: (f) => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; }, writeFileSync: (f, d) => { files[f] = d; } };
}
test('history: keeps a change of 1 % or more, else one every 10 minutes', () => {
    const fs = memFs(), h = new History('h.json', { fs, now: () => 0 }).load();
    const T = 1e12;
    eq(h.add(40, T), true, 'first');
    eq(h.add(40.6, T + 5000), false, 'under 1 %');
    eq(h.add(41.2, T + 10000), true, '1 % or more');
    eq(h.add(41.2, T + 10000 + MAX_GAP), true, 'after 10 minutes');
    eq(h.add(50, T), false, 'the clock went back');
    eq(h.add(NaN, T + 2 * MAX_GAP), false, 'not a number');
    eq(h.since(T + 5000).length, 2);
});
test('history: saved and loaded again; a broken file starts afresh', () => {
    const fs = memFs(), h = new History('h.json', { fs }).load();
    h.add(30, 1e12); h.add(45, 1e12 + 1000); h.flush();
    eq(new History('h.json', { fs }).load().points, [[1e12, 30], [1e12 + 1000, 45]]);
    fs.files['h.json'] = '{nope';
    eq(new History('h.json', { fs }).load().points, []);
});

/* ---------- tank size ---------- */
/** feed a level held for a while (readings every 10 s, as the app polls), from time at; returns the time after */
function hold(t, l, at, ms) { for (let x = 0; x <= (ms || HOLD_MS + 10000); x += 10000) t.feed(l, at + x); return at + (ms || HOLD_MS + 10000) + 10000; }
test('tank: a fill-up held 20 s is learned as the size', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 14, at);
    eq(t.size(), null, 'a part-full tank alone: not learned (the setting is used)');
    at = hold(t, 59, at);
    eq(t.size(), 59, 'after 14 -> 59 l');
});
test('tank: opening the app with a part-full tank never sets the size', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 40, at); at = hold(t, 38, at); at = hold(t, 35, at);
    eq([t.size(), t.state().maxL], [null, 40], 'only a lower bound');
});
test('tank: sloshing and single readings don\'t count', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 20, at);
    t.feed(60, at); t.feed(20, at + 5000); t.feed(61, at + 10000);      // jumps, never held
    eq(t.size(), null);
    at = hold(t, 50, at + 20000, 10000);                                   // held only 10 s
    eq(t.size(), null);
    at = hold(t, 50.5, at); t.feed(51.4, at); t.feed(50.2, at + 10000);   // within 1.5 l: one held level
    eq(t.size(), 50);
});
test('tank: a partial fill-up first, a full one later raises it; never lowers', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 15, at); at = hold(t, 40, at);
    eq(t.size(), 40, 'partial: too small, the best known');
    at = hold(t, 30, at); at = hold(t, 59, at);
    eq(t.size(), 59);
    at = hold(t, 20, at); at = hold(t, 45, at);
    eq(t.size(), 59, 'a later partial fill-up keeps it');
});
test('tank: kept across restarts, also a fill-up while the app wasn\'t running', () => {
    const fs = memFs();
    let t = new TankLearner('t.json', { fs }).load(), at = 1e12;
    at = hold(t, 12, at);
    t = new TankLearner('t.json', { fs }).load();          // restart: filled up meanwhile
    at = hold(t, 58, at + 3600e3);
    eq(t.size(), 58);
    eq(new TankLearner('t.json', { fs }).load().size(), 58, 'loaded again');
});
test('tank: forget() learns again; nonsense levels ignored', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 10, at); at = hold(t, 59, at);
    t.forget();
    eq(t.size(), null);
    at = hold(t, 20, at); at = hold(t, 68, at);
    eq(t.size(), 68, 'the next fill-up');
    [0, -3, 255, NaN, 'x'].forEach((v) => eq(t.feed(v, at), false));
    const small = new TankLearner('t.json', { fs: memFs() }).load();
    at = hold(small, 2, at); at = hold(small, 12, at);
    eq(small.size(), null, 'a 12 l tank isn\'t believed');
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();
