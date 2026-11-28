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
 *
 * LATENCY is the latency test's own theme: one rev counter in the map window, between the factory dials.
 */
const path = require('path');
const art = require('./art');
const S = require('./shaders');
const L = require('./layout');
const T = require('./theme');
const { Needle } = require('./needle');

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
            if (r && r.needle) {
                this.needles.push({ value: r.needle, needle: new Needle(this.cr, ref, { min: r.min, max: r.max, from: r.start, to: r.start + r.sweep, drive }) });
            } else if (r && r.text && r.text !== 'static') this.texts.push({ ref, role: r, last: null });
            else if (r && r.bar) this.bars.push({ ref, role: r, last: null });
        });
        // dropped in reverse: the layers, then the atlas they sample
        this.refs = (glyphRef ? [glyphRef] : []).concat(layers);
        this.built = { theme, env, target };
        if (this.log) this.log.info('cluster: built "' + theme.name + '" on ' + target + ' (' + layers.length + ' layers)');
    }

    update(values) {
        if (!this.built) return false;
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
        for (let i = this.refs.length - 1; i >= 0; i--) this.cr.drop(this.refs[i]);
        this.refs = []; this.needles = []; this.texts = []; this.bars = [];
        if (this.built && this.log) this.log.info('cluster: dropped (the factory gauges come back)');
        this.built = null;
    }
}

module.exports = { ClusterView, LATENCY };
