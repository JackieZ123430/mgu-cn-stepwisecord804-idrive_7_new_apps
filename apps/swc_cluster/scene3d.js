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

    /** fixed text: glyph quads into the one label part. o: align, slant, weight (the edge's cut: < 0.5 bolder, > 0.5
     * lighter), narrow (letters this much of their width: a condensed look), z, group */
    label(text, px, py, h, hex, o) {
        o = o || {};
        const k = o.narrow || 1, codes = Array.from(String(text)).map(L.codeOf), widths = codes.map((c) => this.adv(c) * h * ASPECT * k);
        const total = widths.reduce((a, b) => a + b, 0), slant = o.slant || 0, z = o.z || 0;
        let pen = X(px) - total * ({ left: 0, center: 0.5, right: 1 }[o.align || 'center']);
        const y = Y(py), col = C(hex), cols = L.ATLAS.cols, rows = L.ATLAS.rows;
        // the edge's softness: about a pixel on screen, in the atlas's distance units
        const edge = 0.7 / (2 * L.SDF_SPREAD * (h / L.ATLAS.cellH)), cut = o.weight || 0.5;
        const g = M.empty(), n = [edge, cut, 0];
        codes.forEach((c, i) => {
            const w = widths[i];
            if (c > 0) {
                const a = this.adv(c), u0 = (c % cols + 0.5 - a / 2) / cols, u1 = (c % cols + 0.5 + a / 2) / cols;   // (the advance's box, squeezed by k)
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
        // narrow: the quad narrower for the same cells, so the shader squeezes each glyph into it
        const slant = o.slant || 0, inner = cells * 0.75 * h * ASPECT * (o.narrow || 1), pad = slant ? Math.ceil(Math.abs(slant) * h * 0.5) + 2 : 0, w = inner + 2 * pad;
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
/* Places and sizes measured off the reference photo (the screen's 990 x 345 px there to the cluster's 1920 x 720) */
function sport3d(env, adv) {
    const b = new Builder(env, adv);
    const max = env.tachMax || 8000, red = env.redline || null;
    const START = -113, SWEEP = 229, R = 330, cx = 0, cy = Y(372);
    const ang = (v) => START + SWEEP * v / max;
    const LEFT = Builder.turn(305, 6), RIGHT = Builder.turn(1612, -6);
    const WHITE = '#ffffff', SOFT = '#e6e8ec', GREY = '#8e95a1', GREEN = '#3fdc49', RED = '#e5241b';
    const CHROME = [0.95, 90, 0.7, 0], SATIN = [0.45, 40, 0.25, 0], GLOW = [0.1, 40, 0.25, 0.8];
    const TEXT = { weight: 0.56, narrow: 0.9 };                       // the photo's lettering: lighter, narrower
    const t = (o) => Object.assign({}, TEXT, o);

    // the strip along the bottom: a ledge the rev counter's foot goes behind
    b.lit('strip', M.slab(0, Y(664), 1960, 112, 0, 18, 3, 0, C('#0d0e11'), C('#050608'), C('#050608')), null, [0.2, 50, 0.1, 0]);
    // engine data's panel: flat, a soft grey shading down to black, turned a little towards the driver
    b.lit('panel', M.slab(X(352), Y(340), 500, 400, 16, 1, 0.5, 0, C('#1d1f24'), C('#0c0d10'), C('#0c0d10')), LEFT, [0.05, 20, 0.04, 0]);

    // the rev counter: a dished face (a lighter band where the ticks are), a polished bezel, fine ticks every 200
    // (red in the red), the red zone behind the last numbers, slanted numbers from 1
    const face = [[0, 1], [160, 0.9], [240, 0.6], [272, 0.4], [288, 0.3], [318, 0]];
    const faceCol = [C('#121418'), C('#0b0c0f'), C('#08090b'), C('#0d0e11'), C('#17191d'), C('#1b1d21')];
    b.lit('face', M.lathe(cx, cy, face, 0, 360, 128, (v) => {
        const f = v * (faceCol.length - 1), i = Math.min(faceCol.length - 2, Math.floor(f));
        return M.mix(faceCol[i], faceCol[i + 1], f - i);
    }), null, [0.08, 30, 0.05, 0]);
    b.lit('bezel', M.lathe(cx, cy, [[318, 0], [321, 5], [325, 9], [330, 10], [335, 7], [338, 1]], 0, 360, 160, () => C('#a4aab4')), null, CHROME);
    const ticks = M.empty();
    for (let v = 0; v <= max + 1e-6; v += 200) {
        const major = Math.round(v) % 1000 === 0, len = major ? 26 : 13, w = major ? 4.5 : 2.2, a = ang(v), rc = 0.975 * R - len / 2;
        const col = red && v >= red - 1e-6 ? C('#ff2a1e') : C(major ? '#ffffff' : '#d0d3d9');
        M.merge(ticks, M.box(cx + rc * Math.sin(a * M.RAD), cy + rc * Math.cos(a * M.RAD), 2, w, len, 2, col, -a));
    }
    b.lit('ticks', ticks, null, GLOW);
    if (red && red < max) {
        b.emit('red zone', M.merge(M.sector(cx, cy, 0.555 * R, 0.86 * R, ang(red), ang(max), 1.6, 48, (v) => M.mix(C('#9a0f0a', 0.95), C('#d0170f', 0.95), v)),
            M.sector(cx, cy, 0.955 * R, 0.985 * R, ang(red), ang(max), 2.2, 48, () => C('#ff2a1e'))));
    }
    for (let v = 1000; v <= max + 1e-6; v += 1000) {
        const a = ang(v) * M.RAD, r = 0.765 * R;
        b.label(String(v / 1000), 960 + r * Math.sin(a), 372 - r * Math.cos(a), 0.19 * R, WHITE, { slant: 0.22, z: 2.5, weight: 0.45 });
    }
    b.label('1/min x 1000', 960, 172, 18, GREY, t({ z: 2 }));
    b.readout('ready', { text: 'ready' }, 734, 497, 22, 7, SOFT, t({ z: 2 }));

    // the disc in the middle: a low dome with a polished rim; the unit, the speed and the gear on it
    b.lit('disc', M.lathe(cx, cy, [[0, 15], [60, 14.6], [110, 13.5], [150, 11], [168, 8], [172, 6]], 0, 360, 96, (v) => M.mix(C('#2a2e35'), C('#0f1014'), v)), null, [0.25, 50, 0.15, 0]);
    b.lit('rim', M.lathe(cx, cy, [[166, 6], [170, 11], [175, 14], [181, 12], [185, 6], [186, 1]], 0, 360, 128, () => C('#c9ced6')), null, CHROME);
    b.label(env.unit === 'mph' ? 'MPH' : 'KM/H', 960, 313, 24, SOFT, t({ z: 15.5 }));
    b.readout('speed', { text: 'speed' }, 960, 380, 88, 3, WHITE, { z: 16.5, weight: 0.46 });
    b.readout('gear', { text: 'gear' }, 960, 459, 44, 3, WHITE, { z: 14.5, weight: 0.47 });

    // the needle, from the disc's edge to the rim: the one part the renderer turns
    const needle = b.emit('needle', M.needle(184, 326, 7, 4.5, 6, 10, C('#ff6a58'), C('#b5130b'), C('#ff2a14', 0.36)));
    needle.transform = { tx: cx, ty: cy, tz: 3, rz: -START };
    needle.role = { needle: 'rpm', min: 0, max, start: START, sweep: SWEEP };

    // engine data: power and torque, each a dark recessed gauge with a thin rim, a ring that fills, a red mark
    b.label('Engine data', 314, 186, 36, WHITE, t({ z: 1.6, group: LEFT }));
    b.emit('underline left', b.line(101, 545, 218, 2, '#5f6570', 120, 1.6), LEFT);
    // the panel's right edge: a faint line and a brighter bar on it (as the photo's)
    b.emit('divider', M.merge(M.quad(X(597), Y(340), 2, 350, 1.6, C('#2c3037')), M.quad(X(597), Y(424), 4, 182, 1.8, C('#9aa0aa'))), LEFT);
    const bases = M.empty(), rims = M.empty(), marks = M.empty();
    [['Power', 'power', 219], ['Torque', 'torque', 437]].forEach(([name, value, px]) => {
        b.label(name, px, 255, 30, SOFT, t({ z: 1.6, group: LEFT }));
        M.merge(bases, M.lathe(X(px), Y(394), [[0, 0.5], [60, 0.8], [84, 1.6], [90, 2]], 0, 360, 64, (v) => M.mix(C('#050607'), C('#16181c'), v)));
        M.merge(rims, M.lathe(X(px), Y(394), [[89, 2], [91, 4.5], [94, 5], [96, 3.5], [97, 1]], 0, 360, 72, () => C('#5d636d')));
        M.merge(marks, M.box(X(px), Y(394 + 70), 2.2, 3, 9, 1.4, C('#e5241b'), 0));
        b.lit(value + ' ring', M.sector(X(px), Y(394), 82, 86, -150, 150, 2.4, 64, () => C('#e8eaee')), LEFT, GLOW, { value, off: '#1c1f25' });
        b.label('%', px, 356, 24, GREY, t({ z: 2.4, group: LEFT }));
        b.readout(value + ' %', { text: value, percent: true }, px, 396, 34, 3, WHITE, t({ z: 2.6, group: LEFT, weight: 0.5 }));
    });
    b.lit('gauge bases', bases, LEFT, [0.15, 40, 0.08, 0]);
    b.lit('gauge rims', rims, LEFT, SATIN);
    b.lit('marks', marks, LEFT, GLOW);

    // the edges: segmented coolant and fuel gauges, bowed, with their scales
    const segments = (px, bend, value, group) => {
        const g = M.empty(), n = 14;
        for (let i = 0; i < n; i++) {
            const f = (i + 0.5) / n, x = px + bend * 4 * f * (1 - f), y = 512 - f * 300;
            M.merge(g, M.box(X(x), Y(y), 1.5, 7, 300 / n - 7, 3, C('#f4f5f7'), 0, [f, 0]));
        }
        b.lit(value + ' gauge', g, group, GLOW, { value, off: '#2a2e36' });
    };
    segments(84, 8, 'coolant', LEFT);
    [['130', 214, RED], ['°C', 262, GREY], ['90', 362, SOFT], ['50', 508, SOFT]].forEach(([s1, py, c]) => b.label(s1, 50, py, 22, c, t({ z: 1, group: LEFT })));
    b.icon('coolant', 50, 440, 30, SOFT, { z: 1, group: LEFT });
    segments(1836, -8, 'fuel', RIGHT);
    [['1/1', 214, SOFT], ['1/2', 362, SOFT], ['R', 508, RED]].forEach(([s1, py, c]) => b.label(s1, 1872, py, 22, c, t({ z: 1, group: RIGHT })));
    b.icon('fuel', 1872, 440, 28, SOFT, { z: 1, group: RIGHT });

    // vehicle data: four readings around a car (the app's own plain model), small arrows pointing out to them
    b.label('Vehicle data', 1628, 211, 36, WHITE, t({ z: 1, group: RIGHT }));
    b.emit('underline right', b.line(1394, 1859, 241, 2, '#5f6570', 120, 1), RIGHT);
    const car = M.bake(M.car(222, 122, C('#c8cdd5'), C('#0b0d11'), C('#101113')), [M.translate(X(1617), Y(392), 8), M.rotX(-12)].reduce(M.mul));
    b.lit('car', car, RIGHT, [0.4, 80, 0.6, 0]);
    [['oil', 'Oil', 1440, 305, 'left', 1515, 4], ['coolant', 'Water', 1794, 311, 'right', 1709, 4],
        ['fuelL', 'Fuel', 1438, 441, 'left', 1511, 4], ['range', 'Range', 1786, 447, 'right', 1705, 6]].forEach(([value, name, px, py, arrow, ax, cells]) => {
        b.readout(value, { text: value }, px, py, 28, cells, GREEN, t({ z: 1.2, group: RIGHT, weight: 0.52 }));
        b.label(name, px - 8, py + 32, 26, SOFT, t({ z: 1, group: RIGHT }));
        b.icon(arrow, ax, py + 14, 14, GREEN, { z: 1, group: RIGHT });
    });

    // along the top: the odometer and the range, under faint lines
    b.readout('odometer', { text: 'odometer' }, 451, 43, 30, 9, SOFT, t({ z: 1, group: LEFT }));
    b.emit('top line left', b.line(202, 626, 76, 2, '#30343c', 90, 0.8), LEFT);
    b.icon('fuel', 1400, 59, 26, SOFT, { z: 1, group: RIGHT });
    b.readout('range top', { text: 'range' }, 1478, 59, 30, 7, SOFT, t({ z: 1, group: RIGHT }));
    b.emit('top line right', b.line(1273, 1720, 80, 2, '#30343c', 90, 0.8), RIGHT);

    // along the bottom, on the ledge
    b.emit('strip line', b.line(395, 1535, 612, 2, '#4a505b', 60, 18.4));
    [['oil', 227], ['coolant', 1706]].forEach(([value, px]) => b.lit(value + ' bar', M.quad(X(px), Y(612), 316, 4, 18.6, [1, 1, 1, 1]), null, GLOW, { value, off: '#343842' }));
    b.readout('oil bottom', { text: 'oil' }, 241, 646, 30, 4, WHITE, t({ z: 18.4, weight: 0.5 }));
    b.icon('oil', 342, 656, 36, SOFT, { z: 18.4 });
    b.readout('clock', { text: 'clock' }, 800, 648, 32, 5, WHITE, t({ z: 18.4, weight: 0.5 }));
    b.readout('outside', { text: 'outside' }, 1128, 652, 30, 5, WHITE, t({ z: 18.4, weight: 0.5 }));
    b.icon('coolant', 1590, 660, 36, SOFT, { z: 18.4 });
    b.readout('coolant bottom', { text: 'coolant' }, 1703, 656, 30, 4, WHITE, t({ z: 18.4, weight: 0.5 }));

    return { camera: CAMERA, background: { top: '#16181d', bottom: '#07080a', glow: '#2a2e3766' }, parts: b.parts() };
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
