'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * make_cluster_art.js - draws Cluster's glyph atlas once, on a computer, into apps/swc_cluster/glyphs.wad (r8): every
 * text on the cluster (readouts, dial numbers, captions) is drawn from it by the shaders. The head unit has no font
 * renderer, and pixels sent once cost the cluster nothing per frame. The dials themselves are drawn by a shader.
 *
 *   node tools/make_cluster_art.js          (needs Playwright with Chromium, and the DejaVu Sans Bold font)
 *
 * Two atlases on one grid (layout.ATLAS), the same glyphs, icons and advances:
 *   glyphs.wad      coverage, for the flat designs' shaders (shaders.js)
 *   glyphs-sdf.wad  a signed distance field (0.5 on the edge, SDF_SPREAD px each side), for the 3D designs
 *                   (scene3d.js): sharp at any size, bolder or lighter by where the edge is cut
 *
 * A .wad here: "SWCA", u16 w, u16 h, u8 channels (1 or 4), 3 bytes 0, then the pixels gzipped (row by row,
 * top first). apps/swc_cluster/art.js reads it. The font, DejaVu Sans (Bitstream Vera licence: its glyphs may be
 * drawn into pictures and passed on), is named in apps/swc_cluster/NOTICE.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, '..', 'apps', 'swc_cluster');
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
// the glyphs, one fixed cell each, COLS to a row (the string and the grid: apps/swc_cluster/layout.js); the icons
// after the letters; the last row: each glyph's advance
const { CHARS, ATLAS, ICONS } = require('../apps/swc_cluster/layout');
const CELL_W = ATLAS.cellW, CELL_H = ATLAS.cellH, COLS = ATLAS.cols;      // 32 x 64 = 2048: the renderer's widest
const SDF_SPREAD = require('../apps/swc_cluster/layout').SDF_SPREAD;        // atlas px each side of the edge
const SDF_SCALE = 4;                                                       // drawn 4 x larger, then measured

/* Runs in the page: the glyph atlas, white on black, each glyph centred in its cell, cols cells to a row; icons (the
 * app's own simple drawings) centred in theirs, 60 px high; the last row's first pixels: each glyph's advance (255 =
 * a cell's width). Returns coverage (r8). */
function drawGlyphs(arg) {
    const chars = Array.from(arg.chars), cw = arg.cw, ch = arg.ch, cols = arg.cols, icons = arg.icons, K = arg.scale || 1;
    const c = document.createElement('canvas');
    c.width = cw * cols * K; c.height = ch * arg.rows * K;
    const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.scale(K, K);                      // the SDF's: everything drawn K x larger, in the same coordinates
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = 'bold ' + Math.round(ch * 0.74) + 'px ArtFont';
    // the icons, in a box -1..1 (30 px a unit): strokes and fills in white
    const U = 30;
    const line = (pts, w, close) => { g.beginPath(); pts.forEach((q, j) => (j ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); if (close) g.closePath(); g.lineWidth = w || 0.14; g.stroke(); };
    const poly = (pts) => { g.beginPath(); pts.forEach((q, j) => (j ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.closePath(); g.fill(); };
    const rrect = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
    const DRAW = {
        oil: () => {            // an oil can: body, spout, a drop
            poly([[-0.85, 0.05], [0.25, 0.05], [0.55, -0.2], [0.95, -0.38], [0.98, -0.3], [0.62, -0.05], [0.4, 0.5], [-0.85, 0.5]]);
            g.fillRect(-0.5, -0.12, 0.3, 0.17); g.fillRect(-0.6, -0.2, 0.5, 0.1);
            line([[-0.85, 0.12], [-1.0, -0.15], [-0.75, -0.25]], 0.12);
            g.beginPath(); g.arc(0.9, 0.35, 0.1, 0, Math.PI * 2); g.fill(); poly([[0.82, 0.32], [0.9, 0.08], [0.98, 0.32]]);
        },
        coolant: () => {        // a thermometer over waves
            rrect(-0.13, -0.95, 0.26, 1.15, 0.13); g.lineWidth = 0.11; g.stroke();
            g.fillRect(-0.05, -0.45, 0.1, 0.6); g.beginPath(); g.arc(0, 0.3, 0.24, 0, Math.PI * 2); g.fill();
            [-0.7, -0.45, -0.2].forEach((y) => line([[0.2, y], [0.45, y]], 0.09));
            [0.72, 0.95].forEach((y) => { g.beginPath(); g.moveTo(-0.9, y); for (let x = -0.9; x <= 0.9; x += 0.05) g.lineTo(x, y + Math.sin((x + 0.9) * 7) * 0.06); g.lineWidth = 0.09; g.stroke(); });
        },
        fuel: () => {           // a fuel pump: body with a window, hose and nozzle
            rrect(-0.75, -0.85, 0.95, 1.75, 0.1); g.fill();
            g.fillStyle = '#000'; g.fillRect(-0.6, -0.68, 0.65, 0.45); g.fillStyle = '#fff';
            line([[0.2, -0.35], [0.55, -0.35], [0.62, 0.55], [0.82, 0.55], [0.85, -0.45], [0.65, -0.75]], 0.12);
        },
        gearbox: () => {        // a cog
            g.beginPath();
            for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2, r = k % 2 ? 0.66 : 0.9; g.lineTo(Math.cos(a - 0.12) * r, Math.sin(a - 0.12) * r); g.lineTo(Math.cos(a + 0.12) * r, Math.sin(a + 0.12) * r); }
            g.closePath(); g.fill();
            g.fillStyle = '#000'; g.beginPath(); g.arc(0, 0, 0.3, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fff';
        },
        bluetooth: () => line([[-0.5, -0.45], [0.42, 0.42], [-0.02, 0.88], [-0.02, -0.88], [0.42, -0.42], [-0.5, 0.45]], 0.13),
        phone: () => {          // a phone: outline, a dot
            rrect(-0.45, -0.9, 0.9, 1.8, 0.15); g.lineWidth = 0.13; g.stroke();
            g.fillRect(-0.3, -0.7, 0.6, 1.15); g.beginPath(); g.arc(0, 0.68, 0.09, 0, Math.PI * 2); g.fill();
        },
        battery: () => { rrect(-0.85, -0.42, 1.55, 0.84, 0.08); g.lineWidth = 0.12; g.stroke(); g.fillRect(0.72, -0.2, 0.15, 0.4); g.fillRect(-0.7, -0.27, 1.0, 0.54); },
        left: () => poly([[0.5, -0.6], [-0.55, 0], [0.5, 0.6]]),
        right: () => poly([[-0.5, -0.6], [0.55, 0], [-0.5, 0.6]]),
        up: () => poly([[-0.6, 0.5], [0, -0.55], [0.6, 0.5]]),
        down: () => poly([[-0.6, -0.5], [0, 0.55], [0.6, -0.5]]),
        warning: () => {
            g.lineJoin = 'round'; line([[0, -0.9], [0.95, 0.8], [-0.95, 0.8]], 0.14, true);
            g.fillRect(-0.07, -0.4, 0.14, 0.65); g.fillRect(-0.07, 0.4, 0.14, 0.15);
        },
    };
    const iconOf = {};
    Object.keys(icons).forEach((n) => { iconOf[icons[n]] = n; });
    const adv = [];
    chars.forEach((s, i) => {
        const x0 = (i % cols) * cw, y0 = Math.floor(i / cols) * ch;
        g.save();
        if (iconOf[s]) {
            g.translate(x0 + cw / 2, y0 + ch / 2); g.scale(U, U); g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
            DRAW[iconOf[s]]();
            adv.push(1);
        } else {
            // a glyph wider than its cell (m, M, W) is squeezed to fit it
            const w = g.measureText(s).width, k = Math.min(1, (cw - 4) / w);
            g.translate(x0 + cw / 2, y0 + ch * 0.8); g.scale(k, 1); g.fillText(s, 0, 0);
            adv.push(Math.min(w, cw - 4) / cw);
        }
        g.restore();
    });
    const W = cw * cols, H = ch * arg.rows, out = new Array(W * H).fill(0);
    if (K === 1) {
        const d = g.getImageData(0, 0, W, H).data;
        for (let i = 0; i < W * H; i++) out[i] = d[i * 4];
    } else {
        // a signed distance field, cell by cell: each glyph lies inside its own cell
        const CW = cw * K, CH = ch * K, INF = 1e20;
        const edt1 = (f, n) => {            // squared distance transform of a line (Felzenszwalb & Huttenlocher)
            const d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
            let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
            for (let q = 1; q < n; q++) {
                let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
                while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
                k++; v[k] = q; z[k] = s; z[k + 1] = INF;
            }
            k = 0;
            for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
            return d;
        };
        const edt = (grid) => {             // grid: 0 at the feature, INF elsewhere -> squared distances
            const col = new Float64Array(CH), row = new Float64Array(CW);
            for (let x = 0; x < CW; x++) { for (let y = 0; y < CH; y++) col[y] = grid[y * CW + x]; const r = edt1(col, CH); for (let y = 0; y < CH; y++) grid[y * CW + x] = r[y]; }
            for (let y = 0; y < CH; y++) { for (let x = 0; x < CW; x++) row[x] = grid[y * CW + x]; const r = edt1(row, CW); for (let x = 0; x < CW; x++) grid[y * CW + x] = r[x]; }
            return grid;
        };
        chars.forEach((s, i) => {
            const x0 = (i % cols) * CW, y0 = Math.floor(i / cols) * CH;
            const d = g.getImageData(x0, y0, CW, CH).data;
            const inside = new Float64Array(CW * CH), outside = new Float64Array(CW * CH);
            for (let j = 0; j < CW * CH; j++) { const on = d[j * 4] > 127; outside[j] = on ? 0 : INF; inside[j] = on ? INF : 0; }
            edt(outside); edt(inside);
            for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
                // the atlas pixel's centre in the large drawing
                const X = Math.min(CW - 1, Math.round((x + 0.5) * K - 0.5)), Y = Math.min(CH - 1, Math.round((y + 0.5) * K - 0.5)), j = Y * CW + X;
                const dist = (Math.sqrt(outside[j]) - Math.sqrt(inside[j])) / K;       // atlas px, + outside the glyph
                out[(Math.floor(i / cols) * ch + y) * W + (i % cols) * cw + x] = Math.max(0, Math.min(255, Math.round((0.5 - dist / (2 * arg.spread)) * 255)));
            }
        });
    }
    // the advances: one pixel each, at the start of the last row
    adv.forEach((a, i) => { out[ch * (arg.rows - 1) * W + i] = Math.round(Math.min(1, a) * 255); });
    return { w: W, h: H, px: out };
}
function wad(w, h, channels, px) {
    const head = Buffer.alloc(12);
    head.write('SWCA', 0, 'latin1');
    head.writeUInt16LE(w, 4); head.writeUInt16LE(h, 6); head[8] = channels;
    return Buffer.concat([head, zlib.gzipSync(Buffer.from(px), { level: 9 })]);
}

(async () => {
    const font = fs.readFileSync(FONT).toString('base64');
    const b = await chromium.launch();
    const p = await b.newPage();
    await p.setContent('<style>@font-face { font-family: ArtFont; src: url(data:font/ttf;base64,' + font + '); }</style><p style="font-family:ArtFont">0</p>');
    await p.evaluate(() => document.fonts.ready);
    const arg = { chars: CHARS, cw: CELL_W, ch: CELL_H, cols: COLS, rows: ATLAS.rows, icons: ICONS };
    const gl = await p.evaluate(drawGlyphs, arg);
    fs.writeFileSync(path.join(OUT, 'glyphs.wad'), wad(gl.w, gl.h, 1, gl.px));
    console.log('glyphs.wad', gl.w + 'x' + gl.h, fs.statSync(path.join(OUT, 'glyphs.wad')).size, 'bytes');
    const sd = await p.evaluate(drawGlyphs, Object.assign({ scale: SDF_SCALE, spread: SDF_SPREAD }, arg));
    fs.writeFileSync(path.join(OUT, 'glyphs-sdf.wad'), wad(sd.w, sd.h, 1, sd.px));
    console.log('glyphs-sdf.wad', sd.w + 'x' + sd.h, fs.statSync(path.join(OUT, 'glyphs-sdf.wad')).size, 'bytes');
    await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
