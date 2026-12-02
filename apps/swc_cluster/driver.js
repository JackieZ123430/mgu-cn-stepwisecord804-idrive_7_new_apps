'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * driver.js - what Cluster does with or without its screen: reads the car, and draws the chosen design (theme) on
 * the instrument cluster through cluster-render while it should.
 *
 *   const d = new Driver({ signals, settings, log, dir, onPanic, ClusterRender, now })
 *   d.start()      subscribes to the car's signals, connects to cluster-render while shown on the cluster is on
 *   d.themes()     the designs: [{ id, name, problems }] (themes/*.json, built in or added)
 *   d.select(id)   draws that design (kept in the setting "design")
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
 * Each engine and road speed sample points every needle showing it (needle.js) where predict.js says the value
 * will be when the needle's animation ends plus "look-ahead" ms: the delay from the car to the cluster's screen,
 * tuned on the car by filming a needle beside the factory one (the latency test). Needles of slower values
 * (coolant, oil, fuel), readouts and bars follow every 250 ms.
 */
const path = require('path');
const { Predictor } = require('./predict');
const { ClusterView, LATENCY } = require('./cluster');
const T = require('./theme');
const L = require('./layout');

const STALE_MS = 3000;
const KMH_PER_MPH = 1.609344;
const ENGINE_STOPPED_RPM = 400;      // below this no engine runs (a hybrid's run-down leaves ~160 rpm): 0
const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, G10: 10, R: -1, N_OR_P: 0 };
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const SPEED_MAX = { kmh: [260, 330], mph: [160, 200] };
const DEFAULT_THEME = 'classic';
// the settings that change the layout (the others are read as they're used)
const LAYOUT_KEYS = ['clusterLayout', 'design', 'unit', 'speedMaxKmh', 'speedMaxMph', 'tachMax', 'redline', 'maxPower', 'maxTorque'];

const gearOf = (x) => (typeof x === 'number' ? (x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined) : GEARS[x]);

/** The speed the speedometer shows: the car's true speed plus a factory-like allowance (never below it). */
function indicated(kmh, allowance) {
    const a = { factory: [1.03, 1], more: [1.05, 2], none: [1, 0] }[allowance] || [1.03, 1];
    return kmh <= 0 ? 0 : kmh * a[0] + a[1];
}

/** A rate counter: events in the last 2 s, as a rate per second. */
class Rate {
    constructor(now) { this.now = now; this.t = []; }
    hit() { const n = this.now(); this.t.push(n); while (this.t.length && n - this.t[0] > 2000) this.t.shift(); }
    perSec() { const n = this.now(); while (this.t.length && n - this.t[0] > 2000) this.t.shift(); return this.t.length / 2; }
}

/** The designs in themes/ (themes.pack on the car; kit/runtime/pack.js), each normalize()d. */
function loadThemes(dir, log) {
    const out = [];
    let pack;
    try { pack = require('./kit/pack').open(path.join(dir, 'themes')); } catch (e) {
        try { pack = require(path.join(dir, '..', '..', 'kit', 'runtime', 'pack')).open(path.join(dir, 'themes')); } catch (e2) { pack = null; }
    }
    const names = pack && pack.names ? pack.names() : [];
    names.filter((n) => /^[a-z0-9][a-z0-9_-]*\.json$/i.test(n)).forEach((n) => {
        const r = T.normalize(pack.json(n));
        out.push({ id: n.replace(/\.json$/i, ''), name: r.theme.name, theme: r.theme, problems: r.problems });
        if (r.problems.length && log) log.warn('theme ' + n + ': ' + r.problems.join('; '));
    });
    out.sort((a, b) => (a.id === DEFAULT_THEME ? -1 : b.id === DEFAULT_THEME ? 1 : a.name < b.name ? -1 : 1));
    return out;
}

class Driver {
    constructor(o) {
        this.o = o;
        this.log = o.log;
        this.settings = o.settings;
        this.now = o.now || Date.now;
        this.rpm = new Predictor({ tauMs: 80, maxDelta: 1500, deadband: 25 });
        this.kmh = new Predictor({ tauMs: 120, maxDelta: 20, deadband: 0.3 });
        this.v = { gear: undefined, stage: undefined, coolant: null, oil: null, fuelL: null, outside: null, range: null, odometer: null, torque: null };
        this.mapState = null;     // cluster-render's hosting event for the map: { state, reason }
        this.rates = { rpm: new Rate(this.now), speed: new Rate(this.now), sent: new Rate(this.now) };
        this.panic = false;
        this.cr = null;
        this.view = null;
        this.why = 'starting';
        this.events = { target: '', budget: '', problem: '' };
        this.timer = null;
        this.subs = [];
        this.list = o.themes || loadThemes(o.dir || __dirname, o.log);
        if (!this.list.length && o.log) o.log.warn('no themes found');
    }

    get(k, d) { const v = this.settings.get(k); return v === undefined ? d : v; }

    start() {
        const sig = this.o.signals, log = this.log;
        const w = (iface, handlers, opts) => sig.watch(iface, '1', handlers, log, opts)
            .then((s) => { this.subs.push(s); if (s.error) log.warn(iface + ': ' + s.error); return s; });
        const temp = (x) => (typeof x === 'number' && x !== 255 ? x - 48 : null);
        w('de.bmw.infotainment.vehicle.CDS', {
            statusEngineSpeed2: (v) => this.onRpm(v && v.actualValueRPMEngineCrankshaft),
            statusEngineTemperature: (v) => {
                const c = temp(v && v.temperatureEngineDrive), o = temp(v && v.temperatureEngineOilDrive);
                if (c !== null) this.v.coolant = c;
                if (o !== null) this.v.oil = o;
            },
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
            statusRangeTankStatus: (v) => {
                const l = v && Number(v.fluidLevelFuelTank), r = v && v.range, m = v && v.mileageKilometre;
                if (isFinite(l) && l > 0 && l < 255) this.v.fuelL = l;
                if (typeof r === 'number' && r >= 0 && r < 4095) this.v.range = r;
                if (typeof m === 'number' && m >= 0 && m < 16777215) this.v.odometer = m;
            },
        }, { pollMs: 10000 });
        // engine torque at the crankshaft: 0.5 Nm a bit, 0 Nm at 2047, 4095 = no value (kit car.js); power from it and the rpm
        w('de.bmw.infotainment.drivingexcitement.FES', {
            statusActualValueTorque2: (v) => { const r = v && v.actualValueTorqueCrankshaft; if (typeof r === 'number' && r < 4095) this.v.torque = r * 0.5 - 1023.5; },
        });
        w('de.bmw.infrastructure.EnvironmentalInformation', {
            ExteriorTemperature: (v) => { const r = v && v.temperatureExterior; if (typeof r === 'number' && r !== 255) this.v.outside = r * 0.5 - 40; },
        });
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

    /* ---------- designs ---------- */
    themes() { return this.list.map((t) => ({ id: t.id, name: t.name, problems: t.problems })); }

    themeId() {
        const d = this.get('design', {}), id = d && d.id;
        return this.list.some((t) => t.id === id) ? id : (this.list[0] ? this.list[0].id : null);
    }

    select(id) { if (this.list.some((t) => t.id === id)) this.settings.set('design', { id }); }

    current() {
        if (this.get('clusterLayout', 'full') === 'test') return { id: 'latency', name: LATENCY.name, theme: LATENCY, problems: [] };
        const id = this.themeId();
        return this.list.filter((t) => t.id === id)[0] || null;
    }

    env() {
        const unit = this.get('unit', 'kmh') === 'mph' ? 'mph' : 'kmh';
        const want = Number(unit === 'mph' ? this.get('speedMaxMph', 160) : this.get('speedMaxKmh', 260));
        const speedMax = SPEED_MAX[unit].indexOf(want) >= 0 ? want : SPEED_MAX[unit][0];
        const tachMax = [6000, 7000, 8000, 9000, 10000].indexOf(Number(this.get('tachMax', 8000))) >= 0 ? Number(this.get('tachMax', 8000)) : 8000;
        const redline = Number(this.get('redline', 7000)) || null;
        const most = (k, d, lo, hi) => { const x = Number(this.get(k, d)); return x >= lo && x <= hi ? x : d; };
        return { unit, speedMax, tachMax, redline: redline && redline < tachMax ? redline : null, tankSize: Number(this.get('tankSize', 60)) || 60,
            maxPower: most('maxPower', 250, 50, 1000), maxTorque: most('maxTorque', 500, 100, 2000) };
    }

    /* ---------- samples ---------- */
    onRpm(raw) {
        if (typeof raw !== 'number' || raw === 65535) return;
        const rpm = raw * 0.25 < ENGINE_STOPPED_RPM ? 0 : raw * 0.25;
        this.rpm.add(rpm, this.now());
        this.rates.rpm.hit();
        this._needles('rpm', this.rpm, (x) => x);
    }

    onSpeed(raw) {
        if (typeof raw !== 'number' || raw === 65535) return;
        this.kmh.add(raw * 0.015625, this.now());
        this.rates.speed.hit();
        this._needles('speed', this.kmh, (kmh) => this.shown(kmh));
        this._readouts();
    }

    /** km/h (true) -> the speedometer's value in the unit shown. */
    shown(kmh) {
        const ind = indicated(kmh, this.get('allowance', 'factory'));
        return this.get('unit', 'kmh') === 'mph' ? ind / KMH_PER_MPH : ind;
    }

    _needles(value, pred, map) {
        if (!this.view || !this.view.built) return;
        const dur = Math.max(20, Math.min(150, pred.interval || 50));
        const lead = Number(this.get('lookAhead', 50)) || 0, now = this.now();
        const to = map(pred.ahead(dur + lead));
        this.view.needles.forEach((n) => { if (n.value === value && n.needle.point(to, dur, now)) this.rates.sent.hit(); });
    }

    values() {
        const g = this.v.gear, s = this.v.stage;
        const gear = s === 'P' || s === 'R' || s === 'N' ? s : g === -1 ? 'R' : g === 0 ? 'N' : g > 0 ? 'D' + g : s || '';
        const tank = this.env().tankSize;
        const d = new Date(this.now()), two = (n) => (n < 10 ? '0' : '') + n;
        return {
            speed: this.kmh.value === null ? null : this.shown(this.kmh.value), rpm: this.rpm.value, gear,
            coolant: this.v.coolant, oil: this.v.oil, fuelL: this.v.fuelL, fuel: this.v.fuelL === null ? null : Math.min(1, this.v.fuelL / tank),
            outside: this.v.outside, range: this.v.range, odometer: this.v.odometer,
            torque: this.v.torque, power: this.power(), hp: this.power() === null ? null : this.power() * 1.34102,
            clock: two(d.getHours()) + ':' + two(d.getMinutes()),        // the head unit's own time
        };
    }

    /** kW from the torque and the engine speed (none while the engine pulls nothing) */
    power() {
        const t = this.v.torque, n = this.rpm.value;
        if (t === null || n === null) return null;
        return t > 0 && n > 0 ? t * n / 9549 : 0;
    }

    _readouts() {
        const v = this.view;
        if (!v || !v.built) return;
        const vals = this.values(), now = this.now();
        let sent = v.update(vals);
        v.needles.forEach((n) => {
            if (n.value === 'rpm' || n.value === 'speed') return;
            const x = L.valueOf(n.value, vals);
            if (x !== null && n.needle.point(x, 250, now)) sent = true;
        });
        if (sent) this.rates.sent.hit();
    }

    /* ---------- shown or not ---------- */
    live() {
        const n = this.now();
        if (this.rpm.at === null || this.kmh.at === null) return false;
        return n - this.rpm.at < STALE_MS || n - this.kmh.at < STALE_MS;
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
        const cur = this.current();
        let why = null;
        if (!cur) why = 'no design found';
        else if (!this.cr.ready) why = 'waiting for cluster-render (is it installed?)';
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
                this.view.build(cur.theme, this.env(), () => (this.get('drive', 'anim') === 'direct' ? 'direct' : 'anim'));
                const now = this.now();
                this.view.needles.forEach((n) => {
                    const x = n.value === 'rpm' ? this.rpm.value : n.value === 'speed' ? this.shown(this.kmh.value) : L.valueOf(n.value, this.values());
                    if (x !== null) n.needle.point(x, 1, now);
                });
            } catch (e) {
                this.log.error('cluster: build', e);
                this.events.problem = 'build: ' + (e && e.message || e);
                this.view.drop();
                this.why = 'could not build the design';
                return;
            }
        }
        this.why = null;
        this._readouts();          // (gear, fuel, temperatures also while the speed stands still: nothing sent unchanged)
    }

    _connect() {
        if (this.cr) return;
        const CR = this.o.ClusterRender;
        this.cr = new CR('swc_cluster', this.o.socketPath);
        this.view = new ClusterView(this.cr, { dir: this.o.dir, cacheDir: this.o.cacheDir, log: this.log });
        this.cr.on('ready', () => { this.log.info('cluster-render: ready (' + this.cr.backend + ', ' + this.cr.targets + ')'); this.sync(); });
        this.cr.on('target', (name, state, holder, reason) => { this.events.target = name + ' ' + state + (reason ? ' (' + reason + ')' : ''); });
        this.cr.on('budget', (cap) => { this.events.budget = cap + ' KB/s'; });
        this.cr.on('hosting', (target, ev) => {
            if (target !== 'map') return;
            this.mapState = { state: ev && ev.state, reason: ev && ev.reason };
            if (this.view) this.view.setMapLive(ev && ev.state === 'live');
            this.log.info('map: ' + (ev && ev.state) + (ev && ev.reason ? ' (' + ev.reason + ')' : ''));
        });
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
        this.mapState = null;
    }

    /** The phone's map (Maps on cluster) with this design: for the page. */
    mapStatus() {
        const v = this.view;
        if (!v || !v.built) return null;
        if (v.built.target === 'map') return 'this design takes the map\'s place';
        if (v.map === 'hidden') return 'hidden: this design has no map window';
        if (v.map !== 'window') return 'not shown: needs cluster-render 0.8.14 or newer';
        if (v.mapLive) return 'in the map window';
        const r = this.mapState && this.mapState.reason;
        return 'window ready, no map yet' + (r ? ' (' + r + ')' : ' (Maps on cluster running?)');
    }

    status() {
        const r = (x) => (x === null ? null : Math.round(x)), cur = this.current();
        return {
            shown: !!(this.view && this.view.built), why: this.why,
            layout: this.get('clusterLayout', 'full') === 'test' ? 'test' : 'full',
            design: cur ? { id: cur.id, name: cur.name, problems: cur.problems } : null,
            connected: !!(this.cr && this.cr.ready), backend: this.cr ? this.cr.backend : '', targets: this.cr ? this.cr.targets : '',
            rpm: r(this.rpm.value), kmh: this.kmh.value, shownSpeed: this.kmh.value === null ? null : Math.round(this.shown(this.kmh.value)),
            gear: this.v.gear, stage: this.v.stage, coolant: this.v.coolant, oil: this.v.oil, fuelL: this.v.fuelL, outside: this.v.outside,
            map: this.mapStatus(),
            rpmHz: this.rates.rpm.perSec(), speedHz: this.rates.speed.perSec(),
            rpmInterval: r(this.rpm.interval), speedInterval: r(this.kmh.interval),
            sentPerSec: this.rates.sent.perSec(),
            events: this.events,
        };
    }
}

module.exports = { Driver, indicated, gearOf, loadThemes, STALE_MS };
