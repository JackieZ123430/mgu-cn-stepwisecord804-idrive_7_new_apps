'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * needle.js - a needle on the cluster, turned by the cluster's own renderer.
 *
 * cluster-render sends the cluster what changed about 30 times a second (its tick), and the head unit's timers
 * jitter, so a needle set to each new angle from here moves in steps. Instead, each new sample replaces the
 * needle's animation (cluster-render PROTOCOL.md "Animations") with one from where the needle is now to where it
 * should point, over about the time until the next sample: the cluster plays it at its own frame rate, so the
 * needle moves smoothly, and one small message goes per sample, none per frame. If the next sample is late the
 * needle stops at the end of the animation (it holds its last key) rather than running on.
 *
 *   const n = new Needle(cr, ref, { min, max, from: -135, to: 135, drive: () => 'anim' | 'direct' })
 *   n.point(value, durMs, nowMs)   -> true when something was sent
 *   n.at(nowMs)                    the angle the renderer shows now (as its last keys play)
 *   n.sent                         messages sent
 *
 * drive 'direct' sets the angle at once instead (cr.set rotate): the old way, kept to compare on the car.
 * part: the needle is a mesh layer's part (scene3d.js) turned about z (right-handed: a clockwise angle is -z), its
 * keys three values each; direct sets its transform.
 */
const MIN_DEG = 0.1;            // smaller changes than this aren't sent (a needle at rest sends nothing)

class Needle {
    constructor(cr, ref, opts) {
        const o = opts || {};
        this.cr = cr;
        this.ref = ref;
        this.min = o.min || 0;
        this.max = o.max;
        this.a0 = o.from === undefined ? -135 : o.from;
        this.a1 = o.to === undefined ? 135 : o.to;
        this.drive = o.drive || (() => 'anim');
        this.part = o.part || 0;
        this.anim = 0;
        this.from = this.a0;    // the segment playing: from -> to, since, over ms
        this.to = this.a0;
        this.since = 0;
        this.ms = 0;
        this.sent = 0;
    }

    angleOf(v) {
        const f = (v - this.min) / (this.max - this.min);
        return this.a0 + (this.a1 - this.a0) * Math.max(0, Math.min(1, isFinite(f) ? f : 0));
    }

    at(now) {
        if (!(this.ms > 0)) return this.to;
        const k = Math.max(0, Math.min(1, (now - this.since) / this.ms));
        return this.from + (this.to - this.from) * k;
    }

    point(value, durMs, now) {
        if (typeof value !== 'number' || !isFinite(value)) return false;
        const to = this.angleOf(value), from = this.at(now);
        if (Math.abs(to - this.to) < MIN_DEG && Math.abs(to - from) < MIN_DEG) return false;
        const r = (a) => Math.round(a * 100) / 100;
        const key = (a) => (this.part ? '0,0,' + r(-a) : String(r(a)));
        if (this.drive() === 'direct') {
            if (this.anim) { this.cr.stop(this.ref, this.anim); this.anim = 0; }
            if (this.part) this.cr.transform(this.ref, this.part, { rz: r(-to) });
            else this.cr.set(this.ref, { rotate: r(to) });
            this.from = this.to = to; this.ms = 0; this.since = now;
        } else {
            const ms = Math.max(1, Math.round(durMs)), o = { property: 'rotate', anim: this.anim, keys: '0:' + key(from) + ' ' + ms + ':' + key(to) };
            if (this.part) o.part = this.part;
            this.anim = this.cr.animate(this.ref, o);
            this.from = from; this.to = to; this.since = now; this.ms = ms;
        }
        this.sent++;
        return true;
    }
}

module.exports = { Needle, MIN_DEG };
