'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * predict.js - where a value (engine speed, road speed) will be a moment from now, from the samples the car sends.
 *
 * The head unit gets engine and road speed about 20 times a second, later than the instrument cluster does, and
 * what it draws reaches the cluster later again. A needle drawn at the last sample therefore trails the factory
 * one. Pointing it where the value is heading, LEAD ms ahead, takes most of that back while the value moves
 * steadily (a pull through the gears, braking); when the value stands still the prediction is the value itself.
 *
 *   const p = new Predictor({ tauMs, maxDelta, deadband })
 *   p.add(value, atMs)          a sample (as it arrived)
 *   p.ahead(leadMs)             the value leadMs after the last sample: value + rate * lead, the change clamped to
 *                               maxDelta and to 0 within deadband (idle jitter isn't amplified)
 *   p.value, p.rate (per ms), p.interval (ms between samples, smoothed), p.at, p.count
 *
 * The rate is smoothed (exponentially, tauMs) so one noisy sample doesn't fling the needle; a gap longer than
 * GAP_MS (a lost signal, the car waking) starts the rate again at 0.
 */
const GAP_MS = 500;

class Predictor {
    constructor(opts) {
        const o = opts || {};
        this.tauMs = o.tauMs || 80;
        this.maxDelta = o.maxDelta === undefined ? Infinity : o.maxDelta;
        this.deadband = o.deadband || 0;
        this.value = null;
        this.rate = 0;
        this.interval = null;
        this.at = null;
        this.count = 0;
    }

    add(v, at) {
        if (typeof v !== 'number' || !isFinite(v)) return;
        if (this.value !== null && at > this.at) {
            const dt = at - this.at;
            if (dt <= GAP_MS) {
                const k = 1 - Math.exp(-dt / this.tauMs);
                this.rate += ((v - this.value) / dt - this.rate) * k;
                this.interval = this.interval === null ? dt : this.interval + (dt - this.interval) * 0.2;
            } else this.rate = 0;
        } else if (this.value !== null && at <= this.at) return;          // out of order: skip
        this.value = v;
        this.at = at;
        this.count++;
    }

    ahead(leadMs) {
        if (this.value === null) return null;
        let d = this.rate * Math.max(0, leadMs || 0);
        if (Math.abs(d) < this.deadband) d = 0;
        d = Math.max(-this.maxDelta, Math.min(this.maxDelta, d));
        return this.value + d;
    }
}

module.exports = { Predictor, GAP_MS };
