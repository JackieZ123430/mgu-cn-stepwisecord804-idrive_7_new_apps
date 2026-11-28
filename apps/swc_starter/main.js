'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Starter Gauge - a template to copy for a new app.
 *
 *   Left:  engine speed on a 270-degree dial.
 *   Right: road speed and the highest rpm since the last reset (BTN_RESET).
 *
 * Signals come through kit/car.js, already scaled to real units. With no car data
 * for 5 s (the emulator, a bench unit) car.js switches to its simulated drive and
 * the header shows DEMO; the "demo" setting forces it on or off.
 *
 * Copy this folder to apps/<your_prefix>_<name>/, then change "id", "title" and
 * "loggingId" in app.json (both must be unique on the head unit).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');

const W = 1600, H = 520;          // the canvas every kit app draws on
const MPH = 1.609344;

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['rpm', 'speed']);

        let peak = 0;
        // every new sample (also in demo mode); the second function runs when the data
        // source switches (car <-> demo), so a demo peak never carries over to the car
        car.onSample((d) => { if (G.isNum(d.rpm)) peak = Math.max(peak, d.rpm); }, () => { peak = 0; });
        ui.onClick('BTN_RESET', () => { peak = 0; });

        function speedText(kmh) {
            if (!G.isNum(kmh)) return '--';
            return String(Math.round(settings.get('speedUnit') === 'mph' ? kmh / MPH : kmh));
        }

        // runs only while the MAIN screen is shown: every display refresh with the GPU
        // renderer, 10 times a second without it
        ctx.loop('MAIN', 10, () => {
            const t = ctx.theme(), d = car.data();
            const cv = ctx.canvas(W, H).clear(t.bg);
            G.frame(cv, t, ['Gauge'], 0, [d.demo && { text: 'DEMO' }]);

            const max = Number(settings.get('maxRpm')) || 8000;
            G.radial(cv, t, 480, 290, 210, { value: d.rpm, min: 0, max, label: 'RPM', ticks: max / 1000 });

            const unit = settings.get('speedUnit') === 'mph' ? 'MPH' : 'KM/H';
            cv.text(speedText(d.speed), 1150, 260, 140, t.text, { align: 'center', font: 'num' });
            cv.text(unit, 1150, 310, 28, t.dim, { align: 'center', font: 'bold' });
            cv.text('PEAK ' + Math.round(peak) + ' RPM', 1150, 440, 32, t.accent, { align: 'center', font: 'bold' });

            return ui.image('MAIN_GFX', cv);
        });

        log.info('Starter Gauge ready');
    },
});
