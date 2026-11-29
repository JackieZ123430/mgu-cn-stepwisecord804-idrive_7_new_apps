'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * scene3d.js - Cluster's 3D designs: the whole cluster drawn as one cluster-render mesh layer (PROTOCOL.md "Mesh
 * geometry", "Shaders") over a background: lit, polished rings and bezels, raised panels turned towards the
 * driver, a car model, a needle the renderer turns, and every text drawn in the scene from a distance-field atlas
 * (glyphs-sdf.wad), sharp at any size and turned and lit with the panel it is on.
 *
 *   describe(id, env, adv) -> { camera, background, parts: [part] }     pure: what the scene is, from the settings
 *     adv(code): a glyph's advance (cell widths), from the atlas's last row (advancesOf(atlas))
 *     part: { name, fs: 'LIT' | 'EMIT' | 'LABEL' | 'READOUT', geometry, transform?, uniforms, sdf?, clear?, role? }
 *       clear: drawn after the solid parts without writing depth (glows, text); role: { needle } | { text, ... }
 *       (layout.textCodes) | { bar, ... } (layout.barState: u_level)
 *   new Scene3D(cr, { dir, log })   the same face as cluster.js's ClusterView: build(theme, env, drive), built,
 *                                   needles, update(values), drop(), map, setMapLive()
 *
 * Units: the cluster's pixels at z = 0 (x right of the middle, y up, z towards the driver): the camera sits where
 * the plane z = 0 fills the 1920 x 720 layer exactly, so a part at z = 0 is where its pixels say, and what stands
 * out of it is drawn a little larger, as a raised thing is. Parts that never move are baked into place (their
 * panels' turn included); the needle is the one part the renderer turns, about z alone.
 *
 * The scene "sport3d" follows the 2D Sport design's places (themes/sport.json), from the same reference photo.
 * Not any carmaker's artwork: this app's own shapes, font (DejaVu Sans) and icons.
 */
const path = require('path');
const M = require('./m3d');
const S = require('./shaders');
const S3 = require('./shaders3d');
const L = require('./layout');
const T = require('./theme');
const art = require('./art');
const { Needle } = require('./needle');

const SCENES = ['sport3d'];
const FOV = 24;
const CAMERA = { projection: 'perspective', fov: FOV, near: 200, far: 3000, cz: Math.round(360 / Math.tan(FOV / 2 * M.RAD) * 100) / 100 };
const ASPECT = L.ATLAS.cellW / L.ATLAS.cellH;
const X = (px) => px - 960, Y = (py) => 360 - py;
const C = (hex, a) => M.rgba(hex, a);

/** A glyph's advance (cell widths) from an atlas's last row. */
function advancesOf(atlas) {
    const row = L.ATLAS.glyphRows * L.ATLAS.cellH * atlas.w;
    return (code) => atlas.px[row + code] / 255;
}

/* ---------- the parts a scene is made of ---------- */
class Builder {
    constructor(env, adv) {
        this.env = env;
        this.adv = adv;
        this.solid = [];
        this.clear = [];
        this.labels = M.empty();
    }

    /* a matrix that turns a group of parts (a panel and what's on it) about the vertical through (px, 360) */
    static turn(px, deg) { return [M.translate(X(px), 0, 0), M.rotY(deg), M.translate(-X(px), 0, 0)].reduce(M.mul); }

    lit(name, geometry, group, mat, level) {
        const p = { name, fs: 'LIT', geometry: group ? M.bake(geometry, group) : geometry,
            uniforms: { u_mat: mat || [0.1, 40, 0.1, 0], u_level: [0, 0, 0, 0], u_off: [0, 0, 0, 1] } };
        if (level) {
            p.role = L.gaugeRole({ value: level.value, min: 'auto', max: 'auto', low: 'auto', high: 'auto', color: '#ffffff', lowColor: '#ff8c1a', highColor: '#ff3326' }, this.env);
            p.uniforms.u_level = [0, 1, 0, 0];
            p.uniforms.u_off = C(level.off || '#2b2f37');
        }
        this.solid.push(p);
        return p;
    }

    emit(name, geometry, group) {
        const p = { name, fs: 'EMIT', geometry: group ? M.bake(geometry, group) : geometry, uniforms: {}, clear: true };
        this.clear.push(p);
        return p;
    }

    /** a line that fades out at its ends: px0..px1 at py, thick px, fading over `fade` px */
    line(px0, px1, py, thick, hex, fade, z, group) {
        const c = C(hex), o = c.slice(0, 3).concat([0]), g = M.empty();
        const seg = (a, b, ca, cb) => M.merge(g, M.quad(X((a + b) / 2), Y(py), b - a, thick, z, [ca, cb, cb, ca]));
        seg(px0, px0 + fade, o, c); seg(px0 + fade, px1 - fade, c, c); seg(px1 - fade, px1, c, o);
        return group ? M.bake(g, group) : g;
    }

    /** fixed text: glyph quads into the one label part. o: align, slant, weight (the edge's cut: < 0.5 bolder), z, group */
    label(text, px, py, h, hex, o) {
        o = o || {};
        const codes = Array.from(String(text)).map(L.codeOf), widths = codes.map((c) => this.adv(c) * h * ASPECT);
        const total = widths.reduce((a, b) => a + b, 0), slant = o.slant || 0, z = o.z || 0;
        let pen = X(px) - total * ({ left: 0, center: 0.5, right: 1 }[o.align || 'center']);
        const y = Y(py), col = C(hex), cols = L.ATLAS.cols, rows = L.ATLAS.rows;
        // the edge's softness: about a pixel on screen, in the atlas's distance units
        const edge = 0.7 / (2 * L.SDF_SPREAD * (h / L.ATLAS.cellH)), cut = o.weight || 0.5;
        const g = M.empty(), n = [edge, cut, 0];
        codes.forEach((c, i) => {
            const w = widths[i];
            if (c > 0) {
                const a = this.adv(c), u0 = (c % cols + 0.5 - a / 2) / cols, u1 = (c % cols + 0.5 + a / 2) / cols;
                const v0 = Math.floor(c / cols) / rows, v1 = (Math.floor(c / cols) + 1) / rows, s = slant * h / 2;
                const tl = M.vertex(g, [pen + s, y + h / 2, z], n, [u0, v0], col), tr = M.vertex(g, [pen + w + s, y + h / 2, z], n, [u1, v0], col);
                const br = M.vertex(g, [pen + w - s, y - h / 2, z], n, [u1, v1], col), bl = M.vertex(g, [pen - s, y - h / 2, z], n, [u0, v1], col);
                g.indices.push(tl, tr, br, tl, br, bl);
            }
            pen += w;
        });
        if (o.group) {       // a baked turn leaves the normals' slot alone: it carries the edge, not a normal
            const keep = g.normals.slice();
            M.bake(g, o.group);
            g.normals = keep;
        }
        M.merge(this.labels, g);
    }

    icon(name, px, py, size, hex, o) { this.label(L.ICONS[name], px, py, size * L.ATLAS.cellH / 60, hex, o); }

    /** a changing readout: one quad, laid out by the shader (2D designs' text), what it shows in role */
    readout(name, role, px, py, h, cells, hex, o) {
        o = o || {};
        const slant = o.slant || 0, inner = cells * 0.75 * h * ASPECT, pad = slant ? Math.ceil(Math.abs(slant) * h * 0.5) + 2 : 0, w = inner + 2 * pad;
        const geometry = M.quad(X(px), Y(py), w, h, o.z || 0, [1, 1, 1, 1]);
        const r = Object.assign({ text: role.text, cells, align: o.align || 'center' }, role);
        if (r.percent) r.of = L.fullOf(r.text, 'auto', this.env);
        const p = { name, fs: 'READOUT', geometry: o.group ? M.bake(geometry, o.group) : geometry, sdf: true, clear: true, role: r,
            uniforms: { u_cells: [cells], u_crop: [0.75], u_color: C(hex), u_atlas: [L.ATLAS.cols, L.ATLAS.rows, ASPECT],
                u_style: [1, { left: 0, center: 0.5, right: 1 }[r.align], slant, pad / w], u_text: L.codes('', cells, r.align),
                u_sdf: [0.7 / (2 * L.SDF_SPREAD * (h / L.ATLAS.cellH)), o.weight || 0.5] } };
        this.clear.push(p);
        return p;
    }

    parts() {
        const labels = { name: 'labels', fs: 'LABEL', geometry: this.labels, sdf: true, clear: true, uniforms: {} };
        // the solid parts, then what is see-through, back to front: glows and text, the needle last (over all)
        const clear = this.clear.filter((p) => p.name !== 'needle'), needle = this.clear.filter((p) => p.name === 'needle');
        return this.solid.concat(clear.filter((p) => p.fs === 'EMIT'), [labels], clear.filter((p) => p.fs !== 'EMIT'), needle);
    }
}

/* ---------- Sport 3D ---------- */
function sport3d(env, adv) {
    const b = new Builder(env, adv);
    const max = env.tachMax || 8000, red = env.redline || null;
    const START = -113, SWEEP = 229, R = 330, cx = 0, cy = Y(372);
    const ang = (v) => START + SWEEP * v / max;
    const LEFT = Builder.turn(305, 7), RIGHT = Builder.turn(1612, -7);
    const WHITE = '#ffffff', SOFT = '#e4e7ec', GREY = '#8e95a1', GREEN = '#46e04f', RED = '#e5241b';
    const CHROME = [0.95, 90, 0.7, 0], DARK = [0.18, 60, 0.14, 0], GLOW = [0.1, 40, 0.25, 0.8];

    // the strip along the bottom, and the panel on the left (turned towards the driver)
    // (the strip a ledge in front of the rev counter's foot, as the photo's lower edge)
    b.lit('strip', M.slab(0, Y(664), 1960, 112, 0, 18, 3, 0, C('#0d0e11'), C('#050608'), C('#050608')), null, [0.2, 50, 0.1, 0]);
    b.lit('panel', M.slab(X(357), Y(332), 505, 424, 22, 10, 5, 0, C('#1c1f26'), C('#0b0c10'), C('#08090b')), LEFT, DARK);

    // the rev counter: a dished face, a polished bezel, ticks (red in the red), the red zone, numbers from 1
    const face = [];
    for (let k = 0; k <= 8; k++) face.push([318 * k / 8, 1 - k / 8]);
    b.lit('face', M.lathe(cx, cy, face, 0, 360, 128, (v) => M.mix(C('#15171c'), C('#07080a'), v)), null, [0.08, 30, 0.05, 0]);
    b.lit('bezel', M.lathe(cx, cy, [[318, 0], [322, 7], [327, 12], [333, 12.5], [338, 8], [341, 1]], 0, 360, 160, () => C('#9aa0aa')), null, CHROME);
    const ticks = M.empty();
    for (let v = 0; v <= max + 1e-6; v += 250) {
        const major = Math.round(v) % 1000 === 0, len = major ? 28 : 15, w = major ? 5 : 2.5, a = ang(v), rc = 0.975 * R - len / 2;
        const col = red && v >= red - 1e-6 ? C('#ff2a1e') : C(major ? '#ffffff' : '#c3c7cf');
        M.merge(ticks, M.box(cx + rc * Math.sin(a * M.RAD), cy + rc * Math.cos(a * M.RAD), 2, w, len, 2, col, -a));
    }
    b.lit('ticks', ticks, null, GLOW);
    if (red && red < max) b.emit('red zone', M.sector(cx, cy, 0.565 * R, 0.885 * R, ang(red), ang(max), 1.6, 48, (v) => M.mix(C('#a1100b', 0.95), C('#d4180f', 0.95), v)));
    for (let v = 1000; v <= max + 1e-6; v += 1000) {
        const a = ang(v) * M.RAD, r = 0.775 * R;
        b.label(String(v / 1000), 960 + r * Math.sin(a), 372 - r * Math.cos(a), 0.22 * R, WHITE, { slant: 0.2, z: 2.5, weight: 0.47 });
    }
    b.label('1/min x 1000', 960, 170, 19, GREY, { z: 2, weight: 0.53 });

    // the disc in the middle: a low dome, a polished rim; the speed, its unit and the gear on it
    b.lit('disc', M.lathe(cx, cy, [[0, 15], [60, 14.6], [110, 13.5], [150, 11], [168, 8], [172, 6]], 0, 360, 96, (v) => M.mix(C('#272b33'), C('#0f1014'), v)), null, [0.25, 50, 0.15, 0]);
    b.lit('rim', M.lathe(cx, cy, [[166, 6], [170, 11], [175, 14], [181, 12], [185, 6], [186, 1]], 0, 360, 128, () => C('#c5cad3')), null, CHROME);
    b.label(env.unit === 'mph' ? 'MPH' : 'KM/H', 960, 316, 28, SOFT, { z: 15.5, weight: 0.5 });
    b.readout('speed', { text: 'speed' }, 960, 384, 104, 3, WHITE, { z: 16.5, weight: 0.47 });
    b.readout('gear', { text: 'gear' }, 960, 460, 48, 3, WHITE, { z: 14.5 });

    // the needle, from beyond the rim to the ticks: the one part the renderer turns
    const needle = b.emit('needle', M.needle(190, 318, 8, 5, 6, 11, C('#ff6a58'), C('#b5130b'), C('#ff2a14', 0.38)));
    needle.transform = { tx: cx, ty: cy, tz: 3, rz: -START };
    needle.role = { needle: 'rpm', min: 0, max, start: START, sweep: SWEEP };

    // engine data: power and torque, each a dished gauge with a polished rim and a ring that fills
    b.label('Engine data', 314, 186, 36, WHITE, { z: 10.6, group: LEFT });
    b.emit('underline left', b.line(101, 545, 220, 2, '#5b616c', 90, 10.6), LEFT);
    const bases = M.empty(), rims = M.empty(), marks = M.empty();
    [['Power', 'power', 219], ['Torque', 'torque', 437]].forEach(([name, value, px]) => {
        b.label(name, px, 257, 28, SOFT, { z: 10.6, group: LEFT });
        M.merge(bases, M.lathe(X(px), Y(392), [[0, 13], [60, 12.6], [80, 11.5], [86, 10.5]], 0, 360, 64, (v) => M.mix(C('#1e2128'), C('#0a0b0d'), v)));
        M.merge(rims, M.lathe(X(px), Y(392), [[84, 10.5], [87, 14], [91, 16], [95, 14.5], [97, 10.5]], 0, 360, 72, () => C('#8a909a')));
        M.merge(marks, M.box(X(px), Y(392 + 66), 13.6, 3, 10, 1.5, C('#e5241b'), 0));
        b.lit(value + ' ring', M.sector(X(px), Y(392), 72, 77, -150, 150, 13.4, 64, () => C('#e8eaee')), LEFT, GLOW, { value, off: '#2b2f37' });
        b.label('%', px, 356, 24, GREY, { z: 13.5, group: LEFT });
        b.readout(value + ' %', { text: value, percent: true }, px, 400, 40, 3, WHITE, { z: 13.8, group: LEFT });
    });
    b.lit('gauge bases', bases, LEFT, [0.2, 50, 0.12, 0]);
    b.lit('gauge rims', rims, LEFT, CHROME);
    b.lit('marks', marks, LEFT, GLOW);

    // the edges: segmented coolant and fuel gauges, bowed, with their scales
    const segments = (px, bend, value, group) => {
        const g = M.empty(), n = 14;
        for (let i = 0; i < n; i++) {
            const t = (i + 0.5) / n, x = px + bend * 4 * t * (1 - t), y = 512 - t * 300;
            M.merge(g, M.box(X(x), Y(y), 1.5, 8, 300 / n - 6, 3, C('#f4f5f7'), 0, [t, 0]));
        }
        b.lit(value + ' gauge', g, group, GLOW, { value, off: '#2a2e36' });
    };
    // (in from the edges: the panels' turn brings them out towards the driver and the sides)
    segments(84, 8, 'coolant', LEFT);
    [['130', 214, RED], ['90', 362, SOFT], ['50', 508, SOFT]].forEach(([t, py, c]) => b.label(t, 50, py, 22, c, { z: 1, group: LEFT }));
    b.icon('coolant', 50, 440, 30, SOFT, { z: 1, group: LEFT });
    segments(1836, -8, 'fuel', RIGHT);
    [['1/1', 214, SOFT], ['1/2', 362, SOFT], ['R', 508, RED]].forEach(([t, py, c]) => b.label(t, 1872, py, 22, c, { z: 1, group: RIGHT }));
    b.icon('fuel', 1872, 440, 28, SOFT, { z: 1, group: RIGHT });

    // vehicle data: four readings around a car (the app's own plain model), arrows pointing out to them
    b.label('Vehicle data', 1622, 210, 36, WHITE, { z: 1, group: RIGHT });
    b.emit('underline right', b.line(1394, 1850, 242, 2, '#5b616c', 90, 1), RIGHT);
    const car = M.bake(M.car(232, 112, C('#c4c9d1'), C('#0b0d11'), C('#101113')), [M.translate(X(1612), Y(392), 10), M.rotX(-14)].reduce(M.mul));
    b.lit('car', car, RIGHT, [0.4, 80, 0.6, 0]);
    [['oil', 'Oil', 1430, 307, 'left', 1515, 4], ['coolant', 'Water', 1776, 313, 'right', 1709, 4],
        ['fuelL', 'Fuel', 1425, 447, 'left', 1511, 4], ['range', 'Range', 1768, 453, 'right', 1705, 6]].forEach(([value, name, px, py, arrow, ax, cells]) => {
        b.readout(value, { text: value }, px, py, 32, cells, GREEN, { z: 1.2, group: RIGHT });
        b.label(name, px, py + 34, 26, SOFT, { z: 1, group: RIGHT });
        b.icon(arrow, ax, py + 12, 18, GREEN, { z: 1, group: RIGHT });
    });

    // along the top and the bottom
    b.readout('odometer', { text: 'odometer' }, 450, 43, 30, 9, SOFT, { z: 1, group: LEFT });
    b.icon('fuel', 1400, 58, 26, SOFT, { z: 1, group: RIGHT });
    b.readout('range top', { text: 'range' }, 1478, 58, 30, 7, SOFT, { z: 1, group: RIGHT });
    b.emit('strip line', b.line(395, 1535, 612, 2, '#4a505b', 60, 18.4));
    [['oil', 227], ['coolant', 1706]].forEach(([value, px]) => b.lit(value + ' bar', M.quad(X(px), Y(612), 316, 4, 18.6, [1, 1, 1, 1]), null, GLOW, { value, off: '#343842' }));
    b.readout('oil bottom', { text: 'oil' }, 215, 650, 34, 4, WHITE, { z: 18.4 });
    b.icon('oil', 318, 656, 40, SOFT, { z: 18.4 });
    b.readout('clock', { text: 'clock' }, 800, 654, 38, 5, WHITE, { z: 18.4 });
    b.readout('outside', { text: 'outside' }, 1128, 656, 36, 5, WHITE, { z: 18.4 });
    b.icon('coolant', 1604, 656, 40, SOFT, { z: 18.4 });
    b.readout('coolant bottom', { text: 'coolant' }, 1702, 652, 34, 4, WHITE, { z: 18.4 });

    return { camera: CAMERA, background: { top: '#121419', bottom: '#07080a', glow: '#262a3366' }, parts: b.parts() };
}

function describe(id, env, adv) {
    if (id === 'sport3d') return sport3d(env || {}, adv);
    throw new Error('no 3D scene "' + id + '"');
}

/* ---------- on the cluster ---------- */
class Scene3D {
    constructor(cr, opts) {
        this.cr = cr;
        this.dir = (opts && opts.dir) || __dirname;
        this.log = opts && opts.log;
        this.built = null;
        this.refs = [];
        this.needles = [];
        this.texts = [];
        this.bars = [];
        this.atlas = null;
        this.map = null;
        this.mapLive = false;
    }

    build(theme, env, drive) {
        if (this.built) this.drop();
        if (!this.atlas) this.atlas = art.load(path.join(this.dir, 'glyphs-sdf.wad'));
        const scene = describe(theme.scene, env, advancesOf(this.atlas));
        const cr = this.cr, target = 'panel', bg = scene.background;
        const sdf = cr.asset({ target, format: 'r8', w: this.atlas.w, h: this.atlas.h, sampling: 'bilinear' });
        cr.pixels(sdf, null, this.atlas.px);
        const back = cr.effect({ target, klass: 'ambient', z: 0, x: 0, y: 0, w: 1920, h: 720, fs: S.BACKGROUND, blend: 'premultiplied' });
        [['u_top', T.color(bg.top)], ['u_bottom', T.color(bg.bottom)], ['u_glow', T.color(bg.glow)], ['u_size', [1920, 720]],
            ['u_hole', [0, 0, 0, 0]], ['u_holer', [0, 0, 0]]].forEach(([k, v]) => cr.uniform(back, k, v));
        const mesh = cr.mesh(Object.assign({ target, klass: 'content', z: 10, x: 0, y: 0, w: 1920, h: 720 }, scene.camera));
        scene.parts.forEach((p, i) => {
            const n = i + 1, o = { vs: p.fs === 'LABEL' ? S3.LABEL_VS : S3.VS, fs: S3[p.fs], cull: 'none' };
            if (p.clear && cr.renderState) o.depth_write = 0;
            cr.part(mesh, n, o);
            Object.keys(p.uniforms).forEach((k) => {
                const v = p.uniforms[k];
                cr.uniform(mesh, k, v, v.length > 4 ? { type: 'vec4', part: n } : { part: n });
            });
            if (p.sdf) cr.bind(mesh, 'u_glyphs', sdf, n);
            if (p.transform) cr.transform(mesh, n, p.transform);
            cr.geometry(mesh, n, p.geometry);
            const r = p.role;
            if (r && r.needle) {
                this.needles.push({ value: r.needle, needle: new Needle(cr, mesh, { min: r.min, max: r.max, from: r.start, to: r.start + r.sweep, drive, part: n }) });
            } else if (r && r.text) this.texts.push({ part: n, role: r, last: null });
            else if (r && r.bar) this.bars.push({ part: n, role: r, last: null });
        });
        this.mesh = mesh;
        this.refs = [sdf, back, mesh];
        // no map window: the phone's map is hosted hidden, so its producer draws nothing nobody sees
        this.mapLive = false;
        if (cr.hostHide) {
            cr.host(target, { target: 'map', x: 0, y: 0, w: L.MAP_SIZE[0], h: L.MAP_SIZE[1], shown: false, hide: true });
            this.map = 'hidden';
        } else this.map = null;
        this.built = { theme, env, target, scene: theme.scene };
        if (this.log) this.log.info('cluster: built 3D "' + theme.name + '" (' + scene.parts.length + ' parts)');
    }

    setMapLive() { return false; }

    update(values) {
        if (!this.built) return false;
        let sent = false;
        this.texts.forEach((t) => {
            const c = L.textCodes(t.role, values, this.built.env), key = c.join(',');
            if (key === t.last) return;
            t.last = key;
            this.cr.uniform(this.mesh, 'u_text', c, { type: 'vec4', part: t.part });
            sent = true;
        });
        this.bars.forEach((b) => {
            const st = L.barState(b.role, values);
            if (!st || st.level === b.last) return;
            b.last = st.level;
            this.cr.uniform(this.mesh, 'u_level', [st.level, 1, 0, 0], { part: b.part });
            sent = true;
        });
        return sent;
    }

    drop() {
        if (this.map) this.cr.unhost('map');
        for (let i = this.refs.length - 1; i >= 0; i--) this.cr.drop(this.refs[i]);
        this.refs = []; this.needles = []; this.texts = []; this.bars = [];
        this.map = null; this.mapLive = false; this.mesh = null;
        if (this.built && this.log) this.log.info('cluster: dropped (the factory gauges come back)');
        this.built = null;
    }
}

module.exports = { describe, advancesOf, Scene3D, SCENES, CAMERA };
