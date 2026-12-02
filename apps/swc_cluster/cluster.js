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
 *   v.art                        the artwork's state: [{ run, state: 'drawing' | 'shown' | 'half' | 'error', ms, cached, why }]
 *
 * Artwork (theme.js ART: paths, labels, pictures): each run of it is drawn into a picture (art2d.js) after the
 * other layers are made, a piece at a time with a pause between pieces, compressed (etc2.js, in bands, the same),
 * kept in the cache folder (art-<hash>.etc2: the next start shows it at once), then sent once as an etc2rgba asset
 * that one ART layer shows. Should cluster-render refuse the compressed texture, the picture goes as an uncompressed
 * one of half the size, scaled up (memory: 1/4 x 2, as uncompressed textures count twice).
 *
 * The map: Maps on cluster (robertnisipeanu/idrive-apps' waze-on-cluster) draws the phone's map on cluster-render's
 * map target, which a design on the whole cluster covers. With a map window, the design hosts that target in it
 * (PROTOCOL.md "Hosting from layers"): cluster-render draws the map just under the design's lowest layer there, the
 * background, which is cut out over it once the map is live. Without one, the map is hosted hidden (hide), so its
 * producer stops drawing a picture nobody sees. Designs on the map target itself take the map's place instead.
 *
 * LATENCY is the latency test's own theme: one rev counter in the map window, between the factory dials.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const art = require('./art');
const A = require('./art2d');
const E = require('./etc2');
const PNG = require('./png');
const S = require('./shaders');
const L = require('./layout');
const T = require('./theme');
const { Needle } = require('./needle');
const { Scene3D } = require('./scene3d');

const ART_VERSION = 1;          // (in the cache's key: a change to how artwork is drawn draws it again)
const pause = () => new Promise((res) => setImmediate(res));

const LATENCY = T.normalize({
    schema: 1, name: 'Latency test', target: 'map',
    background: { top: '#000000', bottom: '#000000', glow: '#00000000' },
    pieces: [{ type: 'dial', value: 'rpm', x: 544, y: 240, size: 440, red: 'redline' }],
}).theme;

class ClusterView {
    constructor(cr, opts) {
        this.cr = cr;
        this.dir = (opts && opts.dir) || __dirname;
        this.cacheDir = (opts && opts.cacheDir) || null;
        this.log = opts && opts.log;
        this.gen = 0;            // a build's number: artwork still drawing for an older one is thrown away
        this.art = [];
        this.artAssets = {};     // asset ref -> what to do should it be refused
        this.sdf = null;
        if (cr && typeof cr.on === 'function') cr.on('layer', (ref, state, reason) => { if (state === 'error' && this.artAssets[ref]) this._artRefused(ref, reason); });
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
        const gen = ++this.gen;
        const c = L.compile(theme, env), target = c.target;
        const needsGlyphs = c.layers.some((l) => l.binds && l.binds.u_glyphs);
        const glyphRef = needsGlyphs ? this._glyphAsset(target) : null;
        const layers = [];
        const arts = [];
        c.layers.forEach((spec) => {
            if (spec.role && spec.role.art !== undefined) { arts.push(spec); return; }        // drawn once the rest is up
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
        this.art = arts.map((spec) => ({ run: spec.role.art, state: 'drawing' }));
        arts.forEach((spec) => this._artwork(spec, theme, c, gen).catch((e) => {
            const st = this.art.filter((a) => a.run === spec.role.art)[0];
            if (st) { st.state = 'error'; st.why = String(e && e.message || e); }
            if (this.log) this.log.warn('cluster: artwork ' + spec.role.art + ': ' + (e && e.stack || e));
        }));
        if (this.log) this.log.info('cluster: built "' + theme.name + '" on ' + target + ' (' + layers.length + ' layers' + (arts.length ? ', ' + arts.length + ' of artwork to draw' : '') + ')');
    }

    /** the options art2d needs: the distance-field glyphs, and pictures decoded once */
    _artOpts() {
        if (!this.sdf) this.sdf = art.load(path.join(this.dir, 'glyphs-sdf.wad'));
        const images = {};
        return {
            atlas: this.sdf, chars: L.CHARS, cell: [L.ATLAS.cellW, L.ATLAS.cellH], cols: L.ATLAS.cols, spread: L.SDF_SPREAD,
            image: (src) => {
                if (!(src in images)) {
                    try { images[src] = PNG.fromDataUrl(src); } catch (e) { images[src] = null; if (this.log) this.log.warn('cluster: a picture: ' + e.message); }
                }
                return images[src];
            },
        };
    }

    /** a run's picture: premultiplied RGBA of its rect, drawn a piece at a time; under the map window: cut out there */
    async _draw(spec, theme, c) {
        const r = spec.role.rect, d = A.begin(r, this._artOpts());
        for (const i of spec.role.pieces) { d.draw(theme.pieces[i]); await pause(); }
        const pic = d.finish();
        if (spec.role.underMap && c.map) {
            // (what the map is drawn over: transparent there, as the background is)
            const m = c.map, x0 = Math.max(0, m.x - r.x), y0 = Math.max(0, m.y - r.y), x1 = Math.min(r.w, m.x + m.w - r.x), y1 = Math.min(r.h, m.y + m.h - r.y);
            for (let y = y0; y < y1; y++) pic.px.fill(0, (y * r.w + x0) * 4, (y * r.w + x1) * 4);
        }
        return pic;
    }

    async _artwork(spec, theme, c, gen) {
        const t0 = Date.now(), r = spec.role.rect, target = c.target, st = this.art.filter((a) => a.run === spec.role.art)[0];
        const key = crypto.createHash('sha1').update(JSON.stringify({ v: ART_VERSION, r, map: spec.role.underMap ? c.map : null,
            p: spec.role.pieces.map((i) => theme.pieces[i]) })).digest('hex').slice(0, 20);
        const file = this.cacheDir ? path.join(this.cacheDir, 'art-' + key + '.etc2') : null;
        let data = null;
        if (file) { try { data = fs.readFileSync(file); if (data.length !== r.w * r.h) data = null; } catch (e) { data = null; } }
        const cached = !!data;
        if (!data) {
            const pic = await this._draw(spec, theme, c);
            if (gen !== this.gen) return;
            data = Buffer.from((await E.encodeAsync(pic.px, r.w, r.h, pause)).buffer);
            if (file) {
                try {
                    // (the cache keeps the last 24 pictures)
                    const old = fs.readdirSync(this.cacheDir).filter((n) => /^art-.*\.etc2$/.test(n))
                        .map((n) => ({ n, t: fs.statSync(path.join(this.cacheDir, n)).mtime.getTime() })).sort((a, b) => b.t - a.t);
                    old.slice(23).forEach((o) => fs.unlinkSync(path.join(this.cacheDir, o.n)));
                    fs.writeFileSync(file, data);
                } catch (e) { if (this.log) this.log.warn('cluster: artwork cache: ' + e.message); }
            }
        }
        if (gen !== this.gen || !this.built) return;
        const asset = this.cr.asset({ target, format: 'etc2rgba', w: r.w, h: r.h });
        this.cr.pixels(asset, null, data);
        const eff = this._artLayer(spec, target, asset);
        this.artAssets[asset] = { spec, theme, c, gen, eff };
        if (st) { st.state = 'shown'; st.ms = Date.now() - t0; st.cached = cached; }
        if (this.log) this.log.info('cluster: artwork ' + spec.role.art + ' (' + r.w + 'x' + r.h + ') ' + (cached ? 'from the cache' : 'drawn') + ' in ' + (Date.now() - t0) + ' ms');
    }

    _artLayer(spec, target, asset) {
        const eff = this.cr.effect({ target, klass: spec.klass, z: spec.z, x: spec.x, y: spec.y, w: spec.w, h: spec.h, fs: S.ART, blend: 'premultiplied' });
        this.cr.uniform(eff, 'u_uv', [1, 1]);
        this.cr.bind(eff, 'u_art', asset);
        // dropped in reverse: the layer, then its texture
        this.refs.push(asset, eff);
        return eff;
    }

    /** cluster-render refused a compressed picture: the same at half size, uncompressed */
    _artRefused(ref, reason) {
        const a = this.artAssets[ref];
        delete this.artAssets[ref];
        if (!a || a.gen !== this.gen || !this.built) return;
        if (this.log) this.log.warn('cluster: artwork ' + a.spec.role.art + ' refused compressed (' + reason + '): sent at half size');
        [a.eff, ref].forEach((x) => { this.cr.drop(x); this.refs = this.refs.filter((y) => y !== x); });
        const st = this.art.filter((s) => s.run === a.spec.role.art)[0];
        this._draw(a.spec, a.theme, a.c).then((pic) => {
            if (a.gen !== this.gen || !this.built) return;
            const w = pic.w >> 1, h = pic.h >> 1, half = Buffer.alloc(w * h * 4);
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) {
                const i = ((2 * y) * pic.w + 2 * x) * 4 + k;
                half[(y * w + x) * 4 + k] = (pic.px[i] + pic.px[i + 4] + pic.px[i + pic.w * 4] + pic.px[i + pic.w * 4 + 4] + 2) >> 2;
            }
            const asset = this.cr.asset({ target: a.c.target, format: 'rgba8', w, h, sampling: 'bilinear' });
            this.cr.pixels(asset, null, half);
            this._artLayer(a.spec, a.c.target, asset);
            if (st) { st.state = 'half'; st.why = String(reason || ''); }
        }).catch((e) => { if (st) { st.state = 'error'; st.why = String(e && e.message || e); } });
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
        this.gen++;
        this.refs = []; this.needles = []; this.texts = []; this.bars = []; this.art = []; this.artAssets = {};
        this.map = null; this.mapLive = false; this.hole = null;
        if (this.built && this.log) this.log.info('cluster: dropped (the factory gauges come back)');
        this.built = null;
    }
}

module.exports = { ClusterView, LATENCY };
