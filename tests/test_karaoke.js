'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Karaoke's logic without a car: reading LRC, which line is sung when, picking the song out of a media state of
 * unknown layout, the song's clock, finding lyrics with a stand-in for LRCLIB (and the cache), and the list of
 * media services from a made-up catalog. The lyrics in here are made up. Node 8 compatible.
 *
 *   node tests/test_karaoke.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const APP = path.join(__dirname, '..', 'apps', 'swc_karaoke');
const lrc = require(path.join(APP, 'lrc'));
const { read, SongClock } = require(path.join(APP, 'nowplaying'));
const { Lyrics, best, norm, uplink, lease } = require(path.join(APP, 'lyrics'));
const { spawnSync } = require('child_process');
const catalog = require(path.join(APP, 'catalog'));

let failures = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'expected') + ': ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function ok(c, msg) { if (!c) throw new Error(msg || 'not ok'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected') + ' ~' + b + ', got ' + a); }
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-')); }

const SONG = ['[ti:Made Up]', '[ar:Nobody]', '[00:05.20]First line here', '[00:09.8]Second <00:10.10>line <00:10.60>with words',
    '[00:14.00][00:30.00]A chorus twice', '[00:20.00]', '[00:22.50]After the pause'].join('\n');

test('lrc: times, tags left out, word stamps taken out, a line with two stamps twice, in order', () => {
    const p = lrc.parse(SONG);
    eq(p.lines.map((l) => [l.t, l.text]), [[5.2, 'First line here'], [9.8, 'Second line with words'], [14, 'A chorus twice'],
        [20, ''], [22.5, 'After the pause'], [30, 'A chorus twice']]);
    eq(p.lines[0].end, 9.8, 'a line ends where the next starts');
    eq(p.lines[5].end, 35, 'the last: 5 s');
});
test('lrc: [offset:+500] brings the lines 0.5 s earlier; never before 0', () => {
    const p = lrc.parse('[offset:+500]\n[00:00.20]a\n[00:10.00]b');
    eq(p.lines.map((l) => l.t), [0, 9.5]);
});
test('lrc: which line at a time', () => {
    const L = lrc.parse(SONG).lines;
    eq(lrc.at(L, 0), -1, 'before the first');
    eq(lrc.at(L, 5.2), 0); eq(lrc.at(L, 9.79), 0); eq(lrc.at(L, 9.8), 1); eq(lrc.at(L, 21), 3); eq(lrc.at(L, 99), 5);
});
test('lrc: plain lyrics, and spread over a song', () => {
    const p = lrc.plain('one\n\n two \nthree\n');
    eq(p.lines.map((l) => l.text), ['one', 'two', 'three']);
    const s = lrc.spread(p.lines, 100);
    near(s[0].t, 8, 0.01); near(s[2].end, 95, 0.01);
    eq(lrc.spread(p.lines, null), [], 'no length, no times');
    ok(lrc.looksSynced(SONG) && !lrc.looksSynced('one\ntwo'));
});

test('nowplaying: plain names (title, artist, album, duration in ms, position, a state)', () => {
    const r = read({ title: 'Made Up', artist: 'Nobody', album: 'Nothing', duration: 214000, position: 61500, playState: 'PLAYING' });
    eq([r.title, r.artist, r.album, r.duration, r.position, r.playing], ['Made Up', 'Nobody', 'Nothing', 214, 61.5, true]);
});
test('nowplaying: nested, seconds, paused', () => {
    const r = read({ metadata: { track: { trackTitle: 'A', artistName: 'B' }, duration: 200 }, playback: { elapsed: 12, state: 'PAUSED' } });
    eq([r.title, r.artist, r.duration, r.position, r.playing], ['A', 'B', 200, 12, false]);
});
test('nowplaying: a list of { type, value } items', () => {
    const r = read({ items: [{ type: 'METADATA_TITLE', value: 'Song' }, { type: 'METADATA_ARTIST', value: 'Band' }, { type: 'ALBUM', value: 'LP' }] });
    eq([r.title, r.artist, r.album, r.duration, r.position, r.playing], ['Song', 'Band', 'LP', null, null, null]);
    ok(r.fields.length === 3 && /Song/.test(r.fields[0]), 'every value listed for the Song page');
});
test('nowplaying: nothing usable', () => {
    eq(read(null).title, ''); eq(read({ x: 1 }).title, ''); eq(read({ title: '   ' }).title, '', 'blank is no title');
});

test('clock: a new song starts at 0 (or the position given), counts on, pauses, nudges, restarts', () => {
    let t = 1000;
    const c = new SongClock(() => t);
    c.update({ title: 'A', artist: 'B', position: null, playing: null });
    t += 10000; near(c.seconds(), 10, 0.001, 'counted');
    c.update({ title: 'A', artist: 'B', position: null, playing: false });
    t += 5000; near(c.seconds(), 10, 0.001, 'paused: still');
    c.update({ title: 'A', artist: 'B', position: null, playing: true });
    t += 2000; near(c.seconds(), 12, 0.001, 'playing again');
    c.nudge(0.5); c.nudge(0.5); near(c.seconds(), 13, 0.001, 'lyrics earlier');
    c.restart(); near(c.seconds(), 0, 0.001, 'restarted');
    c.update({ title: 'Other', artist: 'B', position: 30, playing: true });
    near(c.seconds(), 30, 0.001, 'a new song at the position given'); eq(c.shift, 0, 'nudge reset');
    t += 1000; c.update({ title: 'Other', artist: 'B', position: 31.2, playing: true });
    near(c.seconds(), 31.2, 0.001, 'the car\'s position wins');
});

/** A stand-in for LRCLIB: answers by path, counts the requests. */
function fakeLrclib(routes) {
    const asked = [];
    const get = (p) => {
        asked.push(p);
        const k = Object.keys(routes).filter((r) => p.indexOf(r) === 0)[0];
        const a = k ? routes[k] : { status: 404, body: '{}' };
        if (a instanceof Error) return Promise.reject(a);
        return Promise.resolve({ status: a.status, body: typeof a.body === 'string' ? a.body : JSON.stringify(a.body) });
    };
    return { get, asked };
}
const SONG_INFO = { title: 'Made Up', artist: 'Nobody', album: 'Nothing', duration: 35 };

test('lyrics: found by /api/get, synced; kept: the next time from the cache, no request', async () => {
    const f = fakeLrclib({ '/api/get': { status: 200, body: { trackName: 'Made Up', artistName: 'Nobody', duration: 35, syncedLyrics: SONG, plainLyrics: 'x' } } });
    const dir = tmp();
    const L = new Lyrics({ dir, get: f.get });
    const r = await L.find(SONG_INFO);
    eq([r.state, r.source, r.lines.length], ['synced', 'LRCLIB', 6]);
    ok(/track_name=Made%20Up/.test(f.asked[0]) && /artist_name=Nobody/.test(f.asked[0]) && /duration=35/.test(f.asked[0]), f.asked[0]);
    eq(L.net.ok, true);
    const again = await new Lyrics({ dir, get: f.get }).find(SONG_INFO);
    eq([again.state, again.source, f.asked.length], ['synced', 'cache', 1]);
});
test('lyrics: not at /api/get: the search\'s closest synced one', async () => {
    const f = fakeLrclib({
        '/api/get': { status: 404, body: { message: 'not found' } },
        '/api/search': { status: 200, body: [
            { trackName: 'Made Up', artistName: 'Nobody', duration: 90, syncedLyrics: '[00:01.00]far' },
            { trackName: 'Made Up', artistName: 'Nobody', duration: 36, syncedLyrics: '[00:01.00]close' },
            { trackName: 'Made Up', artistName: 'Nobody', duration: 35, syncedLyrics: '', plainLyrics: 'plain only' },
            { trackName: 'Other', artistName: 'Nobody', duration: 35, syncedLyrics: '[00:01.00]other song' }] },
    });
    const r = await new Lyrics({ dir: tmp(), get: f.get }).find(SONG_INFO);
    eq([r.state, r.lines[0].text], ['synced', 'close']);
});
test('lyrics: plain only; instrumental; none (kept a day, not asked again)', async () => {
    const plain = fakeLrclib({ '/api/get': { status: 200, body: { syncedLyrics: null, plainLyrics: 'a\nb', duration: 35 } }, '/api/search': { status: 200, body: [] } });
    const p = await new Lyrics({ dir: tmp(), get: plain.get }).find(SONG_INFO);
    eq([p.state, p.lines.length, p.duration], ['plain', 2, 35]);
    const ins = fakeLrclib({ '/api/get': { status: 200, body: { instrumental: true } } });
    eq((await new Lyrics({ dir: tmp(), get: ins.get }).find(SONG_INFO)).state, 'instrumental');
    const none = fakeLrclib({ '/api/search': { status: 200, body: [] } });
    const dir = tmp();
    eq((await new Lyrics({ dir, get: none.get }).find(SONG_INFO)).state, 'none');
    const n1 = none.asked.length;
    eq((await new Lyrics({ dir, get: none.get }).find(SONG_INFO)).state, 'none', 'from the cache');
    eq(none.asked.length, n1, 'not asked again within a day');
    let t = Date.now() + 25 * 3600 * 1000;
    await new Lyrics({ dir, get: none.get, now: () => t }).find(SONG_INFO);
    ok(none.asked.length > n1, 'asked again after a day');
});
test('lyrics: no internet: says so, waits a minute before asking again', async () => {
    let t = 0;
    const e = new Error('getaddrinfo ENOTFOUND lrclib.net'); e.code = 'ENOTFOUND';
    const f = fakeLrclib({ '/api/get': e });
    const L = new Lyrics({ dir: tmp(), get: f.get, now: () => t });
    const r = await L.find(SONG_INFO);
    eq(r.state, 'error'); ok(/no internet/.test(r.why) && /ENOTFOUND/.test(r.why), r.why);
    eq([L.net.ok, L.net.why], [false, 'ENOTFOUND']);
    await L.find(SONG_INFO); eq(f.asked.length, 1, 'not asked again at once');
    t += 61000; await L.find(SONG_INFO); eq(f.asked.length, 2, 'asked again after a minute');
});
test('lyrics: names compared without (Remastered), case, punctuation', () => {
    eq(norm('Made Up (2011 Remaster)'), 'made up'); eq(norm('MADE-UP!'), 'made up');
    eq(best([{ trackName: 'made up', artistName: 'NOBODY', duration: 35, syncedLyrics: '[00:01.00]x' }], SONG_INFO).duration, 35);
    eq(best([{ trackName: 'Else', artistName: 'Nobody' }], SONG_INFO), null);
});

test('catalog: the media services, their instances and fields; none: says why', () => {
    const file = path.join(tmp(), 'cat.json');
    fs.writeFileSync(file, JSON.stringify({ interfaces: {
        'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState': { fields: { playerMetadata: { getter: { id: 1 }, notifier: { id: 2 } }, coverArt: { getter: { id: 4 } } }, methods: { next: {} } },
        'de.bmw.infotainment.vehicle.CDS': { fields: { x: {} } } },
    instanceIDs: { 'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState': { HMI_CID: 1 } } }));
    const m = catalog.media(file);
    eq(m.ok, true); eq(m.list.length, 1, 'only media');
    eq(m.list[0].instances, ['HMI_CID']);
    eq(m.list[0].fields, [{ name: 'playerMetadata', get: true, notify: true }, { name: 'coverArt', get: true, notify: false }]);
    eq(m.list[0].methods, ['next']);
    const none = catalog.media(path.join(tmp(), 'missing.json'));
    eq([none.ok, none.why], [false, 'no interface catalog here']);
});

test('uplink: not installed; online over a phone; searching; the app\'s lease (its DNS servers) or none', () => {
    eq(uplink({ status: path.join(tmp(), 'none.json') }).installed, false);
    const d = tmp(), st = path.join(d, 'status.json');
    fs.writeFileSync(st, JSON.stringify({ device: { kind: 'rndis', name: 'Google Pixel' }, state: 'online', error: null }));
    eq(uplink({ status: st }), { installed: true, state: 'online', device: 'phone over USB (Google Pixel)', why: '' });
    fs.writeFileSync(st, JSON.stringify({ device: null, state: 'searching', error: null }));
    eq(uplink({ status: st }).state, 'searching');
    eq(lease(d), null, 'no lease: offline or not let out');
    fs.writeFileSync(path.join(d, 'uplink.json'), JSON.stringify({ interface: 'vethuplink', ip: '192.168.42.20', dns: ['192.168.42.129'] }));
    eq(lease(d).dns, ['192.168.42.129']);
});
test('build: app.json "internet": true puts "mguInternet": true in the package (the Store\'s uplink lets it out)', () => {
    const root = path.join(__dirname, '..');
    const r = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['kit/tools/build.py', 'swc_karaoke', '--preview-only'], { cwd: root, encoding: 'utf8' });
    eq(r.status, 0, 'build: ' + r.stderr);
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'dist', 'swc_karaoke', 'source', 'package.json'), 'utf8'));
    eq(pkg.mguInternet, true);
    const flex = JSON.parse(fs.readFileSync(path.join(root, 'apps', 'swc_flex', 'app.json'), 'utf8'));
    ok(flex.internet === undefined, 'an app without it stays offline');
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();
