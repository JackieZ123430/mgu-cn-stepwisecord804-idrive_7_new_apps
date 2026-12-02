// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * etc2.js - pictures compressed for the cluster's GPU: ETC2 RGBA with EAC alpha (GL_COMPRESSED_RGBA8_ETC2_EAC,
 * cluster-render's "etc2rgba" asset: 1 byte a pixel, sent once). The block layout follows cluster-render's own
 * tools/etc2_test/etc2_encode.py (robertnisipeanu/idrive-apps, GPL-3.0-or-later), which was checked on a car: each
 * 4 x 4 block is 16 bytes, the EAC alpha block then the colour block, both big-endian, blocks in rows; a block's
 * pixels are numbered down its columns (p = x * 4 + y).
 *
 *   encode(px, w, h) -> Uint8Array          px: premultiplied RGBA, w and h multiples of 4
 *   encodeAsync(px, w, h, yieldNow) -> Promise<Uint8Array>   the same in bands of rows, yieldNow() between them
 *   decode(data, w, h) -> Uint8Array        RGBA (the tests: what the GPU will show)
 *   pad(px, w, h) -> { px, w, h }           to multiples of 4 (transparent)
 *
 * Colour: ETC1's individual and differential modes (both flips), which every ETC2 decoder reads; a delta never
 * overflows, so no block turns into T, H or planar by accident. Error weighted by alpha. Alpha: EAC, all 16 tables.
 * Quick paths for what a cluster picture is mostly made of: blocks of one colour, and transparent ones.
 *
 * Written for Node 8 (no BigInt); also runs in a browser.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SwcEtc2 = factory();
}(this, function () {
    'use strict';
    const ETC1 = [[2, 8], [5, 17], [9, 29], [13, 42], [18, 60], [24, 80], [33, 106], [47, 183]];
    // modifier index (msb << 1 | lsb): 0 +a, 1 +b, 2 -a, 3 -b
    const MODS = ETC1.map((t) => [t[0], t[1], -t[0], -t[1]]);
    const EAC = [
        [-3, -6, -9, -15, 2, 5, 8, 14], [-3, -7, -10, -13, 2, 6, 9, 12], [-2, -5, -8, -13, 1, 4, 7, 12],
        [-2, -4, -6, -13, 1, 3, 5, 12], [-3, -6, -8, -12, 2, 5, 7, 11], [-3, -7, -9, -11, 2, 6, 8, 10],
        [-4, -7, -8, -11, 3, 6, 7, 10], [-3, -5, -8, -11, 2, 4, 7, 10], [-2, -6, -8, -10, 1, 5, 7, 9],
        [-2, -5, -8, -10, 1, 4, 7, 9], [-2, -4, -8, -10, 1, 3, 7, 9], [-2, -5, -7, -10, 1, 4, 6, 9],
        [-3, -4, -7, -10, 2, 3, 6, 9], [-1, -2, -3, -10, 0, 1, 2, 9], [-4, -6, -8, -9, 3, 5, 7, 8],
        [-3, -5, -7, -9, 2, 4, 6, 8]];
    // sub-blocks by flip: 0 = left / right halves (x < 2), 1 = top / bottom (y < 2)
    const SUBS = [0, 1].map((flip) => [[], []].map((_, s) => {
        const out = [];
        for (let p = 0; p < 16; p++) { const x = p >> 2, y = p & 3; if (((flip ? y : x) < 2 ? 0 : 1) === s) out.push(p); }
        return out;
    }));
    const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
    const ex4 = (q) => q * 17, ex5 = (q) => (q << 3) | (q >> 2);

    /* ---------- alpha (EAC) ---------- */

    /** 8 bytes into out at o for the 16 alpha values a */
    function alphaBlock(a, out, o) {
        let mn = 255, mx = 0;
        for (let p = 0; p < 16; p++) { if (a[p] < mn) mn = a[p]; if (a[p] > mx) mx = a[p]; }
        let base, mul, tab, idx;
        if (mn === mx) { base = mn; mul = 1; tab = 13; idx = null; }          // table 13 has 0 at index 4
        else {
            let best = Infinity;
            for (let t = 0; t < 16; t++) {
                const T = EAC[t];
                let lo = 0, hi = 0;
                for (let k = 0; k < 8; k++) { if (T[k] < lo) lo = T[k]; if (T[k] > hi) hi = T[k]; }
                const m0 = Math.max(1, Math.min(15, Math.round((mx - mn) / (hi - lo))));
                for (let m = Math.max(1, m0 - 1); m <= Math.min(15, m0 + 1); m++) {
                    const c0 = Math.round((mn + mx) / 2 - (lo + hi) * m / 2);
                    for (let b = c0 - 1; b <= c0 + 1; b++) {
                        if (b < 0 || b > 255) continue;
                        let err = 0;
                        for (let p = 0; p < 16 && err < best; p++) {
                            let e = Infinity;
                            for (let k = 0; k < 8; k++) { const d = a[p] - clamp(b + T[k] * m); if (d * d < e) e = d * d; }
                            err += e;
                        }
                        if (err < best) { best = err; base = b; mul = m; tab = t; }
                    }
                }
            }
            idx = [];
            for (let p = 0; p < 16; p++) {
                let e = Infinity, bk = 0;
                for (let k = 0; k < 8; k++) { const d = a[p] - clamp(base + EAC[tab][k] * mul); if (d * d < e) { e = d * d; bk = k; } }
                idx.push(bk);
            }
        }
        out[o] = base; out[o + 1] = (mul << 4) | tab;
        // 16 indices of 3 bits, pixel 0 first, from the top bit of byte 2
        let acc = 0, bits = 0, j = o + 2;
        for (let p = 0; p < 16; p++) {
            acc = (acc << 3) | (idx ? idx[p] : 4); bits += 3;
            while (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 255; }
            acc &= (1 << bits) - 1;
        }
    }

    /* ---------- colour (ETC1 individual / differential) ---------- */

    /** best table and indices for the pixels ps of block c (rgb), weights w, with this base colour */
    function fitSub(c, w, ps, base, limit) {
        let best = { err: Infinity, t: 0, idx: null };
        for (let t = 0; t < 8; t++) {
            const M = MODS[t];
            let err = 0;
            const idx = [];
            for (let i = 0; i < ps.length && err < best.err && err < limit; i++) {
                const p = ps[i], r = c[p * 3], g = c[p * 3 + 1], b = c[p * 3 + 2];
                let e = Infinity, bm = 0;
                for (let m = 0; m < 4; m++) {
                    const dr = r - clamp(base[0] + M[m]), dg = g - clamp(base[1] + M[m]), db = b - clamp(base[2] + M[m]);
                    const d = dr * dr + dg * dg + db * db;
                    if (d < e) { e = d; bm = m; }
                }
                err += e * w[p]; idx.push(bm);
            }
            if (err < best.err && idx.length === ps.length) best = { err, t, idx };
        }
        return best;
    }

    /** candidate quantized colours near the sub-block's average: [[q...]] for 4 or 5 bits */
    function near(avg, bits) {
        const out = [], top = (1 << bits) - 1;
        const q = avg.map((v) => (bits === 4 ? Math.round(v / 17) : Math.round(v * 31 / 255)));
        [-1, 0, 1].forEach((d) => out.push(q.map((v) => Math.max(0, Math.min(top, v + d)))));
        return out;
    }

    function colorBlock(c, w, out, o) {
        // one colour: a differential block with no delta, the nearest modifier (exact enough for flat areas)
        let flat = true;
        for (let p = 1; p < 16 && flat; p++) if (c[p * 3] !== c[0] || c[p * 3 + 1] !== c[1] || c[p * 3 + 2] !== c[2]) flat = false;
        let pick = null;
        if (flat) {
            const q = [c[0], c[1], c[2]].map((v) => Math.round(v * 31 / 255));
            const f = fitSub(c, w, SUBS[0][0], q.map(ex5), Infinity);
            pick = { flip: 0, diff: 1, c1: q, c2: q, t1: f.t, t2: f.t, i1: f.idx, i2: fitSub(c, w, SUBS[0][1], q.map(ex5), Infinity).idx };
        } else {
            let bestErr = Infinity;
            for (let flip = 0; flip < 2; flip++) {
                const subs = SUBS[flip].map((ps) => {
                    let sw = 0;
                    const avg = [0, 0, 0];
                    ps.forEach((p) => { sw += w[p]; for (let k = 0; k < 3; k++) avg[k] += c[p * 3 + k] * w[p]; });
                    return { ps, avg: avg.map((v) => v / sw) };
                });
                // individual: 4 bits each
                const ind = subs.map((s) => {
                    let b = { err: Infinity };
                    near(s.avg, 4).forEach((q) => { const f = fitSub(c, w, s.ps, q.map(ex4), b.err); if (f.err < b.err) b = Object.assign(f, { q }); });
                    return b;
                });
                if (ind[0].err + ind[1].err < bestErr) {
                    bestErr = ind[0].err + ind[1].err;
                    pick = { flip, diff: 0, c1: ind[0].q, c2: ind[1].q, t1: ind[0].t, t2: ind[1].t, i1: ind[0].idx, i2: ind[1].idx };
                }
                // differential: 5 bits and a delta of -4..3
                const a = near(subs[0].avg, 5).map((q) => Object.assign(fitSub(c, w, subs[0].ps, q.map(ex5), Infinity), { q }));
                const b = near(subs[1].avg, 5).map((q) => Object.assign(fitSub(c, w, subs[1].ps, q.map(ex5), Infinity), { q }));
                a.forEach((x) => b.forEach((y) => {
                    if (!x.q.every((v, k) => y.q[k] - v >= -4 && y.q[k] - v <= 3)) return;
                    if (x.err + y.err < bestErr) {
                        bestErr = x.err + y.err;
                        pick = { flip, diff: 1, c1: x.q, c2: y.q, t1: x.t, t2: y.t, i1: x.idx, i2: y.idx };
                    }
                }));
            }
        }
        // bits 63..32 (hi) and 31..0 (lo), written big-endian
        let hi = 0;
        for (let k = 0; k < 3; k++) {
            const byte = pick.diff ? ((pick.c1[k] << 3) | ((pick.c2[k] - pick.c1[k]) & 7)) : ((pick.c1[k] << 4) | pick.c2[k]);
            hi |= byte << (24 - 8 * k);
        }
        hi |= (pick.t1 << 5) | (pick.t2 << 2) | (pick.diff << 1) | pick.flip;
        let msb = 0, lsb = 0;
        [pick.i1, pick.i2].forEach((ids, s) => SUBS[pick.flip][s].forEach((p, i) => { msb |= (ids[i] >> 1) << p; lsb |= (ids[i] & 1) << p; }));
        out[o] = (hi >>> 24) & 255; out[o + 1] = (hi >>> 16) & 255; out[o + 2] = (hi >>> 8) & 255; out[o + 3] = hi & 255;
        out[o + 4] = (msb >> 8) & 255; out[o + 5] = msb & 255; out[o + 6] = (lsb >> 8) & 255; out[o + 7] = lsb & 255;
    }

    function encode(px, w, h) {
        const out = blank(w, h);
        band(px, w, h, out, 0, h);
        return out;
    }
    function blank(w, h) {
        if (w % 4 || h % 4) throw new Error('etc2: ' + w + 'x' + h + ' is not in whole 4x4 blocks');
        return new Uint8Array((w / 4) * (h / 4) * 16);
    }
    /** encode(), by bands of rows: yieldNow() (a promise) between them, so the caller's other work goes on */
    function encodeAsync(px, w, h, yieldNow) {
        const out = blank(w, h), step = 32;
        let y = 0;
        const next = () => {
            if (y >= h) return Promise.resolve(out);
            band(px, w, h, out, y, Math.min(h, y + step));
            y += step;
            return Promise.resolve(yieldNow ? yieldNow() : null).then(next);
        };
        return next();
    }
    /** the blocks of rows y0..y1 (multiples of 4) into out */
    function band(px, w, h, out, y0, y1) {
        const a = new Array(16), c = new Array(48), wt = new Array(16);
        let o = (y0 / 4) * (w / 4) * 16;
        for (let by = y0; by < y1; by += 4) {
            for (let bx = 0; bx < w; bx += 4) {
                let clear = true;
                for (let p = 0; p < 16; p++) {
                    const i = ((by + (p & 3)) * w + bx + (p >> 2)) * 4;
                    c[p * 3] = px[i]; c[p * 3 + 1] = px[i + 1]; c[p * 3 + 2] = px[i + 2]; a[p] = px[i + 3];
                    wt[p] = a[p] / 255 + 0.002;
                    if (a[p] || px[i] || px[i + 1] || px[i + 2]) clear = false;
                }
                if (clear) {
                    // transparent: alpha 0 (table 13, index 4), colour black (all zero but the modifiers' pick: +2 of 0 -> 2,
                    // harmless under alpha 0 with premultiplied blending only if colour is 0: use -a (index 2) -> 0)
                    out[o] = 0; out[o + 1] = (1 << 4) | 13;
                    for (let k = 2; k < 8; k++) out[o + k] = [0x92, 0x49, 0x24, 0x92, 0x49, 0x24][k - 2];
                    out[o + 8] = 0; out[o + 9] = 0; out[o + 10] = 0; out[o + 11] = 2;       // differential, table 0
                    out[o + 12] = 0xFF; out[o + 13] = 0xFF; out[o + 14] = 0; out[o + 15] = 0;   // index 2 (-a): 0
                } else {
                    alphaBlock(a, out, o);
                    colorBlock(c, wt, out, o + 8);
                }
                o += 16;
            }
        }
    }

    function decode(data, w, h) {
        const out = new Uint8Array(w * h * 4);
        let o = 0;
        for (let by = 0; by < h; by += 4) {
            for (let bx = 0; bx < w; bx += 4, o += 16) {
                const base = data[o], mul = data[o + 1] >> 4, tab = data[o + 1] & 15;
                let acc = 0, bits = 0, j = o + 2;
                const ai = [];
                for (let p = 0; p < 16; p++) {
                    while (bits < 3) { acc = (acc << 8) | data[j++]; bits += 8; }
                    bits -= 3; ai.push((acc >> bits) & 7); acc &= (1 << bits) - 1;
                }
                const b0 = data[o + 8], b1 = data[o + 9], b2 = data[o + 10], b3 = data[o + 11];
                const diff = (b3 >> 1) & 1, flip = b3 & 1, t1 = (b3 >> 5) & 7, t2 = (b3 >> 2) & 7;
                const msb = (data[o + 12] << 8) | data[o + 13], lsb = (data[o + 14] << 8) | data[o + 15];
                let c1, c2;
                if (diff) {
                    const q = [b0, b1, b2].map((v) => v >> 3), d = [b0, b1, b2].map((v) => { const x = v & 7; return x >= 4 ? x - 8 : x; });
                    c1 = q.map(ex5); c2 = q.map((v, k) => ex5(v + d[k]));
                } else {
                    c1 = [b0, b1, b2].map((v) => ex4(v >> 4)); c2 = [b0, b1, b2].map((v) => ex4(v & 15));
                }
                [0, 1].forEach((s) => SUBS[flip][s].forEach((p) => {
                    const m = (((msb >> p) & 1) << 1) | ((lsb >> p) & 1), mod = MODS[s ? t2 : t1][m], cc = s ? c2 : c1;
                    const i = ((by + (p & 3)) * w + bx + (p >> 2)) * 4;
                    out[i] = clamp(cc[0] + mod); out[i + 1] = clamp(cc[1] + mod); out[i + 2] = clamp(cc[2] + mod);
                    out[i + 3] = clamp(base + EAC[tab][ai[p]] * mul);
                }));
            }
        }
        return out;
    }

    function pad(px, w, h) {
        const W = Math.ceil(w / 4) * 4, H = Math.ceil(h / 4) * 4;
        if (W === w && H === h) return { px, w, h };
        const out = new Uint8Array(W * H * 4);
        for (let y = 0; y < h; y++) out.set(px.subarray ? px.subarray(y * w * 4, (y + 1) * w * 4) : px.slice(y * w * 4, (y + 1) * w * 4), y * W * 4);
        return { px: out, w: W, h: H };
    }

    return { encode, encodeAsync, decode, pad };
}));
