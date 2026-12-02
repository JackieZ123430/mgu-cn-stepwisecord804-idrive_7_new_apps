'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Cluster - your own gauges on the whole instrument cluster (iDrive 7), drawn by the cluster itself through
 * cluster-render (robertnisipeanu/idrive-apps, required, installed by the MGU Store).
 *
 * The work is in background() (driver.js), which runs from the head unit's start (app.json "autostart") with or
 * without this app's screen, so the gauges stay on the cluster wherever the central display is. This page shows
 * its state and sets it:
 *
 *   Cluster   Show on the cluster / Back to the factory cluster; why it isn't shown when it isn't; the values it
 *             draws (engine speed, the speed the speedometer shows and the true one, gear, coolant, oil, fuel); the
 *             link to cluster-render
 *   Design    the designs (themes/*.json: built in, and your own from the Cluster designer), the one drawn, what
 *             was wrong in its file, and how to add one
 *   Tuning    look-ahead (- / +), how the needles move, the latency test layout, the sample rates measured, and how
 *             to tune: film this app's rev counter beside the factory one (latency test) and set the look-ahead
 *             until they move together
 *
 * Off by default. The factory cluster comes back by itself when this app stops, the car data stops, or Stop all
 * is pressed (driver.js).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { Driver } = require('./driver');
const { ClusterRender } = require('./cluster_render_client');

const W = 1600, H = 520;
const TABS = ['Cluster', 'Design', 'Tuning'];
const LOOK_STEPS = [0, 25, 50, 75, 100, 125, 150, 200];

function startDriver(o) {
    const d = new Driver({ signals: o.signals, settings: o.settings, log: o.log, dir: __dirname, cacheDir: o.dataDir, onPanic: o.onPanic, ClusterRender });
    d.start();
    return d;
}

mgu.run({
    /* With or without the screen, from the head unit's start: the gauges on the cluster. */
    async background(bg) {
        return startDriver(bg);
    },

    async start(ctx) {
        const { ui, settings, log } = ctx;
        // (background() runs first; without it, e.g. a safe-mode start, the page starts the driver itself)
        const drv = ctx.background || startDriver({ signals: ctx.signals, settings, log, onPanic: ctx.onPanic, dataDir: ctx.dataDir });
        let page = 0;
        const toggle = () => { settings.set('enabled', settings.get('enabled') !== true); return render(); };
        const lookStep = (dir) => () => {
            const v = Number(settings.get('lookAhead')) || 0;
            const i = LOOK_STEPS.reduce((best, s, k) => (Math.abs(s - v) < Math.abs(LOOK_STEPS[best] - v) ? k : best), 0);
            settings.set('lookAhead', LOOK_STEPS[Math.max(0, Math.min(LOOK_STEPS.length - 1, i + dir))]);
            return render();
        };

        function line(cv, t, x, y, w, label, value, col) {
            cv.text(label, x, y, 22, t.dim, { font: 'bold' });
            cv.text(value, x + w, y, 24, col || t.text, { align: 'right', font: 'bold', literal: true });
        }

        function drawCluster(cv, t, s) {
            const bottom = G.pageBottom(cv) - 8, on = settings.get('enabled') === true;
            const p = G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP, 'On the instrument cluster');
            const head = s.shown ? (s.layout === 'test' ? 'Latency test on the cluster' : (s.design ? s.design.name : 'Your design') + ' is on the cluster')
                : on ? 'Not shown yet' : 'Factory cluster';
            cv.text(head, 48, G.TOP + 96, 34, s.shown ? (t.ok || t.text) : on ? t.warn : t.text, { font: 'bold' });
            if (!s.shown && s.why) cv.text(s.why, 48, G.TOP + 132, 22, t.dim);
            G.button(cv, t, 48, G.TOP + 170, 420, 64, on ? 'Back to the factory cluster' : 'Show on the cluster', toggle,
                { key: 'toggle', primary: !on });
            const notes = [
                'The factory cluster comes back by itself when the car data stops,',
                'when this app stops, or with Stop all. Its warning lights and',
                'messages stay on top of these gauges.',
            ];
            notes.forEach((n, i) => cv.text(n, 48, G.TOP + 290 + i * 28, 20, t.dim));
            cv.text('Needs cluster-render (robertnisipeanu/idrive-apps) from the MGU Store.', 48, p.y + p.h - 24, 18, t.dim);

            const q = G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP, 'What it draws');
            const u = settings.get('unit') === 'mph' ? 'mph' : 'km/h';
            const val = (v, unit) => (v === null || v === undefined ? '--' : v + (unit ? ' ' + unit : ''));
            const trueSpeed = s.kmh === null ? null : Math.round(u === 'mph' ? s.kmh / 1.609344 : s.kmh);
            const gear = s.stage === 'P' || s.stage === 'R' || s.stage === 'N' ? s.stage : s.gear > 0 ? 'D' + s.gear : s.stage;
            line(cv, t, 824, G.TOP + 84, 728, 'Engine speed', val(s.rpm, 'rpm'));
            line(cv, t, 824, G.TOP + 122, 728, 'Speed shown', val(s.shownSpeed, u) + (trueSpeed === null ? '' : '   (true ' + trueSpeed + ')'));
            line(cv, t, 824, G.TOP + 160, 728, 'Gear', val(gear));
            line(cv, t, 824, G.TOP + 198, 728, 'Coolant', val(s.coolant, '°C'));
            line(cv, t, 824, G.TOP + 236, 728, 'Oil / fuel', val(s.oil, '\u00b0C') + '  ·  ' + val(s.fuelL, 'l'));
            cv.fillRect(824, G.TOP + 262, 728, 1, withAlpha(t.tick, 0.3));
            line(cv, t, 824, G.TOP + 300, 728, 'cluster-render', s.connected ? 'connected (' + s.backend + ')' : on ? 'not connected' : 'off',
                s.connected ? t.text : t.dim);
            line(cv, t, 824, G.TOP + 338, 728, 'Cluster', s.events.target || '--', t.dim);
            line(cv, t, 824, G.TOP + 376, 728, 'Phone map', s.map || '--', t.dim);
            if (s.events.budget) line(cv, t, 824, G.TOP + 414, 728, 'Upload budget', s.events.budget, t.dim);
            if (s.events.problem) cv.text(s.events.problem, 824, q.y + q.h - 24, 18, t.warn, { literal: true });
        }

        const designs = drv.themes();
        const pick = (dir) => () => {
            const ids = designs.map((d) => d.id), i = ids.indexOf(drv.themeId());
            if (ids.length) drv.select(ids[(i + dir + ids.length) % ids.length]);
            return render();
        };

        function drawDesign(cv, t, s) {
            const bottom = G.pageBottom(cv) - 8, id = drv.themeId();
            const p = G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP, 'Designs');
            G.button(cv, t, 584, G.TOP + 14, 76, 44, '<', pick(-1), { key: 'design-' });
            G.button(cv, t, 676, G.TOP + 14, 76, 44, '>', pick(1), { key: 'design+' });
            designs.slice(0, 8).forEach((d, i) => {
                const y = G.TOP + 78 + i * 46, on = d.id === id;
                if (on) cv.roundRect(40, y - 4, 728, 42, 8, withAlpha(t.accent, 0.22));
                cv.text(d.name, 60, y + 26, 24, on ? t.text : t.dim, { font: 'bold', literal: true });
                cv.text(d.id + '.json' + (d.problems.length ? '  ·  ' + d.problems.length + ' fixed' : ''), 748, y + 26, 18, d.problems.length ? t.warn : t.dim,
                    { align: 'right', literal: true });
                if (cv.own) cv.target(40, y - 4, 728, 42, () => { drv.select(d.id); return render(); }, 'design-' + d.id, 8);
            });
            if (designs.length > 8) cv.text('and ' + (designs.length - 8) + ' more: < >', 60, p.y + p.h - 24, 18, t.dim);
            if (s.layout === 'test') cv.text('The latency test is on (Tuning): it is drawn instead.', 60, p.y + p.h - 24, 18, t.warn);

            const q = G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP, 'Make your own');
            const how = [
                '1. Open the Cluster designer (its link is in this app\'s README',
                '   on GitHub) on a computer or a phone.',
                '2. Start from a design, move and change the dials, readouts',
                '   and bars, and press Download: a .json file.',
                '3. On GitHub, upload it to apps/swc_cluster/themes/ on main.',
                '4. Update Cluster in the MGU Store, then pick it here.',
            ];
            how.forEach((n, i) => cv.text(n, 824, G.TOP + 84 + i * 30, 20, t.text, { literal: true }));
            const cur = designs.filter((d) => d.id === id)[0];
            if (cur && cur.problems.length) {
                cv.text('In ' + cur.id + '.json (fixed when drawn):', 824, G.TOP + 290, 18, t.warn, { literal: true });
                cur.problems.slice(0, 4).forEach((pr, i) => cv.text(pr.length > 70 ? pr.slice(0, 68) + '..' : pr, 824, G.TOP + 318 + i * 26, 17, t.dim, { literal: true }));
            }
        }

        function drawTuning(cv, t, s) {
            const bottom = G.pageBottom(cv) - 8;
            G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP, 'Keeping up with the factory gauges');
            const look = Number(settings.get('lookAhead')) || 0;
            cv.text('Look-ahead', 48, G.TOP + 84, 24, t.text, { font: 'bold' });
            cv.text('how far ahead the needles point, to make up for the delay', 48, G.TOP + 110, 18, t.dim);
            cv.text(String(look), 560, G.TOP + 96, 40, t.text, { font: 'num', align: 'right' });
            cv.text('ms', 572, G.TOP + 96, 24, t.dim);
            G.button(cv, t, 620, G.TOP + 60, 64, 52, '-', lookStep(-1), { key: 'look-' });
            G.button(cv, t, 696, G.TOP + 60, 64, 52, '+', lookStep(1), { key: 'look+' });
            const anim = settings.get('drive') !== 'direct', test = settings.get('clusterLayout') === 'test';
            G.button(cv, t, 48, G.TOP + 150, 340, 56, anim ? 'Moved by the cluster' : 'Moved by this app',
                () => { settings.set('drive', anim ? 'direct' : 'anim'); return render(); }, { key: 'drive' });
            G.button(cv, t, 404, G.TOP + 150, 356, 56, test ? 'Latency test: on' : 'Latency test: off',
                () => { settings.set('clusterLayout', test ? 'full' : 'test'); return render(); }, { key: 'test', primary: test });
            const how = [
                'To tune: set the cluster to the map view, turn on the latency test',
                '(one rev counter between the factory dials) and film both while',
                'revving, at 240 fps if your phone has it. If this needle trails the',
                'factory one, raise the look-ahead; if it runs ahead, lower it.',
            ];
            how.forEach((n, i) => cv.text(n, 48, G.TOP + 260 + i * 28, 20, t.dim));

            G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP, 'Measured');
            const hz = (x) => (x ? x.toFixed(1) + ' a second' : '--');
            const ms = (x) => (x ? x + ' ms apart' : '');
            line(cv, t, 824, G.TOP + 84, 728, 'Engine speed samples', hz(s.rpmHz) + (s.rpmInterval ? '  ·  ' + ms(s.rpmInterval) : ''));
            line(cv, t, 824, G.TOP + 122, 728, 'Speed samples', hz(s.speedHz) + (s.speedInterval ? '  ·  ' + ms(s.speedInterval) : ''));
            line(cv, t, 824, G.TOP + 160, 728, 'Messages to the cluster', hz(s.sentPerSec));
            const notes = [
                'The car sends these to the head unit; the factory cluster gets them',
                'sooner. Each sample replaces each needle\'s animation, which the',
                'cluster plays at its own frame rate: nothing is sent per frame.',
            ];
            notes.forEach((n, i) => cv.text(n, 824, G.TOP + 230 + i * 28, 20, t.dim));
        }

        async function render() {
            const t = ctx.theme(), s = drv.status();
            const cv = ctx.canvas(W, H).clear(t.bg);
            if (page === 0) drawCluster(cv, t, s); else if (page === 1) drawDesign(cv, t, s); else drawTuning(cv, t, s);
            G.frame(cv, t, TABS, page, [s.shown && { text: 'ON CLUSTER' }]);
            await ui.image('MAIN_GFX', cv);
        }
        let last = 0;
        ctx.loop('MAIN', 2, () => {
            if (Date.now() - last < 500) return Promise.resolve();
            last = Date.now();
            return render();
        }, { maxFps: 4 });
        ui.onClick('BTN_TOGGLE', toggle);
        ui.onClick('BTN_DESIGN', pick(1));
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ctx.onTab((i) => { page = i; return render(); });
        settings.onChange(() => render().catch((e) => log.error('render', e)));
        await render();
        log.info('Cluster page ready');
    },
});
