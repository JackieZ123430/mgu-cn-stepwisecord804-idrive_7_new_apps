'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * tach.js - E% from the rev counter: bootmod3's flex fuel tune can show the ethanol content on the tachometer
 * needle (50 % = 5,000 rpm). It keeps the reading in its own memory (no standard identifier has it), but the
 * needle is drawn from the engine speed the car sends, which the head unit receives too. So while the engine is
 * off and the "engine speed" stands still above 0, that value / 100 is the E%.
 *
 *   const t = new TachReader(file, { now, fs, log }).load()
 *   t.engine(state)     the car's engine state (CDS statusEngineStatus.statusEngineRunDrive): 'MOTOR_AUS' / 0
 *                       off, 'MOTOR_STARTET' / 1 starting, 'MOTOR_LAEUFT' / 2 running
 *   t.rpm(rpm)          the engine speed the car sends (rpm, already scaled)
 *   t.current()         { value, at } of the last E% seen on the needle (kept in the file across restarts), or null
 *   t.seen              what it saw last: 'engine running', 'needle at rest', 'reading', ... (the Source page)
 *
 * Only with the engine known to be off: a real idle (700 rpm) is never taken for E7. The needle must hold within
 * HOLD_BAND rpm for HOLD_MS. Not confirmed on a car yet: this follows how bootmod3 describes its display.
 */
const HOLD_MS = 1500;
const HOLD_BAND = 60;           // rpm (0.6 % ethanol)
const MIN_RPM = 100, MAX_RPM = 10000;

const OFF = { MOTOR_AUS: true, 0: true, '0': true };

class TachReader {
    constructor(file, opts) {
        const o = opts || {};
        this.file = file;
        this.fs = o.fs || require('fs');
        this.log = o.log;
        this.now = o.now || Date.now;
        this.state = null;          // true: engine off
        this.since = 0;             // when the needle started holding near ref
        this.ref = null;
        this.sum = 0; this.n = 0;
        this.last = null;
        this.seen = 'not seen yet';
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

    engine(state) {
        const off = state === undefined || state === null ? null : !!OFF[state];
        if (off !== this.state) { this.ref = null; this.n = 0; }
        this.state = off;
        if (off === false) this.seen = 'engine running';
    }

    rpm(rpm) {
        const now = this.now();
        if (this.state !== true) { if (this.state === null) this.seen = 'engine state unknown'; return false; }
        if (typeof rpm !== 'number' || !isFinite(rpm) || rpm < MIN_RPM || rpm > MAX_RPM) {
            this.ref = null; this.n = 0;
            this.seen = 'engine off, needle at rest';
            return false;
        }
        if (this.ref === null || Math.abs(rpm - this.ref) > HOLD_BAND) {
            this.ref = rpm; this.since = now; this.sum = 0; this.n = 0;
        }
        this.sum += rpm; this.n++;
        if (now - this.since < HOLD_MS) { this.seen = 'engine off, needle moving'; return false; }
        const value = Math.round(this.sum / this.n / 10) / 10;           // rpm / 100, to 0.1 %
        const changed = !this.last || Math.abs(this.last.value - value) >= 0.1 || now - this.last.at > 60000;
        this.last = { value, at: now };
        this.seen = 'reading';
        if (changed) this.save();
        return true;
    }

    current() { return this.last; }
}

module.exports = { TachReader, HOLD_MS, HOLD_BAND };
