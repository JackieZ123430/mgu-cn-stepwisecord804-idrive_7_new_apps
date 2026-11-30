'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Task Manager - what uses the head unit's processor and memory, process by process and service by service.
 *
 *   Overview   the processor now and over time (each core too), memory, load, uptime, the busiest services now
 *   Processes  every process: CPU now, its average while watched, its peak, memory; sorted by any of them. A row
 *              opens the process: its service, user, threads, command line, and its CPU since opened
 *   Services   the same per thing one could turn off: a systemd service, an app of the app platform, the kernel
 *   Report     the busiest services and processes over the time watched, as QR codes to photograph (each one plain
 *              text a phone's camera reads) or saved to a file in the app's data folder
 *
 * READ ONLY. It reads /proc (procfs.js) and nothing else: it never stops, pauses or slows down a process, and sends
 * nothing to the car. Percentages are of the whole processor (all cores together). It looks every few seconds while
 * its screen shows, and for a while after it closes (setting), so the averages cover what you do in other screens.
 *
 * Demo: without /proc (a computer, not Linux) or when set, a made-up head unit, marked DEMO.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { qrLogSheet } = require('./kit/qrlog');
const { Procfs } = require('./procfs');
const { Sampler, sorted } = require('./sampler');
const { DemoProc } = require('./demo');

const W = 1600, H = 520;
const TABS = ['Overview', 'Processes', 'Services', 'Report'];
const PG_OVER = 0, PG_PROC = 1, PG_SERV = 2, PG_REP = 3;
const HZ = 100;                          // the kernel's clock ticks a second (USER_HZ, 100 on Linux)
const ROW = 46;
const KIND = { app: 'App', kernel: 'Kernel', service: 'Service', process: 'Process' };

const isNum = (x) => typeof x === 'number' && isFinite(x);
function pctText(v) {
    if (!isNum(v)) return '--';
    if (v < 0.05) return '0 %';
    return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + ' %';
}
function sizeText(b) {
    if (!isNum(b)) return '--';
    const mb = b / 1048576;
    if (mb < 1) return mb > 0 ? '<1 MB' : '0';
    return mb < 1024 ? Math.round(mb) + ' MB' : (mb / 1024).toFixed(2) + ' GB';
}
function durText(s) {
    if (!isNum(s)) return '--';
    s = Math.max(0, Math.round(s));
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60);
    return h < 48 ? h + ' h ' + (m % 60) + ' min' : Math.floor(h / 24) + ' days ' + (h % 24) + ' h';
}
/** A chart's start (minutes, negative) on a whole label step: 1, 2 or 5 minutes. */
const spanStep = (x) => (x <= -10 ? 5 : x <= -5 ? 2 : 1);
const roundSpan = (x) => -Math.ceil(-x / spanStep(x)) * spanStep(x);
/** s cut to w px (with an ellipsis). */
function fit(cv, s, size, w, opt) {
    s = String(s);
    if (cv.textWidth(s, size, opt) <= w) return s;
    let n = s.length;
    while (n > 1 && cv.textWidth(s.slice(0, n) + '…', size, opt) > w) n--;
    return s.slice(0, n) + '…';
}
/** s in lines of at most w px (cut anywhere: a command line has long words), at most max lines. */
function wrap(cv, s, size, w, max, opt) {
    const out = [];
    let rest = String(s);
    while (rest && out.length < max) {
        let n = rest.length;
        while (n > 1 && cv.textWidth(rest.slice(0, n), size, opt) > w) n = Math.floor(n * 0.9);
        while (n < rest.length && cv.textWidth(rest.slice(0, n + 1), size, opt) <= w) n++;
        // break at a space when one is near the end
        const sp = rest.lastIndexOf(' ', n);
        if (n < rest.length && sp > n * 0.6) n = sp + 1;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
    }
    if (rest && out.length) out[out.length - 1] = fit(cv, out[out.length - 1] + rest, size, w, opt);
    return out;
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const num = (k, d) => (isNum(Number(settings.get(k))) ? Number(settings.get(k)) : d);
        const lit = { literal: true }, litB = { literal: true, font: 'bold' };

        /* ---------- where the numbers come from: /proc, or the demo ---------- */
        const real = new Procfs('/proc');
        const hasProc = real.available();
        const demo = () => settings.get('demo') === 'on' || (settings.get('demo') !== 'off' && !hasProc);
        let sampler = null, samplerDemo = null;
        const make = () => {
            samplerDemo = demo();
            sampler = new Sampler(samplerDemo ? new DemoProc() : real, { history: 900 });
        };
        make();
        log.info('Task Manager: ' + (hasProc ? '/proc readable' : 'no /proc') + (samplerDemo ? ', demo data' : ''));

        /* ---------- looking: while the screen shows, and for a while after (setting) ---------- */
        // (from the start: the app's process starts when it is opened, so it counts as just closed until shown)
        let shown = false, timer = null, closedAt = Date.now(), frozen = null;
        const every = () => num('interval', 2) * 1000;
        const keepMs = () => { const k = settings.get('watchClosed'); return k === 'on' ? Infinity : k === 'off' ? 0 : num('watchClosed', 10) * 60000; };
        const watching = () => shown || Date.now() - closedAt < keepMs();
        function tick() {
            timer = null;
            if (!watching()) { log.info('not watching (closed ' + durText((Date.now() - closedAt) / 1000) + ' ago)'); return; }
            try {
                if (demo() !== samplerDemo) make();
                sampler.sample();
            } catch (e) { log.warn('sample: ' + (e && e.stack || e)); }
            if (shown) redraw();
            if (!timer) timer = setTimeout(tick, every());
        }
        function show(on) {
            if (on === shown) return;
            shown = on;
            if (!on) closedAt = Date.now();
            if (on && !timer) timer = setTimeout(tick, 0);
        }
        if (ui.onVisible) ui.onVisible((name, visible) => { if (name === 'MAIN') show(visible); });
        settings.onChange((k) => {
            if (k === 'interval' && timer) { clearTimeout(timer); timer = setTimeout(tick, 0); }
            if (k === 'demo') { make(); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); }
            redraw();
        });
        const snap = () => frozen || sampler.snap;

        /* ---------- the lists' state: sort, scroll, the row opened ---------- */
        const view = {
            [PG_PROC]: { sort: 'now', scroll: 0, open: null, hist: [] },
            [PG_SERV]: { sort: 'avg', scroll: 0, open: null, hist: [] },
        };
        let page = PG_OVER;
        const rowsOf = (pg, s) => {
            if (!s) return [];
            if (pg === PG_PROC) return sorted(s.procs, view[pg].sort);
            // (a service that has ended stays while its average says it did something)
            return sorted(s.groups.filter((g) => !g.ended || (g.avg || 0) >= 0.05), view[pg].sort);
        };
        let listBox = { y: 0, h: 0, total: 0 };
        ctx.onScroll((dy) => {
            const v = view[page];
            if (!v || v.open) return false;
            const max = Math.max(0, listBox.total - listBox.h), was = v.scroll;
            v.scroll = Math.max(0, Math.min(max, v.scroll + dy));
            if (v.scroll !== was) redraw();
            return v.scroll !== was;
        });
        // the opened row's CPU, recorded while it is open
        function follow() {
            [PG_PROC, PG_SERV].forEach((pg) => {
                const v = view[pg], s = sampler.snap;
                if (!v.open || !s) return;
                const list = pg === PG_PROC ? s.procs : s.groups, it = list.filter((x) => x.key === v.open)[0];
                if (it && isNum(it.now)) v.hist.push([s.at, it.now]);
                if (v.hist.length > 600) v.hist.shift();
            });
        }

        /* ---------- Overview ---------- */
        function drawOverview(cv, t, s) {
            const bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 900, bottom - G.TOP - 8, 'Processor');
            if (!s) { cv.text(hasProc ? 'Looking...' : 'No /proc here', 474, G.TOP + 200, 30, t.dim, { align: 'center', font: 'bold' }); return; }
            const n = s.cores.length;
            cv.text(isNum(s.cpu) ? String(Math.round(s.cpu)) : '--', 48, G.TOP + 140, 96, t.text, { font: 'num' });
            const w0 = cv.textWidth(isNum(s.cpu) ? String(Math.round(s.cpu)) : '--', 96, { font: 'num' });
            cv.text('%', 58 + w0, G.TOP + 140, 40, t.dim, { font: 'bold' });
            cv.text('IN USE NOW', 48, G.TOP + 172, 18, t.dim, { font: 'bold', spacing: 1.5 });
            cv.text('Average ' + pctText(s.avg) + ' over ' + durText((s.at - s.since) / 1000) + ' watched', 48, G.TOP + 202, 20, t.dim, lit);
            // each core
            const cx = 330, cw = 560, ch = Math.min(26, Math.floor(150 / Math.max(1, n)) - 8);
            cv.text(n + (n === 1 ? ' CORE' : ' CORES'), cx, G.TOP + 64, 18, t.dim, { font: 'bold', spacing: 1.5, literal: true });
            s.cores.slice(0, 8).forEach((c, i) => {
                const y = G.TOP + 78 + i * (ch + 8);
                cv.roundRect(cx, y, cw - 90, ch, ch / 2, t.track);
                if (isNum(c) && c > 0) cv.roundRect(cx, y, Math.max(ch, (cw - 90) * c / 100), ch, ch / 2, c > 85 ? t.warn : t.accent);
                cv.text(pctText(c), cx + cw, y + ch * 0.8, Math.min(22, ch), t.text, { align: 'right', font: 'bold', literal: true });
            });
            // over time
            const hist = sampler.history, span = hist.length ? Math.max(1, (s.at - hist[0].at) / 60000) : 1;
            const xMin = roundSpan(-Math.max(2, Math.ceil(span)));
            G.chart(cv, t, 40, G.TOP + 226, 868, p.y + p.h - G.TOP - 236, {
                xMin, xMax: 0, yMin: 0, yMax: 100, xStep: spanStep(xMin), yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : -v + ' min'), yFmt: (v) => v + ' %',
                series: [{ pts: hist.filter((h) => isNum(h.cpu)).map((h) => [(h.at - s.at) / 60000, h.cpu]), color: t.accent, fill: 0.16, width: 2.5 }],
                empty: 'The processor\'s use shows here after two looks',
            });

            const q = G.panel(cv, t, 940, G.TOP, 636, bottom - G.TOP - 8, 'Memory and system');
            const m = s.mem;
            if (m) {
                const used = m.total - m.available;
                cv.text(sizeText(used), 964, G.TOP + 104, 44, t.text, { font: 'bold', literal: true });
                cv.text('used of ' + sizeText(m.total) + '  ·  ' + sizeText(m.available) + ' available', 964, G.TOP + 136, 20, t.dim, lit);
                cv.roundRect(964, G.TOP + 152, 588, 16, 8, t.track);
                cv.roundRect(964, G.TOP + 152, Math.max(16, 588 * used / m.total), 16, 8, used / m.total > 0.9 ? t.warn : t.accent);
                if (m.swapTotal) cv.text('Swap: ' + sizeText(m.swapTotal - m.swapFree) + ' of ' + sizeText(m.swapTotal), 964, G.TOP + 196, 18, t.dim, lit);
            }
            const line = (y, a, b) => {
                cv.text(a, 964, y, 20, t.dim, { font: 'bold' });
                cv.text(b, 1552, y, 22, t.text, { align: 'right', font: 'bold', literal: true });
            };
            line(G.TOP + 228, 'Running for', durText(s.uptime));
            line(G.TOP + 258, 'Load (1, 5, 15 min)', s.load ? s.load.map((x) => x.toFixed(2)).join('  ') : '--');
            line(G.TOP + 288, 'Processes, threads', s.procs.length + ', ' + s.threads);
            // the busiest now
            cv.fillRect(964, G.TOP + 304, 588, 1, withAlpha(t.tick, 0.3));
            cv.text('BUSIEST NOW', 964, G.TOP + 330, 16, t.dim, { font: 'bold', spacing: 1.5 });
            sorted(s.groups.filter((g) => !g.ended), 'now').slice(0, 3).forEach((g, i) => {
                const y = G.TOP + 360 + i * 28;
                cv.text(fit(cv, g.name, 20, 440, { font: 'bold' }), 964, y, 20, t.text, litB);
                cv.text(pctText(g.now), 1552, y, 20, t.text, { align: 'right', font: 'bold', literal: true });
            });
            const own = 'This app: ' + pctText(s.own.cpu) + ' of the processor, ' + s.own.ms + ' ms a look, every ' + num('interval', 2) + ' s';
            cv.text(fit(cv, own, 16, 588), 964, q.y + q.h - 16, 16, t.dim, lit);
            if (s.hidden) cv.text('Only this app\'s own processes are visible: the head unit hides the others from apps.', 48, p.y + p.h - 14, 18, t.warn);
        }

        /* ---------- Processes and Services: a list, or the row opened ---------- */
        function drawList(cv, t, s, pg) {
            const v = view[pg], bottom = G.pageBottom(cv), proc = pg === PG_PROC;
            if (v.open) return drawOpen(cv, t, s, pg);
            // the controls: sort, freeze, reset
            const SORTS = [['now', 'CPU now'], ['avg', 'Average'], ['mem', 'Memory']];
            G.segment(cv, t, 24, G.TOP + 6, 540, 52, SORTS.map((o) => ({ label: o[1], on: v.sort === o[0], key: 'sort-' + pg + o[0],
                run: () => { v.sort = o[0]; v.scroll = 0; return render(); } })));
            G.button(cv, t, 580, G.TOP + 6, 170, 52, frozen ? 'Live' : 'Freeze', () => { frozen = frozen ? null : sampler.snap; return render(); },
                { key: 'freeze', primary: !!frozen });
            G.button(cv, t, 766, G.TOP + 6, 170, 52, 'Reset', () => {
                sampler.reset(); frozen = null; [PG_PROC, PG_SERV].forEach((k) => { view[k].hist = []; });
                if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); return render();
            }, { key: 'reset', confirm: true });
            const rows = rowsOf(pg, s);
            const sortName = { now: 'CPU now', avg: 'average', mem: 'memory' }[v.sort];
            const head = !s ? 'Looking...' : (cv.own ? '' : 'by ' + sortName + '  ·  ') + rows.length + (proc ? ' processes' : ' services and apps') + '  ·  watched ' + durText((s.at - s.since) / 1000)
                + (frozen ? '  ·  frozen' : '');
            cv.text(head, 1552, G.TOP + 40, 20, frozen ? t.warn : t.dim, { align: 'right', literal: true });

            // the table: its header, then the rows that show, in a clip
            const cols = proc
                ? [['Name', 40, 'left', 520], ['Service', 570, 'left', 400], ['CPU now', 1110, 'right'], ['Average', 1250, 'right'], ['Peak', 1370, 'right'], ['Memory', 1530, 'right']]
                : [['Name', 40, 'left', 600], ['Kind', 660, 'left', 160], ['Procs', 900, 'right'], ['CPU now', 1110, 'right'], ['Average', 1250, 'right'], ['Peak', 1370, 'right'], ['Memory', 1530, 'right']];
            const hy = G.TOP + 92;
            cols.forEach((c) => cv.text(c[0].toUpperCase(), c[1], hy, 15, t.dim, { align: c[2], font: 'bold', spacing: 1.5 }));
            const y0 = hy + 12, hBox = bottom - 4 - y0;
            listBox = { y: y0, h: hBox, total: rows.length * ROW };
            v.scroll = Math.max(0, Math.min(Math.max(0, listBox.total - hBox), v.scroll));
            cv.clip(24, y0, 1552, hBox);
            const first = Math.floor(v.scroll / ROW);
            rows.slice(first, first + Math.ceil(hBox / ROW) + 1).forEach((r, k) => {
                const i = first + k, y = y0 + i * ROW - v.scroll;
                if (i % 2 === 1) cv.fillRect(24, y, 1552, ROW, withAlpha('#ffffff', 0.03));
                const ended = r.ended, col = ended ? t.dim : t.text, y1 = y + ROW * 0.66;
                const cells = proc
                    ? [r.name, r.about.app ? 'app (uid ' + r.about.app.uid + ')' : r.about.kernel ? 'kernel' : (r.about.unit || '').replace(/\.service$/, '') || '-',
                        pctText(r.now), pctText(r.avg), pctText(r.peak), sizeText(r.rss)]
                    : [r.name + (ended ? ' (ended)' : ''), KIND[r.kind] || r.kind, String(r.count), pctText(r.now), pctText(r.avg), pctText(r.peak), sizeText(r.rss)];
                cells.forEach((txt, ci) => {
                    const c = cols[ci], bold = ci === 0 || c[0] === 'CPU now' || (c[0] === 'Average' && v.sort === 'avg') || (c[0] === 'Memory' && v.sort === 'mem');
                    const opt = { align: c[2], literal: true, font: bold ? 'bold' : 'label' };
                    cv.text(c[3] ? fit(cv, txt, 22, c[3], opt) : txt, c[1], y1, 22, ci === 0 ? col : bold ? col : t.dim, opt);
                });
                // CPU now as a small meter left of its number (full at 25 %: one core of four)
                if (isNum(r.now) && r.now >= 0.5) {
                    const mx = 950, mw = 70, mh = 8, my = y + ROW / 2 - mh / 2;
                    cv.roundRect(mx, my, mw, mh, mh / 2, t.track);
                    cv.roundRect(mx, my, Math.max(mh, mw * Math.min(1, r.now / 25)), mh, mh / 2, r.now > 25 ? t.warn : t.accent);
                }
                if (y + ROW > y0 && y < y0 + hBox) {
                    const ty = Math.max(y, y0), th = Math.min(y + ROW, y0 + hBox) - ty;
                    cv.target(24, ty, 1552, th, () => { v.open = r.key; v.hist = []; return render(); }, 'row-' + pg + '-' + r.key);
                }
            });
            cv.noclip();
            if (!rows.length) cv.text(s ? 'Nothing to show' : 'Looking...', 40, y0 + 50, 24, t.dim);
            let bar = null;
            if (listBox.total > hBox) {
                const bh = Math.max(40, hBox * hBox / listBox.total), by = y0 + (hBox - bh) * (v.scroll / (listBox.total - hBox));
                bar = { x: 1580, y: by, w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha('#ffffff', 0.3));
            }
            cv.scroll = { y: y0, bar: bar || { x: 1580, y: y0, w: 6, h: hBox } };
        }

        function drawOpen(cv, t, s, pg) {
            const v = view[pg], bottom = G.pageBottom(cv), proc = pg === PG_PROC;
            const list = s ? (proc ? s.procs : s.groups) : [];
            const it = list.filter((x) => x.key === v.open)[0];
            G.button(cv, t, 24, G.TOP + 6, 170, 52, 'Back', () => { v.open = null; return render(); }, { key: 'back-' + pg });
            const p = G.panel(cv, t, 24, G.TOP + 68, 1552, bottom - G.TOP - 76, null);
            if (!it) {
                cv.text(proc ? 'This process has ended.' : 'This service has no processes now.', 48, p.y + 60, 28, t.dim, { font: 'bold' });
                return;
            }
            cv.text(fit(cv, it.name, 36, 900, { font: 'bold' }), 210, G.TOP + 46, 36, t.text, litB);
            // tiles: CPU now, average, peak, memory
            const tiles = [['CPU now', pctText(it.now)], ['Average', pctText(it.avg)], ['Peak', pctText(it.peak)], ['Memory', sizeText(it.rss)]];
            tiles.forEach((tl, i) => {
                const x = 48 + i * 190;
                cv.text(tl[0].toUpperCase(), x, p.y + 40, 16, t.dim, { font: 'bold', spacing: 1.5 });
                cv.text(tl[1], x, p.y + 84, 36, t.text, litB);
            });
            const info = [];
            if (proc) {
                const a = it.about;
                info.push(['Process id', it.pid + (it.ppid ? '  (started by ' + it.ppid + ')' : '')]);
                info.push(['Service', a.app ? 'app platform app, user ' + a.app.uid + ' (oapcontroller)' : a.kernel ? 'a kernel thread' : a.unit || 'none found']);
                info.push(['User id, threads', (a.uid === null ? '--' : a.uid) + ', ' + it.threads + '  ·  state ' + it.state]);
                if (isNum(s.uptime) && isNum(it.start)) info.push(['Running for', durText(s.uptime - it.start / HZ)]);
            } else {
                info.push(['Kind', (KIND[it.kind] || it.kind) + (it.kind === 'service' ? ' (systemd unit ' + it.key.slice(5) + ')' : '')]);
                info.push(['Processes, threads', it.count + ', ' + it.threads]);
            }
            info.forEach((r, i) => {
                const y = p.y + 140 + i * 32;
                cv.text(r[0], 48, y, 19, t.dim, { font: 'bold' });
                cv.text(fit(cv, r[1], 20, 560), 300, y, 20, t.text, lit);
            });
            if (proc) {
                const cmd = it.about.cmdline || '(no command line: a kernel thread)';
                cv.text('Command line', 48, p.y + 140 + info.length * 32, 19, t.dim, { font: 'bold' });
                wrap(cv, cmd, 18, 800, 3, lit).forEach((l, i) => cv.text(l, 48, p.y + 168 + info.length * 32 + i * 24, 18, t.text, lit));
            } else {
                // its processes, the busiest first
                const members = sorted(s.procs.filter((x) => x.group === it.key), 'now');
                cv.text('Its processes', 48, p.y + 140 + info.length * 32, 19, t.dim, { font: 'bold' });
                members.slice(0, 6).forEach((x, i) => {
                    const y = p.y + 172 + info.length * 32 + i * 28;
                    cv.text(fit(cv, x.name + '  (' + x.pid + ')', 20, 520), 48, y, 20, t.text, lit);
                    cv.text(pctText(x.now) + '   ' + sizeText(x.rss), 820, y, 20, t.dim, { align: 'right', literal: true });
                });
                if (members.length > 6) cv.text('and ' + (members.length - 6) + ' more', 48, p.y + 172 + (info.length + 6) * 32, 18, t.dim, lit);
            }
            // its CPU since it was opened
            const pts = v.hist.map((h) => [(h[0] - s.at) / 60000, h[1]]);
            const top = Math.max(5, Math.ceil(Math.max.apply(null, [1].concat(v.hist.map((h) => h[1]))) / 5) * 5);
            const xMin = roundSpan(Math.min(-1, Math.floor(pts.length ? pts[0][0] : -1)));
            G.chart(cv, t, 880, p.y + 24, 672, p.h - 40, {
                xMin, xMax: 0, yMin: 0, yMax: top, xStep: spanStep(xMin), yStep: top / 5,
                xFmt: (x) => (x === 0 ? 'now' : -x + ' min'), yFmt: (y) => Math.round(y) + ' %',
                series: [{ pts, color: t.accent, fill: 0.16, width: 2.5 }], empty: 'Its CPU since you opened it shows here',
            });
        }

        /* ---------- Report: the busiest over the time watched, to send ---------- */
        function reportText(s) {
            if (!s) return 'no data yet';
            const L = [];
            const d = new Date(s.at);
            L.push('Task Manager ' + ctx.spec.version + (samplerDemo ? ' DEMO' : '') + ' ' + d.toISOString().slice(0, 16).replace('T', ' '));
            L.push('watched ' + durText((s.at - s.since) / 1000) + ' every ' + num('interval', 2) + 's, ' + s.samples + ' looks, ' + s.cores.length + ' cores');
            L.push('cpu avg ' + pctText(s.avg) + ' now ' + pctText(s.cpu) + (s.load ? ' load ' + s.load.map((x) => x.toFixed(2)).join(' ') : ''));
            if (s.mem) L.push('mem used ' + sizeText(s.mem.total - s.mem.available) + ' of ' + sizeText(s.mem.total));
            L.push('up ' + durText(s.uptime) + ', ' + s.procs.length + ' procs, ' + s.threads + ' threads' + (s.hidden ? ', OTHERS HIDDEN' : ''));
            L.push('SERVICES avg/peak/MB/n name');
            sorted(s.groups.filter((g) => (g.avg || 0) >= 0.05 || g.rss > 20 * 1048576), 'avg').slice(0, 30).forEach((g) => {
                L.push([pctText(g.avg).replace(' ', ''), pctText(g.peak).replace(' ', ''), Math.round(g.rss / 1048576), g.count].join('/') + ' '
                    + (g.kind === 'app' ? 'app:' : g.kind === 'process' ? 'proc:' : '') + g.name + (g.ended ? ' (ended)' : ''));
            });
            L.push('PROCESSES avg/peak/MB pid name [service]');
            sorted(s.procs, 'avg').slice(0, 30).forEach((e) => {
                L.push([pctText(e.avg).replace(' ', ''), pctText(e.peak).replace(' ', ''), Math.round(e.rss / 1048576)].join('/') + ' ' + e.pid + ' '
                    + e.name + ' [' + (e.about.app ? 'app ' + e.about.app.uid : e.about.kernel ? 'kernel' : e.about.unit || '-') + ']');
            });
            return L.join('\n');
        }
        let saved = null;
        function saveReport() {
            const s = sampler.snap, d = new Date();
            const name = 'report-' + d.toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.txt';
            try {
                fs.writeFileSync(path.join(ctx.dataDir, name), reportText(s) + '\n');
                saved = { ok: true, text: 'Saved ' + path.join(ctx.dataDir, name) };
                log.info('report saved: ' + name);
            } catch (e) { saved = { ok: false, text: 'Not saved: ' + (e && e.message || e) }; }
            return render();
        }
        function showQr() {
            const sh = qrLogSheet({ text: () => reportText(sampler.snap), plain: true, title: 'Task Manager report', app: 'swc_tasks', version: ctx.spec.version,
                help: ['Photograph every page: a phone\'s camera', 'reads each code as plain text.', 'The busiest services are on page 1.'] });
            if (!ctx.sheet(sh)) { saved = { ok: false, text: 'QR codes need the GPU renderer (Settings: Renderer). Save to a file instead.' }; return render(); }
            return null;
        }
        function drawReport(cv, t, s) {
            const bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'The busiest over the time watched');
            G.button(cv, t, 1036, G.TOP + 6, 260, 48, 'Show as QR codes', showQr, { key: 'qr', primary: true });
            G.button(cv, t, 1312, G.TOP + 6, 240, 48, 'Save to a file', saveReport, { key: 'save' });
            if (!s) { cv.text('Looking...', 48, G.TOP + 110, 26, t.dim); return; }
            cv.text('Watched ' + durText((s.at - s.since) / 1000) + ', every ' + num('interval', 2) + ' s  ·  the processor ' + pctText(s.avg) + ' on average'
                + (keepMs() > 0 ? '  ·  also while closed (' + (keepMs() === Infinity ? 'always' : num('watchClosed', 10) + ' min') + ')' : ''),
            48, G.TOP + 84, 20, t.dim, lit);
            const top = sorted(s.groups.filter((g) => (g.avg || 0) >= 0.05 || g.rss > 0), 'avg').slice(0, 8);
            const max = Math.max(1, top.length ? top[0].avg || 0 : 1);
            top.forEach((g, i) => {
                const y = G.TOP + 124 + i * 36;
                cv.text(fit(cv, g.name + (g.ended ? ' (ended)' : ''), 21, 440, { font: 'bold' }), 48, y + 20, 21, t.text, litB);
                cv.text(KIND[g.kind] || '', 500, y + 20, 18, t.dim);
                cv.roundRect(640, y + 4, 600, 18, 9, t.track);
                if (g.avg > 0) cv.roundRect(640, y + 4, Math.max(18, 600 * (g.avg || 0) / max), 18, 9, t.accent);
                cv.text(pctText(g.avg) + '  ·  peak ' + pctText(g.peak) + '  ·  ' + sizeText(g.rss), 1552, y + 20, 20, t.text, { align: 'right', literal: true });
            });
            const note = saved ? saved.text : 'Photograph the codes (or save the file) and send them: they list every service\'s and process\'s average, peak and memory.';
            cv.text(fit(cv, note, 18, 1504), 48, p.y + p.h - 18, 18, saved && !saved.ok ? t.warn : t.dim, lit);
        }

        /* ---------- frame ---------- */
        async function render() {
            const t = ctx.theme(), s = snap();
            const cv = ctx.canvas(W, H).clear(t.bg);
            if (page === PG_OVER) drawOverview(cv, t, s);
            else if (page === PG_PROC || page === PG_SERV) drawList(cv, t, s, page);
            else drawReport(cv, t, s);
            G.frame(cv, t, TABS, page, [samplerDemo && { text: 'DEMO' }, frozen && { text: 'FROZEN' }]);
            await ui.image('MAIN_GFX', cv);
        }
        function redraw() { follow(); if (shown) render().catch((e) => log.error('render', e)); }

        let lastDraw = 0;
        ctx.loop('MAIN', 4, () => {
            show(true);
            if (Date.now() - lastDraw < 500) return Promise.resolve();
            lastDraw = Date.now();
            return render();
        }, { maxFps: 10 });
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ui.onClick('BTN_FREEZE', () => { frozen = frozen ? null : sampler.snap; return render(); });
        // sort and save: on the page where the kit runs the screen, else on the HMI's bar
        const SORT_ORDER = ['now', 'avg', 'mem'];
        ui.onClick('BTN_SORT', () => {
            const v = view[page === PG_SERV ? PG_SERV : PG_PROC];
            v.sort = SORT_ORDER[(SORT_ORDER.indexOf(v.sort) + 1) % SORT_ORDER.length]; v.scroll = 0;
            if (page !== PG_PROC && page !== PG_SERV) page = PG_PROC;
            return render();
        });
        ui.onClick('BTN_SAVE', () => { page = PG_REP; return saveReport(); });
        ['BTN_SORT', 'BTN_SAVE'].forEach((b) => ctx.hideButton(b));
        ctx.onTab((i) => { page = i; return render(); });
        if (ctx.onLayout) ctx.onLayout(redraw);
        if (ui.isVisible && ui.isVisible('MAIN')) show(true);
        if (!timer) timer = setTimeout(tick, 0);       // a first look at once: the averages start from the app's start
        await render();
        log.info('Task Manager ready');
    },
});
