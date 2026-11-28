'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * make_cluster_art.js - draws Cluster's glyph atlas once, on a computer, into apps/swc_cluster/glyphs.wad (r8): every
 * text on the cluster (readouts, dial numbers, captions) is drawn from it by the shaders. The head unit has no font
 * renderer, and pixels sent once cost the cluster nothing per frame. The dials themselves are drawn by a shader.
 *
 *   node tools/make_cluster_art.js          (needs Playwright with Chromium, and the DejaVu Sans Bold font)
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
// the glyphs, one fixed cell each, COLS to a row (the string and the grid: apps/swc_cluster/layout.js)
const { CHARS, ATLAS } = require('../apps/swc_cluster/layout');
const CELL_W = ATLAS.cellW, CELL_H = ATLAS.cellH, COLS = ATLAS.cols;      // 32 x 64 = 2048: the renderer's widest

/* Runs in the page: the glyph atlas, white on black, each glyph centred in its cell, cols cells to a row; returns
 * coverage (r8). */
function drawGlyphs(arg) {
    const chars = Array.from(arg.chars), cw = arg.cw, ch = arg.ch, cols = arg.cols;
    const c = document.createElement('canvas');
    c.width = cw * cols; c.height = ch * Math.ceil(chars.length / cols);
    const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = 'bold ' + Math.round(ch * 0.74) + 'px ArtFont';
    chars.forEach((s, i) => {
        // a glyph wider than its cell (m, M, W) is squeezed to fit it
        const w = g.measureText(s).width, k = Math.min(1, (cw - 4) / w);
        g.save(); g.translate((i % cols) * cw + cw / 2, Math.floor(i / cols) * ch + ch * 0.8); g.scale(k, 1); g.fillText(s, 0, 0); g.restore();
    });
    const d = g.getImageData(0, 0, c.width, c.height).data, out = [];
    for (let i = 0; i < d.length; i += 4) out.push(d[i]);
    return { w: c.width, h: c.height, px: out };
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
    const gl = await p.evaluate(drawGlyphs, { chars: CHARS, cw: CELL_W, ch: CELL_H, cols: COLS });
    fs.writeFileSync(path.join(OUT, 'glyphs.wad'), wad(gl.w, gl.h, 1, gl.px));
    console.log('glyphs.wad', gl.w + 'x' + gl.h, fs.statSync(path.join(OUT, 'glyphs.wad')).size, 'bytes');
    await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
