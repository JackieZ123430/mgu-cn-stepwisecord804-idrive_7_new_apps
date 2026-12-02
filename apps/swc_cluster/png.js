'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * png.js - a design's pictures (image pieces: a PNG as a data: URL, as the designer writes them) read on the car.
 *
 *   decode(buffer) -> { w, h, px: Uint8Array straight RGBA }      throws on what it can't read
 *   fromDataUrl(src) -> the same, or null for anything but a base64 PNG
 *
 * Non-interlaced PNGs of any colour type, 1-16 bits (16-bit channels keep their top byte). The designer saves
 * every picture as 8-bit RGBA. Node 8 (zlib).
 */
const zlib = require('zlib');

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_PX = 1920 * 1080;

function decode(b) {
    if (b.length < 8 || SIG.some((v, i) => b[i] !== v)) throw new Error('not a PNG');
    let o = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, pal = null, trns = null;
    const idat = [];
    while (o + 8 <= b.length) {
        const len = b.readUInt32BE(o), kind = b.toString('latin1', o + 4, o + 8), data = b.slice(o + 8, o + 8 + len);
        if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
        else if (kind === 'PLTE') pal = data;
        else if (kind === 'tRNS') trns = data;
        else if (kind === 'IDAT') idat.push(data);
        else if (kind === 'IEND') break;
        o += 12 + len;
    }
    if (!w || !h || w * h > MAX_PX) throw new Error('PNG size ' + w + 'x' + h + ': up to ' + MAX_PX + ' pixels');
    if (interlace) throw new Error('interlaced PNG: save it without interlacing');
    const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
    if (!ch || [1, 2, 4, 8, 16].indexOf(depth) < 0) throw new Error('PNG colour type ' + type + ', ' + depth + ' bits');
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const bpp = Math.max(1, (ch * depth) >> 3), stride = Math.ceil(w * ch * depth / 8);
    if (raw.length < h * (stride + 1)) throw new Error('PNG data cut short');
    const rows = new Uint8Array(h * stride);
    let prev = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), cur = rows.subarray(y * stride, (y + 1) * stride);
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? cur[x - bpp] : 0, up = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
            let v = src[x];
            if (f === 1) v += a;
            else if (f === 2) v += up;
            else if (f === 3) v += (a + up) >> 1;
            else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
            cur[x] = v & 255;
        }
        prev = cur;
    }
    const out = new Uint8Array(w * h * 4);
    // one sample (channel k of pixel x in row y) as 8 bits
    const sample = (y, x, k) => {
        const r = y * stride;
        if (depth === 8) return rows[r + x * ch + k];
        if (depth === 16) return rows[r + (x * ch + k) * 2];
        const per = 8 / depth, i = x * ch + k, byte = rows[r + Math.floor(i / per)], sh = 8 - depth * (i % per + 1);
        const v = (byte >> sh) & ((1 << depth) - 1);
        return type === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
    };
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (type === 3) {
                const k = sample(y, x, 0);
                out[i] = pal ? pal[k * 3] : 0; out[i + 1] = pal ? pal[k * 3 + 1] : 0; out[i + 2] = pal ? pal[k * 3 + 2] : 0;
                out[i + 3] = trns && k < trns.length ? trns[k] : 255;
            } else if (ch <= 2) {
                const g = sample(y, x, 0);
                out[i] = out[i + 1] = out[i + 2] = g; out[i + 3] = ch === 2 ? sample(y, x, 1) : 255;
            } else {
                out[i] = sample(y, x, 0); out[i + 1] = sample(y, x, 1); out[i + 2] = sample(y, x, 2); out[i + 3] = ch === 4 ? sample(y, x, 3) : 255;
            }
        }
    }
    return { w, h, px: out };
}

function fromDataUrl(src) {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(src || ''));
    if (!m) return null;
    return decode(Buffer.from(m[1].replace(/\s+/g, ''), 'base64'));
}

module.exports = { decode, fromDataUrl };
