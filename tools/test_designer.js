'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * test_designer.js - the designer page (docs/designer.html) in Chromium: it loads without errors, draws, selects and
 * drags a piece, edits a field, switches designs, and what it saves is a theme file the app reads without problems.
 * Development only (needs Playwright with Chromium).
 *
 *   node tools/test_designer.js [screenshot.png]
 */
const path = require('path');
const { chromium } = require('playwright');
const T = require('../apps/swc_cluster/theme');

(async () => {
    const errors = [];
    const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto('file://' + path.join(__dirname, '..', 'docs', 'designer.html'));
    await p.waitForFunction(() => window.SwcDesigner && window.SwcDesigner.compiled);
    await p.waitForTimeout(500);
    const check = (c, msg) => { if (!c) throw new Error(msg); console.log('ok   ' + msg); };
    check(!(await p.textContent('#glerror')), 'no WebGL error');
    // the canvas isn't empty: some pixels are bright (dial ticks, numbers)
    const bright = await p.evaluate(() => {
        const c = document.getElementById('cluster'), g = c.getContext('webgl');
        const px = new Uint8Array(c.width * c.height * 4);
        g.readPixels(0, 0, c.width, c.height, g.RGBA, g.UNSIGNED_BYTE, px);
        let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] > 200) n++;
        return n;
    });
    check(bright > 5000, 'draws (' + bright + ' bright pixels)');
    const pieces0 = await p.evaluate(() => window.SwcDesigner.raw.pieces.length);
    check(pieces0 >= 5, 'the Classic design loaded: ' + pieces0 + ' pieces');
    // click the rev counter (right dial centre 1530, 360 in cluster px), drag it 100 px left
    const box = await p.locator('#cluster').boundingBox(), k = box.width / 1920;
    await p.mouse.move(box.x + 1530 * k, box.y + 200 * k);
    await p.mouse.down();
    await p.mouse.move(box.x + 1430 * k, box.y + 200 * k, { steps: 5 });
    await p.mouse.up();
    const moved = await p.evaluate(() => window.SwcDesigner.raw.pieces[1]);
    check(moved.value === 'rpm' && Math.abs(moved.x - 1430) <= 2, 'select and drag: the rev counter at x ' + moved.x);
    check(await p.isVisible('#selbox'), 'the selection shows');
    // edit a colour field of the selected dial
    await p.evaluate(() => { const el = document.getElementById('f-needleColor'); el.value = '#00ff00'; el.dispatchEvent(new Event('input')); });
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces[1].needleColor)) === '#00ff00', 'edit: needle colour');
    // saved text: a theme the app reads without problems, the edits in it
    const saved = JSON.parse(await p.evaluate(() => window.SwcDesigner.exportText()));
    const r = T.normalize(saved);
    check(r.problems.length === 0, 'the saved file has no problems');
    check(saved.pieces[1].needleColor === '#00ff00' && Math.abs(saved.pieces[1].x - 1430) <= 2, 'the saved file has the edits');
    // switch to Track (accept the confirm), add a bar
    await p.selectOption('#template', 'track');
    await p.waitForTimeout(200);
    check(await p.isVisible('#ask') && (await p.evaluate(() => window.SwcDesigner.raw.name)) === 'Classic', 'asks before replacing the design');
    await p.click('#ask-yes');
    await p.waitForTimeout(200);
    check((await p.evaluate(() => window.SwcDesigner.raw.name)) === 'Track', 'start from Track');
    await p.click('#add-bar');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.slice(-1)[0].type)) === 'bar', 'add a bar');
    await p.selectOption('#template', 'centre-minimal');
    await p.click('#ask-yes');
    await p.waitForTimeout(300);
    check((await p.evaluate(() => document.getElementById('cluster').width)) === 1088, 'a map-window design: 1088 px wide');
    await p.selectOption('#template', 'classic');
    await p.click('#ask-yes');
    await p.waitForTimeout(300);
    // Copy without clipboard rights: the text is shown to copy by hand
    await p.click('#copy');
    await p.waitForTimeout(300);
    // the Cockpit: a map window, the map shown in it (made up), arcs; one map window a design
    await p.selectOption('#template', 'cockpit');
    await p.click('#ask-yes');
    await p.waitForTimeout(300);
    const cock = await p.evaluate(() => ({ map: window.SwcDesigner.compiled.map, arcs: window.SwcDesigner.raw.pieces.filter((x) => x.type === 'arc').length }));
    check(cock.map && cock.map.w === 900 && cock.map.src_h === 480 && cock.arcs === 2, 'Cockpit: map window ' + JSON.stringify(cock.map));
    const mapPx = await p.evaluate(() => {
        const c = document.getElementById('cluster'), g = c.getContext('webgl'), m = window.SwcDesigner.compiled.map, px = new Uint8Array(4);
        g.readPixels(Math.round(m.x + m.w / 2), Math.round(c.height - (m.y + m.h * 0.3)), 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
        return Array.from(px);
    });
    check(mapPx[0] + mapPx[1] + mapPx[2] > 60, 'the made-up map shows through the window: ' + mapPx);
    const n0 = await p.evaluate(() => window.SwcDesigner.raw.pieces.length);
    await p.click('#add-map');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.length)) === n0, 'one map window a design');
    await p.click('#add-arc');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.slice(-1)[0].type)) === 'arc', 'add an arc');
    await p.click('#add-shape');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.slice(-1)[0].type)) === 'shape', 'add a shape');
    await p.click('#add-icon');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.slice(-1)[0].type)) === 'icon', 'add an icon');
    check(await p.isVisible('#f-icon'), 'its picture can be picked');
    // a reference picture over the cluster, sized to it, see-through
    await p.setInputFiles('#ref-file', path.join(__dirname, '..', 'docs', 'cluster-sport.png'));
    await p.waitForFunction(() => window.SwcDesigner.ref.on, null, { timeout: 5000 });
    const refBox = await p.evaluate(() => { const r = document.getElementById('refimg').getBoundingClientRect(), c = document.getElementById('cluster').getBoundingClientRect();
        return { w: Math.round(r.width), cw: Math.round(c.width), o: getComputedStyle(document.getElementById('refimg')).opacity }; });
    check(refBox.w === refBox.cw && refBox.o === '0.5', 'a reference picture over the cluster: ' + JSON.stringify(refBox));
    await p.fill('#ref-x', '100'); await p.fill('#ref-opacity', '0.3');
    check((await p.evaluate(() => [window.SwcDesigner.ref.x, window.SwcDesigner.ref.opacity].join())) === '100,0.3', 'moved, more see-through');
    await p.click('#ref-clear');
    check(await p.evaluate(() => document.getElementById('refimg').hidden && document.getElementById('ref-box').hidden), 'and removed');
    await p.selectOption('#template', 'sport');
    if (await p.isVisible('#ask-yes')) await p.click('#ask-yes');
    check((await p.evaluate(() => window.SwcDesigner.raw.pieces.length)) >= 30, 'start from Sport');
    if (process.argv[2]) {          // a clean picture for the README: no export box or note left from the steps above
        await p.evaluate(() => { document.getElementById('export').hidden = true; document.getElementById('note').textContent = ''; });
        await p.screenshot({ path: process.argv[2] });
    }
    check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await b.close();
    console.log('\nall passed');
})().catch((e) => { console.error('FAIL ' + (e.message || e)); process.exit(1); });
