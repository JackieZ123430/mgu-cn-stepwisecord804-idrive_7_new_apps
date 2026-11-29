'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * tach.js - E% from the rev counter: bootmod3's flex fuel tune shows the ethanol content on the tachometer needle
 * (50 % = 5,000 rpm) while the cruise control button is held. It keeps the reading in its own memory (its docs
 * list "bootmod3 Flex Ethanol %" only as a RAM logging channel; no standard identifier has it), but the needle is
 * drawn from the engine speed the car sends, which the head unit receives too: that value / 100 is the E%.
 *
 *   const t = new TachReader(file, { now, fs, log }).load()
 *   t.engine(state)     the car's engine state (CDS statusEngineStatus.statusEngineRunDrive): 'MOTOR_AUS' / 0
 *                       off, 'MOTOR_STARTET' / 1 starting, 'MOTOR_LAEUFT' / 2 running
 *   t.speed(kmh)        the car's speed (km/h)
 *   t.rpm(rpm)          the engine speed the car sends (rpm, already scaled); true when it took a reading
 *   t.current()         { value, at } of the last E% seen on the needle (kept in the file across restarts), or null
 *   t.seen              what it saw last (the Source page)
 *   t.trace             the last TRACE_MS of samples, [[at, rpm, state, kmh], ...], and t.raw, t.counts: what the
 *                       car sent (the Rev counter page: to see what the needle does when the cruise button is held)
 *
 * When is the needle the E%, not the engine?
 *   engine off:                 the needle held above 0 (within OFF_BAND rpm) for HOLD_MS
 *   engine running, standing:   the needle jumped JUMP rpm or more away from where it was (the idle) and holds
 *                               EXACTLY (within EXACT rpm, the signal's steps are 0.25 rpm) for HOLD_MS: a value
 *                               put there, as a real idle always wanders a little
 *   engine state not sent:      as running (the jump and the exact hold), standing still
 *   moving, starting:           never
 * Not confirmed on a car yet: this follows how bootmod3 describes its display.
 */
const HOLD_MS = 1500;
const OFF_BAND = 60;            // rpm (0.6 % ethanol)
const EXACT = 3;                // rpm
const JUMP = 150;               // rpm
const MIN_RPM = 100, MAX_RPM = 10000;
const STILL_KMH = 2;
const TRACE_MS = 30000;

const OFF = { MOTOR_AUS: true, 0: true, '0': true };
const RUNNING = { MOTOR_LAEUFT: true, 2: true, '2': true };

class TachReader {
    constructor(file, opts) {
        const o = opts || {};
        this.file = file;
        this.fs = o.fs || require('fs');
        this.log = o.log;
        this.now = o.now || Date.now;
        this.state = null;          // 'off' | 'running' | 'other' | null (unknown)
        this.kmh = null;
        this.ref = null;            // where the needle holds now, since when, the samples
        this.since = 0;
        this.sum = 0; this.n = 0;
        this.before = null;         // where it held before (the idle, with the engine running)
        this.last = null;
        this.seen = 'not seen yet';
        this.trace = [];
        this.raw = { state: undefined, kmh: undefined, rpm: undefined };
        this.counts = { state: 0, speed: 0, rpm: 0 };
    }

    load() {
        try {
            const j = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            if (j && typeof j.value === 'number' && j.value >= 0 && j.value <= 100 && typeof j.at === 'number') this.last = { value: j.value, at: j.at };
        } catch (e) { /* none yet */ }
        return this;
    }

    save() {
        try { this.fs.writeFileSync(this.file, JSON.stringify(this.last)); } catch (e) { if (this.log) this.log.warn('tach: ' + e.message); }
    }

    reset() { this.ref = null; this.before = null; this.n = 0; this.sum = 0; }

    engine(state) {
        this.raw.state = state; this.counts.state++;
        const s = state === undefined || state === null ? null : OFF[state] ? 'off' : RUNNING[state] ? 'running' : 'other';
        if (s !== this.state) this.reset();
        this.state = s;
    }

    speed(kmh) { this.kmh = typeof kmh === 'number' && isFinite(kmh) ? kmh : null; this.raw.kmh = kmh; this.counts.speed++; }

    rpm(rpm) {
        const now = this.now();
        this.raw.rpm = rpm; this.counts.rpm++;
        this.trace.push([now, typeof rpm === 'number' && isFinite(rpm) ? rpm : null, this.state, this.kmh]);
        while (this.trace.length && now - this.trace[0][0] > TRACE_MS) this.trace.shift();
        // (no engine state from the car: judged as running, the stricter test)
        const running = this.state === 'running' || this.state === null;
        if (this.state !== 'off' && !running) { this.seen = 'engine starting'; this.reset(); return false; }
        if (running && !(this.kmh !== null && this.kmh < STILL_KMH)) { this.seen = 'driving'; this.reset(); return false; }
        if (typeof rpm !== 'number' || !isFinite(rpm) || rpm < MIN_RPM || rpm > MAX_RPM) {
            this.reset();
            this.seen = running ? 'engine running' : 'engine off, needle at rest';
            return false;
        }
        const band = running ? EXACT : OFF_BAND;
        if (this.ref === null || Math.abs(rpm - this.ref) > band) {
            if (this.ref !== null) this.before = this.ref;
            this.ref = rpm; this.since = now; this.sum = 0; this.n = 0;
        }
        this.sum += rpm; this.n++;
        if (running) {
            // a value put on the needle: jumped from the idle, then held exactly
            if (this.before === null || Math.abs(this.ref - this.before) < JUMP) { this.seen = 'engine idling'; return false; }
            if (this.n < 3 || now - this.since < HOLD_MS) { this.seen = 'needle jumped, holding?'; return false; }
        } else if (now - this.since < HOLD_MS) { this.seen = 'engine off, needle moving'; return false; }
        const value = Math.round(this.sum / this.n / 10) / 10;           // rpm / 100, to 0.1 %
        const changed = !this.last || Math.abs(this.last.value - value) >= 0.1 || now - this.last.at > 60000;
        this.last = { value, at: now };
        this.seen = 'reading';
        if (changed) this.save();
        return true;
    }

    current() { return this.last; }
}

module.exports = { TachReader, HOLD_MS, OFF_BAND, EXACT, JUMP, TRACE_MS };
