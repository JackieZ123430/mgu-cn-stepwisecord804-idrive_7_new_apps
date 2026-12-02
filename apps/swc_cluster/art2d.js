// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * art2d.js - draws a design's artwork pieces (path, label, image: theme.js) into one picture, on the car (Node 8)
 * and in the designer (a browser) alike, so the designer shows what the cluster gets. The cluster then shows the
 * picture as one layer (cluster.js: sent once, compressed by etc2.js), however much detail it holds.
 *
 *   render(pieces, rect, opts) -> { w, h, px: Uint8Array }   premultiplied RGBA, rect = { x, y, w, h } of the design
 *   begin(rect, opts) -> { draw(piece), finish() }            the same a piece at a time
 *   bounds(piece, opts) -> { x0, y0, x1, y1 } | null           what a piece covers (design px), glow included
 *   flatten(d, tol?) -> [{ pts: [x, y, ...], closed }]        an SVG path as polylines
 *   opts: { atlas: { w, h, px } (glyphs-sdf.wad), chars (layout.CHARS), cell: [w, h] (layout.ATLAS cells), cols,
 *           spread (layout.SDF_SPREAD), image(src) -> { w, h, px straight RGBA } | null (a decoded picture) }
 *
 * Paths: M L H V C S Q T A Z (and their relative forms), filled by the non-zero or even-odd rule with exact
 * anti-aliasing (the signed area each edge leaves in a pixel, summed along the row), stroked as a band of the
 * stroke's width with round joins and ends; fill a colour or a gradient (linear at an angle across the path's
 * box, radial from its middle). Glow: the shape blurred (three box blurs) in its own colour, under it.
 * Labels: text from the glyph atlas's distance field, sharp at any size. Images: scaled to their box.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SwcArt2D = factory();
}(this, function () {
    'use strict';

    function hexColor(hex) {
        const m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(String(hex || ''));
        if (!m) return [0, 0, 0, 0];
        const n = parseInt(m[1], 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, m[2] ? parseInt(m[2], 16) / 255 : 1];
    }

    /* ---------- paths ---------- */

    const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

    /** The path's commands: [[cmd, [numbers]], ...] (cmd keeps its case). Bad input: what parsed until then. */
    function tokens(d) {
        const out = [], re = /([MLHVCSQTAZmlhvcsqtaz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
        let m, cmd = null, nums = [];
        const flush = () => {
            if (!cmd) return;
            const n = ARGS[cmd.toUpperCase()];
            if (n === 0) { out.push([cmd, []]); return; }
            for (let i = 0; i + n <= nums.length; i += n) {
                // further pairs after M are L (or l)
                const c = i > 0 && cmd === 'M' ? 'L' : i > 0 && cmd === 'm' ? 'l' : cmd;
                out.push([c, nums.slice(i, i + n)]);
            }
        };
        while ((m = re.exec(String(d || '')))) {
            if (m[1]) { flush(); cmd = m[1]; nums = []; if (out.length > 200000) break; } else nums.push(Number(m[2]));
        }
        flush();
        return out;
    }

    /** SVG's elliptical arc (endpoint form) as points after (x0, y0). */
    function arcPoints(x0, y0, rx, ry, phi, large, sweep, x, y, tol, out) {
        if (rx === 0 || ry === 0) { out.push(x, y); return; }
        rx = Math.abs(rx); ry = Math.abs(ry);
        const c = Math.cos(phi), s = Math.sin(phi);
        const dx = (x0 - x) / 2, dy = (y0 - y) / 2, x1 = c * dx + s * dy, y1 = -s * dx + c * dy;
        let L = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
        if (L > 1) { L = Math.sqrt(L); rx *= L; ry *= L; }
        const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
        let k = den ? Math.sqrt(Math.max(0, num / den)) : 0;
        if (large === sweep) k = -k;
        const cx1 = k * rx * y1 / ry, cy1 = -k * ry * x1 / rx;
        const cx = c * cx1 - s * cy1 + (x0 + x) / 2, cy = s * cx1 + c * cy1 + (y0 + y) / 2;
        const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
        let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
        if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
        // steps whose chord strays at most tol from the arc
        const rr = Math.max(rx, ry), step = 2 * Math.acos(Math.max(-1, 1 - tol / Math.max(tol, rr)));
        const n = Math.max(2, Math.min(720, Math.ceil(Math.abs(dt) / Math.max(1e-3, step))));
        for (let i = 1; i <= n; i++) {
            const t = t1 + dt * i / n, ex = rx * Math.cos(t), ey = ry * Math.sin(t);
            out.push(c * ex - s * ey + cx, s * ex + c * ey + cy);
        }
    }

    function bezierSteps(len, tol) { return Math.max(2, Math.min(400, Math.ceil(Math.sqrt(len / tol) * 0.6))); }

    /** An SVG path as polylines, within tol px of its curves. */
    function flatten(d, tol) {
        tol = tol || 0.05;
        const subs = [];
        let cur = null, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, qx = 0, qy = 0, last = '';
        const start = (nx, ny) => { cur = { pts: [nx, ny], closed: false }; subs.push(cur); sx = nx; sy = ny; };
        tokens(d).forEach(([c, a]) => {
            const C = c.toUpperCase(), rel = c !== C;
            const ox = rel ? x : 0, oy = rel ? y : 0;
            if (C !== 'M' && !cur) start(x, y);
            if (C === 'M') { x = a[0] + ox; y = a[1] + oy; start(x, y); }
            else if (C === 'L') { x = a[0] + ox; y = a[1] + oy; cur.pts.push(x, y); }
            else if (C === 'H') { x = a[0] + (rel ? x : 0); cur.pts.push(x, y); }
            else if (C === 'V') { y = a[0] + (rel ? y : 0); cur.pts.push(x, y); }
            else if (C === 'C' || C === 'S') {
                let x1, y1, x2, y2, ex, ey;
                if (C === 'C') { x1 = a[0] + ox; y1 = a[1] + oy; x2 = a[2] + ox; y2 = a[3] + oy; ex = a[4] + ox; ey = a[5] + oy; }
                else {
                    x1 = last === 'C' || last === 'S' ? 2 * x - cx : x; y1 = last === 'C' || last === 'S' ? 2 * y - cy : y;
                    x2 = a[0] + ox; y2 = a[1] + oy; ex = a[2] + ox; ey = a[3] + oy;
                }
                const n = bezierSteps(Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2), tol);
                for (let i = 1; i <= n; i++) {
                    const t = i / n, u = 1 - t;
                    cur.pts.push(u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex,
                        u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey);
                }
                cx = x2; cy = y2; x = ex; y = ey;
            } else if (C === 'Q' || C === 'T') {
                let x1, y1, ex, ey;
                if (C === 'Q') { x1 = a[0] + ox; y1 = a[1] + oy; ex = a[2] + ox; ey = a[3] + oy; }
                else { x1 = last === 'Q' || last === 'T' ? 2 * x - qx : x; y1 = last === 'Q' || last === 'T' ? 2 * y - qy : y; ex = a[0] + ox; ey = a[1] + oy; }
                const n = bezierSteps(Math.hypot(x1 - x, y1 - y) + Math.hypot(ex - x1, ey - y1), tol);
                for (let i = 1; i <= n; i++) {
                    const t = i / n, u = 1 - t;
                    cur.pts.push(u * u * x + 2 * u * t * x1 + t * t * ex, u * u * y + 2 * u * t * y1 + t * t * ey);
                }
                qx = x1; qy = y1; x = ex; y = ey;
            } else if (C === 'A') {
                const ex = a[5] + ox, ey = a[6] + oy;
                arcPoints(x, y, a[0], a[1], a[2] * Math.PI / 180, a[3] ? 1 : 0, a[4] ? 1 : 0, ex, ey, tol, cur.pts);
                x = ex; y = ey;
            } else if (C === 'Z') { cur.closed = true; x = sx; y = sy; cur = null; }
            last = C;
        });
        return subs.filter((s) => s.pts.length >= 4 && s.pts.every(isFinite));
    }

    /* ---------- the rasterizer: coverage of polygons in a w x h mask ---------- */

    /** A mask: acc gets each edge's signed area; finish() sums it along the rows into coverage 0..1. */
    function Mask(w, h) { this.w = w; this.h = h; this.a = new Float32Array(w * h + w + 4); }
    Mask.prototype.line = function (x0, y0, x1, y1) {
        const w = this.w, h = this.h, A = this.a;
        if (y0 === y1) return;
        let dir = 1;
        if (y0 > y1) { dir = -1; let t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
        if (y1 <= 0 || y0 >= h) return;
        const dxdy = (x1 - x0) / (y1 - y0);
        let x = x0;
        if (y0 < 0) { x -= y0 * dxdy; y0 = 0; }
        const yEnd = Math.min(h, Math.ceil(y1));
        for (let y = Math.floor(y0); y < yEnd; y++) {
            const row = y * w, dy = Math.min(y + 1, y1) - Math.max(y, y0);
            let xnext = x + dxdy * dy;
            const d = dy * dir;
            // left of the mask: the edge counts at its left side; right of it: not at all
            let xa = Math.max(0, Math.min(w, x)), xb = Math.max(0, Math.min(w, xnext));
            const lo = Math.min(xa, xb), hi = Math.max(xa, xb);
            const lf = Math.floor(lo), li = lf, hc = Math.ceil(hi), hiI = hc;
            if (hiI <= li + 1) {
                const xm = 0.5 * (xa + xb) - lf;
                A[row + li] += d - d * xm;
                A[row + li + 1] += d * xm;
            } else {
                const s = 1 / (hi - lo), x0f = lo - lf, a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
                const x1f = hi - hc + 1, am = 0.5 * s * x1f * x1f;
                A[row + li] += d * a0;
                if (hiI === li + 2) A[row + li + 1] += d * (1 - a0 - am);
                else {
                    const a1 = s * (1.5 - x0f);
                    A[row + li + 1] += d * (a1 - a0);
                    for (let xi = li + 2; xi < hiI - 1; xi++) A[row + xi] += d * s;
                    const a2 = a1 + (hiI - li - 3) * s;
                    A[row + hiI - 1] += d * (1 - a2 - am);
                }
                A[row + hiI] += d * am;
            }
            x = xnext;
        }
    };
    Mask.prototype.poly = function (pts, ox, oy, sc) {
        const n = pts.length;
        for (let i = 0; i < n; i += 2) {
            const j = (i + 2) % n;
            this.line(ox + pts[i] * sc, oy + pts[i + 1] * sc, ox + pts[j] * sc, oy + pts[j + 1] * sc);
        }
    };
    /** coverage 0..1 per pixel (Float32Array w * h); evenodd: the even-odd rule, else non-zero */
    Mask.prototype.finish = function (evenodd) {
        const w = this.w, h = this.h, A = this.a, out = new Float32Array(w * h);
        let acc = 0;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                acc += A[row + x];
                let v = Math.abs(acc);
                if (evenodd) { v %= 2; if (v > 1) v = 2 - v; } else if (v > 1) v = 1;
                out[row + x] = v;
            }
        }
        return out;
    };

    /** a polygon's points turned to wind one way (positive area), so overlapping ones add up to a union */
    function wound(pts) {
        let a = 0;
        for (let i = 0; i < pts.length; i += 2) { const j = (i + 2) % pts.length; a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1]; }
        if (a >= 0) return pts;
        const r = [];
        for (let i = pts.length - 2; i >= 0; i -= 2) r.push(pts[i], pts[i + 1]);
        return r;
    }
    function circle(cx, cy, r) {
        const n = Math.max(8, Math.min(96, Math.ceil(r * 1.5))), out = [];
        for (let i = 0; i < n; i++) { const t = i / n * 2 * Math.PI; out.push(cx + r * Math.cos(t), cy + r * Math.sin(t)); }
        return out;
    }
    /** a polyline's stroke as polygons: one quad a segment, a circle at each point (round joins and ends) */
    function strokePolys(sub, hw) {
        const p = sub.pts, out = [], n = p.length / 2, segs = sub.closed ? n : n - 1;
        for (let i = 0; i < segs; i++) {
            const j = (i + 1) % n, x0 = p[2 * i], y0 = p[2 * i + 1], x1 = p[2 * j], y1 = p[2 * j + 1];
            const L = Math.hypot(x1 - x0, y1 - y0);
            if (L < 1e-6) continue;
            const nx = -(y1 - y0) / L * hw, ny = (x1 - x0) / L * hw;
            out.push(wound([x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny]));
        }
        if (hw >= 0.75) for (let i = 0; i < n; i++) out.push(wound(circle(p[2 * i], p[2 * i + 1], hw)));
        return out;
    }

    /** coverage blurred by about r px (three box blurs each way), in place */
    function blur(c, w, h, r) {
        const b = Math.max(1, Math.round(r / 1.7)), tmp = new Float32Array(Math.max(w, h));
        for (let pass = 0; pass < 3; pass++) {
            for (let y = 0; y < h; y++) {
                let s = 0;
                for (let x = -b; x <= b; x++) s += c[y * w + Math.max(0, Math.min(w - 1, x))];
                for (let x = 0; x < w; x++) {
                    tmp[x] = s / (2 * b + 1);
                    s += c[y * w + Math.min(w - 1, x + b + 1)] - c[y * w + Math.max(0, x - b)];
                }
                for (let x = 0; x < w; x++) c[y * w + x] = tmp[x];
            }
            for (let x = 0; x < w; x++) {
                let s = 0;
                for (let y = -b; y <= b; y++) s += c[Math.max(0, Math.min(h - 1, y)) * w + x];
                for (let y = 0; y < h; y++) {
                    tmp[y] = s / (2 * b + 1);
                    s += c[Math.min(h - 1, y + b + 1) * w + x] - c[Math.max(0, y - b) * w + x];
                }
                for (let y = 0; y < h; y++) c[y * w + x] = tmp[y];
            }
        }
    }

    /* ---------- painting into the picture (premultiplied float RGBA) ---------- */

    function Canvas(w, h) { this.w = w; this.h = h; this.f = new Float32Array(w * h * 4); }
    /** coverage cov (mask of w x h at mx, my in the canvas) in colour paint(x, y) -> [r, g, b, a] or a fixed one */
    Canvas.prototype.paint = function (cov, mw, mh, mx, my, paint, opacity) {
        const W = this.w, H = this.h, F = this.f, fixed = Array.isArray(paint) ? paint : null;
        for (let y = 0; y < mh; y++) {
            const cy = my + y;
            if (cy < 0 || cy >= H) continue;
            for (let x = 0; x < mw; x++) {
                const v = cov[y * mw + x];
                if (v <= 0.0005) continue;
                const cx = mx + x;
                if (cx < 0 || cx >= W) continue;
                const c = fixed || paint(cx + 0.5, cy + 0.5), a = c[3] * v * opacity, i = (cy * W + cx) * 4, k = 1 - a;
                F[i] = c[0] * a + F[i] * k; F[i + 1] = c[1] * a + F[i + 1] * k; F[i + 2] = c[2] * a + F[i + 2] * k; F[i + 3] = a + F[i + 3] * k;
            }
        }
    };
    Canvas.prototype.bytes = function () {
        const n = this.w * this.h * 4, out = new Uint8Array(n), F = this.f;
        for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, Math.round(F[i] * 255)));
        return out;
    };

    /** gradient paint over a box: linear at angle degrees (0: left to right), or radial from its middle */
    function gradient(p, box, toCanvas) {
        const c1 = hexColor(p.fill), c2 = hexColor(p.fill2);
        if (p.gradient !== 'linear' && p.gradient !== 'radial') return c1;
        const mx = (box.x0 + box.x1) / 2, my = (box.y0 + box.y1) / 2, hw = (box.x1 - box.x0) / 2, hh = (box.y1 - box.y0) / 2;
        const a = (p.angle || 0) * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
        const reach = Math.abs(ux) * hw + Math.abs(uy) * hh || 1, rad = Math.max(hw, hh) || 1;
        const mid = typeof p.mid === 'number' ? p.mid : 0.5;
        return (cx, cy) => {
            const x = cx - toCanvas[0], y = cy - toCanvas[1];
            let t = p.gradient === 'linear' ? ((x - mx) * ux + (y - my) * uy) / (2 * reach) + 0.5 : Math.hypot(x - mx, y - my) / rad;
            t = Math.max(0, Math.min(1, t));
            // mid: where the colours are half and half (0.5: evenly)
            t = t < mid ? 0.5 * t / Math.max(1e-6, mid) : 0.5 + 0.5 * (t - mid) / Math.max(1e-6, 1 - mid);
            return [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t, c1[2] + (c2[2] - c1[2]) * t, c1[3] + (c2[3] - c1[3]) * t];
        };
    }

    /* ---------- the pieces ---------- */

    const pathCache = {};
    function pathOf(p) {
        const key = p.d;
        if (!pathCache[key]) {
            const keys = Object.keys(pathCache);
            if (keys.length > 400) keys.slice(0, 200).forEach((k) => { delete pathCache[k]; });
            pathCache[key] = flatten(p.d);
        }
        return pathCache[key];
    }

    /** the path's points' box in design px (no stroke, no glow) */
    function pathBox(p) {
        const subs = pathOf(p), sc = p.scale;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        subs.forEach((s) => { for (let i = 0; i < s.pts.length; i += 2) { const x = p.x + s.pts[i] * sc, y = p.y + s.pts[i + 1] * sc; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } });
        return isFinite(x0) ? { x0, y0, x1, y1 } : null;
    }

    /** a glyph's advance in cell widths: the atlas's last row, pixel `code` (255 = a whole cell) */
    function advanceOf(o, code) {
        const A = o.atlas;
        if (!A) return 1;          // (no atlas: the widest a glyph is, so a box made from it holds the text)
        const row = A.h - o.cell[1];
        return A.px[row * A.w + code] / 255;
    }

    /** a label's glyphs: [{ code, x (left of its advance, design px), adv (px) }], its box, its cell size */
    function labelLayout(p, o) {
        o = o || {};
        if (!o.cell) o = Object.assign({ cell: [64, 96], chars: '' }, o);
        const cellH = p.size, cellW = cellH * o.cell[0] / o.cell[1];
        const chars = Array.from(String(p.text || ''));
        const adv = (code) => (p.font === 'mono' ? 1 : advanceOf(o, code));
        const gl = chars.map((ch) => { const i = (o.chars || '').indexOf(ch); return { code: i < 0 ? 0 : i }; });
        let total = 0;
        gl.forEach((g, i) => { g.adv = adv(g.code) * cellW; total += g.adv + (i ? p.spacing : 0); });
        const left = p.align === 'left' ? p.x : p.align === 'center' ? p.x - total / 2 : p.x - total;
        let at = left;
        gl.forEach((g, i) => { if (i) at += p.spacing; g.x = at; at += g.adv; });
        const lean = Math.abs(p.slant) * cellH * 0.5;
        return { gl, cellW, cellH, box: { x0: left - cellW * 0.5 - lean, y0: p.y - cellH / 2, x1: left + total + cellW * 0.5 + lean, y1: p.y + cellH / 2 } };
    }

    function bounds(p, o) {
        const g = (p.glow || 0) * 2 + 1;
        if (p.type === 'path') {
            const b = pathBox(p);
            if (!b) return null;
            const e = (p.strokeWidth || 0) * p.scale / 2 + g;
            return { x0: b.x0 - e, y0: b.y0 - e, x1: b.x1 + e, y1: b.y1 + e };
        }
        if (p.type === 'label') { const b = labelLayout(p, o).box; return { x0: b.x0 - g, y0: b.y0 - g, x1: b.x1 + g, y1: b.y1 + g }; }
        if (p.type === 'image') return { x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2 };
        return null;
    }

    /** the piece's box in the canvas, cut to it: { x, y, w, h } or null */
    function clip(b, cv) {
        if (!b) return null;
        const x = Math.max(0, Math.floor(b.x0)), y = Math.max(0, Math.floor(b.y0)), x1 = Math.min(cv.w, Math.ceil(b.x1)), y1 = Math.min(cv.h, Math.ceil(b.y1));
        return x1 > x && y1 > y ? { x, y, w: x1 - x, h: y1 - y } : null;
    }

    function drawPath(cv, p, rect) {
        const subs = pathOf(p), b0 = bounds(p), box = pathBox(p);
        if (!b0 || !box) return;
        const r = clip({ x0: b0.x0 - rect.x, y0: b0.y0 - rect.y, x1: b0.x1 - rect.x, y1: b0.y1 - rect.y }, cv);
        if (!r) return;
        const ox = p.x - rect.x - r.x, oy = p.y - rect.y - r.y, sc = p.scale, op = p.opacity;
        const fillC = hexColor(p.fill), strokeC = hexColor(p.stroke), glowC = hexColor(p.glowColor);
        const doFill = (fillC[3] > 0 || (p.gradient !== 'none' && hexColor(p.fill2)[3] > 0)) && subs.some((s) => s.closed || s.pts.length >= 6);
        const doStroke = strokeC[3] > 0 && p.strokeWidth > 0;
        let fillCov = null, strokeCov = null;
        if (doFill) {
            const m = new Mask(r.w, r.h);
            subs.forEach((s) => m.poly(s.pts, ox, oy, sc));
            fillCov = m.finish(p.rule === 'evenodd');
        }
        if (doStroke) {
            const m = new Mask(r.w, r.h), hw = p.strokeWidth / 2;
            subs.forEach((s) => strokePolys(s, hw).forEach((q) => m.poly(q, ox, oy, sc)));
            strokeCov = m.finish(false);
        }
        if (p.glow > 0 && glowC[3] > 0) {
            const g = new Float32Array(r.w * r.h);
            for (let i = 0; i < g.length; i++) g[i] = Math.max(fillCov ? fillCov[i] : 0, strokeCov ? strokeCov[i] : 0);
            blur(g, r.w, r.h, p.glow);
            cv.paint(g, r.w, r.h, r.x, r.y, glowC, op);
        }
        // (the gradient's box is in design px: the canvas's px + rect's corner)
        if (fillCov) cv.paint(fillCov, r.w, r.h, r.x, r.y, gradient(p, box, [-rect.x, -rect.y]), op);
        if (strokeCov) cv.paint(strokeCov, r.w, r.h, r.x, r.y, strokeC, op);
    }

    function drawLabel(cv, p, rect, o) {
        if (!o.atlas || !p.text) return;
        const lay = labelLayout(p, o), b0 = bounds(p, o);
        const r = clip({ x0: b0.x0 - rect.x, y0: b0.y0 - rect.y, x1: b0.x1 - rect.x, y1: b0.y1 - rect.y }, cv);
        if (!r) return;
        const A = o.atlas, cw = o.cell[0], ch = o.cell[1], cols = o.cols;
        const cov = new Float32Array(r.w * r.h);
        const e = 0.7 / (2 * o.spread * (lay.cellH / ch)), cut = 1 - p.weight;
        const sample = (u, v) => {
            // bilinear, in atlas px
            const x = u - 0.5, y = v - 0.5, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
            const at = (X, Y) => (X < 0 || Y < 0 || X >= A.w || Y >= A.h ? 0 : A.px[Y * A.w + X]);
            return ((at(xi, yi) * (1 - fx) + at(xi + 1, yi) * fx) * (1 - fy) + (at(xi, yi + 1) * (1 - fx) + at(xi + 1, yi + 1) * fx) * fy) / 255;
        };
        const top = p.y - lay.cellH / 2;
        lay.gl.forEach((g) => {
            if (!g.code) return;
            const col = g.code % cols, row = Math.floor(g.code / cols), mid = g.x + g.adv / 2;
            const lean = p.slant * lay.cellH * 0.5;
            const gx0 = Math.floor(mid - lay.cellW / 2 - Math.abs(lean) - rect.x - r.x), gx1 = Math.ceil(mid + lay.cellW / 2 + Math.abs(lean) - rect.x - r.x);
            for (let y = 0; y < r.h; y++) {
                const dy = (r.y + y + 0.5 + rect.y - top) / lay.cellH;
                if (dy < 0 || dy > 1) continue;
                const shift = p.slant * (0.5 - dy) * lay.cellH;
                for (let x = Math.max(0, gx0); x < Math.min(r.w, gx1); x++) {
                    const dx = (r.x + x + 0.5 + rect.x - shift - mid) / lay.cellW + 0.5;
                    if (dx < 0 || dx > 1) continue;
                    const s = sample((col + dx) * cw, (row + dy) * ch);
                    let v = (s - (cut - e)) / (2 * e);
                    v = v < 0 ? 0 : v > 1 ? 1 : v * v * (3 - 2 * v);
                    const i = y * r.w + x;
                    if (v > cov[i]) cov[i] = v;
                }
            }
        });
        const glowC = hexColor(p.glowColor);
        if (p.glow > 0 && glowC[3] > 0) { const g = Float32Array.from(cov); blur(g, r.w, r.h, p.glow); cv.paint(g, r.w, r.h, r.x, r.y, glowC, p.opacity); }
        cv.paint(cov, r.w, r.h, r.x, r.y, hexColor(p.color), p.opacity);
    }

    function drawImage(cv, p, rect, o) {
        const img = o.image ? o.image(p.src) : null;
        if (!img || !img.w || !img.h) return;
        const x0 = p.x - p.w / 2 - rect.x, y0 = p.y - p.h / 2 - rect.y;
        const r = clip({ x0, y0, x1: x0 + p.w, y1: y0 + p.h }, cv);
        if (!r) return;
        const F = cv.f, W = cv.w, sx = img.w / p.w, sy = img.h / p.h, P = img.px;
        const at = (X, Y, k) => P[(Math.max(0, Math.min(img.h - 1, Y)) * img.w + Math.max(0, Math.min(img.w - 1, X))) * 4 + k];
        for (let y = r.y; y < r.y + r.h; y++) {
            const v = (y + 0.5 - y0) * sy - 0.5, yi = Math.floor(v), fy = v - yi;
            for (let x = r.x; x < r.x + r.w; x++) {
                const u = (x + 0.5 - x0) * sx - 0.5, xi = Math.floor(u), fx = u - xi;
                const c = [0, 0, 0, 0];
                // bilinear in premultiplied colour
                [[xi, yi, (1 - fx) * (1 - fy)], [xi + 1, yi, fx * (1 - fy)], [xi, yi + 1, (1 - fx) * fy], [xi + 1, yi + 1, fx * fy]].forEach((q) => {
                    const a = at(q[0], q[1], 3) / 255 * q[2];
                    c[0] += at(q[0], q[1], 0) / 255 * a; c[1] += at(q[0], q[1], 1) / 255 * a; c[2] += at(q[0], q[1], 2) / 255 * a; c[3] += a;
                });
                const k = p.opacity, i = (y * W + x) * 4, rest = 1 - c[3] * k;
                F[i] = c[0] * k + F[i] * rest; F[i + 1] = c[1] * k + F[i + 1] * rest; F[i + 2] = c[2] * k + F[i + 2] * rest; F[i + 3] = c[3] * k + F[i + 3] * rest;
            }
        }
    }

    /** A picture drawn piece by piece (the car yields between pieces): .draw(piece), .finish() -> { w, h, px }. */
    function begin(rect, o) {
        o = o || {};
        const cv = new Canvas(rect.w, rect.h);
        return {
            draw(p) {
                if (p.type === 'path') drawPath(cv, p, rect);
                else if (p.type === 'label') drawLabel(cv, p, rect, o);
                else if (p.type === 'image') drawImage(cv, p, rect, o);
            },
            finish() { return { w: rect.w, h: rect.h, px: cv.bytes() }; },
        };
    }

    function render(pieces, rect, o) {
        const b = begin(rect, o);
        pieces.forEach((p) => b.draw(p));
        return b.finish();
    }

    return { render, begin, bounds: (p, o) => bounds(p, o), flatten, tokens, hexColor, Mask, labelLayout };
}));
