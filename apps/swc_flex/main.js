'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Flex Fuel - the ethanol content of the fuel (E%), as the engine unit (DME) reports it from a flex fuel kit's
 * sensor (MHD's, bootmod3's, or any kit that feeds the DME: read the same way for every tune).
 *
 *   Ethanol   E% big, on a 0-100 bar with E10 / E30 / E50 / E85 marked; the target; the fuel in the tank; the
 *             last 24 hours
 *   Fill-up   how much E85 and pump fuel (93, ...) take a full tank to the target, from the E% measured now and
 *             the fuel in the tank, in litres or US gallons (setting). The tank's size: set by hand, or (Auto)
 *             learned from the fuel level the car reports after a fill-up (tank.js: the car reports no size)
 *   History   E% over the last days (setting), lowest, highest
 *   Source    what each way of reading E% answered (DME identifier 550D, OBD-II PID 52), raw bytes included,
 *             and whether the DME lists PID 52 as supported: which one a tune fills differs, so this page says
 *             which works on this car
 *
 * READ ONLY. It talks to the DME through kit/readonly-diag.js, which refuses everything but reading requests
 * (22 ReadDataByIdentifier, 01 OBD current data) before they leave the head unit: no writes, no sessions, no
 * memory access. It reads only while its screen is shown, every few seconds (setting), and stops at once when
 * Stop all (kit/panic.js) is pressed. Close the app while flashing the DME (any diagnostic traffic during a
 * flash is best avoided).
 *
 * Demo: without a diagnostic link (the emulator) it shows sample data, marked DEMO (setting "demo").
 *
 * The rev counter (tach.js): bootmod3 keeps E% in its own memory, where no standard request reaches, but shows it
 * on the tachometer needle while the cruise control button is held (50 % = 5,000 rpm), drawn from the engine speed
 * the car sends. The app starts with the head unit (app.json autostart: background() below, only watching three of
 * the car's signals, no diagnostic requests), so it sees that whenever it happens.
 */
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { SOURCES, DME, EthanolReader, byKey } = require('./ethanol');
const { plan, unitOf, toUnit, toLitres } = require('./blend');
const { History } = require('./history');
const { TankLearner } = require('./tank');
const { TachReader } = require('./tach');

const W = 1600, H = 520;
const TABS = ['Ethanol', 'Fill-up', 'History', 'Source', 'Rev counter'];
const PG_E = 0, PG_FILL = 1, PG_HIST = 2, PG_SRC = 3, PG_TACH = 4;
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const MARKS = [10, 30, 50, 85];
const NRC = { 0x11: 'service not supported', 0x12: 'not supported', 0x13: 'wrong length', 0x22: 'conditions not correct',
    0x31: 'not supported (out of range)', 0x33: 'access denied', 0x7F: 'not in this session' };

const isNum = (x) => typeof x === 'number' && isFinite(x);
// what the pump fuel is called on the page (setting pumpName)
const PUMP_NAMES = { pump: 'Pump fuel', 93: '93 octane', 91: '91 octane', 95: '95 (Super)', 98: '98 (Super Plus)' };
function ago(ms) {
    if (!isNum(ms)) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
}

/** The rev counter, watched from the head unit's start: the engine's state and the speed it shows. */
function startTach(bg) {
    const tach = new TachReader(path.join(bg.dataDir, 'tach.json'), { log: bg.log }).load();
    bg.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
        statusCarSpeed2: (v) => { const k = v && Number(v.speedVehicleCentreOfGravity); tach.speed(isNum(k) ? k / 64 : null); },
    }, bg.log, { pollMs: 1000 }).then((s) => bg.log.info('road speed ' + (s.error ? 'not available: ' + s.error : 'watched')));
    bg.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
        statusEngineStatus: (v) => tach.engine(v && v.statusEngineRunDrive),
        statusEngineSpeed2: (v) => {
            const r = v && Number(v.actualValueRPMEngineCrankshaft);
            if (isNum(r) && r < 65535) tach.rpm(r * 0.25);
        },
    }, bg.log, { pollMs: 500 }).then((s) => bg.log.info('rev counter ' + (s.error ? 'not available: ' + s.error : 'watched')));
    return tach;
}

mgu.run({
    async background(bg) { return startTach(bg); },

    async start(ctx) {
        const { ui, settings, log } = ctx;
        // (background() runs first; without it, e.g. a safe-mode start, the page watches the rev counter itself)
        const tach = ctx.background || startTach(ctx);
        const num = (k, d) => (isNum(Number(settings.get(k))) ? Number(settings.get(k)) : d);
        /* ---------- volumes: kept in litres (as the car sends them), shown in the unit set ---------- */
        const unit = () => unitOf(settings.get('volumeUnit'));
        /** the tank's size set by hand, in litres (the setting of the unit in use) */
        const tankSet = () => (unit().key === 'gal' ? toLitres(num('tankSizeGal', 15.9), unit()) : num('tankSize', 60));
        /** where the size comes from: 'learned' (Auto, learned), 'waiting' (Auto, not learned yet: the setting), 'set' */
        const tankSource = () => (settings.get('tankMode') === 'manual' ? 'set' : learner.size() ? 'learned' : 'waiting');
        /** the tank's size in litres */
        const tankSize = () => (tankSource() === 'learned' ? learner.size() : tankSet());
        /** litres as the unit's number, with its decimals ("15.9", "60") */
        const vol = (l) => toUnit(l, unit()).toFixed(unit().dec);
        const pumpName = () => PUMP_NAMES[settings.get('pumpName')] || PUMP_NAMES.pump;

        /* ---------- the diagnostic link (reading only) and the reader ---------- */
        const link = new ReadOnlyDiag(ctx.signals, log);
        link.init().then(() => log.info('diagnostic link ready'), (e) => log.warn('diagnostic link: ' + e));
        const READ_MS = 1500;
        // (a link that never answers, e.g. one still starting, counts as no answer after 3 x its timeout)
        const read = (s) => Promise.race([
            link.physical(DME, s.sid, s.data, READ_MS,
                (r) => (r[0] === s.sid + 0x40 && r[1] === s.data[0]) || (r[0] === 0x7F && r[1] === s.sid)),
            new Promise((res) => setTimeout(() => res(null), 3 * READ_MS)),
        ]);
        // (by hand, or the rev counter: the DME is still asked, as Auto, so the Source page shows what it says)
        const reader = new EthanolReader(read, { prefer: () => { const s = settings.get('source'); return !s || s === 'manual' || s === 'tach' ? 'auto' : s; } });

        const history = new History(path.join(ctx.dataDir, 'ethanol-history.json'), { log }).load();
        const learner = new TankLearner(path.join(ctx.dataDir, 'tank.json'), { log }).load();

        /* ---------- demo: no diagnostic link (the emulator), or asked for ---------- */
        const t0 = Date.now();
        const demo = () => {
            const m = settings.get('demo');
            if (m === 'on') return true;
            if (m === 'off' || reader.current()) return false;
            return Date.now() - t0 > 6000 && !link.available;
        };
        const demoValue = (at) => Math.round((48 + 4 * Math.sin(at / 90000) + 2 * Math.sin(at / 23000)) * 10) / 10;
        const demoHistory = (from) => {
            const pts = [], now = Date.now();
            let e = 31;
            for (let at = from; at <= now; at += HOUR) {
                if ((at / DAY | 0) % 4 === 0 && at % DAY < HOUR) e = 25 + ((at / DAY | 0) * 37 % 45);   // a fill-up now and then
                // the last day and a half: the live sample value, so the pages agree
                pts.push([at, now - at < 36 * HOUR ? demoValue(at) : e + Math.sin(at / 7e6)]);
            }
            return pts;
        };

        /* ---------- the fuel in the tank (the cluster's, when the car sends it) ---------- */
        let tankLive = null, tankT = 0, handL = null;
        ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
            statusRangeTankStatus: (v) => {
                const l = v && Number(v.fluidLevelFuelTank);
                if (isNum(l) && l > 0 && l < 255) {
                    tankLive = l; tankT = Date.now();
                    if (learner.feed(l, tankT)) redraw();
                }
            },
            // (also read every 10 s: a level that doesn't change may not be sent again, and learning needs it held)
        }, log, { pollMs: 10000 }).then((s) => log.info('tank level ' + (s.error ? 'not available: ' + s.error : 'subscribed')));
        const tankNow = () => {
            const tank = tankSize();
            if (demo()) return { l: 24, live: true, demo: true };
            if (isNum(tankLive) && Date.now() - tankT < 120000) return { l: Math.min(tankLive, tank), live: true };
            return { l: handL !== null ? handL : Math.round(tank / 4), live: false };
        };

        /* ---------- reading: only while the screen shows, and never during Stop all ---------- */
        let shown = false, timer = null, panic = false, busy = false;
        if (ctx.onPanic) ctx.onPanic((on) => { panic = !!on; if (panic) { link.cancel(); log.info('Stop all: not reading'); } });
        async function tick() {
            timer = null;
            if (!shown || panic || busy) return;
            busy = true;
            try {
                if (!demo()) {
                    await reader.poll();
                    const c = reading();
                    if (c && c.at > Date.now() - 1000) history.add(c.value, c.at);
                }
            } catch (e) { log.warn('read: ' + (e && e.message || e)); }
            busy = false;
            redraw();
            if (shown && !timer) timer = setTimeout(tick, num('interval', 5) * 1000);
        }
        function show(on) {
            if (on === shown) return;
            shown = on;
            if (on) { if (!timer) timer = setTimeout(tick, 0); } else {
                if (timer) { clearTimeout(timer); timer = null; }
                link.cancel();
                history.flush();
            }
        }
        if (ui.onVisible) ui.onVisible((name, visible) => { if (name === 'MAIN') show(visible); });
        settings.onChange((k) => {
            if (k === 'source') reader.reprobe();
            if (k === 'interval' && timer) { clearTimeout(timer); timer = setTimeout(tick, 0); }
            redraw();
        });
        process.on('exit', () => history.flush());

        /** The E% shown: { value, source, at, demo, manual } or null. */
        const manual = () => settings.get('source') === 'manual';
        function reading() {
            if (demo()) return { value: demoValue(Date.now()), source: 'DEMO', at: Date.now(), demo: true };
            if (manual()) return { value: num('manualE', 10), source: 'MANUAL', at: Date.now(), manual: true };
            const src = settings.get('source') || 'auto', t = tach.current(), d = reader.current();
            const fromTach = t && { value: t.value, source: 'TACH', at: t.at, tach: true };
            if (src === 'tach') return fromTach || null;
            // Auto: the DME when it says more than 0 %, else what the rev counter showed at key-on
            if (src === 'auto' && fromTach && !(d && d.value > 0)) return fromTach;
            return d;
        }
        const shortOf = (r) => (r.tach ? 'the rev counter (cruise held)' : r.manual ? 'by hand' : byKey(r.source).short);
        const fromText = (r) => (r.demo ? 'sample data (no diagnostic link)' : r.manual ? 'set by hand' : 'from ' + shortOf(r));
        /** Every source that answered says 0 %: with a sensor fitted, the tune keeps its reading to itself (bootmod3
         * does; the DME's own identifiers then stay at 0). */
        const zeroOnly = () => {
            const ok = SOURCES.map((s) => reader.results[s.key]).filter((x) => x && x.state === 'ok');
            return ok.length > 0 && ok.every((x) => x.value === 0);
        };
        const setManual = () => { settings.set('source', 'manual'); return render(); };
        const stepE = (by) => () => { settings.set('manualE', Math.max(0, Math.min(100, Math.round(num('manualE', 10)) + by))); return render(); };

        /* ---------- Ethanol ---------- */
        function drawEthanol(cv, t) {
            const r = reading(), bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP - 8, 'Ethanol content');
            if (r) {
                const v = r.value, cx = 404;
                const n = String(Math.round(v)), wE = cv.textWidth('E', 64, { font: 'bold' }), wN = cv.textWidth(n, 150, { font: 'num' });
                const x = cx - (wE + 10 + wN) / 2;
                cv.text('E', x, 236, 64, t.dim, { font: 'bold' });
                cv.text(n, x + wE + 10, 252, 150, t.text, { font: 'num' });
                cv.text('% ethanol', cx, 292, 22, t.dim, { align: 'center', font: 'bold' });
                G.bar(cv, t, 64, 322, 680, 60, { value: v, min: 0, max: 100, head: false, ticks: [0].concat(MARKS, [100]),
                    labels: MARKS.map((m) => ({ value: m, text: 'E' + m })) });
                cv.text(fromText(r) + (r.demo || r.manual ? '' : '  ·  ' + ago(Date.now() - r.at)), cx, p.y + p.h - 22, 20, t.dim, { align: 'center' });
                if (r.manual) {
                    // set by hand: from the flex gauge (bootmod3's, MHD's app); in steps of 1 %
                    G.button(cv, t, 64, 400, 120, 64, '-', stepE(-1), { key: 'e-minus' });
                    G.button(cv, t, 624, 400, 120, 64, '+', stepE(1), { key: 'e-plus' });
                    cv.text('Set it to what your flex gauge shows', 404, 444, 20, t.dim, { align: 'center' });
                } else if (zeroOnly() && !r.demo && !r.tach) {
                    cv.text('The DME answers 0 %. Does your flex gauge show more?', 404, 414, 21, t.warn, { align: 'center', font: 'bold' });
                    cv.text('bootmod3: standing still, hold cruise control until E% shows on the rev counter.', 404, 442, 18, t.dim, { align: 'center' });
                    G.button(cv, t, 254, 462, 300, 56, 'Set by hand', setManual, { key: 'to-manual' });
                }
            } else {
                const tried = SOURCES.some((s) => reader.results[s.key]);
                cv.text(tried ? 'The DME reports no E%' : 'Reading the DME...', 404, 230, 34, tried ? t.warn : t.dim, { align: 'center', font: 'bold' });
                if (tried) {
                    cv.text('Neither identifier 550D nor OBD-II PID 52 answered with a value.', 404, 280, 20, t.dim, { align: 'center' });
                    cv.text('Ignition on? The Source page shows what each one answered.', 404, 310, 20, t.dim, { align: 'center' });
                }
            }

            // right: against the target, the tank, the last 24 hours
            const q = G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP - 8, 'Your fuel');
            const target = num('target', 30), tank = tankNow();
            const line = (y, label, value, col) => {
                cv.text(label, 824, y, 22, t.dim, { font: 'bold' });
                cv.text(value, 1552, y, 26, col || t.text, { align: 'right', font: 'bold' });
            };
            if (r) {
                const d = Math.round(r.value - target);
                line(G.TOP + 84, 'Target E' + target, d === 0 ? 'on target' : Math.abs(d) + ' % ' + (d > 0 ? 'above' : 'below'), Math.abs(d) <= 3 ? t.ok || t.text : t.warn);
            } else line(G.TOP + 84, 'Target E' + target, '--', t.dim);
            const u = unit().name;
            line(G.TOP + 124, 'In the tank', vol(tank.l) + ' ' + u + ' of ' + vol(tankSize()) + ' ' + u + (tank.live ? '' : ' (not from the car)'), tank.live ? t.text : t.dim);
            const from = Date.now() - DAY;
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / HOUR, pt[1]]);
            if (pts.length) {
                const ys = pts.map((pt) => pt[1]);
                line(G.TOP + 164, 'Last 24 hours', 'E' + Math.round(Math.min.apply(null, ys)) + ' to E' + Math.round(Math.max.apply(null, ys)));
            } else line(G.TOP + 164, 'Last 24 hours', 'no readings yet', t.dim);
            G.chart(cv, t, 816, G.TOP + 188, 744, q.y + q.h - G.TOP - 200, {
                xMin: -24, xMax: 0, yMin: 0, yMax: 100, xStep: 6, yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : -v + ' h'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, label: 'target', color: t.accent }],
                series: [{ pts, color: t.accent, fill: 0.16, width: 2.5 }], empty: 'No readings in the last 24 hours',
            });
        }

        /* ---------- Fill-up ---------- */
        function drawFill(cv, t) {
            const r = reading(), tank = tankNow(), size = tankSize(), u = unit(), pn = pumpName();
            const pnIn = pn === PUMP_NAMES.pump ? 'pump fuel' : pn;          // within a sentence
            const nowE = r ? r.value : num('manualE', 10), target = num('target', 30);
            const e85 = num('e85Share', 85), pump = num('pumpShare', 10);
            // (planned in the unit shown: its rounding is the unit's)
            const res = plan({ tank: toUnit(size, u), nowL: toUnit(tank.l, u), nowE, target, e85, pump, pumpName: pnIn });
            const bottom = G.pageBottom(cv);
            const step = (k, by, lo, hi, d) => () => { settings.set(k, Math.max(lo, Math.min(hi, num(k, d) + by))); return render(); };
            const row = (y, label, value, unit, sub, minus, plus, key) => {
                cv.text(label, 44, y + 30, 24, t.text, { font: 'bold' });
                if (sub) cv.text(sub, 44, y + 56, 18, t.dim);
                cv.text(unit, 536, y + 38, 26, t.dim);
                cv.text(String(value), 524, y + 38, 40, t.text, { font: 'num', align: 'right' });
                if (minus) G.button(cv, t, 590, y + 4, 64, 52, '-', minus, { key: key + '-' });
                if (plus) G.button(cv, t, 666, y + 4, 64, 52, '+', plus, { key: key + '+' });
            };
            G.panel(cv, t, 24, G.TOP, 744, bottom - G.TOP - 8, 'The tank now');
            const src = tankSource();
            const of = ', of ' + vol(size) + ' ' + u.name + (src === 'learned' ? ' (learned)' : '');
            const stepL = toLitres(u.step, u);
            row(G.TOP + 50, 'Fuel in the tank', vol(tank.l), u.name, (tank.demo ? 'sample data' : tank.live ? 'from the car' : 'set by hand (the car sent none)') + of,
                tank.live ? null : () => { handL = Math.max(0, tank.l - stepL); return render(); },
                tank.live ? null : () => { handL = Math.min(size, tank.l + stepL); return render(); }, 'fill-l');
            const byHand = !r || r.manual;
            row(G.TOP + 140, 'Ethanol in it now', Math.round(nowE), '%', r && !r.manual ? (r.demo ? 'sample data' : 'measured, ' + shortOf(r)) : 'set by hand' + (r ? '' : ' (no reading)'),
                byHand ? step('manualE', -1, 0, 100, 10) : null, byHand ? step('manualE', 1, 0, 100, 10) : null, 'fill-e');
            row(G.TOP + 230, 'Target', target, '%', 'E' + target + ' = ' + target + ' % ethanol, with a full tank', step('target', -5, 0, 100, 30), step('target', 5, 0, 100, 30), 'fill-target');
            row(G.TOP + 320, 'E85 at the station', e85, '%', 'often 70 - 85 %, less in winter: see the pump\'s label', step('e85Share', -5, 50, 85, 85), step('e85Share', 5, 50, 85, 85), 'fill-e85');
            cv.text(pn + ': ' + pump + ' % ethanol (Settings)', 44, G.TOP + 418, 18, t.dim);
            const tankText = 'Tank ' + vol(size) + ' ' + u.name + (src === 'learned' ? ', learned from the car'
                : src === 'set' ? ', set in Settings' : ', from Settings until learned: open the app after filling up');
            cv.text(tankText, 44, G.TOP + 444, 18, src === 'waiting' ? t.warn : t.dim);
            if (src === 'learned') {
                G.button(cv, t, 620, G.TOP + 406, 128, 48, 'Relearn', () => { learner.forget(); return render(); }, { key: 'tank-forget', confirm: true });
            }

            G.panel(cv, t, 784, G.TOP, 792, bottom - G.TOP - 8, 'To fill up' + (res.room > 0 ? ' (' + res.room.toFixed(u.dec) + ' ' + u.name + ')' : ''));
            if (res.room <= 0) { cv.text(res.why || 'the tank is full', 808, G.TOP + 120, 28, t.dim, { font: 'bold' }); return; }
            cv.text('E85', 808, G.TOP + 100, 26, t.dim, { font: 'bold', spacing: 1.5 });
            const w1 = cv.text(res.e85L.toFixed(1), 808, G.TOP + 186, 84, t.text, { font: 'num' });
            cv.text(u.name, 818 + w1, G.TOP + 186, 32, t.dim);
            cv.text(pn.toUpperCase(), 1180, G.TOP + 100, 26, t.dim, { font: 'bold', spacing: 1.5 });
            const w2 = cv.text(res.pumpL.toFixed(1), 1180, G.TOP + 186, 84, t.text, { font: 'num' });
            cv.text(u.name, 1190 + w2, G.TOP + 186, 32, t.dim);
            cv.text('Ends at ' + res.result + ' % ethanol', 808, G.TOP + 250, 28, res.reachable ? t.text : t.warn, { font: 'bold' });
            if (!res.reachable) cv.text(res.why, 808, G.TOP + 282, 20, t.warn);
            cv.text('Put the E85 in first: it mixes as you fill the rest.', 808, G.TOP + 320, 18, t.dim);
            cv.fillRect(808, G.TOP + 344, 744, 1, withAlpha(t.tick, 0.3));
            cv.text('Full with E85 only', 808, G.TOP + 384, 22, t.dim, { font: 'bold' });
            cv.text('E' + Math.round(res.e85Only), 1552, G.TOP + 384, 26, t.text, { align: 'right', font: 'bold' });
            cv.text('Full with ' + pnIn + ' only', 808, G.TOP + 422, 22, t.dim, { font: 'bold' });
            cv.text('E' + Math.round(res.pumpOnly), 1552, G.TOP + 422, 26, t.text, { align: 'right', font: 'bold' });
        }

        /* ---------- History ---------- */
        function drawHistory(cv, t) {
            const days = num('historyDays', 30), from = Date.now() - days * DAY, r = reading(), target = num('target', 30);
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / DAY, pt[1]]);
            const bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Ethanol, last ' + (days === 1 ? '24 hours' : days + ' days') + (r && r.demo ? ' (sample data)' : ''));
            if (pts.length) {
                const ys = pts.map((pt) => pt[1]);
                const stats = [['Lowest', 'E' + Math.round(Math.min.apply(null, ys))], ['Highest', 'E' + Math.round(Math.max.apply(null, ys))],
                    ['Now', r ? 'E' + Math.round(r.value) : '--'], ['Readings', String(pts.length)]];
                stats.forEach((s, i) => {
                    const x = 48 + i * 300;
                    cv.text(s[0].toUpperCase(), x, G.TOP + 76, 18, t.dim, { font: 'bold', spacing: 1.5 });
                    cv.text(s[1], x, G.TOP + 112, 32, t.text, { font: 'bold' });
                });
            }
            const xStep = days <= 1 ? 1 / 4 : days <= 7 ? 1 : days <= 30 ? 5 : days <= 90 ? 15 : 60;
            G.chart(cv, t, 40, G.TOP + 130, 1520, p.y + p.h - G.TOP - 140, {
                xMin: -days, xMax: 0, yMin: 0, yMax: 100, xStep, yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : days <= 1 ? Math.round(-v * 24) + ' h' : Math.round(-v) + ' d'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, label: 'target E' + target, color: t.accent }],
                series: [{ pts, color: t.accent, fill: 0.16, width: 2.5 }],
                empty: 'No readings yet: they are kept while the app is open',
            });
        }

        /* ---------- Source ---------- */
        function drawSource(cv, t) {
            const bottom = G.pageBottom(cv), p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Where E% comes from');
            const linkText = link.available ? 'Diagnostic link ready' : link.error ? 'No diagnostic link: ' + link.error : 'Diagnostic link: waiting';
            cv.text(linkText, 48, G.TOP + 76, 22, link.available ? t.text : t.warn, { font: 'bold', literal: true });
            const using = reader.using ? byKey(reader.using).label : 'none yet';
            const setting = settings.get('source') || 'auto', r = reading();
            const setText = setting === 'auto' ? 'Auto' : setting === 'manual' ? 'By hand (' + Math.round(num('manualE', 10)) + ' %)' : setting === 'tach' ? 'Rev counter' : byKey(setting).label;
            cv.text('Using: ' + (r && !r.demo ? shortOf(r) : using) + '  ·  setting: ' + setText, 48, G.TOP + 108, 20, t.dim);
            G.button(cv, t, 1300, G.TOP + 52, 252, 56, 'Check again', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); return render(); }, { key: 'probe' });

            SOURCES.forEach((s, i) => {
                const y = G.TOP + 140 + i * 96, res = reader.results[s.key];
                cv.fillRect(48, y - 18, 1504, 1, withAlpha(t.tick, 0.3));
                cv.text(s.label, 48, y + 14, 26, t.text, { font: 'bold' });
                const req = (s.sid < 16 ? '0' : '') + s.sid.toString(16).toUpperCase() + ' ' + s.data.map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
                cv.text('asks the DME (0x12): ' + req, 48, y + 46, 18, t.dim, { literal: true });
                let state = demo() ? 'not asked (demo data)' : 'not asked yet', col = t.dim;
                if (res) {
                    if (res.state === 'ok') { state = 'answers ' + res.value + ' %'; col = t.ok || t.text; }
                    else if (res.state === 'refused') { state = 'refused: ' + (NRC[res.nrc] || 'NRC ' + res.nrc); col = t.warn; }
                    else if (res.state === 'none') { state = 'no answer'; col = t.warn; }
                    else { state = 'unexpected reply'; col = t.warn; }
                }
                cv.text(state, 1552, y + 14, 26, col, { align: 'right', font: 'bold' });
                if (res) cv.text((res.raw ? 'reply ' + res.raw + '  ·  ' : '') + ago(Date.now() - res.at), 1552, y + 46, 18, t.dim, { align: 'right', literal: true });
                if (s.key === 'OBD52') {
                    const sup = reader.support;
                    const says = !sup ? 'not asked yet' : sup.state === 'ok' ? (sup.pid52 ? 'yes' : 'no (the tune may not have it on)')
                        : sup.state === 'refused' ? 'refused' : sup.state === 'none' ? 'no answer' : 'unexpected reply';
                    cv.text('Listed by the DME as supported (01 40): ' + says + (sup && sup.raw ? '  ·  reply ' + sup.raw : ''), 48, y + 74, 18,
                        sup && sup.state === 'ok' && sup.pid52 ? t.text : t.dim, { literal: true });
                }
            });
            // the rev counter at key-on (bootmod3)
            {
                const y = G.TOP + 140 + SOURCES.length * 96 + 6, tr = tach.current();
                cv.fillRect(48, y - 18, 1504, 1, withAlpha(t.tick, 0.3));
                cv.text('Rev counter (bootmod3: cruise control held)', 48, y + 14, 26, t.text, { font: 'bold' });
                cv.text('standing still, the needle jumps and holds: E% = rpm / 100  ·  now: ' + tach.seen, 48, y + 46, 18, t.dim, { literal: true });
                cv.text(tr ? 'showed ' + tr.value + ' %' : 'not seen yet', 1552, y + 14, 26, tr ? t.ok || t.text : t.dim, { align: 'right', font: 'bold' });
                cv.text(tr ? ago(Date.now() - tr.at) : 'standing still, hold cruise control until E% shows', 1552, y + 46, 18, t.dim, { align: 'right' });
            }
            cv.text('Reading only, nothing is written. Ignition on: the DME doesn\'t answer while the car sleeps. Close the app while flashing the DME.', 48, p.y + p.h - 20, 18, t.dim);
        }

        /* ---------- Rev counter: what the car sends, to see what the needle does with cruise control held ---------- */
        function drawTach(cv, t) {
            const bottom = G.pageBottom(cv), now = Date.now();
            const pts = tach.trace.filter((s) => s[1] !== null).map((s) => [(s[0] - now) / 1000, s[1]]);
            const top = Math.max(2000, Math.ceil((Math.max.apply(null, [0].concat(pts.map((p) => p[1]))) + 300) / 1000) * 1000);
            const p = G.panel(cv, t, 24, G.TOP, 1000, bottom - G.TOP - 8, 'Engine speed the car sends, last 30 s');
            G.chart(cv, t, 40, G.TOP + 56, 968, p.h - 64, {
                xMin: -30, xMax: 0, yMin: 0, yMax: top, xStep: 5, yStep: top > 4000 ? 2000 : 500,
                xFmt: (v) => (v === 0 ? 'now' : v + ' s'), yFmt: (v) => String(v),
                series: [{ pts, color: t.accent, width: 2.5 }], empty: 'Nothing received yet: is the ignition on?',
            });
            const q = G.panel(cv, t, 1040, G.TOP, 536, bottom - G.TOP - 8, 'What the app sees');
            const line = (i, label, value, col) => {
                const y = G.TOP + 84 + i * 40;
                cv.text(label, 1060, y, 20, t.dim, { font: 'bold' });
                cv.text(String(value), 1556, y, 22, col || t.text, { align: 'right', font: 'bold', literal: true });
            };
            const raw = tach.raw, recent = tach.trace.filter((s) => now - s[0] < 3000 && s[1] !== null).map((s) => s[1]);
            const spread = recent.length ? Math.max.apply(null, recent) - Math.min.apply(null, recent) : null;
            line(0, 'Engine state', raw.state === undefined ? 'not sent' : String(raw.state), raw.state === undefined ? t.warn : null);
            line(1, 'Road speed', raw.kmh === undefined ? 'not sent' : (isNum(raw.kmh) ? raw.kmh.toFixed(1) : String(raw.kmh)) + ' km/h', raw.kmh === undefined ? t.warn : null);
            line(2, 'Engine speed', raw.rpm === undefined ? 'not sent' : (isNum(raw.rpm) ? raw.rpm.toFixed(2) : String(raw.rpm)) + ' rpm', raw.rpm === undefined ? t.warn : null);
            line(3, 'It wanders (last 3 s)', spread === null ? '--' : spread.toFixed(2) + ' rpm');
            line(4, 'Received: rpm / state / speed', tach.counts.rpm + ' / ' + tach.counts.state + ' / ' + tach.counts.speed);
            line(5, 'Now', tach.seen, tach.seen === 'reading' ? t.ok || t.text : null);
            const tr = tach.current();
            line(6, 'E% from it', tr ? tr.value + ' %, ' + ago(now - tr.at) : 'none yet', tr ? t.ok || t.text : t.dim);
            cv.text('Standing still, hold cruise control until E% shows, then look here.', 1060, q.y + q.h - 22, 17, t.dim);
        }

        /* ---------- frame ---------- */
        let page = 0;
        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            if (page === PG_E) drawEthanol(cv, t);
            else if (page === PG_FILL) drawFill(cv, t);
            else if (page === PG_HIST) drawHistory(cv, t);
            else if (page === PG_TACH) drawTach(cv, t);
            else drawSource(cv, t);
            G.frame(cv, t, TABS, page, [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }
        function redraw() { if (shown) render().catch((e) => log.error('render', e)); }

        let lastDraw = 0;
        ctx.loop('MAIN', 4, () => {
            show(true);
            if (Date.now() - lastDraw < 1000) return Promise.resolve();      // the values change every few seconds
            lastDraw = Date.now();
            return render();
        }, { maxFps: 10 });
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ui.onClick('BTN_PROBE', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); });
        ctx.onTab((i) => { page = i; return render(); });
        if (ctx.onLayout) ctx.onLayout(redraw);
        if (ui.isVisible && ui.isVisible('MAIN')) show(true);
        await render();
        log.info('Flex Fuel ready');
    },
});
