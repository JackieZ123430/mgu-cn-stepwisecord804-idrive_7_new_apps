'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * make_cluster_art.js - draws Cluster's artwork once, on a computer, into apps/swc_cluster/*.wad: the dial faces
 * (600 x 600 RGBA) and the glyph atlas for its readouts (r8). The head unit has no font renderer, and pixels sent
 * once cost the cluster nothing per frame.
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
const SIZE = 600;
// the glyphs of the readouts, one fixed cell each: apps/swc_cluster/cluster.js has the same string
const CHARS = '0123456789 -/PRNDMSkmhpFUELCOAT';
const CELL_W = 64, CELL_H = 96;       // 31 cells x 64 = 1984: under the renderer's 2048

const FACES = [
    { name: 'face_kmh260', max: 260, minor: 10, major: 20, label: 20, div: 1, unit: 'km/h' },
    { name: 'face_kmh330', max: 330, minor: 10, major: 30, label: 30, div: 1, unit: 'km/h' },
    { name: 'face_mph160', max: 160, minor: 5, major: 20, label: 20, div: 1, unit: 'MPH' },
    { name: 'face_mph200', max: 200, minor: 10, major: 20, label: 20, div: 1, unit: 'MPH' },
    { name: 'face_rpm6', max: 6000, minor: 250, major: 1000, label: 1000, div: 1000, unit: '×1000 rpm' },
    { name: 'face_rpm7', max: 7000, minor: 250, major: 1000, label: 1000, div: 1000, unit: '×1000 rpm' },
    { name: 'face_rpm8', max: 8000, minor: 250, major: 1000, label: 1000, div: 1000, unit: '×1000 rpm' },
    { name: 'face_rpm9', max: 9000, minor: 500, major: 1000, label: 1000, div: 1000, unit: '×1000 rpm' },
];

/* Runs in the page: a dial face, its sweep -135 to +135 degrees (0 straight up, clockwise), as in needle.js. */
function drawFace(arg) {
    const f = arg.f, size = arg.size;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d'), m = size / 2;
    const rad = (deg) => (deg - 90) * Math.PI / 180;
    const angle = (v) => -135 + 270 * v / f.max;
    const disc = g.createRadialGradient(m, m, 0, m, m, m);
    disc.addColorStop(0, 'rgba(16,20,28,0.96)');
    disc.addColorStop(1, 'rgba(6,8,12,0.96)');
    g.fillStyle = disc;
    g.beginPath(); g.arc(m, m, m * 0.965, 0, 2 * Math.PI); g.fill();
    g.strokeStyle = '#7d8699'; g.lineWidth = size * 0.007;
    g.beginPath(); g.arc(m, m, m * 0.955, 0, 2 * Math.PI); g.stroke();
    g.lineCap = 'round';
    for (let v = 0; v <= f.max + 1e-6; v += f.minor) {
        const major = Math.abs(v / f.major - Math.round(v / f.major)) < 1e-6;
        const a = rad(angle(v)), r0 = m * (major ? 0.79 : 0.86), r1 = m * 0.92;
        g.strokeStyle = major ? '#ffffff' : '#aeb5c4';
        g.lineWidth = size * (major ? 0.011 : 0.005);
        g.beginPath(); g.moveTo(m + Math.cos(a) * r0, m + Math.sin(a) * r0); g.lineTo(m + Math.cos(a) * r1, m + Math.sin(a) * r1); g.stroke();
    }
    g.fillStyle = '#ffffff';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    // three-digit labels (speed) smaller, so 120 and 140 at the top don't touch
    const wide = String(Math.round(f.max / f.div)).length >= 3;
    g.font = 'bold ' + Math.round(size * (wide ? 0.052 : 0.07)) + 'px ArtFont';
    for (let v = 0; v <= f.max + 1e-6; v += f.label) {
        const a = rad(angle(v)), r = m * (wide ? 0.66 : 0.64);
        g.fillText(String(Math.round(v / f.div)), m + Math.cos(a) * r, m + Math.sin(a) * r);
    }
    g.fillStyle = '#98a1b3';
    g.font = 'bold ' + Math.round(size * 0.04) + 'px ArtFont';
    g.fillText(f.unit, m, m + m * 0.42);
    return Array.from(g.getImageData(0, 0, size, size).data);
}

/* Runs in the page: the glyph atlas, white on black, each glyph centred in its cell; returns coverage (r8). */
function drawGlyphs(arg) {
    const chars = arg.chars, cw = arg.cw, ch = arg.ch;
    const c = document.createElement('canvas');
    c.width = cw * chars.length; c.height = ch;
    const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = 'bold ' + Math.round(ch * 0.74) + 'px ArtFont';
    chars.split('').forEach((s, i) => {
        // a glyph wider than its cell (m, M) is squeezed to fit it
        const w = g.measureText(s).width, k = Math.min(1, (cw - 4) / w);
        g.save(); g.translate(i * cw + cw / 2, ch * 0.8); g.scale(k, 1); g.fillText(s, 0, 0); g.restore();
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
    for (const f of FACES) {
        const px = await p.evaluate(drawFace, { f, size: SIZE });
        const file = path.join(OUT, f.name + '.wad');
        fs.writeFileSync(file, wad(SIZE, SIZE, 4, px));
        console.log(f.name + '.wad', fs.statSync(file).size, 'bytes');
    }
    const gl = await p.evaluate(drawGlyphs, { chars: CHARS, cw: CELL_W, ch: CELL_H });
    fs.writeFileSync(path.join(OUT, 'glyphs.wad'), wad(gl.w, gl.h, 1, gl.px));
    console.log('glyphs.wad', gl.w + 'x' + gl.h, fs.statSync(path.join(OUT, 'glyphs.wad')).size, 'bytes');
    await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
