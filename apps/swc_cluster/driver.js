'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * driver.js - what Cluster does with or without its screen: reads the car, and draws on the instrument cluster
 * through cluster-render while it should.
 *
 *   const d = new Driver({ signals, settings, log, dir, onPanic, ClusterRender, now })
 *   d.start()      subscribes to the car's signals, connects to cluster-render while shown on the cluster is on
 *   d.status()     for the app's page: connection, what is shown and why not, the values, sample rates, messages
 *   d.stop()
 *
 * Shown on the cluster only while all of these hold, else every layer goes and the factory cluster comes back:
 *   - the setting "Show on the cluster" is on;
 *   - live car data: an engine speed and a road speed have come, and one of them within STALE_MS
 *     (a car standing with the engine off sends neither: the factory cluster then);
 *   - cluster-render answered (hello);
 *   - Stop all (kit/panic.js) is not pressed.
 *
 * Each engine and road speed sample points its needle (needle.js) where predict.js says the value will be when
 * the needle's animation ends plus "look-ahead" ms: the delay from the car to the cluster's screen, tuned on the
 * car by filming this needle beside the factory one (the latency test layout).
 */
const { Predictor } = require('./predict');
const { ClusterView, WHITE } = require('./cluster');

const STALE_MS = 3000;
const KMH_PER_MPH = 1.609344;
const ENGINE_STOPPED_RPM = 400;      // below this no engine runs (a hybrid's run-down leaves ~160 rpm): 0
const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, G10: 10, R: -1, N_OR_P: 0 };
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const SPEED_SCALES = { kmh: { 260: 'face_kmh260', 330: 'face_kmh330' }, mph: { 160: 'face_mph160', 200: 'face_mph200' } };
// the settings that change the layout (the others are read as they're used)
const LAYOUT_KEYS = ['clusterLayout', 'unit', 'speedMaxKmh', 'speedMaxMph', 'tachMax', 'redline'];
const COOL = [0.35, 0.6, 1, 1], HOT = [1, 0.2, 0.15, 1], LOW = [1, 0.55, 0.1, 1];

const gearOf = (x) => (typeof x === 'number' ? (x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined) : GEARS[x]);

/** The speed the speedometer shows: the car's true speed plus a factory-like allowance (never below it). */
function indicated(kmh, allowance) {
    const a = { factory: [1.03, 1], more: [1.05, 2], none: [1, 0] }[allowance] || [1.03, 1];
    return kmh <= 0 ? 0 : kmh * a[0] + a[1];
}

/** A rate counter: events in the last WINDOW ms, as a rate per second. */
class Rate {
    constructor(now) { this.now = now; this.t = []; }
    hit() { const n = this.now(); this.t.push(n); while (this.t.length && n - this.t[0] > 2000) this.t.shift(); }
    perSec() { const n = this.now(); while (this.t.length && n - this.t[0] > 2000) this.t.shift(); return this.t.length / 2; }
}

class Driver {
    constructor(o) {
        this.o = o;
        this.log = o.log;
        this.settings = o.settings;
        this.now = o.now || Date.now;
        this.rpm = new Predictor({ tauMs: 80, maxDelta: 1500, deadband: 25 });
        this.kmh = new Predictor({ tauMs: 120, maxDelta: 20, deadband: 0.3 });
        this.v = { gear: undefined, stage: undefined, coolant: null, fuelL: null };
        this.rates = { rpm: new Rate(this.now), speed: new Rate(this.now), sent: new Rate(this.now) };
        this.panic = false;
        this.cr = null;
        this.view = null;
        this.why = 'starting';
        this.events = { target: '', budget: '', problem: '' };
        this.timer = null;
        this.subs = [];
    }

    get(k, d) { const v = this.settings.get(k); return v === undefined ? d : v; }

    start() {
        const sig = this.o.signals, log = this.log;
        const w = (iface, handlers, opts) => sig.watch(iface, '1', handlers, log, opts)
            .then((s) => { this.subs.push(s); if (s.error) log.warn(iface + ': ' + s.error); return s; });
        w('de.bmw.infotainment.vehicle.CDS', {
            statusEngineSpeed2: (v) => this.onRpm(v && v.actualValueRPMEngineCrankshaft),
            statusEngineTemperature: (v) => { const c = v && v.temperatureEngineDrive; if (typeof c === 'number' && c !== 255) this.v.coolant = c - 48; },
        });
        w('de.bmw.infotainment.vehicle.Vehicle2', { statusCarSpeed2: (v) => this.onSpeed(v && v.speedVehicleCentreOfGravity) });
        w('de.bmw.infrastructure.VehicleInformation', {
            statusGearboxDrive: (v) => {
                const g = gearOf(v && v.statusActualGearDrive), s = STAGES[v && v.statusActualStageDrive];
                if (g !== undefined) this.v.gear = g;
                if (s !== undefined) this.v.stage = s;
            },
        });
        w('de.bmw.infotainment.KombiIF', {
            statusRangeTankStatus: (v) => { const l = v && Number(v.fluidLevelFuelTank); if (isFinite(l) && l > 0 && l < 255) this.v.fuelL = l; },
        }, { pollMs: 10000 });
        if (this.o.onPanic) this.o.onPanic((on) => { this.panic = !!on; this.sync(); });
        this.settings.onChange((k) => { if (LAYOUT_KEYS.indexOf(k) >= 0) this.rebuild = true; this.sync(); });
        this.timer = setInterval(() => this.sync(), 250);
        this.sync();
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this._disconnect();
        this.subs.forEach((s) => s.shutdown && s.shutdown());
    }

    /* ---------- samples ---------- */
    onRpm(raw) {
        if (typeof raw !== 'number' || raw === 65535) return;
        const rpm = raw * 0.25 < ENGINE_STOPPED_RPM ? 0 : raw * 0.25;
        this.rpm.add(rpm, this.now());
        this.rates.rpm.hit();
        if (this.view && this.view.rpm) this._point(this.view.rpm, this.rpm, (x) => x);
    }

    onSpeed(raw) {
        if (typeof raw !== 'number' || raw === 65535) return;
        this.kmh.add(raw * 0.015625, this.now());
        this.rates.speed.hit();
        if (this.view && this.view.speed) this._point(this.view.speed, this.kmh, (kmh) => this.shown(kmh));
        this._readouts();
    }

    /** km/h (true) -> the speedometer's value in the unit shown. */
    shown(kmh) {
        const ind = indicated(kmh, this.get('allowance', 'factory'));
        return this.get('unit', 'kmh') === 'mph' ? ind / KMH_PER_MPH : ind;
    }

    _point(needle, pred, map) {
        const dur = Math.max(20, Math.min(150, pred.interval || 50));
        const lead = Number(this.get('lookAhead', 50)) || 0;
        if (needle.point(map(pred.ahead(dur + lead)), dur, this.now())) this.rates.sent.hit();
    }

    _readouts() {
        const v = this.view;
        if (!v || !v.built || v.built.mode !== 'full') return;
        let sent = false;
        if (this.kmh.value !== null) sent = v.text('speed', String(Math.round(this.shown(this.kmh.value))), 'right') || sent;
        const g = this.v.gear, s = this.v.stage;
        const gear = s === 'P' || s === 'R' || s === 'N' ? s : g === -1 ? 'R' : g === 0 ? 'N' : g > 0 ? 'D' + g : s || '';
        sent = v.text('gear', gear, 'center') || sent;
        const tank = Number(this.get('tankSize', 60)) || 60;
        if (this.v.fuelL !== null) {
            const f = this.v.fuelL / tank;
            sent = v.bar('fuel', f, f < 0.12 ? LOW : WHITE) || sent;
        }
        if (this.v.coolant !== null) {
            const c = this.v.coolant;
            sent = v.bar('coolant', (c - 50) / 80, c < 70 ? COOL : c > 118 ? HOT : WHITE) || sent;
        }
        if (sent) this.rates.sent.hit();
    }

    /* ---------- shown or not ---------- */
    live() {
        const n = this.now();
        if (this.rpm.at === null || this.kmh.at === null) return false;
        return n - this.rpm.at < STALE_MS || n - this.kmh.at < STALE_MS;
    }

    cfg() {
        const unit = this.get('unit', 'kmh') === 'mph' ? 'mph' : 'kmh';
        const scales = SPEED_SCALES[unit], want = Number(unit === 'mph' ? this.get('speedMaxMph', 160) : this.get('speedMaxKmh', 260));
        const max = scales[want] ? want : Number(Object.keys(scales)[0]);
        const tachMax = [6000, 7000, 8000, 9000].indexOf(Number(this.get('tachMax', 8000))) >= 0 ? Number(this.get('tachMax', 8000)) : 8000;
        const redline = Number(this.get('redline', 7000)) || null;
        return {
            mode: this.get('clusterLayout', 'full') === 'test' ? 'test' : 'full',
            unit: unit === 'mph' ? 'mph' : 'km/h',
            speedFace: scales[max], speedMax: max,
            tachFace: 'face_rpm' + tachMax / 1000, tachMax,
            redline: redline && redline < tachMax ? redline : null,
            drive: () => (this.get('drive', 'anim') === 'direct' ? 'direct' : 'anim'),
        };
    }

    sync() {
        const on = this.get('enabled', false) === true;
        if (!on || this.panic) {
            this.why = !on ? 'off (Show on the cluster)' : 'Stop all is pressed';
            if (this.view && this.view.built) this.view.drop();
            if (!on) this._disconnect();
            return;
        }
        this._connect();
        let why = null;
        if (!this.cr.ready) why = 'waiting for cluster-render (is it installed?)';
        else if (!this.live()) why = 'waiting for live car data (engine speed and road speed)';
        if (why) {
            this.why = why;
            if (this.view.built) this.view.drop();
            return;
        }
        if (this.view.built && this.rebuild) this.view.drop();
        this.rebuild = false;
        if (!this.view.built) {
            try {
                this.view.build(this.cfg());
                this.view.rpm.point(this.rpm.value, 1, this.now());
                if (this.view.speed) this.view.speed.point(this.shown(this.kmh.value), 1, this.now());
            } catch (e) {
                this.log.error('cluster: build', e);
                this.events.problem = 'build: ' + (e && e.message || e);
                this.view.drop();
                this.why = 'could not build the layout';
                return;
            }
        }
        this.why = null;
        this._readouts();          // (gear, fuel, coolant also while the speed stands still: nothing sent unchanged)
    }

    _connect() {
        if (this.cr) return;
        const CR = this.o.ClusterRender;
        this.cr = new CR('swc_cluster', this.o.socketPath);
        this.view = new ClusterView(this.cr, { dir: this.o.dir, log: this.log });
        this.cr.on('ready', () => { this.log.info('cluster-render: ready (' + this.cr.backend + ', ' + this.cr.targets + ')'); this.sync(); });
        this.cr.on('target', (name, state, holder, reason) => { this.events.target = name + ' ' + state + (reason ? ' (' + reason + ')' : ''); });
        this.cr.on('budget', (cap) => { this.events.budget = cap + ' KB/s'; });
        this.cr.on('refused', (op, ref, reason) => { this.events.problem = op + ' refused: ' + reason; this.log.warn('cluster-render refused ' + op + ' ' + ref + ': ' + reason); });
        this.cr.on('layer', (ref, state, reason) => { if (state === 'error') { this.events.problem = 'layer ' + ref + ': ' + reason; this.log.warn('cluster-render layer ' + ref + ' error: ' + reason); } });
        this.cr.connect();
    }

    _disconnect() {
        if (!this.cr) return;
        if (this.view && this.view.built) this.view.drop();
        this.cr.close();          // closing the socket takes this app's layers away too
        this.cr = null;
        this.view = null;
    }

    status() {
        const r = (x) => (x === null ? null : Math.round(x));
        return {
            shown: !!(this.view && this.view.built), why: this.why,
            layout: this.view && this.view.built ? this.view.built.mode : null,
            connected: !!(this.cr && this.cr.ready), backend: this.cr ? this.cr.backend : '', targets: this.cr ? this.cr.targets : '',
            rpm: r(this.rpm.value), kmh: this.kmh.value, shownSpeed: this.kmh.value === null ? null : Math.round(this.shown(this.kmh.value)),
            gear: this.v.gear, stage: this.v.stage, coolant: this.v.coolant, fuelL: this.v.fuelL,
            rpmHz: this.rates.rpm.perSec(), speedHz: this.rates.speed.perSec(),
            rpmInterval: r(this.rpm.interval), speedInterval: r(this.kmh.interval),
            sentPerSec: this.rates.sent.perSec(),
            events: this.events,
        };
    }
}

module.exports = { Driver, indicated, gearOf, STALE_MS };
