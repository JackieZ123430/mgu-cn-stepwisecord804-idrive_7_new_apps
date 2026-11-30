'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Checks every app in apps/ (not the kit's own apps: their tests are in kit/tools/test_*.js).
 *
 *   node tests/test_apps.js              # every app
 *   node tests/test_apps.js swc_flex     # just one
 *
 * Per app:
 *   1. app.json: the fields the build and the MGU Store need, the id matches its folder and has
 *      this repository's prefix, the repository's licence, a loggingId no other app uses (ours or
 *      the known ones of other repositories), setting keys unique.
 *   2. every .js file in the app's folder parses on this Node (run it on Node 8, the head unit's,
 *      to catch syntax the car can't run).
 *   3. builds (python3 kit/tools/build.py <id> --preview-only, no SDK needed), and the package
 *      carries LICENSE and LICENSE.MIT.
 *   4. runs on the stubbed head unit with demo data (kit/tools/preview.js): it must draw a frame
 *      and not crash.
 *
 * Written for Node 8 (no optional chaining, no fs recursive mkdir).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APPS = path.join(ROOT, 'apps');
const PREFIX = 'swc_';
// loggingIds of the apps in cauliflowermossgrape/idrive7-apps, hexlay/idrive7-system-monitor,
// robertnisipeanu/mgu-store and robertnisipeanu/idrive-apps (they show up in the same system log)
const TAKEN_LOGGING_IDS = ['OA93', 'OA94', 'OA95', 'OA96', 'OA97', 'OA98', 'OA99', 'OA9A', 'OA9B', 'OA9C', 'OA9D',
    'OA9E', 'OA9F', 'OAA0', 'OAA1', 'OAA2', 'OAA3', 'OAA4', 'OASM', 'STOR', 'WOCA'];
const HMIS = ['ID7', 'ID8'];
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

let failures = 0;
function ok(name) { console.log('ok   ' + name); }
function fail(name, why) { failures++; console.log('FAIL ' + name + '\n     ' + String(why).split('\n').join('\n     ')); }
function check(name, fn) {
    try { fn(); ok(name); } catch (e) { fail(name, e && e.message || e); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const only = process.argv.slice(2);
const ids = fs.readdirSync(APPS)
    .filter((d) => fs.existsSync(path.join(APPS, d, 'app.json')))
    .filter((d) => !only.length || only.indexOf(d) >= 0)
    .sort();
assert(ids.length, 'no apps found' + (only.length ? ': ' + only.join(', ') : ''));

const specs = {};
ids.forEach((id) => {
    check(id + ': app.json', () => {
        const spec = specs[id] = JSON.parse(fs.readFileSync(path.join(APPS, id, 'app.json'), 'utf8'));
        assert(spec.id === id, 'id "' + spec.id + '" is not its folder\'s name "' + id + '"');
        assert(id.indexOf(PREFIX) === 0, 'id must start with "' + PREFIX + '" (app ids are global on the head unit)');
        assert(/^[a-z][a-z0-9_]*$/.test(id), 'id: lower case letters, digits and _ only');
        assert(typeof spec.title === 'string' && spec.title.trim(), 'no title');
        assert(typeof spec.description === 'string' && spec.description.trim(), 'no description');
        assert(/^\d+\.\d+\.\d+$/.test(spec.version || ''), 'version must be x.y.z, not "' + spec.version + '"');
        assert(/^[A-Z0-9]{4}$/.test(spec.loggingId || ''), 'loggingId must be 4 capital letters or digits');
        assert(TAKEN_LOGGING_IDS.indexOf(spec.loggingId) < 0, 'loggingId ' + spec.loggingId + ' is used by another repository\'s app');
        assert(Array.isArray(spec.mguHmi) && spec.mguHmi.length && spec.mguHmi.every((h) => HMIS.indexOf(h) >= 0),
            'mguHmi must list the head units it is for: ' + JSON.stringify(HMIS));
        assert(Array.isArray(spec.screens) && spec.screens.length, 'no screens');
        const names = spec.screens.map((s) => s.name);
        assert(names.length === new Set(names).size, 'screen names repeat');
        const keys = (spec.settings || []).map((s) => s.key);
        assert(keys.length === new Set(keys).size, 'setting keys repeat: ' + keys.filter((k, i) => keys.indexOf(k) !== i).join(', '));
        (spec.settings || []).forEach((s) => {
            if (s.type === 'choice') assert((s.options || []).some((o) => o[0] === s.default), 'setting ' + s.key + ': default is not one of its options');
            if (s.type === 'number' && s.steps) assert(s.steps.indexOf(s.default) >= 0, 'setting ' + s.key + ': default is not one of its steps');
        });
        // the repository's licence, or MIT with the app's own LICENSE (Flex Fuel, also in cauliflowermossgrape/idrive7-apps)
        const ownLicense = path.join(APPS, id, 'LICENSE');
        assert(spec.license === 'GPL-3.0-or-later' || (spec.license === 'MIT' && fs.existsSync(ownLicense) && /^MIT License/.test(fs.readFileSync(ownLicense, 'utf8'))),
            'license must be "GPL-3.0-or-later" (the repository\'s, LICENSE), or "MIT" with apps/' + id + '/LICENSE');
        assert(fs.existsSync(path.join(APPS, id, 'main.js')), 'no main.js');
        // the Store's build downloads only mgu-repo.json's "shared" files, without kit/tools/make_icon.js: an
        // app brings its own icon (node kit/tools/make_icon.js <glyph> apps/<id>/icon.png); the Store lists it too
        const icon = path.join(APPS, id, 'icon.png');
        assert(fs.existsSync(icon), 'no icon.png (make one: node kit/tools/make_icon.js "' + (spec.iconGlyph || '') + '" apps/' + id + '/icon.png)');
        const png = fs.readFileSync(icon);
        assert(png.readUInt32BE(16) === 140 && png.readUInt32BE(20) === 140, 'icon.png must be 140 x 140');
        assert(png.length <= 128 * 1024, 'icon.png over 128 KiB (the Store\'s limit)');
    });
});

check('mgu-repo.json leaves each app its own requires', () => {
    // the Store takes a field from mgu-repo.json's apps entry before the app's own app.json (mgu-updater
    // sources.js pick()): a "requires" there would replace every app's, e.g. Cluster's cluster-render
    const repo = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-repo.json'), 'utf8'));
    assert(!repo.apps || repo.apps.requires === undefined, 'mgu-repo.json "apps" has "requires": put it in each app.json');
});

check('loggingIds unique across apps/', () => {
    const seen = {};
    Object.keys(specs).forEach((id) => {
        const l = specs[id].loggingId;
        assert(!seen[l], l + ' is used by both ' + seen[l] + ' and ' + id);
        seen[l] = id;
    });
});

ids.forEach((id) => {
    check(id + ': JavaScript parses on Node ' + process.versions.node, () => {
        const files = fs.readdirSync(path.join(APPS, id)).filter((f) => /\.js$/.test(f));
        files.forEach((f) => {
            const r = spawnSync(process.execPath, ['--check', path.join(APPS, id, f)], { encoding: 'utf8' });
            assert(r.status === 0, f + ':\n' + (r.stderr || r.stdout));
        });
    });
});

ids.forEach((id) => {
    if (!specs[id]) return;
    const built = path.join(ROOT, 'dist', id);
    check(id + ': builds (offline preview)', () => {
        const r = spawnSync(PYTHON, [path.join(ROOT, 'kit', 'tools', 'build.py'), id, '--preview-only'], { cwd: ROOT, encoding: 'utf8' });
        assert(r.status === 0, (r.stdout || '') + (r.stderr || ''));
        assert(fs.existsSync(path.join(built, 'source', 'javascript')), 'no staged app in dist/' + id);
        ['LICENSE', 'LICENSE.MIT'].forEach((f) => assert(fs.existsSync(path.join(built, 'source', f)), 'the package has no ' + f));
        const pkg = JSON.parse(fs.readFileSync(path.join(built, 'source', 'package.json'), 'utf8'));
        assert(pkg.license === specs[id].license, 'package.json license is "' + pkg.license + '"');
    });
    check(id + ': starts and draws a frame on demo data', () => {
        const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'swc-test-')), 'frames');
        const r = spawnSync(process.execPath, [path.join(ROOT, 'kit', 'tools', 'preview.js'), built, out, 'wait=6', 'render'],
            { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
        const text = (r.stdout || '') + (r.stderr || '');
        assert(r.status === 0, 'preview exited with ' + (r.error ? r.error.message : r.status) + ':\n' + text);
        // (the stubbed head unit answers what it doesn't have with "Error: preview": not the app's error)
        const errors = text.split('\n').filter((l) => /\b\w*Error\b|Unhandled|Uncaught/.test(l) && !/Error: preview\b/.test(l));
        assert(!errors.length, 'an error while running:\n' + text);
        const pngs = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => /\.png$/.test(f)) : [];
        assert(pngs.length, 'no frame drawn:\n' + text);
    });
});

console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
process.exit(failures ? 1 : 0);
