'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * bm3_table.js - the bootmod3 memory reference (docs/bm3-memory/bm3-memory.json, MIT) made into what people and the
 * apps read:
 *   docs/bm3-memory/README.md        the table, readable on GitHub
 *   apps/swc_flex/bm3_blocks.js      the marker and the control block per build (Flex Fuel's finder)
 *
 *   node tools/bm3_table.js           writes both
 *   node tools/bm3_table.js --check   exits 1 when either is out of date with the JSON (tests/test_flex.js)
 *
 * validate(data) -> [problems]       the JSON's shape: what the tests and a contribution are checked against
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const JSON_FILE = path.join(ROOT, 'docs', 'bm3-memory', 'bm3-memory.json');
const README = path.join(ROOT, 'docs', 'bm3-memory', 'README.md');
const BLOCKS_JS = path.join(ROOT, 'apps', 'swc_flex', 'bm3_blocks.js');
const HEX = /^0x[0-9A-F]+$/;
const STATUSES = ['confirmed', 'likely', 'candidate'];
const FAMILIES = ['MEVD17', 'MG1'];

function validate(d) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(why); };
    need(d && d.schema === 1, 'schema 1');
    need(d.marker && HEX.test(d.marker.address) && d.marker.size > 0, 'marker: address (0x..., upper case) and size');
    need(Array.isArray(d.layouts) && d.layouts.length, 'layouts');
    const builds = {};
    (d.layouts || []).forEach((l, i) => {
        need(HEX.test(l.base), 'layout ' + (i + 1) + ': base as 0x... (upper case)');
        need(FAMILIES.indexOf(l.family) >= 0, 'layout ' + (i + 1) + ': family one of ' + FAMILIES.join(', '));
        need(Array.isArray(l.builds) && l.builds.length && l.builds.every((b) => /^[A-Z0-9]{6,}$/.test(b)), 'layout ' + (i + 1) + ': builds');
        (l.builds || []).forEach((b) => { need(!builds[b], 'build ' + b + ' in two layouts'); builds[b] = true; });
        need(!!l.source, 'layout ' + (i + 1) + ': source');
    });
    (d.fields || []).forEach((f, i) => {
        const w = 'field ' + (i + 1) + ' (' + f.name + ')';
        need(HEX.test(f.offset) && parseInt(f.offset, 16) < 0x400, w + ': offset 0x... within the block (< 0x400)');
        need(Number.isInteger(f.size) && f.size >= 1 && f.size <= 64, w + ': size 1-64');
        need(!!f.type && !!f.name, w + ': type and name');
        need(STATUSES.indexOf(f.status) >= 0, w + ': status one of ' + STATUSES.join(', '));
        need(Array.isArray(f.families) && f.families.length && f.families.every((x) => FAMILIES.indexOf(x) >= 0), w + ': families');
        need(!!f.source, w + ': source');
        need(f.status === 'confirmed' || (Array.isArray(f.builds) && f.builds.length && !!f.seen), w + ': a ' + f.status + ' field says on which builds and what was seen');
    });
    return out;
}

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/\|/g, '\\|');

function readme(d) {
    const L = [];
    L.push('# ' + d.title, '');
    L.push(d.about, '');
    L.push('**Data:** [`bm3-memory.json`](bm3-memory.json) (this page is made from it: `node tools/bm3_table.js`).  ');
    L.push('**License:** ' + d.license, '');
    L.push('## Finding your build', '');
    L.push('bootmod3 keeps a marker at **`' + d.marker.address + '`** (' + d.marker.size + ' bytes): ' + d.marker.format, '');
    L.push('Read it with `' + d.marker.read + '`. The build token\'s first characters name the layout below.', '');
    L.push('| Control block | DME | Builds |', '|---|---|---|');
    d.layouts.forEach((l) => L.push('| `' + l.base + '` | ' + l.family + ' | ' + l.builds.map((b) => '`' + b + '`').join(' ') + ' |'));
    L.push('');
    L.push('## Fields', '');
    L.push('Offsets are from the control block. ' + Object.keys(d.statuses).map((k) => '**' + k + '**: ' + d.statuses[k]).join('; ') + '.', '');
    L.push('| Offset | Size | Type | Name | Unit | DME | Status | Seen | Source |', '|---|---|---|---|---|---|---|---|---|');
    d.fields.slice().sort((a, b) => parseInt(a.offset, 16) - parseInt(b.offset, 16)).forEach((f) => {
        L.push('| `+' + f.offset + '` | ' + f.size + ' | ' + esc(f.type) + ' | ' + esc(f.name) + (f.notes ? ' (' + esc(f.notes) + ')' : '') + ' | ' + esc(f.unit) + ' | '
            + f.families.join(', ') + ' | ' + f.status + ' | ' + esc((f.builds ? f.builds.join(', ') + ': ' : '') + (f.seen || '')) + ' | ' + esc(f.source) + ' |');
    });
    L.push('');
    L.push('## Adding what you found', '');
    L.push('1. Read only (UDS `23`). Note your build (the marker\'s token), your car and DME, the offset, the bytes and what');
    L.push('   bootmod3\'s app showed at the same moment (its *Active channels list* has the channel names).');
    L.push('2. A field is **confirmed** once it follows the value it\'s named for through a change: a fill-up for ethanol, a map');
    L.push('   switch for the map, warming up for temperatures. Until then it is **likely** or a **candidate**.');
    L.push('3. Edit `bm3-memory.json` (a new layout, or a field with `builds`, `seen` and `source`), run');
    L.push('   `node tools/bm3_table.js`, and open a pull request. `node tests/test_flex.js` checks the file.');
    L.push('');
    L.push('Flex Fuel (`apps/swc_flex`) reads the marker and these blocks to find a car\'s ethanol value, read-only: its Find');
    L.push('page shows the build, the block and the places that match.');
    return L.join('\n') + '\n';
}

function blocksJs(d) {
    const rows = d.layouts.map((l) => '    { base: ' + l.base + ', roms: [' + l.builds.map((b) => '"' + b + '"').join(', ') + '] },').join('\n');
    return `// SPDX-License-Identifier: MIT
/**
 * bm3_blocks.js - where bootmod3's CustomROM keeps its own control block in the DME's memory, per bootmod3 build
 * (the ROM token in its marker). MADE BY tools/bm3_table.js FROM docs/bm3-memory/bm3-memory.json: edit that.
 * The layouts are from "BM3 Live" by ezl0l (idrive7-apps PR #29) as kept in cauliflowermossgrape/idrive7-apps
 * apps/live_adjustments/bm3_profiles.js (MIT License, Copyright (c) 2026 cauliflowermossgrape): there the map switch
 * is at the block + 0x006. Protocol address metadata only; a listed build is not a compatibility certification.
 *
 *   MARKER   where bootmod3 keeps its marker ("BM3_" ... the ROM token), 255 bytes
 *   BLOCKS   [{ base, roms }]: a build's control block starts at base
 *   baseOf(rom) -> the block's base for a build (a token that starts with a listed ROM), or null
 */
const MARKER = ${d.marker.address};
const BLOCK_SIZE = 0x400;     // read to find the ethanol value in: the known controls sit in its first 0x120 bytes
const BLOCKS = [
${rows}
];

function baseOf(rom) {
    const t = String(rom || '');
    const hit = BLOCKS.filter((b) => b.roms.some((r) => t.indexOf(r) === 0))[0];
    return hit ? hit.base : null;
}

module.exports = { MARKER, BLOCK_SIZE, BLOCKS, baseOf };
`;
}

if (require.main === module) {
    const d = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'));
    const problems = validate(d);
    if (problems.length) { console.error('bm3-memory.json:\n  ' + problems.join('\n  ')); process.exit(1); }
    const want = [[README, readme(d)], [BLOCKS_JS, blocksJs(d)]];
    if (process.argv.indexOf('--check') >= 0) {
        const stale = want.filter(([f, s]) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== s).map(([f]) => path.relative(ROOT, f));
        if (stale.length) { console.error('out of date: ' + stale.join(', ') + ': run node tools/bm3_table.js'); process.exit(1); }
        console.log('bm3 table: up to date');
    } else {
        want.forEach(([f, s]) => fs.writeFileSync(f, s));
        console.log('wrote ' + want.map(([f]) => path.relative(ROOT, f)).join(', '));
    }
}

module.exports = { validate, readme, blocksJs };
