'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * cluster.js - a theme's layers on the instrument cluster, through cluster-render (its client, MPL-2.0).
 *
 *   const v = new ClusterView(cr, { dir, log })
 *   v.build(theme, env, drive)   theme: theme.js normalize()d; env: the settings layout.js needs; drive: () => 'anim'
 *                                | 'direct' (needle.js). Makes the glyph atlas and every layer layout.js compiles.
 *   v.built                      { theme, env, target } while built
 *   v.needles                    [{ value: 'rpm' | 'speed' | ..., needle }]
 *   v.update(values)             readouts and bars from the values now; nothing is sent for what didn't change
 *   v.drop()                     every layer and the atlas go: the cluster shows its own gauges again once nothing
 *                                wants the target
 *   v.map                        'window' (the design shows the phone's map), 'hidden' (it covers the map's place:
 *                                the map is told to draw nothing), or null
 *   v.setMapLive(on)             the map shows in the window (cluster-render's hosting event): the background is cut
 *                                out there and the window clear
 *
 * The map: Maps on cluster (robertnisipeanu/idrive-apps' waze-on-cluster) draws the phone's map on cluster-render's
 * map target, which a design on the whole cluster covers. With a map window, the design hosts that target in it
 * (PROTOCOL.md "Hosting from layers"): cluster-render draws the map just under the design's lowest layer there, the
 * background, which is cut out over it once the map is live. Without one, the map is hosted hidden (hide), so its
 * producer stops drawing a picture nobody sees. Designs on the map target itself take the map's place instead.
 *
 * LATENCY is the latency test's own theme: one rev counter in the map window, between the factory dials.
 */
const path = require('path');
const art = require('./art');
const S = require('./shaders');
const L = require('./layout');
const T = require('./theme');
const { Needle } = require('./needle');
const { Scene3D } = require('./scene3d');

const LATENCY = T.normalize({
    schema: 1, name: 'Latency test', target: 'map',
    background: { top: '#000000', bottom: '#000000', glow: '#00000000' },
    pieces: [{ type: 'dial', value: 'rpm', x: 544, y: 240, size: 440, red: 'redline' }],
}).theme;

class ClusterView {
    constructor(cr, opts) {
        this.cr = cr;
        this.dir = (opts && opts.dir) || __dirname;
        this.log = opts && opts.log;
        this.built = null;
        this.refs = [];
        this.needles = [];
        this.texts = [];
        this.bars = [];
        this.glyphs = null;
        this.map = null;
        this.mapLive = false;
        this.hole = null;        // { bg: ref, holer, win: ref, uwin }: what setMapLive switches
    }

    _glyphAsset(target) {
        if (!this.glyphs) this.glyphs = art.load(path.join(this.dir, 'glyphs.wad'));
        const a = this.glyphs;
        const ref = this.cr.asset({ target, format: 'r8', w: a.w, h: a.h, sampling: 'bilinear' });
        this.cr.pixels(ref, null, a.px);
        return ref;
    }

    _uniform(ref, name, v) {
        if (v.length > 4) this.cr.uniform(ref, name, v, { type: 'vec4' });
        else this.cr.uniform(ref, name, v);
    }

    build(theme, env, drive) {
        if (this.built) this.drop();
        if (theme.scene) {
            // a 3D design: its scene draws it (scene3d.js); this view hands on to it
            this.s3 = this.s3 || new Scene3D(this.cr, { dir: this.dir, log: this.log });
            this.s3.build(theme, env, drive);
            this.needles = this.s3.needles; this.map = this.s3.map; this.mapLive = false;
            this.built = this.s3.built;
            return;
        }
        const c = L.compile(theme, env), target = c.target;
        const needsGlyphs = c.layers.some((l) => l.binds && l.binds.u_glyphs);
        const glyphRef = needsGlyphs ? this._glyphAsset(target) : null;
        const layers = [];
        c.layers.forEach((spec) => {
            const o = { target, klass: spec.klass, z: spec.z, x: spec.x, y: spec.y, w: spec.w, h: spec.h, fs: S[spec.shader], blend: 'premultiplied' };
            if (spec.px !== undefined) { o.px = spec.px; o.py = spec.py; }
            if (spec.rotate !== undefined) o.rotate = spec.rotate;
            const ref = this.cr.effect(o);
            layers.push(ref);
            Object.keys(spec.uniforms).forEach((k) => this._uniform(ref, k, spec.uniforms[k]));
            if (spec.binds && spec.binds.u_glyphs) this.cr.bind(ref, 'u_glyphs', glyphRef);
            const r = spec.role;
            if (r && r.background) this.hole = Object.assign(this.hole || {}, { bg: ref, holer: spec.uniforms.u_holer });
            if (r && r.map) this.hole = Object.assign(this.hole || {}, { win: ref, uwin: spec.uniforms.u_win });
            if (r && r.needle) {
                this.needles.push({ value: r.needle, needle: new Needle(this.cr, ref, { min: r.min, max: r.max, from: r.start, to: r.start + r.sweep, drive }) });
            } else if (r && r.text && r.text !== 'static') this.texts.push({ ref, role: r, last: null });
            else if (r && r.bar) this.bars.push({ ref, role: r, last: null });
        });
        // dropped in reverse: the layers, then the atlas they sample
        this.refs = (glyphRef ? [glyphRef] : []).concat(layers);
        // the phone's map: in the window, or hidden under a design that covers its place
        this.mapLive = false;
        if (c.map) {
            this.cr.host(target, Object.assign({ target: 'map' }, c.map));
            this.map = 'window';
        } else if (target === 'panel' && this.cr.hostHide) {
            this.cr.host(target, { target: 'map', x: 0, y: 0, w: L.MAP_SIZE[0], h: L.MAP_SIZE[1], shown: false, hide: true });
            this.map = 'hidden';
        } else this.map = null;
        this.built = { theme, env, target };
        if (this.log) this.log.info('cluster: built "' + theme.name + '" on ' + target + ' (' + layers.length + ' layers)');
    }

    setMapLive(on) {
        if (this.s3 && this.s3.built) return this.s3.setMapLive(on);
        on = !!on;
        if (!this.built || this.map !== 'window' || on === this.mapLive || !this.hole) return false;
        this.mapLive = on;
        if (this.hole.bg) this.cr.uniform(this.hole.bg, 'u_holer', [this.hole.holer[0], 0, on ? 1 : 0]);
        if (this.hole.win) this.cr.uniform(this.hole.win, 'u_win', this.hole.uwin.slice(0, 3).concat([on ? 1 : 0]));
        return true;
    }

    update(values) {
        if (!this.built) return false;
        if (this.s3 && this.s3.built) return this.s3.update(values);
        let sent = false;
        this.texts.forEach((t) => {
            const c = L.textCodes(t.role, values, this.built.env), key = c.join(',');
            if (key === t.last) return;
            t.last = key;
            this.cr.uniform(t.ref, 'u_text', c, { type: 'vec4' });
            sent = true;
        });
        this.bars.forEach((b) => {
            const st = L.barState(b.role, values);
            if (!st) return;
            const key = st.level + '|' + st.color.join(',');
            if (key === b.last) return;
            b.last = key;
            this.cr.uniform(b.ref, 'u_level', [st.level]);
            this.cr.uniform(b.ref, 'u_color', st.color);
            sent = true;
        });
        return sent;
    }

    drop() {
        if (this.s3 && this.s3.built) {
            this.s3.drop();
            this.needles = []; this.map = null; this.mapLive = false; this.built = null;
            return;
        }
        if (this.map) this.cr.unhost('map');           // (the map goes back to its own place)
        for (let i = this.refs.length - 1; i >= 0; i--) this.cr.drop(this.refs[i]);
        this.refs = []; this.needles = []; this.texts = []; this.bars = [];
        this.map = null; this.mapLive = false; this.hole = null;
        if (this.built && this.log) this.log.info('cluster: dropped (the factory gauges come back)');
        this.built = null;
    }
}

module.exports = { ClusterView, LATENCY };
