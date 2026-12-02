'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * build_designer.js - puts the Cluster designer into one page, docs/designer.html: tools/designer/* with the app's
 * own theme.js, art2d.js, layout.js and shaders.js (so it draws as the car does), the glyph atlases and the built-in
 * designs.
 *
 *   node tools/build_designer.js [out.html]
 *
 * Run it again after changing the app's theme code, shaders, glyphs or built-in designs (tests/test_cluster.js
 * fails while docs/designer.html is out of date).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..'), APP = path.join(ROOT, 'apps', 'swc_cluster'), D = path.join(__dirname, 'designer');
const read = (f) => fs.readFileSync(f, 'utf8');

function build() {
    const themes = {};
    fs.readdirSync(path.join(APP, 'themes')).filter((f) => f.endsWith('.json')).sort((a, b) => (a === 'classic.json' ? -1 : b === 'classic.json' ? 1 : a < b ? -1 : 1))
        .forEach((f) => { themes[f.replace(/\.json$/, '')] = JSON.parse(read(path.join(APP, 'themes', f))); });
    const data = { glyphs: fs.readFileSync(path.join(APP, 'glyphs.wad')).toString('base64'),
        sdf: fs.readFileSync(path.join(APP, 'glyphs-sdf.wad')).toString('base64'), themes };
    // (</script> can't appear inside the inlined code)
    const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
    const modules = ['theme.js', 'art2d.js', 'layout.js', 'shaders.js'].map((f) => '/* apps/swc_cluster/' + f + ' */\n' + read(path.join(APP, f))).join('\n')
        + '\nwindow.SWC_DATA = ' + JSON.stringify(data) + ';\n';
    return read(path.join(D, 'designer.html'))
        .replace('/*@CSS@*/', () => read(path.join(D, 'designer.css')))
        .replace('/*@MODULES@*/', () => safe(modules))
        .replace('/*@DESIGNER@*/', () => safe(read(path.join(D, 'designer.js'))));
}

if (require.main === module) {
    const out = process.argv[2] || path.join(ROOT, 'docs', 'designer.html');
    const html = build();
    fs.writeFileSync(out, html);
    console.log(out + ': ' + Math.round(html.length / 1024) + ' KB');
}

module.exports = { build };
