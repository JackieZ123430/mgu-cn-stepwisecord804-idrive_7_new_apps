'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ethanol.js - the ethanol content of the fuel (E%), as the engine unit (DME, 0x12) reports it.
 *
 * A flex fuel kit (MHD's, bootmod3's...) wires the ethanol sensor to the DME; the DME's software then knows the
 * fuel's ethanol share. Two standard ways to read it, both read-only diagnostic requests (the same for every
 * tune: no tuner-specific way of reading E% is documented, MHD's known requests are controls, 2F xx):
 *
 *   550D   BMW identifier "Prozent Alkohol im Kraftstoff" (PROZENT_ALK_KRST): 22 55 0D -> 62 55 0D <x>
 *   OBD52  OBD-II PID 0x52 "Ethanol fuel %":                                  01 52    -> 41 52 <x>
 *          both x * 100 / 255 %
 *
 * Which of them a tuned DME fills depends on the tune: the Source page shows what each one answered.
 *
 *   OBD40  OBD-II PID 0x40, "PIDs supported 41-60": 01 40 -> 41 40 <4 bytes>, one bit a PID; does the DME
 *          (as tuned) say it has PID 52? Asked once a probe, for the Source page only.
 *
 *   decode(source, reply) -> { state: 'ok', value, raw } | { state: 'refused', nrc, raw } | { state: 'none' }
 *                            | { state: 'bad', raw }         (reply: bytes, null = no answer)
 *   new EthanolReader(read, opts)
 *     read(source) -> Promise of the reply bytes (null: no answer; undefined: not sent)
 *     opts.prefer() -> 'auto' | '550D' | 'OBD52';  opts.now() -> ms
 *     await reader.poll()   probes every source when it has none (or the one it used failed 3 times in a row),
 *                           else reads the one it uses; in Auto, while the reading is 0 %, probes again every
 *                           ZERO_REPROBE_MS (a source that missed the probe, the DME just woken, is found then)
 *     reader.current()      { value, source, at } of the last good reading, or null
 *     reader.results        { key: { state, value, raw, at, nrc } } of each source's last try
 */

const SCALE = 100 / 255;
const DME = 0x12;
const SOURCES = [
    { key: '550D', label: 'DME identifier 550D', short: 'DME 550D', sid: 0x22, data: [0x55, 0x0D] },
    { key: 'OBD52', label: 'OBD-II PID 52', short: 'OBD 52', sid: 0x01, data: [0x52] },
];
const FAILS_BEFORE_PROBE = 3;
const ZERO_REPROBE_MS = 30 * 1000;
const SUPPORT = { key: 'OBD40', label: 'OBD-II PIDs supported (41-60)', short: 'OBD 40', sid: 0x01, data: [0x40] };

const hexOf = (bytes) => Array.prototype.map.call(bytes || [], (b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
const byKey = (key) => SOURCES.filter((s) => s.key === key)[0] || null;

function decode(source, reply) {
    if (!reply || !reply.length) return { state: 'none' };
    const raw = hexOf(reply);
    if (reply[0] === 0x7F) return { state: 'refused', nrc: reply[2], raw };
    const head = [source.sid + 0x40].concat(source.data);
    const fits = reply.length > head.length && head.every((b, i) => reply[i] === b);
    if (!fits) return { state: 'bad', raw };
    const x = reply[head.length];
    return { state: 'ok', value: Math.round(x * SCALE * 10) / 10, raw };
}

/** 01 40's reply -> { state: 'ok', pid52: bool, raw } (or decode()'s other states). Bit of PID n: byte (n - 0x41) >> 3,
 * mask 0x80 >> ((n - 0x41) & 7): PID 52 is byte 2, 0x40. */
function decodeSupport(reply) {
    if (!reply || !reply.length) return { state: 'none' };
    const raw = hexOf(reply);
    if (reply[0] === 0x7F) return { state: 'refused', nrc: reply[2], raw };
    if (reply.length < 6 || reply[0] !== 0x41 || reply[1] !== 0x40) return { state: 'bad', raw };
    const i = 0x52 - 0x41;
    return { state: 'ok', pid52: (reply[2 + (i >> 3)] & (0x80 >> (i & 7))) !== 0, raw };
}

class EthanolReader {
    constructor(read, opts) {
        this.read = read;
        this.opts = opts || {};
        this.now = this.opts.now || Date.now;
        this.results = {};
        this.using = null;          // the source key it reads
        this.fails = 0;
        this.last = null;           // { value, source, at }
        this.probes = 0;
        this.support = null;        // decodeSupport() of the last probe, with at
        this.probedAt = 0;
    }

    async tryOne(source) {
        let reply;
        try { reply = await this.read(source); } catch (e) { reply = null; }
        if (reply === undefined) return null;                   // not sent (cancelled): no news
        const r = decode(source, reply);
        r.at = this.now();
        this.results[source.key] = r;
        return r;
    }

    /** Which source to use, from the last results: the one asked for, or (auto) the first that answers with more
     * than 0 % (a DME without a sensor reading may answer 0), else the first that answers at all. */
    choose() {
        const pref = this.opts.prefer ? this.opts.prefer() : 'auto';
        const ok = SOURCES.filter((s) => this.results[s.key] && this.results[s.key].state === 'ok');
        if (pref !== 'auto') return ok.some((s) => s.key === pref) ? pref : null;
        const nonZero = ok.filter((s) => this.results[s.key].value > 0);
        return (nonZero[0] || ok[0] || {}).key || null;
    }

    async probe() {
        this.probes++;
        this.probedAt = this.now();
        for (const s of SOURCES) {
            const r = await this.tryOne(s);
            if (r && r.state === 'none') await this.tryOne(s);      // no answer: once more (a DME just woken is slow)
        }
        let sup;
        try { sup = await this.read(SUPPORT); } catch (e) { sup = null; }
        if (sup !== undefined) this.support = Object.assign(decodeSupport(sup), { at: this.now() });
        this.using = this.choose();
        this.fails = 0;
        this.keep(this.using);                  // (the reading shown is always the chosen source's)
        return this.using;
    }

    async poll() {
        const pref = this.opts.prefer ? this.opts.prefer() : 'auto';
        if (!this.using || this.fails >= FAILS_BEFORE_PROBE || (pref !== 'auto' && pref !== this.using)) return this.probe();
        if (pref === 'auto' && this.last && this.last.value === 0 && this.now() - this.probedAt >= ZERO_REPROBE_MS) return this.probe();
        const r = await this.tryOne(byKey(this.using));
        if (r) { this.fails = r.state === 'ok' ? 0 : this.fails + 1; this.keep(this.using); }
        return this.using;
    }

    /** The source's last result, when good, becomes the reading. */
    keep(key) {
        const r = key && this.results[key];
        if (r && r.state === 'ok') this.last = { value: r.value, source: key, at: r.at };
    }

    /** Forget the source in use: the next poll() probes every one again. */
    reprobe() { this.using = null; }

    current() { return this.last; }
}

module.exports = { SOURCES, SUPPORT, DME, SCALE, ZERO_REPROBE_MS, decode, decodeSupport, EthanolReader, hexOf, byKey };
