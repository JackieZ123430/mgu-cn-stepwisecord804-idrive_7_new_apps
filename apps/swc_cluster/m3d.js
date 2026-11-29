// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * m3d.js - the small amount of 3D maths and the shapes Cluster's 3D designs are built of (scene3d.js). Also loaded
 * by tools/cluster_preview.js, whose stand-in draws them as cluster-render would.
 *
 * Matrices: 4 x 4, column-major Float64Arrays (as GLSL takes them). A part's pose is T * R * S (cluster-render's
 * transform: tx..tz, rx..rz degrees right-handed, sx..sz); the scene's parts turn about one axis each, so the order of
 * the turns never matters (scene3d.js keeps to that).
 *
 * Geometry: { positions: [x, y, z ...], normals, texcoords: [u, v ...], colors: [r, g, b, a ...], indices } as
 * cluster-render's mesh message takes it. Every builder gives all four arrays (the shaders read all four).
 * Units: the cluster's pixels at z = 0, x to the right of the middle, y up, z towards the driver.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SwcM3d = factory();
}(this, function () {
    'use strict';
    const RAD = Math.PI / 180;

    /* ---------- matrices ---------- */
    function ident() { const m = new Float64Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
    function mul(a, b) {
        const o = new Float64Array(16);
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
            let s = 0;
            for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
            o[c * 4 + r] = s;
        }
        return o;
    }
    function translate(x, y, z) { const m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; }
    function scale(x, y, z) { const m = ident(); m[0] = x; m[5] = y; m[10] = z; return m; }
    function rotX(d) { const m = ident(), c = Math.cos(d * RAD), s = Math.sin(d * RAD); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; }
    function rotY(d) { const m = ident(), c = Math.cos(d * RAD), s = Math.sin(d * RAD); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; }
    function rotZ(d) { const m = ident(), c = Math.cos(d * RAD), s = Math.sin(d * RAD); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; }
    /** A part's pose: T * Rz * Ry * Rx * S (one of the turns at most is used, so the order doesn't matter). */
    function pose(t) {
        t = t || {};
        const n = (k, d) => (typeof t[k] === 'number' ? t[k] : d);
        return [translate(n('tx', 0), n('ty', 0), n('tz', 0)), rotZ(n('rz', 0)), rotY(n('ry', 0)), rotX(n('rx', 0)),
            scale(n('sx', 1), n('sy', 1), n('sz', 1))].reduce(mul);
    }
    function perspective(fovDeg, aspect, near, far) {
        const f = 1 / Math.tan(fovDeg * RAD / 2), m = new Float64Array(16);
        m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far);
        return m;
    }
    function invert(m) {
        const inv = new Float64Array(16);
        inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
        inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
        inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
        inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
        inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
        inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
        inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
        inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
        inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
        inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
        inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
        inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
        inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
        inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
        inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
        inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
        let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
        det = det ? 1 / det : 0;
        for (let i = 0; i < 16; i++) inv[i] *= det;
        return inv;
    }
    function transpose(m) { const o = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = m[r * 4 + c]; return o; }
    function apply(m, x, y, z, w) {
        return [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w];
    }

    /* ---------- colours ---------- */
    const HEX = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/;
    function rgba(hex, alpha) {
        const m = HEX.exec(hex);
        if (!m) return [1, 0, 1, 1];
        const n = parseInt(m[1], 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha !== undefined ? alpha : m[2] ? parseInt(m[2], 16) / 255 : 1];
    }
    const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

    /* ---------- geometry ---------- */
    function empty() { return { positions: [], normals: [], texcoords: [], colors: [], indices: [] }; }
    function vertex(g, p, n, uv, c) {
        g.positions.push(p[0], p[1], p[2]); g.normals.push(n[0], n[1], n[2]); g.texcoords.push(uv[0], uv[1]); g.colors.push(c[0], c[1], c[2], c[3]);
        return g.positions.length / 3 - 1;
    }
    function count(g) { return g.positions.length / 3; }
    /** b appended to a (a returned). */
    function merge(a, b) {
        const off = count(a);
        ['positions', 'normals', 'texcoords', 'colors'].forEach((k) => { for (let i = 0; i < b[k].length; i++) a[k].push(b[k][i]); });
        for (let i = 0; i < b.indices.length; i++) a.indices.push(b.indices[i] + off);
        return a;
    }
    /** g with every position and normal moved by the matrix m (baked in: a part that never moves). */
    function bake(g, m) {
        const nm = transpose(invert(m));
        for (let i = 0; i < g.positions.length; i += 3) {
            const p = apply(m, g.positions[i], g.positions[i + 1], g.positions[i + 2], 1);
            const n = apply(nm, g.normals[i], g.normals[i + 1], g.normals[i + 2], 0), l = Math.hypot(n[0], n[1], n[2]) || 1;
            g.positions[i] = p[0]; g.positions[i + 1] = p[1]; g.positions[i + 2] = p[2];
            g.normals[i] = n[0] / l; g.normals[i + 1] = n[1] / l; g.normals[i + 2] = n[2] / l;
        }
        return g;
    }

    /**
     * A surface through rows of points (each row the same length): triangles between neighbouring rows, smooth normals
     * from the faces around each point (turned towards +z where they could go either way: faces the driver).
     * color(i, j) and uv(i, j) per point; closed: each row's last point joins its first.
     */
    function surface(rows, color, uv, closed) {
        const g = empty(), R = rows.length, C = rows[0].length;
        const acc = rows.map((r) => r.map(() => [0, 0, 0]));
        const cols = closed ? C : C - 1;
        const face = (a, b, c) => {
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        };
        for (let i = 0; i < R - 1; i++) for (let j = 0; j < cols; j++) {
            const j1 = (j + 1) % C, a = rows[i][j], b = rows[i][j1], c = rows[i + 1][j1], d = rows[i + 1][j];
            const n = face(a, b, c), n2 = face(a, c, d);
            [[i, j], [i, j1], [i + 1, j1]].forEach(([y, x]) => { acc[y][x][0] += n[0]; acc[y][x][1] += n[1]; acc[y][x][2] += n[2]; });
            [[i, j], [i + 1, j1], [i + 1, j]].forEach(([y, x]) => { acc[y][x][0] += n2[0]; acc[y][x][1] += n2[1]; acc[y][x][2] += n2[2]; });
        }
        const idx = rows.map((r, i) => r.map((p, j) => {
            let n = acc[i][j];
            const l = Math.hypot(n[0], n[1], n[2]) || 1;
            n = [n[0] / l, n[1] / l, n[2] / l];
            return vertex(g, p, n, uv(i, j), color(i, j));
        }));
        for (let i = 0; i < R - 1; i++) for (let j = 0; j < cols; j++) {
            const j1 = (j + 1) % C;
            g.indices.push(idx[i][j], idx[i][j1], idx[i + 1][j1], idx[i][j], idx[i + 1][j1], idx[i + 1][j]);
        }
        // the normals face the driver (+z) on the whole: a surface built the other way round is turned
        let z = 0;
        for (let i = 2; i < g.normals.length; i += 3) z += g.normals[i];
        if (z < 0) for (let i = 0; i < g.normals.length; i++) g.normals[i] = -g.normals[i];
        return g;
    }

    /**
     * A ring turned about (cx, cy): profile [[r, z], ...] from the inside out, swept from a0 to a1 (degrees clockwise
     * from 12 o'clock, as the dials count). uv: u along the sweep 0..1, v along the profile 0..1. color(v, u).
     */
    function lathe(cx, cy, profile, a0, a1, seg, color) {
        const rows = [];
        for (let k = 0; k <= seg; k++) {
            const a = (a0 + (a1 - a0) * k / seg) * RAD, s = Math.sin(a), c = Math.cos(a);
            rows.push(profile.map((p) => [cx + p[0] * s, cy + p[0] * c, p[1]]));
        }
        const P = profile.length;
        const g = surface(rows, (i, j) => color(j / Math.max(1, P - 1), i / seg), (i, j) => [i / seg, j / Math.max(1, P - 1)], false);
        if (Math.abs(a1 - a0) >= 360) {
            // all the way round: the first and last rows are one, so are their normals (no seam)
            for (let j = 0; j < P; j++) {
                const a = j * 3, b = (seg * P + j) * 3, n = [0, 1, 2].map((k) => g.normals[a + k] + g.normals[b + k]), l = Math.hypot(n[0], n[1], n[2]) || 1;
                for (let k = 0; k < 3; k++) { g.normals[a + k] = n[k] / l; g.normals[b + k] = n[k] / l; }
            }
        }
        return g;
    }

    /** A flat quad facing the driver: centre (x, y), w x h, at z; uv (0, 0) at its top left; c a colour or [tl, tr, br, bl]. */
    function quad(x, y, w, h, z, c) {
        const g = empty(), n = [0, 0, 1], cs = Array.isArray(c[0]) ? c : [c, c, c, c];
        const a = vertex(g, [x - w / 2, y + h / 2, z], n, [0, 0], cs[0]), b = vertex(g, [x + w / 2, y + h / 2, z], n, [1, 0], cs[1]);
        const d = vertex(g, [x + w / 2, y - h / 2, z], n, [1, 1], cs[2]), e = vertex(g, [x - w / 2, y - h / 2, z], n, [0, 1], cs[3]);
        g.indices.push(a, b, d, a, d, e);
        return g;
    }

    /** A box: centre, size, turned by rz degrees about its centre (counter-clockwise, as z turns); flat-shaded. */
    function box(x, y, z, w, h, d, c, rz, uv) {
        const g = empty(), hw = w / 2, hh = h / 2, hd = d / 2;
        const faces = [
            [[0, 0, 1], [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]]],
            [[0, 0, -1], [[-hw, hh, -hd], [hw, hh, -hd], [hw, -hh, -hd], [-hw, -hh, -hd]]],
            [[1, 0, 0], [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]]],
            [[-1, 0, 0], [[-hw, hh, hd], [-hw, hh, -hd], [-hw, -hh, -hd], [-hw, -hh, hd]]],
            [[0, 1, 0], [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]]],
            [[0, -1, 0], [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]]],
        ];
        faces.forEach(([n, ps]) => {
            const i = ps.map((p) => vertex(g, p, n, uv || [0, 0], c));
            g.indices.push(i[0], i[1], i[2], i[0], i[2], i[3]);
        });
        return bake(g, mul(translate(x, y, z), rotZ(rz || 0)));
    }

    /** The outline of a rounded rect (centre, w x h, corners r), counter-clockwise, seg points a corner. */
    function roundRect(x, y, w, h, r, seg) {
        const out = [], hw = w / 2, hh = h / 2;
        r = Math.min(r, hw, hh);
        [[hw - r, hh - r, 0], [-hw + r, hh - r, 90], [-hw + r, -hh + r, 180], [hw - r, -hh + r, 270]].forEach(([cx, cy, a0]) => {
            for (let k = 0; k <= seg; k++) { const a = (a0 + 90 * k / seg) * RAD; out.push([x + cx + r * Math.cos(a), y + cy + r * Math.sin(a)]); }
        });
        return out;
    }

    /**
     * A slab: a rounded rect raised from z0 to z0 + depth, its top edge rounded over `bevel` px (a lit rim), its top
     * shaded from colour `top` at its top to `bottom` at its foot (straight down the panel), sides `side`.
     */
    function slab(x, y, w, h, r, depth, bevel, z0, top, bottom, side) {
        const seg = 6, steps = 5;
        const ring = (inset) => roundRect(x, y, w - 2 * inset, h - 2 * inset, Math.max(0, r - inset), seg);
        const colAt = (py) => mix(top, bottom, Math.max(0, Math.min(1, (y + h / 2 - py) / h)));
        // the rim: from the side's foot up and over the bevel to the top's edge
        const rows = [ring(0).map((p) => [p[0], p[1], z0])];
        for (let k = 0; k <= steps; k++) {
            const a = k / steps * Math.PI / 2;
            rows.push(ring(bevel * (1 - Math.cos(a))).map((p) => [p[0], p[1], z0 + depth - bevel + bevel * Math.sin(a)]));
        }
        const g = surface(rows, (i, j) => (i === 0 ? side : colAt(rows[i][j][1])), () => [0, 0], true);
        // the top: a fan over the inner ring
        const inner = rows[rows.length - 1], c = vertex(g, [x, y, z0 + depth], [0, 0, 1], [0.5, 0.5], colAt(y));
        const idx = inner.map((p) => vertex(g, p, [0, 0, 1], [0, 0], colAt(p[1])));
        for (let k = 0; k < idx.length; k++) g.indices.push(c, idx[k], idx[(k + 1) % idx.length]);
        return g;
    }

    /** A flat ring sector at z: radii r0..r1, angles a0..a1 (clockwise from 12); uv: u along, v outwards. */
    function sector(cx, cy, r0, r1, a0, a1, z, seg, color) {
        return lathe(cx, cy, [[r0, z], [r1, z]], a0, a1, seg, color);
    }

    /**
     * A needle pointing up from its pivot (0, 0): from r0 to r1, w0 wide at r0 narrowing to w1 at the tip, a ridge
     * along its middle h high (lit from one side, as a real needle's facets), and a soft glow g px each side (alpha
     * fading out). Unlit: colours are its look (scene3d's EMIT shader).
     */
    function needle(r0, r1, w0, w1, h, glow, core, edge, halo) {
        const g = empty(), n = [0, 0, 1];
        const strip = (pts, cs) => {     // a triangle strip of quads between two polylines
            const ids = pts.map((p, k) => vertex(g, p, n, [0, 0], cs[k]));
            for (let k = 0; k + 3 < ids.length; k += 2) g.indices.push(ids[k], ids[k + 1], ids[k + 3], ids[k], ids[k + 3], ids[k + 2]);
        };
        // the glow first (under), then the two facets
        const gl = [], gc = [];
        [[r0, w0], [r1, w1]].forEach(([r, w]) => { gl.push([-w / 2 - glow, r, h * 0.2], [-w / 2, r, h * 0.2]); gc.push(halo.slice(0, 3).concat([0]), halo); });
        strip(gl, gc);
        const gr = [], grc = [];
        [[r0, w0], [r1, w1]].forEach(([r, w]) => { gr.push([w / 2, r, h * 0.2], [w / 2 + glow, r, h * 0.2]); grc.push(halo, halo.slice(0, 3).concat([0])); });
        strip(gr, grc);
        const L = [], Lc = [], Rr = [], Rc = [];
        [[r0, w0], [r1, w1]].forEach(([r, w]) => {
            L.push([-w / 2, r, h * 0.4], [0, r, h]); Lc.push(edge, core);
            Rr.push([0, r, h], [w / 2, r, h * 0.4]); Rc.push(mix(core, edge, 0.35), edge);
        });
        strip(L, Lc); strip(Rr, Rc);
        return g;
    }

    /**
     * A plain low sports car seen from above, lying in the xy plane (its front towards +y), length L, width W: a body
     * lofted through rounded cross-sections, swelling over the wheels; a cabin set forward, glass all round it under
     * a painted roof; a long rear deck with a dark engine cover; wheels just showing. Not any maker's car.
     */
    function car(L, W, paint, glass, tyre) {
        const H = W * 0.32, ring = 28, st = 56;
        const bump = (t, c, w) => Math.exp(-Math.pow((t - c) / w, 2));
        // along the length (t: -1 rear .. 1 front): half the width (wings over the wheels, a waist between), the
        // body's height (a low nose, the cabin's hump, the deck), the ends rounded shut
        const half = (t) => W / 2 * (0.82 + 0.13 * bump(t, 0.56, 0.22) + 0.17 * bump(t, -0.56, 0.26) - 0.03 * bump(t, 0, 0.2));
        const cabin = (t) => Math.exp(-Math.pow((t - 0.08) / 0.3, 4));
        const high = (t) => H * (0.42 + 0.12 * bump(t, -0.5, 0.35) + 0.5 * cabin(t) + 0.05 * bump(t, 0.6, 0.2));
        const end = (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t), t > 0 ? 5 : 8)), 0.3);
        const rows = [];
        for (let i = 0; i <= st; i++) {
            const t = -1 + 2 * i / st, k = Math.max(0.04, end(t)), hw = half(t) * k, hz = high(t) * Math.max(0.35, k);
            const row = [];
            for (let j = 0; j <= ring; j++) {
                // flat-ish sides, a rounded top narrowing over the cabin
                const a = Math.PI * j / ring, c = Math.cos(a), s = Math.sin(a), narrow = 1 - 0.36 * cabin(t) * Math.pow(s, 4);
                row.push([Math.sign(c) * Math.pow(Math.abs(c), 0.45) * hw * narrow, t * L / 2, Math.pow(s, 0.55) * hz]);
            }
            rows.push(row);
        }
        const g = surface(rows, (i, j) => {
            const t = -1 + 2 * i / st, s = Math.sin(Math.PI * j / ring), cb = cabin(t);
            if (t > -0.62 && t < -0.24 && s > 0.8) return mix(glass, paint, 0.12);        // the engine cover
            if (cb < 0.4) return paint;
            const roof = s > 0.9 && t > -0.12 && t < 0.18;
            return s > 0.62 && !roof ? glass : paint;
        }, (i, j) => [j / ring, i / st], false);
        // wheels: short cylinders just showing at the sides
        [[-1, 0.56], [1, 0.56], [-1, -0.56], [1, -0.56]].forEach(([sx, t]) => {
            const r = W * 0.16, wd = W * 0.1, cy = t * L / 2, cx = sx * (half(t) * 0.88);
            const wr = [];
            for (let k = 0; k <= 1; k++) {
                const row = [];
                for (let j = 0; j <= 14; j++) { const a = Math.PI * 2 * j / 14; row.push([cx + (k - 0.5) * wd * sx, cy + Math.cos(a) * r, H * 0.25 + Math.sin(a) * r * 0.9]); }
                wr.push(row);
            }
            merge(g, surface(wr, () => tyre, () => [0, 0], true));
        });
        // mirrors: small blades at the front of the cabin
        [-1, 1].forEach((sx) => merge(g, box(sx * (half(0.32) * 0.86 + 3), 0.32 * L / 2, H * 0.62, 9, 5, 4, paint, sx * 12)));
        return g;
    }

    return { RAD, ident, mul, translate, scale, rotX, rotY, rotZ, pose, perspective, invert, transpose, apply, rgba, mix,
        empty, vertex, count, merge, bake, surface, lathe, quad, box, roundRect, slab, sector, needle, car };
}));
