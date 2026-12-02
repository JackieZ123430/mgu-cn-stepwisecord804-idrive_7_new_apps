'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * cluster_preview.js - what Cluster puts on the instrument cluster, drawn on a computer: the app's driver runs with
 * a cluster-render stand-in that records every asset, layer, uniform, bind and animation, and Chromium draws them
 * with WebGL and the app's own GLSL ES 1.00 shaders (so a shader that doesn't compile fails here too).
 *
 *   node tools/cluster_preview.js out.png [full|test] [rpm] [km/h] [gear] [fuel l] [coolant C] [setting=value ...]
 *     design=<id>   one of apps/swc_cluster/themes/<id>.json (default: classic)
 *     map=1         Maps on cluster running: a made-up map where a design's map window hosts it
 *
 * Not the car: the cluster's renderer (RAMSES) samples and blends much the same, but its colours, gamma and
 * anti-aliasing may differ. The needles are drawn where their animations end.
 *
 * Mesh layers (3D designs, scene3d.js) are drawn as cluster-render does (PROTOCOL.md "Mesh geometry", "Shaders"): in
 * their rect, depth cleared first, a perspective camera (fov, near, far, cx..cz) looking down -z, each part in the
 * order made with its pose (T * R * S) and u_mvp, u_mv, u_m, u_v, u_p and u_normal filled in.
 */
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { chromium } = require('playwright');
const { Driver } = require('../apps/swc_cluster/driver');
const M3D = require('../apps/swc_cluster/m3d');

const args = process.argv.slice(2);
const out = args[0] || 'cluster.png', mode = args[1] || 'full';
const rpm = Number(args[2] || 4200), kmh = Number(args[3] || 120), gear = args[4] || 'G4', fuel = Number(args[5] || 35), coolant = Number(args[6] || 92);
const sets = {};
let withMap = false;
args.slice(7).forEach((a) => {
    const [k, v] = a.split('=');
    if (k === 'map') withMap = v === '1';
    else sets[k] = k === 'design' ? { id: v } : isNaN(Number(v)) ? v : Number(v);
});

/* The stand-in: the client's API, recorded. */
function recorder() {
    const cr = new EventEmitter();
    cr.items = new Map();
    let next = 1;
    const add = (kind, o) => { const ref = next++; cr.items.set(ref, { kind, o: Object.assign({}, o), uniforms: {}, binds: {}, anims: new Map(), parts: new Map(), px: null }); return ref; };
    const partOf = (ref, n) => cr.items.get(ref).parts.get(n);
    cr.asset = (o) => add('asset', o);
    cr.effect = (o) => add('effect', o);
    cr.mesh = (o) => add('mesh', o);
    cr.part = (ref, n, o) => { cr.items.get(ref).parts.set(n, { o: Object.assign({}, o), uniforms: {}, binds: {}, transform: {}, geometry: null }); return true; };
    cr.geometry = (ref, n, g) => { partOf(ref, n).geometry = g; return true; };
    cr.transform = (ref, n, t) => { Object.assign(partOf(ref, n).transform, t); return true; };
    cr.pixels = (ref, rects, px) => { cr.items.get(ref).px = Buffer.from(px); };
    cr.uniform = (ref, name, v, o) => { (o && o.part ? partOf(ref, o.part) : cr.items.get(ref)).uniforms[name] = Array.from(v); };
    cr.bind = (ref, sampler, asset, part) => { (part ? partOf(ref, part) : cr.items.get(ref)).binds[sampler] = asset; };
    let anim = 1;
    cr.animate = (ref, o) => { const a = o.anim || anim++; cr.items.get(ref).anims.set(a, o); return a; };
    cr.stop = (ref, a) => { cr.items.get(ref).anims.delete(a); };
    cr.set = (ref, o) => Object.assign(cr.items.get(ref).o, o);
    cr.drop = (ref) => cr.items.delete(ref);
    cr.connect = () => {}; cr.close = () => {};
    cr.hosts = {};
    cr.host = (into, o) => { cr.hosts[o.target] = Object.assign({ into }, o); return true; };
    cr.unhost = (target) => { delete cr.hosts[target]; };
    cr.ready = true; cr.backend = 'id7'; cr.targets = 'map:1088x480,panel:1920x720,hud:800x480';
    cr.hostLayers = true; cr.hostHide = true; cr.renderState = true;
    return cr;
}

(async () => {
    const values = Object.assign({ enabled: true, clusterLayout: mode, unit: 'kmh', speedMaxKmh: 260, speedMaxMph: 160, tachMax: 8000,
        redline: 7000, lookAhead: 0, drive: 'anim', allowance: 'factory', tankSize: 60 }, sets);
    const handlers = {};
    let cr = null;
    const d = new Driver({
        signals: { watch: (i, n, h) => { handlers[i] = Object.assign(handlers[i] || {}, h); return Promise.resolve({ available: true }); } },
        settings: { get: (k) => values[k], onChange: () => {} }, log: { info: () => {}, warn: console.warn, error: (a, e) => { throw e || new Error(a); } },
        dir: path.join(__dirname, '..', 'apps', 'swc_cluster'), ClusterRender: function () { cr = recorder(); return cr; },
    });
    d.start(); clearInterval(d.timer);
    handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineSpeed2({ actualValueRPMEngineCrankshaft: rpm * 4 });
    handlers['de.bmw.infotainment.vehicle.CDS'].statusEngineTemperature({ temperatureEngineDrive: coolant + 48, temperatureEngineOilDrive: coolant + 48 + 12 });
    handlers['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2({ speedVehicleCentreOfGravity: Math.round(kmh * 64) });
    handlers['de.bmw.infrastructure.VehicleInformation'].statusGearboxDrive({ statusActualGearDrive: gear, statusActualStageDrive: /^[PRN]$/.test(gear) ? gear : 'D' });
    handlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ fluidLevelFuelTank: fuel, range: 412, mileageKilometre: 48213 });
    handlers['de.bmw.infrastructure.EnvironmentalInformation'].ExteriorTemperature({ temperatureExterior: (14 + 40) * 2 });
    if (handlers['de.bmw.infotainment.drivingexcitement.FES']) handlers['de.bmw.infotainment.drivingexcitement.FES'].statusActualValueTorque2({ actualValueTorqueCrankshaft: Math.round((420 + 1023.5) / 0.5) });
    d.sync();
    if (!d.status().shown) throw new Error('not shown: ' + d.status().why);
    // artwork is drawn after the layers: wait for it
    for (let i = 0; i < 3000 && d.view.art && d.view.art.some((a) => a.state === 'drawing'); i++) await new Promise((r) => setTimeout(r, 10));
    (d.view.art || []).forEach((a) => console.log('artwork ' + a.run + ': ' + a.state + (a.ms !== undefined ? ' in ' + a.ms + ' ms' : '') + (a.why ? ' (' + a.why + ')' : '')));
    const host = cr.hosts.map;
    if (withMap && host && host.shown !== 0) cr.emit('hosting', 'map', { state: 'live' });   // as cluster-render says once the map shows
    console.log('map: ' + d.status().map);
    const target = d.view.built.target, size = target === 'map' ? [1088, 480] : [1920, 720];
    // the scene, as plain data for the page
    const assets = {}, layers = [];
    const ORDER = { ambient: 0, content: 1, overlay: 2, alert: 3 };
    let seq = 0;
    cr.items.forEach((it, ref) => {
        // (a compressed picture decoded as the GPU will: what is drawn shows its compression)
        if (it.kind === 'asset') assets[ref] = { w: it.o.w, h: it.o.h, r8: it.o.format === 'r8', premul: it.o.format === 'etc2rgba',
            px: (it.o.format === 'etc2rgba' ? Buffer.from(require('../apps/swc_cluster/etc2').decode(it.px, it.o.w, it.o.h)) : it.px).toString('base64') };
        else if (it.kind === 'mesh') {
            // each part's pose where its animations end
            const parts = [];
            Array.from(it.parts.keys()).sort((a, b) => a - b).forEach((n) => {
                const pt = it.parts.get(n), t = Object.assign({}, pt.transform);
                it.anims.forEach((a) => {
                    if (a.part !== n || a.property !== 'rotate') return;
                    const v = a.keys.trim().split(' ').pop().split(':')[1].split(',').map(Number);
                    t.rx = v[0]; t.ry = v[1]; t.rz = v[2];
                });
                const g = pt.geometry;
                parts.push({ vs: pt.o.vs, fs: pt.o.fs, depthWrite: pt.o.depth_write !== 0, uniforms: pt.uniforms, binds: pt.binds, pose: Array.from(M3D.pose(t)),
                    pos: g.positions, nor: g.normals, uv: g.texcoords, col: g.colors, idx: g.indices });
            });
            const o = it.o;
            layers.push({ kind: 'mesh', order: (ORDER[o.klass] || 1) * 1000 + (o.z || 0) * 10, seq: seq++, x: o.x || 0, y: o.y || 0, w: o.w || size[0], h: o.h || size[1],
                fov: o.fov || 30, near: o.near || 0.1, far: o.far || 100, cam: [o.cx || 0, o.cy || 0, o.cz || 0], parts });
        } else {
            let rotate = it.o.rotate || 0;
            it.anims.forEach((a) => { if (a.property === 'rotate') { const k = a.keys.trim().split(' ').pop(); rotate = Number(k.split(':')[1]); } });
            layers.push({ order: (ORDER[it.o.klass] || 1) * 1000 + (it.o.z || 0) * 10, seq: seq++, x: it.o.x || 0, y: it.o.y || 0, w: it.o.w || size[0], h: it.o.h || size[1],
                px: it.o.px === undefined ? (it.o.w || size[0]) / 2 : it.o.px, py: it.o.py === undefined ? (it.o.h || size[1]) / 2 : it.o.py, rotate,
                fs: it.o.fs, premul: it.o.blend === 'premultiplied', uniforms: it.uniforms, binds: it.binds });
        }
    });
    layers.sort((a, b) => a.order - b.order || a.seq - b.seq);
    // the map, where cluster-render draws a live host's picture: just under the design's lowest layer over it
    if (withMap && host && host.shown !== 0 && d.view.mapLive) {
        layers.unshift({ order: -1, seq: -1, x: host.x, y: host.y, w: host.w, h: host.h, px: host.w / 2, py: host.h / 2, rotate: 0,
            fs: require('../apps/swc_cluster/shaders').DEMO_MAP, premul: false, uniforms: { u_size: [host.w, host.h] }, binds: {} });
    }
    const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const p = await b.newPage({ viewport: { width: size[0], height: size[1] } });
    await p.setContent('<body style="margin:0;background:#000"><canvas id=c width=' + size[0] + ' height=' + size[1] + '></canvas></body>');
    await p.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '..', 'apps', 'swc_cluster', 'm3d.js'), 'utf8') });
    const err = await p.evaluate(({ assets, layers, W, H }) => {
        const gl = document.getElementById('c').getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, depth: true, antialias: true });
        const M = window.SwcM3d;
        gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        const tex = {};
        Object.keys(assets).forEach((ref) => {
            const a = assets[ref], raw = atob(a.px), px = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) px[i] = raw.charCodeAt(i);
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texImage2D(gl.TEXTURE_2D, 0, a.r8 ? gl.LUMINANCE : gl.RGBA, a.w, a.h, 0, a.r8 ? gl.LUMINANCE : gl.RGBA, gl.UNSIGNED_BYTE, px);
            [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR));
            [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.CLAMP_TO_EDGE));
            tex[ref] = t;
        });
        const VS = 'attribute vec2 a_uv; uniform mat3 u_place; varying vec2 v_uv; void main() { vec3 q = u_place * vec3(a_uv, 1.0); gl_Position = vec4(q.xy, 0.0, 1.0); v_uv = a_uv; }';
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src); return s; };
        const setUniforms = (prog, uniforms, binds, mats) => {
            const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
            let unit = 0;
            for (let i = 0; i < n; i++) {
                const info = gl.getActiveUniform(prog, i), name = info.name.replace(/\[0\]$/, ''), loc = gl.getUniformLocation(prog, info.name);
                if (info.type === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex[binds[name]]); gl.uniform1i(loc, unit++); continue; }
                if (info.type === gl.FLOAT_MAT4) { if (mats && mats[name]) gl.uniformMatrix4fv(loc, false, new Float32Array(mats[name])); continue; }
                const v = uniforms[name];
                if (!v) continue;
                if (info.type === gl.FLOAT) gl.uniform1fv(loc, v);
                else if (info.type === gl.FLOAT_VEC2) gl.uniform2fv(loc, v);
                else if (info.type === gl.FLOAT_VEC3) gl.uniform3fv(loc, v);
                else if (info.type === gl.FLOAT_VEC4) gl.uniform4fv(loc, v);
            }
        };
        const drawMesh = (l) => {
            // cluster-render: the layer's own pass over its rect, depth cleared, colour kept
            gl.enable(gl.SCISSOR_TEST); gl.viewport(l.x, H - l.y - l.h, l.w, l.h); gl.scissor(l.x, H - l.y - l.h, l.w, l.h);
            gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.CULL_FACE);
            const P = M.perspective(l.fov, l.w / l.h, l.near, l.far), V = M.invert(M.translate(l.cam[0], l.cam[1], l.cam[2]));
            for (const pt of l.parts) {
                const prog = gl.createProgram();
                gl.attachShader(prog, sh(gl.VERTEX_SHADER, pt.vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, pt.fs));
                gl.linkProgram(prog);
                if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
                gl.useProgram(prog);
                const Mm = Float64Array.from(pt.pose), mv = M.mul(V, Mm);
                setUniforms(prog, pt.uniforms, pt.binds, { u_m: Mm, u_v: V, u_p: P, u_mv: mv, u_mvp: M.mul(P, mv), u_normal: M.transpose(M.invert(mv)) });
                [['a_position', pt.pos, 3], ['a_normal', pt.nor, 3], ['a_texcoord', pt.uv, 2], ['a_color', pt.col, 4]].forEach(([name, data, k]) => {
                    const at = gl.getAttribLocation(prog, name);
                    if (at < 0) return;
                    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
                    gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, k, gl.FLOAT, false, 0, 0);
                });
                const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(pt.idx), gl.STATIC_DRAW);
                gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                gl.depthMask(pt.depthWrite);
                gl.drawElements(gl.TRIANGLES, pt.idx.length, gl.UNSIGNED_SHORT, 0);
                for (let a = 0; a < 8; a++) gl.disableVertexAttribArray(a);
            }
            gl.depthMask(true); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST); gl.viewport(0, 0, W, H);
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        };
        for (const l of layers) {
            if (l.kind === 'mesh') { try { drawMesh(l); } catch (e) { return String(e.message); } continue; }
            const prog = gl.createProgram();
            try { gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, l.fs)); } catch (e) { return String(e.message); }
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return gl.getProgramInfoLog(prog);
            gl.useProgram(prog);
            // the layer's quad: x, y, w, h in pixels, turned by rotate degrees clockwise about (px, py), to clip space
            const r = l.rotate * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
            const ox = l.x + l.px, oy = l.y + l.py;
            const m = (u, v) => { const lx = u * l.w - l.px, ly = v * l.h - l.py; return [ox + lx * c - ly * s, oy + lx * s + ly * c]; };
            const o = m(0, 0), ux = m(1, 0), vy = m(0, 1);
            const cx = (X) => X / W * 2 - 1, cy = (Y) => 1 - Y / H * 2;
            const place = [cx(ux[0]) - cx(o[0]), cy(ux[1]) - cy(o[1]), 0, cx(vy[0]) - cx(o[0]), cy(vy[1]) - cy(o[1]), 0, cx(o[0]), cy(o[1]), 1];
            gl.uniformMatrix3fv(gl.getUniformLocation(prog, 'u_place'), false, place);
            const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
            let unit = 0;
            for (let i = 0; i < n; i++) {
                const info = gl.getActiveUniform(prog, i), name = info.name.replace(/\[0\]$/, ''), loc = gl.getUniformLocation(prog, info.name);
                if (info.type === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex[l.binds[name]]); gl.uniform1i(loc, unit++); continue; }
                const v = l.uniforms[name];
                if (!v) continue;
                if (info.type === gl.FLOAT) gl.uniform1fv(loc, v);
                else if (info.type === gl.FLOAT_VEC2) gl.uniform2fv(loc, v);
                else if (info.type === gl.FLOAT_VEC3) gl.uniform3fv(loc, v);
                else if (info.type === gl.FLOAT_VEC4) gl.uniform4fv(loc, v);
            }
            if (l.premul) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            const at = gl.getAttribLocation(prog, 'a_uv');
            gl.enableVertexAttribArray(at);
            gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        return null;
    }, { assets, layers, W: size[0], H: size[1] });
    if (err) throw new Error('WebGL: ' + err);
    await p.screenshot({ path: out });
    await b.close();
    d.stop();
    console.log(out + ': ' + layers.length + ' layers, ' + Object.keys(assets).length + ' assets');
})().catch((e) => { console.error(e.message || e); process.exit(1); });
