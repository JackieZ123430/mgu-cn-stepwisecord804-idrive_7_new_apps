'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * art.js - reads the artwork tools/make_cluster_art.js drew (apps/swc_cluster/*.wad).
 *
 *   load(file) -> { w, h, channels, px: Buffer }      throws on a file that isn't one
 *
 * A .wad: "SWCA", u16 w, u16 h, u8 channels (1 or 4), 3 bytes 0, then the pixels gzipped.
 */
const fs = require('fs');
const zlib = require('zlib');

function load(file) {
    const b = fs.readFileSync(file);
    if (b.length < 12 || b.toString('latin1', 0, 4) !== 'SWCA') throw new Error(file + ': not a cluster artwork file');
    const w = b.readUInt16LE(4), h = b.readUInt16LE(6), channels = b[8];
    if (!(channels === 1 || channels === 4) || !w || !h) throw new Error(file + ': bad header');
    const px = zlib.gunzipSync(b.slice(12));
    if (px.length !== w * h * channels) throw new Error(file + ': ' + px.length + ' bytes, ' + (w * h * channels) + ' expected');
    return { w, h, channels, px };
}

module.exports = { load };
