'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * cluster.js - the layers of Cluster on the instrument cluster, through cluster-render (its client, MPL-2.0).
 *
 *   const v = new ClusterView(cr, { dir, log })
 *   v.build(cfg)       makes the assets and layers (cfg below); v.built
 *   v.drop()           takes them all away: the cluster shows its own gauges again once nothing wants the target
 *   v.speed, v.rpm     the needles (needle.js), after build
 *   v.text(name, str)  a readout: 'speed', 'unit', 'gear', 'fuelLabel', 'coolantLabel' (full layout only)
 *   v.bar(name, level, color)   'fuel', 'coolant': 0..1
 *
 *   cfg = { mode: 'full' | 'test', speedFace: 'face_kmh260', speedMax (in the unit shown), tachFace: 'face_rpm8',
 *           tachMax, redline (rpm), unit: 'km/h' | 'mph', drive: () => 'anim' | 'direct' }
 *
 * full: target panel (1920 x 720), over the factory gauges: an opaque background, the speedometer left, the rev
 *       counter right, digital speed, gear, fuel and coolant in the middle.
 * test: target map (1088 x 480, the cluster's centre window, between the factory dials when the cluster shows the
 *       map view): one rev counter on the same scale as the factory one, to film both together and compare.
 */
const path = require('path');
const art = require('./art');
const S = require('./shaders');
const { Needle } = require('./needle');

/* The glyphs of glyphs.wad, in order (tools/make_cluster_art.js has the same string). */
const CHARS = '0123456789 -/PRNDMSkmhpFUELCOAT';
const SPACE = CHARS.indexOf(' ');
const GLYPH_ASPECT = 64 / 96;      // a cell's width to its height

const WHITE = [1, 1, 1, 1], DIM = [0.6, 0.64, 0.72, 1], ACCENT = [1, 0.36, 0.12, 1], RED = [0.9, 0.1, 0.08, 0.9];

/** str as glyph indices, n cells, aligned ('left' | 'right' | 'center'); unknown characters are spaces. */
function codes(str, n, align) {
    let s = String(str == null ? '' : str).slice(0, n);
    const pad = n - s.length;
    if (align === 'right') s = ' '.repeat(pad) + s;
    else if (align === 'center') s = ' '.repeat(Math.floor(pad / 2)) + s + ' '.repeat(Math.ceil(pad / 2));
    else s = s + ' '.repeat(pad);
    const out = s.split('').map((ch) => { const i = CHARS.indexOf(ch); return i < 0 ? SPACE : i; });
    while (out.length < 8) out.push(SPACE);
    return out;
}

class ClusterView {
    constructor(cr, opts) {
        this.cr = cr;
        this.dir = (opts && opts.dir) || __dirname;
        this.log = opts && opts.log;
        this.built = null;          // the cfg it was built with
        this.refs = [];             // layers, then assets: dropped in reverse
        this.texts = {};
        this.bars = {};
        this.speed = null;
        this.rpm = null;
        this.cache = {};
    }

    _art(name) {
        if (!this.cache[name]) this.cache[name] = art.load(path.join(this.dir, name + '.wad'));
        return this.cache[name];
    }

    _asset(target, name) {
        const a = this._art(name);
        const ref = this.cr.asset({ target, format: a.channels === 1 ? 'r8' : 'rgba8', w: a.w, h: a.h, sampling: 'bilinear' });
        this.cr.pixels(ref, null, a.px);
        this.refs.push(ref);
        return ref;
    }

    _effect(opts, uniforms) {
        const ref = this.cr.effect(opts);
        Object.keys(uniforms || {}).forEach((k) => this.cr.uniform(ref, k, uniforms[k]));
        this.refs.push(ref);
        return ref;
    }

    /* A dial at (x, y), size px: face, red zone from redFrom (in the dial's values), needle, cap. */
    _dial(target, x, y, size, faceRef, max, redFrom, color, drive) {
        const face = this._effect({ target, klass: 'content', z: 0, x, y, w: size, h: size, fs: S.FACE });
        this.cr.bind(face, 'u_face', faceRef);
        if (redFrom !== null && redFrom < max) {
            const a0 = -135 + 270 * redFrom / max;
            this._effect({ target, klass: 'content', z: 1, x, y, w: size, h: size, fs: S.ARC, blend: 'premultiplied' },
                { u_arc: [a0, 135, 0.925, 0.948], u_color: RED });       // a rim outside the ticks
        }
        const cx = x + size / 2, cy = y + size / 2;
        const nw = Math.max(8, Math.round(size * 0.03)), nl = Math.round(size * 0.42);
        const ref = this._effect({ target, klass: 'content', z: 2, x: Math.round(cx - nw / 2), y: Math.round(cy - nl), w: nw, h: nl,
            px: nw / 2, py: nl, rotate: -135, fs: S.NEEDLE, blend: 'premultiplied' }, { u_color: color });
        const cap = Math.round(size * 0.09);
        this._effect({ target, klass: 'content', z: 3, x: Math.round(cx - cap / 2), y: Math.round(cy - cap / 2), w: cap, h: cap,
            fs: S.CAP, blend: 'premultiplied' });
        return new Needle(this.cr, ref, { min: 0, max, drive });
    }

    /* A readout of n cells, h px high, centred on cx; crop: how much of each glyph cell shows (digits 0.72). */
    _text(name, target, cx, y, h, n, color, glyphRef, crop) {
        const k = crop || 1, w = Math.round(h * GLYPH_ASPECT * k * n);
        const ref = this._effect({ target, klass: 'content', z: 1, x: Math.round(cx - w / 2), y, w, h, fs: S.TEXT, blend: 'premultiplied' },
            { u_n: [CHARS.length], u_cells: [n], u_crop: [k], u_color: color });
        this.cr.bind(ref, 'u_glyphs', glyphRef);
        this.texts[name] = { ref, n, last: null };
        return ref;
    }

    _bar(name, target, x, y, w, h) {
        const ref = this._effect({ target, klass: 'content', z: 1, x, y, w, h, fs: S.BAR, blend: 'premultiplied' },
            { u_level: [0], u_color: WHITE, u_size: [w, h] });
        this.bars[name] = { ref, last: null };
    }

    build(cfg) {
        if (this.built) this.drop();
        const drive = cfg.drive;
        if (cfg.mode === 'test') {
            const t = 'map', size = 440, x = Math.round((1088 - size) / 2), y = 20;
            const tach = this._asset(t, cfg.tachFace);
            this.rpm = this._dial(t, x, y, size, tach, cfg.tachMax, cfg.redline, ACCENT, drive);
            this.speed = null;
        } else {
            const t = 'panel';
            const glyphs = this._asset(t, 'glyphs');
            const speedFace = this._asset(t, cfg.speedFace), tachFace = this._asset(t, cfg.tachFace);
            this._effect({ target: t, klass: 'ambient', x: 0, y: 0, w: 1920, h: 720, fs: S.BACKGROUND });
            this.speed = this._dial(t, 90, 60, 600, speedFace, cfg.speedMax, null, ACCENT, drive);
            this.rpm = this._dial(t, 1230, 60, 600, tachFace, cfg.tachMax, cfg.redline, ACCENT, drive);
            this._text('speed', t, 960, 170, 150, 3, WHITE, glyphs, 0.72);
            this._text('unit', t, 960, 330, 40, String(cfg.unit).length, DIM, glyphs);    // as many cells as letters: centred
            this._text('gear', t, 960, 395, 110, 2, ACCENT, glyphs, 0.8);
            this._text('fuelLabel', t, 960, 545, 30, 4, DIM, glyphs);
            this._bar('fuel', t, 760, 582, 400, 16);
            this._text('coolantLabel', t, 960, 615, 30, 7, DIM, glyphs);
            this._bar('coolant', t, 760, 652, 400, 16);
            this.text('unit', cfg.unit, 'center');
            this.text('fuelLabel', 'FUEL', 'center');
            this.text('coolantLabel', 'COOLANT', 'center');
            this.text('speed', '0', 'right');
            this.text('gear', '', 'center');
        }
        this.built = cfg;
        if (this.log) this.log.info('cluster: built (' + cfg.mode + ', ' + this.refs.length + ' layers and assets)');
    }

    drop() {
        // layers before the assets they sample (the service refuses an asset still sampled)
        for (let i = this.refs.length - 1; i >= 0; i--) this.cr.drop(this.refs[i]);
        this.refs = []; this.texts = {}; this.bars = {};
        this.speed = this.rpm = null;
        if (this.built && this.log) this.log.info('cluster: dropped (the factory gauges come back)');
        this.built = null;
    }

    /** Sets a readout; nothing is sent when it didn't change. */
    text(name, str, align) {
        const t = this.texts[name];
        if (!t) return false;
        const c = codes(str, t.n, align || 'center'), key = c.join(',');
        if (key === t.last) return false;
        t.last = key;
        this.cr.uniform(t.ref, 'u_text', c, { type: 'vec4' });
        return true;
    }

    bar(name, level, color) {
        const b = this.bars[name];
        if (!b || typeof level !== 'number' || !isFinite(level)) return false;
        const l = Math.round(Math.max(0, Math.min(1, level)) * 100) / 100, key = l + '|' + (color || WHITE).join(',');
        if (key === b.last) return false;
        b.last = key;
        this.cr.uniform(b.ref, 'u_level', [l]);
        this.cr.uniform(b.ref, 'u_color', color || WHITE);
        return true;
    }
}

module.exports = { ClusterView, CHARS, codes, WHITE, DIM, ACCENT, RED };
