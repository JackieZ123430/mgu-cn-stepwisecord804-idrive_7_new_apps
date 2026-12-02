'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Karaoke - the words of the song that plays, line by line, in time with the song.
 *
 *   Lyrics    the line being sung, big; the one before and the next two; how far into the line it is
 *   Song      what the car says is playing (title, artist, album, length, position), every value it sent,
 *             where the lyrics came from and whether the head unit reached the internet
 *   Services  the head unit's media services from its interface catalog (to find the song's details on a car
 *             where the first guess doesn't answer)
 *
 * The song: the head unit's media state (HmiMediaState.playerMetadata, nowplaying.js), read only. The lyrics:
 * LRCLIB (lyrics.js; synced lyrics where there are, else plain ones spread over the song), kept on the head unit.
 * Timing: from the position the car gives, else counted from when the song started; Lyrics earlier / later
 * move them for this song, Song restarted starts the count again.
 *
 * Parked only (setting, on by default): while the car moves, only the song's title shows, not the lyrics.
 * Demo: without the car's media state (the emulator) it plays a made-up song, marked DEMO.
 */
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const lrc = require('./lrc');
const { read, SongClock } = require('./nowplaying');
const { Lyrics, uplink } = require('./lyrics');
const catalog = require('./catalog');
const parkedWatch = require('./kit/parked').watch;

const W = 1600, H = 520;
const TABS = ['Lyrics', 'Song', 'Services'];
const PG_LYR = 0, PG_SONG = 1, PG_SRV = 2;
const MEDIA = 'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState';
const INSTANCE = 'HMI_CID';

// the demo song: words written for this app (no real song's lyrics are kept in this repository)
const DEMO = {
    title: 'Open Road (demo)', artist: 'Karaoke', duration: 48,
    lrc: ['[00:02.00]Engine humming, lights are low', '[00:06.00]Mile by mile the city lets us go',
        '[00:10.50]Windows down and the night is wide', '[00:15.00]Sing it loud, there is room inside',
        '[00:19.50]', '[00:21.00]Oh, the open road', '[00:24.50]Every song we know',
        '[00:28.50]Turn it up and let the chorus carry us home', '[00:34.00]Oh, the open road',
        '[00:37.50]Sing it nice and slow', '[00:42.00]Till the morning finds us on our own'].join('\n'),
};

const isNum = (x) => typeof x === 'number' && isFinite(x);
const mmss = (s) => (isNum(s) && s >= 0 ? Math.floor(s / 60) + ':' + ('0' + Math.floor(s % 60)).slice(-2) : '-:--');
function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
}

/** s cut with an ellipsis to fit w at this size. */
function fit(cv, s, size, w, opt) {
    s = String(s);
    if (cv.textWidth(s, size, opt) <= w) return s;
    let n = s.length;
    while (n > 1 && cv.textWidth(s.slice(0, n) + '…', size, opt) > w) n--;
    return s.slice(0, n) + '…';
}

/** Words into lines no wider than w at this size. */
function wrap(cv, s, size, w, opt) {
    const out = [];
    let cur = '';
    String(s).split(' ').forEach((word) => {
        const next = cur ? cur + ' ' + word : word;
        if (!cur || cv.textWidth(next, size, opt) <= w) cur = next; else { out.push(cur); cur = word; }
    });
    if (cur) out.push(cur);
    return out;
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const parked = parkedWatch(ctx, log);
        const lyrics = new Lyrics({ dir: path.join(ctx.dataDir, 'lyrics'), dataDir: ctx.dataDir, log });

        /* ---------- the song ---------- */
        const clock = new SongClock();
        let media = { state: 'waiting', why: '', at: 0, raw: null };   // the media state: waiting / ok / none
        let song = null;                // read(playerMetadata)
        let found = { state: 'none', lines: [] }, foundKey = '', looking = false;
        const demo = () => settings.get('demo') === 'on' || (settings.get('demo') !== 'off' && media.state === 'none');

        function onMeta(v) {
            media = { state: 'ok', why: '', at: Date.now(), raw: v };
            song = read(v);
            clock.update(song);
            if (clock.key !== foundKey) lookUp();
            redraw();
        }
        async function lookUp() {
            const key = clock.key;
            foundKey = key;
            found = { state: key ? 'looking' : 'none', lines: [] };
            if (!key || looking) return;
            looking = true;
            try {
                const r = await lyrics.find(song);
                if (clock.key === key) found = r;
                log.info('lyrics: ' + r.state + (r.source ? ' (' + r.source + ')' : '') + (r.why ? ': ' + r.why : ''));
            } catch (e) { found = { state: 'error', lines: [], why: String(e) }; }
            looking = false;
            if (clock.key !== key) lookUp();       // the song changed while looking
            redraw();
        }
        ctx.signals.watch(MEDIA, INSTANCE, { playerMetadata: onMeta }, log, { pollMs: 5000 }).then((s) => {
            if (s.error) { media = { state: 'none', why: s.error, at: Date.now(), raw: null }; log.info('media state: ' + s.error); }
            else log.info('media state: subscribed');
            redraw();
        });
        // demo: the made-up song, over and over
        const demoClock = new SongClock();
        const demoLines = lrc.parse(DEMO.lrc).lines;
        demoClock.update({ title: DEMO.title, artist: DEMO.artist, position: 0, playing: true });

        /** what the Lyrics page shows: { song, lines, state, synced, s, source } */
        function now() {
            if (demo()) {
                let s = demoClock.seconds();
                if (s > DEMO.duration) { demoClock.restart(); s = 0; }
                return { song: { title: DEMO.title, artist: DEMO.artist, duration: DEMO.duration }, lines: demoLines, state: 'synced', s, source: 'demo', shift: demoClock.shift, demo: true };
            }
            const s = clock.seconds();
            let lines = found.lines;
            if (found.state === 'plain') lines = lrc.spread(found.lines, found.duration || (song && song.duration));
            return { song, lines, state: found.state, s, source: found.source, why: found.why, shift: clock.shift };
        }

        /* ---------- pages ---------- */
        let page = 0;
        const C = (t) => t.accent2 || t.accent;
        function drawLyrics(cv, t) {
            const n = now(), sg = n.song, bottom = G.pageBottom(cv);
            const cx = W / 2, top = G.TOP;
            // the song, and where in it
            if (sg && sg.title) {
                cv.text(fit(cv, sg.title + (sg.artist ? '  ·  ' + sg.artist : ''), 22, 1000, { font: 'bold', literal: true }), 40, top + 44, 22, t.text, { font: 'bold', literal: true });
                const where = mmss(n.s) + (isNum(sg.duration) ? ' / ' + mmss(sg.duration) : '')
                    + (n.shift ? '  ·  lyrics ' + (n.shift > 0 ? '+' : '') + n.shift.toFixed(1) + ' s' : '')
                    + (n.state === 'plain' ? '  ·  timing approximate' : '');
                cv.text(where, W - 40, top + 44, 18, t.dim, { align: 'right', literal: true });
            }
            const moving = settings.get('parkedOnly') !== false && parked.moving();
            const say = (big, small) => {
                cv.text(fit(cv, big, 40, 1500, { font: 'bold', literal: true }), cx, top + 230, 40, t.text, { align: 'center', font: 'bold', literal: true });
                if (small) cv.text(small, cx, top + 290, 20, t.dim, { align: 'center', literal: true });
            };
            if (!sg || !sg.title) return say('Play a song', media.state === 'ok' ? 'The car sent no title yet' : media.state === 'none' ? 'The song\'s details aren\'t readable here: see Song and Services' : 'Waiting for the car\'s media state');
            if (moving) return say(sg.title, 'Lyrics show while the car is stopped (setting: Parked only)');
            if (n.state === 'looking') return say('Looking for the lyrics...', '');
            if (n.state === 'instrumental') return say('Instrumental', 'No words in this one');
            if (n.state === 'error') {
                const u = uplink();
                if (lyrics.net.ok === false && u.state !== 'online') {
                    return say('No internet for the lyrics', u.installed ? 'Connect your phone: hotspot over Wi-Fi or USB tethering (the Store: Internet uplink, ' + u.state + ')'
                        : 'Install the Store\'s Internet uplink, then share your phone\'s internet (Song page)');
                }
                return say('No lyrics', n.why || 'LRCLIB not reached');
            }
            if (!n.lines.length) return say('No lyrics found', 'LRCLIB has none for this song');

            const i = lrc.at(n.lines, n.s), cur = i >= 0 ? n.lines[i] : null;
            const lineAt = (k) => (k >= 0 && k < n.lines.length ? n.lines[k].text : null);
            // before the first line: a countdown
            if (!cur) {
                const wait = n.lines[0].t - n.s;
                cv.text(wait > 0 ? 'Starts in ' + Math.ceil(wait) + ' s' : '', cx, top + 150, 24, t.dim, { align: 'center' });
            } else if (lineAt(i - 1)) {
                cv.text(fit(cv, lineAt(i - 1), 26, 1440, { literal: true }), cx, top + 130, 26, t.dim, { align: 'center', literal: true });
            }
            // the line now: big, on up to two lines; an empty one is a pause
            const opt = { align: 'center', font: 'bold', literal: true };
            let size = 54, rows = cur && cur.text ? wrap(cv, cur.text, size, 1480, opt) : [];
            while (rows.length > 2 && size > 34) { size -= 4; rows = wrap(cv, cur.text, size, 1480, opt); }
            if (rows.length > 2) rows = [rows[0], fit(cv, rows.slice(1).join(' '), size, 1480, opt)];
            const y0 = top + (rows.length > 1 ? 200 : 228);
            if (cur && !cur.text) cv.text('...', cx, top + 228, 54, C(t), opt);
            rows.forEach((r, k) => cv.text(r, cx, y0 + k * (size + 8), size, C(t), opt));
            // how far into the line
            const by = y0 + (Math.max(1, rows.length) - 1) * (size + 8) + 26;
            if (cur) {
                const f = Math.max(0, Math.min(1, (n.s - cur.t) / Math.max(0.5, cur.end - cur.t)));
                cv.roundRect(cx - 300, by, 600, 6, 3, t.track);
                cv.roundRect(cx - 300, by, Math.max(6, 600 * f), 6, 3, C(t));
            }
            // the next two, under the bar
            const yn = Math.max(top + 320, by + 52);
            [1, 2].forEach((d) => {
                const s = lineAt((cur ? i : -1) + d), y = yn + (d - 1) * 48;
                if (s && y < bottom - 8) cv.text(fit(cv, s, 30 - d * 2, 1440, { literal: true }), cx, y, 30 - d * 2, d === 1 ? t.text : t.dim, { align: 'center', literal: true });
            });
        }

        function drawSong(cv, t) {
            const bottom = G.pageBottom(cv);
            G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP - 8, 'What the car is playing');
            const row = (label, val, y, col) => {
                cv.text(label, 48, y, 18, t.dim);
                cv.text(fit(cv, val === null || val === undefined || val === '' ? '-' : String(val), 20, 520, { literal: true }), 240, y, 20, col || t.text, { font: 'bold', literal: true });
            };
            const sg = song || {};
            const mstate = media.state === 'ok' ? 'answering, last ' + ago(Date.now() - media.at) : media.state === 'none' ? 'not available: ' + media.why : 'waiting';
            row('Media state', mstate, G.TOP + 84, media.state === 'ok' ? t.text : t.warn);
            row('Title', sg.title, G.TOP + 120); row('Artist', sg.artist, G.TOP + 154); row('Album', sg.album, G.TOP + 188);
            row('Length', isNum(sg.duration) ? mmss(sg.duration) : '', G.TOP + 222);
            row('Position', isNum(sg.position) ? mmss(sg.position) + ' (from the car)' : 'not sent: counted from the song\'s start', G.TOP + 256);
            row('Playing', sg.playing === null || sg.playing === undefined ? 'not sent' : sg.playing ? 'yes' : 'paused', G.TOP + 290);
            const lstate = { synced: 'synced', plain: 'plain (no times: spread over the song)', instrumental: 'instrumental', none: 'none found', error: 'not found: ' + (found.why || ''), looking: 'looking...' }[found.state] || found.state;
            row('Lyrics', !song || !song.title ? '-' : lstate + (found.source ? ' (' + found.source + ')' : ''), G.TOP + 334);
            const net = lyrics.net;
            row('Internet', net.ok === null ? 'not tried yet' : (net.ok ? 'reached LRCLIB' : 'not reached: ' + net.why) + ', ' + ago(Date.now() - net.at), G.TOP + 368, net.ok === false ? t.warn : t.text);
            const u = uplink();
            row('Uplink', !u.installed ? u.why : u.state + (u.device ? ', ' + u.device : '') + (u.why ? ': ' + u.why : ''), G.TOP + 402, u.state === 'online' ? t.text : t.warn);
            if (demo()) cv.text('Demo: a made-up song plays (setting Demo song)', 48, G.TOP + 440, 17, t.warn);
            // every value the car sent, as it sent it
            G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP - 8, 'The media state as sent');
            const fields = (song && song.fields) || [];
            if (!fields.length) cv.text(media.state === 'ok' ? 'empty' : 'nothing yet', 824, G.TOP + 84, 18, t.dim);
            fields.slice(0, 11).forEach((f, k) => cv.text(fit(cv, f, 16, 728, { literal: true }), 824, G.TOP + 84 + k * 30, 16, t.text, { literal: true }));
            if (fields.length > 11) cv.text('and ' + (fields.length - 11) + ' more', 824, G.TOP + 84 + 11 * 30, 16, t.dim);
        }

        // the Services page: the catalog, read once when first shown; its list scrolls
        let services = null, srvScroll = 0, srvBox = { h: 0, total: 0 };
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== PG_SRV) return false;
            const max = Math.max(0, srvBox.total - srvBox.h), was = srvScroll;
            srvScroll = Math.max(0, Math.min(max, srvScroll + dy));
            if (srvScroll !== was) redraw();
            return srvScroll !== was;
        });
        function drawServices(cv, t) {
            if (!services) { services = catalog.media(); log.info('media services in the catalog: ' + (services.ok ? services.list.length : services.why)); }
            const bottom = G.pageBottom(cv);
            G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Media services on this head unit');
            if (!services.ok) return cv.text(services.why, 48, G.TOP + 84, 20, t.warn, { literal: true });
            cv.text(services.list.length + ' found in ' + catalog.FILE + '. Fields: r = can be read, s = sends changes', 48, G.TOP + 76, 17, t.dim, { literal: true });
            // one block per service: its name and instances, then its fields, wrapped
            const rows = [];
            services.list.forEach((s) => {
                rows.push({ text: s.name.replace(/^de\.bmw\.infotainment\./, '') + (s.instances.length ? '   [' + s.instances.join(', ') + ']' : ''), bold: true });
                const parts = s.fields.map((f) => f.name + ' (' + (f.get ? 'r' : '') + (f.notify ? 's' : '') + ')').concat(s.methods.map((m) => m + '()'));
                wrap(cv, parts.join('  ') || 'no fields', 16, 1460, { literal: true }).forEach((r) => rows.push({ text: '    ' + r }));
            });
            const RH = 28, y0 = G.TOP + 96, hBox = bottom - 16 - y0;
            srvBox = { h: hBox, total: rows.length * RH };
            srvScroll = Math.max(0, Math.min(Math.max(0, srvBox.total - hBox), srvScroll));
            cv.clip(24, y0, 1552, hBox);
            const first = Math.floor(srvScroll / RH);
            rows.slice(first, first + Math.ceil(hBox / RH) + 1).forEach((r, k) => {
                const y = y0 + (first + k) * RH - srvScroll;
                if (!cv.own && (y < y0 || y + RH > y0 + hBox)) return;
                cv.text(r.text, 48, y + 20, r.bold ? 18 : 16, r.bold ? t.text : t.dim, { font: r.bold ? 'bold' : 'label', literal: true });
            });
            cv.noclip();
            if (srvBox.total > hBox) {
                const bh = Math.max(40, hBox * hBox / srvBox.total), by = y0 + (hBox - bh) * (srvScroll / (srvBox.total - hBox));
                const bar = { x: 1580, y: by, w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha('#ffffff', 0.3));
                cv.scroll = { y: y0, bar };
            }
        }

        /* ---------- frame ---------- */
        let shown = false;
        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            if (page === PG_LYR) drawLyrics(cv, t);
            else if (page === PG_SONG) drawSong(cv, t);
            else drawServices(cv, t);
            G.frame(cv, t, TABS, page, [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }
        function redraw() { if (shown) render().catch((e) => log.error('render', e)); }
        if (ui.onVisible) ui.onVisible((name, v) => { if (name === 'MAIN') shown = v; });

        // the Lyrics page follows the song: every frame on the GPU renderer, a few a second in software;
        // the other pages once a second
        let lastDraw = 0;
        ctx.loop('MAIN', 4, () => {
            shown = true;
            if (page !== PG_LYR && Date.now() - lastDraw < 1000) return Promise.resolve();
            lastDraw = Date.now();
            return render();
        }, { maxFps: 30 });
        const theClock = () => (demo() ? demoClock : clock);
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ui.onClick('BTN_EARLIER', () => { theClock().nudge(+0.5); return render(); });
        ui.onClick('BTN_LATER', () => { theClock().nudge(-0.5); return render(); });
        ui.onClick('BTN_RESTART', () => { theClock().restart(); return render(); });
        ctx.onTab((i) => { page = i; return render(); });
        if (ctx.onLayout) ctx.onLayout(redraw);
        settings.onChange(() => redraw());
        if (ui.isVisible && ui.isVisible('MAIN')) shown = true;
        await render();
        log.info('Karaoke ready');
    },
});
