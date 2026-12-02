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
const L = require(path.join(APP, 'layout'));
const T = require(path.join(APP, 'theme'));
const S = require(path.join(APP, 'shaders'));
const { codes, CHARS } = L;
const { LATENCY } = require(path.join(APP, 'cluster'));
const { Driver, indicated, gearOf, loadThemes, STALE_MS } = require(path.join(APP, 'driver'));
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
    ['part', 'geometry', 'transform'].forEach((op) => { cr[op] = function () { rec(op).apply(null, arguments); return true; }; });
    cr.asset = (o) => { cr.calls.push(['asset', o]); return ++ref; };
    cr.effect = (o) => { cr.calls.push(['effect', o]); return ++ref; };
    cr.mesh = (o) => { cr.calls.push(['mesh', o]); return ++ref; };
    cr.animate = (r, o) => { cr.calls.push(['animate', r, o]); return o.anim || ++anim; };
    cr.connect = () => { cr.calls.push(['connect']); };
    cr.host = (into, o) => { cr.calls.push(['host', into, o]); return true; };
    cr.unhost = (target) => { cr.calls.push(['unhost', target]); };
    cr.hostLayers = true; cr.hostHide = true; cr.renderState = true;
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
test('codes: glyph codes, aligned, 12 lanes; space is 0, unknown characters too', () => {
    const c = (ch) => CHARS.indexOf(ch);
    eq(codes('42', 3, 'right'), [0, c('4'), c('2'), 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    eq(codes('D4', 2, 'center').slice(0, 2), [c('D'), c('4')]);
    eq(codes('k?h', 3, 'left').slice(0, 3), [c('k'), 0, c('h')]);
    eq(codes('123456789', 3, 'right').slice(0, 3), [c('1'), c('2'), c('3')], 'cut to the cells');
    eq(codes('×1000 rpm', 9, 'center').length, 12);
    ok(CHARS.length <= L.ATLAS.cols * L.ATLAS.rows, 'the atlas holds every glyph');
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

/* ---------- themes ---------- */
const ENV = { unit: 'kmh', speedMax: 260, tachMax: 8000, redline: 7000, tankSize: 60 };
test('theme: bad input is fixed, never thrown: colours, unknown pieces and fields, clamping, schema', () => {
    const r = T.normalize({ schema: 2, name: 'x', target: 'hud', background: { top: 'red' },
        pieces: [{ type: 'dial', value: 'speed', size: 5000, face: '#zzz', wobble: 1 }, { type: 'star' }, null, { type: 'text', cells: 'many' }] });
    eq(r.theme.target, 'panel');
    eq(r.theme.background.top, T.BACKGROUND.top[0]);
    eq(r.theme.pieces.length, 2);
    eq(r.theme.pieces[0].size, 720, 'clamped');
    eq(r.theme.pieces[0].face, T.PIECES.dial.face[0]);
    eq(r.theme.pieces[1].cells, T.PIECES.text.cells[0]);
    ['schema 2', 'target', 'background.top', 'outside', 'not a colour', 'unknown field wobble', 'unknown type', 'not a number']
        .forEach((w) => ok(r.problems.some((p) => p.indexOf(w) >= 0), 'reports ' + w + ': ' + r.problems.join(' | ')));
    eq(T.normalize(null).theme.pieces, []);
    eq(T.normalize('nope').problems.length > 0, true);
    eq(T.color('#ff800080'), [1, 128 / 255, 0, 0.502]);
});
test('theme: at most 60 pieces and 60 layers (cluster-render takes 64 a client)', () => {
    const many = { pieces: [] };
    for (let i = 0; i < 70; i++) many.pieces.push({ type: 'text', value: 'speed' });
    const r = T.normalize(many);
    eq(r.theme.pieces.length, Math.min(T.MAX_PIECES, T.MAX_LAYERS - 1), 'the background is a layer too');
    ok(r.problems.length > 0, 'says what was left out');
    const dials = { pieces: [] };
    for (let i = 0; i < 20; i++) dials.pieces.push({ type: 'dial', value: 'rpm' });
    const d = T.normalize(dials);
    ok(d.layers <= T.MAX_LAYERS, d.layers + ' layers');
    ok(d.problems.some((p) => p.indexOf('layers') >= 0));
});
test('every built-in design: no problems, and within cluster-render\'s limits once compiled', () => {
    const list = loadThemes(APP);
    ok(list.length >= 3 && list[0].id === 'classic', 'classic first: ' + list.map((t) => t.id).join(','));
    list.concat([{ id: 'latency', theme: LATENCY, problems: [] }]).forEach((t) => {
        eq(t.problems, [], t.id);
        ['kmh', 'mph'].forEach((unit) => {
            const env = Object.assign({}, ENV, { unit, speedMax: unit === 'mph' ? 160 : 260 });
            const c = L.compile(t.theme, env), size = c.size;
            ok(c.layers.length <= 60, t.id + ': ' + c.layers.length + ' layers');
            c.layers.forEach((l, i) => {
                const where = t.id + ' layer ' + i + ' (' + l.shader + ')';
                ok(S[l.shader], where + ': a shader');
                const names = Object.keys(l.uniforms).concat(Object.keys(l.binds || {}));
                ok(names.length <= 32, where + ': ' + names.length + ' uniforms');
                Object.keys(l.uniforms).forEach((k) => ok(l.uniforms[k].length <= 1024 && l.uniforms[k].every((x) => isFinite(x)), where + ': ' + k));
                ok(!names.some((n) => /^u_(mvp|mv|m|v|p|normal)$/.test(n)), where + ': no reserved names');
                ok(l.w >= 1 && l.h >= 1 && l.w <= 4096 && l.h <= 4096, where + ': size');
                ok(l.x + l.w > -10 && l.y + l.h > -10 && l.x < size[0] + 10 && l.y < size[1] + 10, where + ': on the target');
            });
        });
    });
});
test('layout: auto scales from the settings; labels; the red zone', () => {
    const dial = (o) => T.normalize({ pieces: [Object.assign({ type: 'dial' }, o)] }).theme.pieces[0];
    const sc = (o, env) => L.scale(dial(o), Object.assign({}, ENV, env || {}));
    const pick = (x) => [x.max, x.major, x.minor, x.div, x.labels];
    eq(pick(sc({ value: 'speed' })), [260, 20, 10, 1, 14]);
    eq(pick(sc({ value: 'speed' }, { speedMax: 330 })), [330, 30, 10, 1, 12]);
    eq(pick(sc({ value: 'speed' }, { unit: 'mph', speedMax: 160 })), [160, 20, 10, 1, 9]);
    eq(pick(sc({ value: 'rpm' })), [8000, 1000, 250, 1000, 9]);
    eq(pick(sc({ value: 'rpm' }, { tachMax: 9000 })), [9000, 1000, 500, 1000, 10]);
    eq(sc({ value: 'speed', max: 400, major: 10 }).labels <= 16, true, 'at most 16 labels');
    const c = L.compile(T.normalize({ pieces: [{ type: 'dial', value: 'rpm', red: 'redline' }] }).theme, ENV);
    const face = c.layers.filter((l) => l.shader === 'DIAL')[0];
    eq(face.uniforms.u_red.slice(0, 2), [7000 / 8000, 1]);
    eq(face.uniforms.u_codes.slice(0, 6), codes('0', 3, 'left', 3).concat(codes('1', 3, 'left', 3)));
    eq(face.uniforms.u_codes.length, 48);
    const cap = c.layers.filter((l) => l.role && l.role.text === 'static')[0];
    eq(cap.uniforms.u_text.slice(0, 9).map((i) => CHARS[i]).join(''), '×1000 rpm');
    const noRed = L.compile(T.normalize({ pieces: [{ type: 'dial', value: 'speed', red: 'redline' }] }).theme, ENV);
    eq(noRed.layers.filter((l) => l.shader === 'DIAL')[0].uniforms.u_red.slice(1, 2), [0], 'no redline on a speedometer');
});
test('layout: readouts and bars from the values', () => {
    const txt = (role, v, env) => L.textCodes(Object.assign({ cells: 4, align: 'left' }, role), v, env).slice(0, 4).map((i) => CHARS[i]).join('').trim();
    eq(txt({ text: 'speed' }, { speed: 124.6 }), '125');
    eq(txt({ text: 'rpm' }, { rpm: 4237 }), '4240');
    eq(txt({ text: 'gear' }, { gear: 'D4' }), 'D4');
    eq(txt({ text: 'unit' }, {}, { unit: 'mph' }), 'mph');
    eq(txt({ text: 'coolant' }, { coolant: 91.6 }), '92°');
    eq(txt({ text: 'fuel' }, { fuel: 0.583 }), '58%');
    eq(txt({ text: 'speed' }, {}), '--');
    const role = (o) => L.compile(T.normalize({ pieces: [Object.assign({ type: 'bar' }, o)] }).theme, ENV).layers[1].role;
    const fuel = role({ value: 'fuel' }), cool = role({ value: 'coolant' });
    eq(L.barState(fuel, { fuel: 0.5 }), { level: 0.5, color: fuel.color });
    eq(L.barState(fuel, { fuel: 0.05 }).color, fuel.lowColor, 'low fuel');
    eq(L.barState(cool, { coolant: 125 }).color, cool.highColor, 'hot');
    eq(L.barState(cool, { coolant: 90 }).level, 0.5);
    eq(L.barState(cool, {}), null);
});
test('layout: a map window: the rect hosted, the middle of the map in its proportions, the background\'s hole; arcs; needles', () => {
    const t = T.normalize({ pieces: [{ type: 'map', x: 960, y: 330, w: 900, h: 520, radius: 20 },
        { type: 'arc', value: 'coolant', x: 300, y: 360, radius: 250, width: 10, start: 150, sweep: -60 },
        { type: 'dial', value: 'rpm', needleWidth: 6, needleGlow: 12, needleInner: 0.4, size: 600 }] }).theme;
    const c = L.compile(t, ENV);
    eq(c.map, { x: 510, y: 70, w: 900, h: 520, src_x: 129, src_y: 0, src_w: 831, src_h: 480 });
    near(c.map.src_w / c.map.src_h, 900 / 520, 0.01, 'the map not stretched');
    eq(L.mapPart(1088, 300), { src_x: 0, src_y: 90, src_w: 1088, src_h: 300 }, 'a wide window: the middle rows');
    const bg = c.layers[0];
    eq([bg.uniforms.u_hole, bg.uniforms.u_holer], [[510, 70, 900, 520], [20, 0, 0]], 'the hole, off until the map shows');
    const win = c.layers.filter((l) => l.shader === 'MAPWIN')[0];
    ok(win && win.role.map && win.uniforms.u_win[3] === 0);
    const arc = c.layers.filter((l) => l.shader === 'ARC')[0];
    eq(arc.uniforms.u_arc, [150, -60, 250, 10]);
    eq(L.barState(arc.role, { coolant: 90 }).level, 0.5, 'an arc fills like a bar');
    const nd = c.layers.filter((l) => l.shader === 'NEEDLE')[0];
    eq([nd.w, nd.uniforms.u_line], [6 + 2 * 12, [6, 12, 120]], 'glow each side; starts 0.4 x the radius out');
    eq(L.compile(T.normalize({ pieces: [{ type: 'dial', value: 'rpm' }] }).theme, ENV).map, null, 'no window: no map');
});
test('layout: outside temperature, range, odometer (km or mi), clock', () => {
    const txt = (role, v, env) => L.textCodes(Object.assign({ cells: 10, align: 'left' }, role), v, env).map((i) => CHARS[i]).join('').trim();
    eq(txt({ text: 'outside' }, { outside: 13.6 }), '14\u00b0C');
    eq(txt({ text: 'range' }, { range: 412 }, { unit: 'kmh' }), '412 km');
    eq(txt({ text: 'odometer' }, { odometer: 48213 }, { unit: 'mph' }), '29958 mi');
    eq(txt({ text: 'clock' }, { clock: '09:05' }), '09:05');
    eq(txt({ text: 'clock' }, {}), '--:--');
    eq([txt({ text: 'ready' }, { rpm: 820 }), txt({ text: 'ready' }, { rpm: 0 }), txt({ text: 'ready' }, {})], ['READY', '', ''], 'READY while the engine runs');
});
test('layout: shapes (panels, discs); upright segmented bars; torque, power and hp', () => {
    const c = L.compile(T.normalize({ pieces: [
        { type: 'shape', kind: 'rect', x: 400, y: 360, w: 470, h: 330, radius: 12, fill: '#0b0e14', border: '#2a303b', borderWidth: 2 },
        { type: 'shape', kind: 'circle', x: 960, y: 360, w: 372, h: 500, borderWidth: 4 },
        { type: 'bar', value: 'coolant', vertical: true, segments: 12, gap: 6, x: 60, y: 380, w: 16, h: 240 },
        { type: 'dial', value: 'torque' }, { type: 'dial', value: 'power' }] }).theme, ENV);
    const shapes = c.layers.filter((l) => l.shader === 'SHAPE');
    eq(shapes.map((l) => [l.x, l.y, l.w, l.h]), [[165, 195, 470, 330], [774, 174, 372, 372]], 'a circle is round: the smaller side');
    eq(shapes.map((l) => l.uniforms.u_shape), [[0, 12, 2, 0], [1, 16, 4, 0]]);
    ok(shapes.every((l) => !l.role), 'shapes don\'t change with the car');
    const bar = c.layers.filter((l) => l.shader === 'BAR')[0];
    eq([bar.uniforms.u_bar, bar.w, bar.h], [[1, 12, 6, 0], 16, 240]);
    eq(L.barState(bar.role, { coolant: 90 }).level, 0.5, 'fills upwards the same way');
    const caps = c.layers.filter((l) => l.role && l.role.text === 'static').map((l) => l.uniforms.u_text.map((i) => CHARS[i]).join('').trim());
    eq(caps, ['Nm', 'kW']);
    const dial = (o) => T.normalize({ pieces: [Object.assign({ type: 'dial' }, o)] }).theme.pieces[0];
    eq(L.scale(dial({ value: 'torque' }), ENV).max, 800);
    eq(L.scale(dial({ value: 'power' }), ENV).max, 450);
    eq(L.scale(dial({ value: 'hp' }), ENV).max, 600);
    const txt = (role, v) => L.textCodes(Object.assign({ cells: 4, align: 'left' }, role), v, ENV).slice(0, 4).map((i) => CHARS[i]).join('').trim();
    eq(txt({ text: 'torque' }, { torque: 419.6 }), '420');
    eq(txt({ text: 'power' }, { power: 237.6 }), '238');
    eq(txt({ text: 'hp' }, { hp: 318.6 }), '319');
    eq(txt({ text: 'torque' }, {}), '--');
});
test('layout: matching a photo: proportional and slanted letters, capitals, percentages, icons', () => {
    const c = L.compile(T.normalize({ pieces: [
        { type: 'text', value: 'static', text: 'Engine data', font: 'proportional', align: 'left', cells: 11, height: 36, x: 300, y: 100 },
        { type: 'text', value: 'unit', upper: true, slant: 0.2, cells: 4, height: 40, x: 960, y: 300 },
        { type: 'text', value: 'power', percent: true, cells: 3 },
        { type: 'icon', icon: 'oil', size: 30, x: 100, y: 600, color: '#ff0000' }] }).theme, Object.assign({}, ENV, { maxPower: 300 }));
    const t = c.layers.filter((l) => l.shader === 'TEXT');
    const str = (l) => l.uniforms.u_text.map((i) => CHARS[i]).join('');
    eq(t[0].uniforms.u_style, [1, 0, 0, 0], 'proportional, left');
    eq(str(t[0]).trim(), 'Engine data');
    eq(t[1].uniforms.u_style.slice(0, 3), [0, 1, 0.2], 'fixed width, right (the default), leaning');
    ok(t[1].uniforms.u_style[3] > 0 && t[1].w > Math.round(40 * 2 / 3 * 0.9 * 4), 'a slant widens the layer by what leans out');
    eq(L.textCodes(t[1].role, {}, { unit: 'mph' }).slice(0, 4).map((i) => CHARS[i]).join('').trim(), 'MPH');
    eq(t[2].role.of, 300, 'power: 100 % is the engine\'s most (the setting)');
    eq(L.textCodes(t[2].role, { power: 150 }, ENV).slice(0, 3).map((i) => CHARS[i]).join('').trim(), '50');
    eq(L.textCodes(t[2].role, {}, ENV).slice(0, 3).map((i) => CHARS[i]).join('').trim(), '--');
    eq(str(t[3]).charAt(0), L.ICONS.oil, 'an icon: one glyph');
    eq([t[3].w, t[3].h], [Math.round(48 * 2 / 3), 48], 'its size is the picture\'s height (60 of the cell\'s 96 px)');
    eq(T.ICON_NAMES.every((n) => CHARS.indexOf(L.ICONS[n]) > 0), true, 'every icon in the atlas');
    ok(CHARS.length <= L.ATLAS.cols * L.ATLAS.glyphRows && L.ATLAS.rows === L.ATLAS.glyphRows + 1, 'glyphs, then a row of advances');
    ok(/64\.0/.test(S.TEXT) && /96\.0/.test(S.TEXT) && L.ATLAS.cellW === 64 && L.ATLAS.cellH === 96, 'the shaders read advances from 64 x 96 cells');
    eq(T.normalize({ pieces: [{ type: 'icon', icon: 'rocket' }] }).problems.length, 1, 'an unknown icon: fixed');
});
test('layout: matching a photo: dial numbers from 1 and slanted, red ticks; gradients, fading ends, a car; bent bars', () => {
    const c = L.compile(T.normalize({ pieces: [
        { type: 'dial', value: 'rpm', min: 0, start: -113, sweep: 229, labelFrom: 1000, labelSlant: 0.2, redTickColor: '#ff0000' },
        { type: 'shape', kind: 'car', w: 120, h: 230, fill: '#a0a0a0', fill2: '#505050' },
        { type: 'shape', kind: 'rect', w: 400, h: 2, fadeX: 90 },
        { type: 'bar', value: 'coolant', vertical: true, x: 70, y: 360, w: 8, h: 300, bend: -10 },
        { type: 'bar', value: 'fuel', x: 960, y: 600, w: 300, h: 6, bend: 12 }] }).theme, Object.assign({}, ENV, { tachMax: 10000, redline: 9000 }));
    const dial = c.layers.filter((l) => l.shader === 'DIAL')[0].uniforms;
    eq(dial.u_lab[0], 10, 'numbers 1..10');
    near(dial.u_labx[1], 0.1, 1e-9, 'the first at 1000 of 10000');
    eq(dial.u_labx[2], 0.2);
    eq(dial.u_codes.slice(0, 3).map((i) => CHARS[i]).join('').trim(), '1');
    eq(dial.u_codes.slice(27, 30).map((i) => CHARS[i]).join('').trim(), '10');
    eq(dial.u_redt, [1, 0, 0, 1]);
    const sh = c.layers.filter((l) => l.shader === 'SHAPE');
    eq([sh[0].uniforms.u_shape[0], sh[0].uniforms.u_fill2], [2, T.color('#505050')], 'a car, shaded to the bottom');
    eq(sh[1].uniforms.u_shape[3], 90);
    const bars = c.layers.filter((l) => l.shader === 'BAR');
    eq([bars[0].x, bars[0].w, bars[0].h, bars[0].uniforms.u_bar[3]], [56, 18, 300, -10], 'bowing left: the layer reaches out to the left');
    eq([bars[1].y, bars[1].h, bars[1].w], [597, 18, 300], 'bowing down: the layer reaches down');
    eq(L.barState(bars[0].role, { coolant: 90 }).level, 0.5);
});
test('driver: the engine\'s most power and torque (100 % on a percentage) from the settings', () => {
    const r = rig({ maxPower: 300, maxTorque: 650 });
    eq([r.d.env().maxPower, r.d.env().maxTorque], [300, 650]);
    eq(rig({ maxPower: 'lots' }).d.env().maxPower, 250, 'not a number: the default');
});
test('pack: names() lists the files of a pack and of a plain folder', () => {
    const { execFileSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swc-pack-')), src = path.join(dir, 'themes');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'a.json'), '{"name":"A"}');
    fs.writeFileSync(path.join(src, 'b-two.json'), '{"name":"B"}');
    const pack = require(path.join(__dirname, '..', 'kit', 'runtime', 'pack'));
    eq(pack.open(src).names(), ['a.json', 'b-two.json'], 'folder');
    execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import pack_data; pack_data.pack(sys.argv[2], sys.argv[3])',
        path.join(__dirname, '..', 'kit', 'tools'), src, src + '.pack']);
    const pk = pack.open(src);
    ok(pk.packed, 'read from the pack');
    eq(pk.names(), ['a.json', 'b-two.json']);
    eq(pk.json('b-two.json').name, 'B');
});

test('designer: docs/designer.html is built from the app\'s current theme code, shaders, glyphs and designs', () => {
    const { build } = require(path.join(__dirname, '..', 'tools', 'build_designer'));
    const now = fs.readFileSync(path.join(__dirname, '..', 'docs', 'designer.html'), 'utf8');
    ok(now === build(), 'out of date: run node tools/build_designer.js');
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
        temp: (c, o) => handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineTemperature({ temperatureEngineDrive: c + 48, temperatureEngineOilDrive: (o || c) + 48 }),
        gear: (g, s) => handlers['de.bmw.infrastructure.VehicleInformation'].statusGearboxDrive({ statusActualGearDrive: g, statusActualStageDrive: s }),
        fuel: (l) => handlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ fluidLevelFuelTank: l }),
        torque: (raw) => handlers['de.bmw.infotainment.drivingexcitement.FES'].statusActualValueTorque2({ actualValueTorqueCrankshaft: raw }),
    };
    return { d, settings, send, clock, cr: () => cr, ready: () => { cr.ready = true; cr.emit('ready'); }, panic };
}
const needleOf = (d, value) => (d.view.needles.filter((n) => n.value === value)[0] || {}).needle;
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
test('driver: live data -> the design within cluster-render\'s limits; needles animated per sample', () => {
    const r = rig();
    r.d.sync(); r.ready();
    r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), st = r.d.status();
    ok(st.shown, 'shown: ' + st.why);
    eq(st.design.id, 'classic');
    const effects = cr.calls.filter((c) => c[0] === 'effect'), assets = cr.calls.filter((c) => c[0] === 'asset');
    ok(effects.every((c) => c[1].target === 'panel' && /^#version 100/.test(c[1].fs)));
    ok(effects.length <= 64, effects.length + ' effect layers');
    eq(assets.length, 1, 'one asset: the glyph atlas');
    ok(assets[0][1].w <= 2048 && assets[0][1].h <= 2048, 'within 2048 x 2048');
    ok(effects.some((c) => c[1].klass === 'ambient' && c[1].w === 1920 && c[1].h === 720), 'a background over the factory gauges');
    const before = cr.count('animate');
    for (let i = 1; i <= 10; i++) { r.clock.t += 50; r.send.rpm(800 + i * 100); }
    eq(cr.count('animate') - before, 10, 'one animation a sample');
    const keys = cr.last('animate')[2].keys.split(' ').map((k) => k.split(':').map(Number));
    eq(keys[1][0], 50, 'over the time between samples');
    const n = needleOf(r.d, 'rpm'), end = (keys[1][1] + 135) / 270 * 8000;
    ok(end > 1800 && end <= 1800 + 0.1 * 2000 + 1, 'leads the value: ' + end);
    near(n.to, keys[1][1], 0.006, 'the needle keeps where it was sent (to 0.01 degree)');
});
test('driver: readouts: speed as the speedometer shows it, gear, fuel, coolant; nothing resent unchanged', () => {
    const r = rig();
    r.d.sync(); r.ready();
    r.send.rpm(2500); r.send.kmh(100); r.send.gear('G4', 'D'); r.send.fuel(30); r.send.temp(90); r.d.sync();
    const cr = r.cr();
    const uni = (name) => cr.calls.filter((c) => c[0] === 'uniform' && c[2] === name);
    const texts = uni('u_text').map((c) => c[3].map((i) => CHARS[i]).join('').trim());
    ok(texts.indexOf('104') >= 0, 'speed 104 (100 km/h true): ' + JSON.stringify(texts));
    ok(texts.indexOf('D4') >= 0, 'gear D4: ' + JSON.stringify(texts));
    ok(uni('u_level').some((c) => c[3][0] === 0.5), 'fuel 30 of 60 l, coolant 90 C: (90-50)/80');
    const n = cr.calls.length;
    r.d.sync(); r.d.sync();
    eq(cr.calls.length, n, 'nothing new');
    r.send.gear('G4', 'P'); r.d.sync();
    ok(cr.calls.length > n && cr.last('uniform')[2] === 'u_text');
});
test('driver: torque from FES; power from torque and rpm; nothing when there\'s no value', () => {
    const r = rig();
    r.d.sync(); r.ready();
    eq([r.d.values().torque, r.d.values().power, r.d.values().hp], [null, null, null], 'no torque yet');
    r.send.rpm(5400); r.send.torque((420 + 1023.5) * 2);
    near(r.d.values().torque, 420, 1e-9);
    near(r.d.values().power, 420 * 5400 / 9549, 1e-9, 'P = T n / 9549');
    near(r.d.values().hp, 420 * 5400 / 9549 * 1.34102, 1e-9);
    r.send.torque(4095);
    near(r.d.values().torque, 420, 1e-9, '4095 = no value: the last one kept');
    r.send.torque((-30 + 1023.5) * 2);
    eq([r.d.values().torque, r.d.values().power], [-30, 0], 'dragging: no negative power');
});
test('driver: mph: the speed scale and readout in mph', () => {
    const r = rig({ unit: 'mph' });
    r.d.sync(); r.ready(); r.send.rpm(2000); r.send.kmh(100); r.d.sync();
    eq(r.d.view.built.env.unit, 'mph');
    eq(r.d.view.built.env.speedMax, 160);
    eq(needleOf(r.d, 'speed').max, 160);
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
test('driver: the phone\'s map: hosted in a map window, shown once live, given back; hidden under a design without one', () => {
    const r = rig({ design: { id: 'cockpit' } });
    r.d.sync(); r.ready(); r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), host = cr.last('host');
    eq(r.d.view.built.theme.name, 'Cockpit');
    eq([host[1], host[2].target, host[2].x, host[2].y, host[2].w, host[2].h, host[2].src_w, host[2].src_h], ['panel', 'map', 510, 70, 900, 520, 831, 480]);
    ok(/no map yet/.test(r.d.status().map), r.d.status().map);
    const n = cr.calls.length;
    cr.emit('hosting', 'map', { state: 'live' });
    const sent = cr.calls.slice(n).filter((c) => c[0] === 'uniform').map((c) => c[2] + '=' + c[3].join(','));
    ok(sent.some((u) => /^u_holer=32,0,1$/.test(u)) && sent.some((u) => /^u_win=32,110,0,1$/.test(u)), 'the hole and the window open: ' + sent.join(' '));
    eq(r.d.status().map, 'in the map window');
    cr.emit('hosting', 'map', { state: 'waiting', reason: 'P is not on screen' });
    ok(/no map yet \(P is not on screen\)/.test(r.d.status().map));
    r.d.select('classic');
    ok(cr.calls.some((c) => c[0] === 'unhost' && c[1] === 'map'), 'given back when the design goes');
    const hidden = cr.last('host');
    eq([hidden[2].target, hidden[2].shown, hidden[2].hide], ['map', false, true], 'Classic covers the map\'s place: hidden');
    ok(/hidden/.test(r.d.status().map));
    const k = cr.count('host');
    r.d.select('centre-minimal');
    eq(cr.count('host'), k, 'a design on the map target hosts nothing');
    ok(/takes the map/.test(r.d.status().map));
});
test('driver: designs: picking one rebuilds; an unknown one falls back; the look-ahead doesn\'t rebuild; the test layout', () => {
    const r = rig();
    r.d.sync(); r.ready(); r.send.rpm(800); r.send.kmh(0); r.d.sync();
    const cr = r.cr(), effects = () => cr.count('effect');
    eq(r.d.themes().map((t) => t.id).slice(0, 1), ['classic']);
    const e0 = effects();
    r.settings.set('lookAhead', 100);
    eq(effects(), e0, 'no rebuild for the look-ahead');
    r.d.select('track');
    eq(r.d.status().design.id, 'track');
    ok(effects() > e0, 'rebuilt');
    ok(r.d.view.built.theme.name === 'Track');
    r.settings.set('design', { id: 'gone' });
    eq(r.d.status().design.id, 'classic', 'an unknown design: the first');
    r.d.select('centre-minimal');
    eq(r.d.view.built.target, 'map', 'a map-window design');
    r.settings.set('clusterLayout', 'test');
    eq(r.d.view.built.theme.name, 'Latency test');
    eq(r.d.view.needles.map((n) => n.value), ['rpm']);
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
const S3D = require(path.join(APP, 'scene3d'));
const M3D = require(path.join(APP, 'm3d'));
const ADV = S3D.advancesOf(require(path.join(APP, 'art')).load(path.join(APP, 'glyphs-sdf.wad')));
test('3D: the scene keeps within cluster-render\'s limits, every part drawable, each turn about one axis', () => {
    [{ unit: 'kmh', tachMax: 8000, redline: 7000 }, { unit: 'mph', tachMax: 10000, redline: 9000, maxPower: 300, maxTorque: 500 }, { unit: 'kmh', tachMax: 6000, redline: null }].forEach((env) => {
        const s = S3D.describe('sport3d', Object.assign({ speedMax: 260, tankSize: 60 }, env), ADV);
        let indices = 0;
        s.parts.forEach((p) => {
            const g = p.geometry, v = g.positions.length / 3;
            ok(v >= 1 && v <= 65535 && Number.isInteger(v), p.name + ': ' + v + ' vertices');
            eq([g.normals.length, g.texcoords.length, g.colors.length], [v * 3, v * 2, v * 4], p.name + ': every attribute for every vertex');
            ok(g.indices.length % 3 === 0 && g.indices.length <= 196605 && g.indices.every((i) => i < v), p.name + ': whole triangles, indices in range');
            ok([].concat(g.positions, g.normals, g.texcoords, g.colors).every((x) => isFinite(x)), p.name + ': finite');
            const u = Object.keys(p.uniforms);
            ok(u.length + (p.sdf ? 1 : 0) <= 32 && u.reduce((n, k) => n + p.uniforms[k].length, 0) <= 4096, p.name + ': uniforms');
            ok(u.every((k) => p.uniforms[k].length <= 4 || p.uniforms[k].length % 4 === 0), p.name + ': arrays as vec4');
            if (p.transform) ok(['rx', 'ry', 'rz'].filter((k) => p.transform[k]).length <= 1, p.name + ': one axis');
            indices += g.indices.length;
        });
        ok(indices <= 393216, indices + ' indices in the layer');
        eq(s.parts.filter((p) => p.role && p.role.needle).length, 1, 'one needle');
        eq(s.parts[s.parts.length - 1].name, 'needle', 'drawn last, over everything');
        const first = s.parts.findIndex((p) => p.clear);
        ok(s.parts.slice(first).every((p) => p.clear), 'the see-through parts after the solid ones');
        eq(s.parts.some((p) => p.name === 'red zone'), !!env.redline, 'a red zone only with a redline');
    });
    ok(/^#version 100/.test(require(path.join(APP, 'shaders3d')).VS) && /^#version 100/.test(require(path.join(APP, 'shaders3d')).READOUT), 'GLSL ES 1.00');
});
test('3D: the camera puts the plane z = 0 on the cluster\'s pixels', () => {
    const c = S3D.CAMERA, P = M3D.perspective(c.fov, 1920 / 720, c.near, c.far), V = M3D.invert(M3D.translate(0, 0, c.cz)), PV = M3D.mul(P, V);
    const px = (x, y) => { const q = [0, 1, 2, 3].map((r) => PV[r] * x + PV[4 + r] * y + PV[12 + r]); return [(q[0] / q[3] + 1) / 2 * 1920, (1 - q[1] / q[3]) / 2 * 720]; };
    near(px(-960, 360)[0], 0, 0.5); near(px(-960, 360)[1], 0, 0.5);
    near(px(960, -360)[0], 1920, 0.5); near(px(960, -360)[1], 720, 0.5);
    near(px(0, -12)[1], 372, 0.5, 'the rev counter\'s middle');
});
test('3D: on the cluster: one mesh layer, its parts, the needle turned by the renderer, readouts and gauges by uniforms', () => {
    const r = rig();
    r.d.sync(); r.ready();
    r.send.rpm(800); r.send.kmh(50); r.send.temp(90); r.send.fuel(30); r.d.sync();
    r.d.select('sport-3d');
    const cr = r.cr();
    eq(r.d.status().design.id, 'sport-3d');
    ok(r.d.status().shown, r.d.status().why);
    const meshes = cr.calls.filter((c) => c[0] === 'mesh');
    eq(meshes.length, 1);
    eq([meshes[0][1].w, meshes[0][1].h, meshes[0][1].projection, meshes[0][1].fov], [1920, 720, 'perspective', 24]);
    const mesh = 1 + cr.calls.filter((c) => c[0] === 'asset' || c[0] === 'effect' || c[0] === 'mesh').indexOf(meshes[0]);
    const parts = cr.calls.filter((c) => c[0] === 'part');
    ok(parts.length > 20 && parts.every((c, i) => c[1] === mesh && c[2] === i + 1), parts.length + ' parts, numbered from 1');
    eq(cr.calls.filter((c) => c[0] === 'geometry').length, parts.length, 'geometry for each');
    ok(parts.filter((c) => c[3].depth_write === 0).length > 5, 'see-through parts don\'t write depth');
    const sdf = cr.calls.filter((c) => c[0] === 'asset').pop()[1];
    eq([sdf.format, sdf.w, sdf.h], ['r8', 2048, 384], 'the distance-field atlas');
    eq(cr.last('host')[2].hide, true, 'no map window: the phone\'s map hosted hidden');
    // the needle: a part turned about z by the renderer
    const n0 = cr.count('animate');
    r.clock.t += 50; r.send.rpm(3000);
    const a = cr.last('animate');
    eq(cr.count('animate'), n0 + 1);
    eq([a[1], typeof a[2].part, a[2].property], [mesh, 'number', 'rotate']);
    ok(/^0:0,0,-?[\d.]+ \d+:0,0,-?[\d.]+$/.test(a[2].keys), a[2].keys);
    // readouts and gauges: uniforms of their parts
    const u0 = cr.count('uniform');
    r.send.kmh(100); r.send.temp(110); r.d.sync();
    const sent = cr.calls.slice(-(cr.count('uniform') - u0)).filter((c) => c[0] === 'uniform');
    ok(sent.some((c) => c[2] === 'u_text' && c[4].part > 0 && c[3].map((i) => CHARS[i]).join('').trim() === '104'), 'the speed as the speedometer shows it');
    ok(sent.some((c) => c[2] === 'u_level' && c[4].part > 0 && c[3][1] === 1 && c[3][0] === 0.75), 'coolant 110 C on its gauge');
    // back to a flat design: the 3D layers go
    const drops = cr.count('drop');
    r.d.select('classic');
    ok(cr.count('drop') >= drops + 3, 'the atlas, the background and the mesh dropped');
    eq(r.d.view.built.theme.name, 'Classic');
});
test('3D: a design names its scene; an unknown one is drawn flat', () => {
    eq(T.normalize({ scene: 'sport3d', pieces: [{ type: 'dial' }] }).theme.scene, 'sport3d');
    const r = T.normalize({ scene: 'warp', pieces: [{ type: 'dial' }] });
    eq([r.theme.scene, r.problems.length], [undefined, 1]);
    eq(T.normalize({ scene: 'sport3d', target: 'map', pieces: [{ type: 'dial' }] }).theme.scene, undefined, 'the whole cluster only');
    const cr = fakeCr(), nd = new Needle(cr, 3, { min: 0, max: 8000, from: -100, to: 100, part: 9, drive: () => 'direct' });
    nd.point(8000, 40, 0);
    eq(cr.last('transform').slice(1), [3, 9, { rz: -100 }], 'direct: the part\'s turn set');
});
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

/* ---------- artwork (art2d.js, etc2.js, png.js) ---------- */
const A = require(path.join(APP, 'art2d'));
const E = require(path.join(APP, 'etc2'));
const PNG = require(path.join(APP, 'png'));
const art = require(path.join(APP, 'art'));
const { ClusterView } = require(path.join(APP, 'cluster'));
const PATH0 = { type: 'path', x: 0, y: 0, scale: 1, fill: '#ffffff', fill2: '#00000000', gradient: 'none', angle: 90, mid: 0.5, rule: 'nonzero',
    stroke: '#00000000', strokeWidth: 0, opacity: 1, glow: 0, glowColor: '#00000000' };
const pathOf = (o) => Object.assign({}, PATH0, o);
const alphaAt = (pic, x, y) => pic.px[(y * pic.w + x) * 4 + 3];
const inkOf = (pic) => { let n = 0; for (let i = 3; i < pic.px.length; i += 4) n += pic.px[i]; return n / 255; };
test('art2d: a filled rect covers exactly its area; edges half-covered', () => {
    const pic = A.render([pathOf({ d: 'M 2 2 H 12 V 8 H 2 Z' })], { x: 0, y: 0, w: 16, h: 12 });
    near(inkOf(pic), 60, 0.01, 'area');
    const half = A.render([pathOf({ d: 'M 2.5 2 H 12 V 8 H 2.5 Z' })], { x: 0, y: 0, w: 16, h: 12 });
    near(alphaAt(half, 2, 4), 128, 1, 'a half-covered pixel');
    eq([alphaAt(pic, 1, 4), alphaAt(pic, 2, 4), alphaAt(pic, 11, 7), alphaAt(pic, 12, 7)], [0, 255, 255, 0]);
});
test('art2d: curves and arcs: a circle\'s area within 0.5 %; even-odd makes the hole, non-zero doesn\'t', () => {
    const c = 'M 30 50 A 20 20 0 1 0 70 50 A 20 20 0 1 0 30 50 Z';
    near(inkOf(A.render([pathOf({ d: c })], { x: 0, y: 0, w: 100, h: 100 })), Math.PI * 400, Math.PI * 400 * 0.005, 'circle');
    near(inkOf(A.render([pathOf({ d: 'M 30 50 C 30 38.95 38.95 30 50 30 C 61.05 30 70 38.95 70 50 C 70 61.05 61.05 70 50 70 C 38.95 70 30 61.05 30 50 Z' })], { x: 0, y: 0, w: 100, h: 100 })), Math.PI * 400, Math.PI * 400 * 0.005, 'circle of four Béziers');
    const ring = 'M 10 10 H 90 V 90 H 10 Z M 30 30 H 70 V 70 H 30 Z';
    near(inkOf(A.render([pathOf({ d: ring, rule: 'evenodd' })], { x: 0, y: 0, w: 100, h: 100 })), 6400 - 1600, 1, 'even-odd');
    near(inkOf(A.render([pathOf({ d: ring })], { x: 0, y: 0, w: 100, h: 100 })), 6400, 1, 'non-zero (same winding)');
    eq(A.flatten('m 10 10 h 5 v 5 h -5 z')[0].pts.slice(0, 6), [10, 10, 15, 10, 15, 15], 'relative commands');
});
test('art2d: a stroke is a band of its width; glow spreads past the shape; a gradient runs top to bottom', () => {
    const line = A.render([pathOf({ d: 'M 10 20 H 90', fill: '#00000000', stroke: '#ffffff', strokeWidth: 4 })], { x: 0, y: 0, w: 100, h: 40 });
    near(inkOf(line), 80 * 4 + Math.PI * 4, 3, 'line with round ends');
    const glow = A.render([pathOf({ d: 'M 40 40 H 60 V 60 H 40 Z', glow: 8, glowColor: '#ff000080' })], { x: 0, y: 0, w: 100, h: 100 });
    ok(alphaAt(glow, 34, 50) > 0 && alphaAt(glow, 20, 50) === 0, 'glow near, not far');
    const g = A.render([pathOf({ d: 'M 0 0 H 10 V 100 H 0 Z', fill: '#000000', fill2: '#ffffff', gradient: 'linear', angle: 90 })], { x: 0, y: 0, w: 10, h: 100 });
    ok(g.px[(5 * 10 + 5) * 4] < 30 && g.px[(94 * 10 + 5) * 4] > 225 && Math.abs(g.px[(50 * 10 + 5) * 4] - 128) < 8, 'dark to light');
    const moved = A.render([pathOf({ d: 'M 0 0 H 10 V 10 H 0 Z', x: 50, y: 20, scale: 2 })], { x: 40, y: 10, w: 40, h: 40 });
    eq([alphaAt(moved, 10, 10), alphaAt(moved, 29, 29), alphaAt(moved, 30, 30)], [255, 255, 0], 'x, y, scale and the picture\'s own corner');
});
test('art2d: labels from the distance-field glyphs: centred where asked, wider for more letters', () => {
    const o = { atlas: art.load(path.join(APP, 'glyphs-sdf.wad')), chars: L.CHARS, cell: [L.ATLAS.cellW, L.ATLAS.cellH], cols: L.ATLAS.cols, spread: L.SDF_SPREAD };
    const lab = (text, align) => ({ type: 'label', text, x: 100, y: 50, size: 60, color: '#ffffff', align, font: 'proportional', spacing: 0, slant: 0, weight: 0.5, opacity: 1, glow: 0, glowColor: '#00000000' });
    const span = (pic) => { let x0 = 1e9, x1 = -1; for (let y = 0; y < pic.h; y++) for (let x = 0; x < pic.w; x++) if (alphaAt(pic, x, y) > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); } return [x0, x1]; };
    const R = { x: 0, y: 0, w: 200, h: 100 };
    const c = span(A.render([lab('HH', 'center')], R, o));
    near((c[0] + c[1]) / 2, 100, 3, 'centred');
    const l = span(A.render([lab('HH', 'left')], R, o));
    ok(l[0] >= 100 && l[0] < 110, 'left: starts at x: ' + l[0]);
    ok(inkOf(A.render([lab('HHHH', 'center')], R, o)) > 1.8 * inkOf(A.render([lab('HH', 'center')], R, o)), 'more letters, more ink');
});
test('etc2: decodes cluster-render\'s reference encoder\'s blocks exactly; its own round trip close to the picture', () => {
    const hex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
    const src = hex('00c828ff1ec85aff3cc85aff5ac828ff78c85aff465e2a78545e12780000000005b45aff23b45aff41b428ff5fb45aff7db45aff4854127857542a78000000000aa05aff28a028ff46a05aff64a05aff82a028ff4b4b2a78594b2a78000000000f8c28ff2d8c5aff4b8c5aff698c28ff878c5aff4d412a785b4112780000000014785aff32785aff507828ff6e785aff8c785aff503812785e382a780000000019645aff376428ff55645aff73645aff916428ff522f2a78602f2a78000000001e5028ff3c505aff5a505aff785028ff96505aff54252a786225127800000000233c5aff413c5aff5f3c28ff7d3c5aff9b3c5aff571c1278651c2a7800000000'), ref = hex('ff1d92492492492415aa44208e49eb3886edfff0000006db628d38cbfff0fcc8ff1d92492492492426554424490c385586edfff0000006db78543857fff0f331'), refDec = hex('0ca53fff22bb55ff5db24cff57ac46ff84ad5aff426b1878426b18780022000016af49ff22bb55ff4da23cff5db24cff84ad5aff426b1878426b18780022000016af49ff0ca53fff53a842ff5db24cff7c7c42ff56561c7856561c7856561c00009933ff16af49ff4da23cff4da23cff909056ff56561c7856561c7856561c00336655ff336655ff61503fff776655ff986f56ff5e351c785e351c785e351c00275a49ff275a49ff6b5a49ff776655ff845b42ff5e351c785e351c785e351c00114433ff336655ff6b5a49ff61503fff934951ff63192178631921782b0000001d503fff275a49ff554433ff6b5a49ff934951ff63192178631921782b000000');
    eq(Array.from(E.decode(ref, 8, 8)), Array.from(refDec), 'the reference blocks, decoded as its decoder does');
    const mine = E.decode(E.encode(src, 8, 8), 8, 8);
    let se = 0;
    for (let i = 0; i < src.length; i++) se += (src[i] - mine[i]) * (src[i] - mine[i]);
    const psnr = 10 * Math.log10(255 * 255 / (se / src.length));
    // (a hard sample: every other pixel's blue jumps; the reference encoder gets 22.0 dB on it)
    ok(psnr >= 22, 'round trip ' + psnr.toFixed(1) + ' dB');
    const clear = E.decode(E.encode(new Uint8Array(64), 4, 4), 4, 4);
    ok(clear.every((v) => v === 0), 'transparent stays transparent (premultiplied: no colour)');
    const op = new Uint8Array(64); for (let i = 0; i < 64; i += 4) { op[i] = 200; op[i + 1] = 100; op[i + 2] = 50; op[i + 3] = 255; }
    const back = E.decode(E.encode(op, 4, 4), 4, 4);
    ok(Math.abs(back[0] - 200) <= 4 && Math.abs(back[1] - 100) <= 4 && Math.abs(back[2] - 50) <= 4 && back[3] === 255, 'one colour: ' + Array.from(back.slice(0, 4)));
    eq(E.pad(new Uint8Array(6 * 5 * 4), 6, 5).w, 8);
});
test('png: a picture the designer saves (8-bit RGBA) read back; not a PNG -> an error', () => {
    const zlib = require('zlib');
    // 2 x 2: red, green / blue, half-clear white
    const rows = Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 128]);
    const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
    const r = PNG.fromDataUrl('data:image/png;base64,' + png.toString('base64'));
    eq([r.w, r.h, Array.from(r.px)], [2, 2, [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]]);
    let threw = false; try { PNG.decode(Buffer.from('nope')); } catch (e) { threw = true; }
    ok(threw); eq(PNG.fromDataUrl('data:image/jpeg;base64,AAAA'), null);
});
test('theme: artwork costs a layer a run, not a piece; at most 8 runs; bad paths and pictures left out', () => {
    const many = []; for (let i = 0; i < 200; i++) many.push({ type: 'path', d: 'M 0 0 H 4 V 4 Z', x: i * 9 });
    let r = T.normalize({ pieces: many });
    eq([r.theme.pieces.length, r.layers, r.problems.length], [200, 2, 0], '200 paths: the background and one picture');
    const split = []; for (let i = 0; i < 10; i++) split.push({ type: 'label', text: 'A' }, { type: 'bar' });
    r = T.normalize({ pieces: split });
    eq(T.artRuns(r.theme.pieces).length, 8); ok(r.problems.some((p) => /8 separate runs/.test(p)));
    r = T.normalize({ pieces: [{ type: 'path', d: 'L 1 1' }, { type: 'image', src: 'data:image/gif;base64,AAA' }, { type: 'image' }] });
    eq(r.theme.pieces.length, 0);
    const c = L.compile(T.normalize({ pieces: [{ type: 'path', d: 'M 0 0 H 10 V 10 Z', x: 1915, y: 3 }, { type: 'dial' }] }).theme, {});
    const a = c.layers.filter((l) => l.shader === 'ART')[0];
    ok(a && a.w % 4 === 0 && a.h % 4 === 0 && a.x + a.w <= 1920, 'the picture in whole blocks, inside the cluster: ' + JSON.stringify(a && a.role.rect));
});
test('cluster: artwork drawn, compressed and sent once as etc2rgba under one ART layer; cached; refused -> half size uncompressed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swc-art-'));
    const theme = T.normalize({ pieces: [
        { type: 'path', d: 'M 0 0 H 400 V 200 H 0 Z', x: 100, y: 100, fill: '#203040', fill2: '#000000', gradient: 'linear' },
        { type: 'label', text: 'HELLO', x: 300, y: 200, size: 50 }, { type: 'dial', x: 960 }] }).theme;
    const run = async () => {
        const cr = fakeCr(), v = new ClusterView(cr, { dir: APP, cacheDir: dir });
        v.build(theme, { tachMax: 8000 }, () => 'anim');
        for (let i = 0; i < 500 && !(v.art[0] && v.art[0].state !== 'drawing'); i++) await new Promise((res) => setTimeout(res, 10));
        return { cr, v };
    };
    const a = await run();
    eq(a.v.art[0].state, 'shown', a.v.art[0].why);
    const asset = a.cr.calls.filter((c) => c[0] === 'asset' && c[1].format === 'etc2rgba')[0];
    const aw = asset && asset[1].w, ah = asset && asset[1].h;
    ok(aw >= 400 && aw % 4 === 0 && ah >= 200 && ah <= 208 && ah % 4 === 0, 'its rect, whole blocks: ' + JSON.stringify(asset && asset[1]));
    const px = a.cr.calls.filter((c) => c[0] === 'pixels').pop();
    eq(px[3].length, aw * ah, 'one byte a pixel');
    const eff = a.cr.calls.filter((c) => c[0] === 'effect' && c[1].fs === S.ART)[0];
    ok(eff && eff[1].x >= 96 && eff[1].x <= 100 && eff[1].w === aw && eff[1].blend === 'premultiplied', 'one ART layer where the artwork is: x ' + (eff && eff[1].x));
    ok(a.cr.calls.some((c) => c[0] === 'bind' && c[2] === 'u_art'), 'bound to its texture');
    eq(a.v.art[0].cached, false);
    const b = await run();
    eq(b.v.art[0].cached, true, 'the next start: from the cache');
    const etcRef = Number(Object.keys(b.v.artAssets)[0]);
    b.cr.emit('layer', etcRef, 'error', 'the renderer refused its 400x200 etc2rgba texture');
    for (let i = 0; i < 500 && b.v.art[0].state !== 'half'; i++) await new Promise((res) => setTimeout(res, 10));
    eq(b.v.art[0].state, 'half');
    const half = b.cr.calls.filter((c) => c[0] === 'asset' && c[1].format === 'rgba8').pop();
    ok(half && half[1].w === aw >> 1 && half[1].h === ah >> 1 && half[1].sampling === 'bilinear', 'half size, smoothed');
    ok(b.cr.calls.some((c) => c[0] === 'drop' && c[1] === etcRef), 'the refused one dropped');
    b.v.drop();
    eq(b.v.art.length, 0);
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();
