// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Cluster designer: make a design (theme) for the Cluster app, see it drawn as the cluster will draw it, and
 * save it as a .json file for apps/swc_cluster/themes/.
 *
 * It runs the app's own theme.js, layout.js and shaders.js (window.SwcTheme, SwcLayout, SwcShaders), so a design
 * is compiled and drawn exactly as on the car, with WebGL in place of the cluster's renderer. window.SWC_DATA holds
 * the glyph atlas (glyphs.wad, base64) and the built-in designs. tools/build_designer.js puts it all in one page.
 */
(function () {
    'use strict';
    const T = window.SwcTheme, L = window.SwcLayout, S = window.SwcShaders, DATA = window.SWC_DATA;
    const $ = (sel, el) => (el || document).querySelector(sel);
    const h = (tag, attrs, kids) => {
        const e = document.createElement(tag);
        Object.keys(attrs || {}).forEach((k) => {
            if (k === 'on') Object.keys(attrs.on).forEach((ev) => e.addEventListener(ev, attrs.on[ev]));
            else if (k === 'text') e.textContent = attrs.text;
            else if (attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
        });
        (kids || []).forEach((c) => { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
        return e;
    };
    const STORE = 'swc-cluster-design-v1';
    const LABELS = {
        value: 'Shows', x: 'Centre x', y: 'Centre y', size: 'Size', min: 'From', max: 'Up to', start: 'Start angle', sweep: 'Sweep',
        major: 'Number every', minor: 'Small tick every', labelDiv: 'Numbers divided by', face: 'Face', ring: 'Ring', ringWidth: 'Ring width',
        ringRadius: 'Ring radius', tickColor: 'Ticks', minorColor: 'Small ticks', tickWidth: 'Tick width', minorWidth: 'Small tick width',
        tickOuter: 'Ticks end at', tickLength: 'Tick length', minorLength: 'Small tick length', labels: 'Numbers', labelColor: 'Number colour',
        labelSize: 'Number size', labelRadius: 'Numbers at radius', caption: 'Caption', captionColor: 'Caption colour', captionSize: 'Caption size',
        captionY: 'Caption height', red: 'Red from', redColor: 'Red colour', redInner: 'Red inner radius', redOuter: 'Red outer radius',
        needleColor: 'Needle', needleWidth: 'Needle width', needleLength: 'Needle length', needleTail: 'Needle tail', needleTip: 'Needle tip width',
        needleShine: 'Needle shine', capColor: 'Cap', capRim: 'Cap rim', capSize: 'Cap size', text: 'Text', height: 'Height', cells: 'Characters',
        align: 'Align', color: 'Colour', tight: 'Digits close together', w: 'Width', h: 'Height', track: 'Track', low: 'Warn below',
        lowColor: 'Below colour', high: 'Warn above', highColor: 'Above colour', top: 'Top', bottom: 'Bottom', glow: 'Glow',
        radius: 'Radius', width: 'Width', fade: 'Edge fade', fill: 'Without a map', frame: 'Frame', frameWidth: 'Frame width',
        needleInner: 'Needle starts at', needleGlow: 'Needle glow', segments: 'Segments (0: one band)', gap: 'Gap between segments',
        kind: 'Shape', vertical: 'Upright (fills upwards)', border: 'Border', borderWidth: 'Border width',
        labelFrom: 'Numbers start at', labelSlant: 'Number slant', redTickColor: 'Ticks in the red (clear: as the others)',
        font: 'Letters (mono: fixed width)', slant: 'Slant (italic)', upper: 'CAPITALS', percent: 'As a percentage', of: '100 % is',
        icon: 'Icon', fill2: 'Fill at the bottom (clear: one colour)', fadeX: 'Ends fade over', bend: 'Bend (middle pushed by)',
    };
    const VALUE_NAMES = { speed: 'speed', rpm: 'engine speed', coolant: 'coolant °C', oil: 'oil °C', fuel: 'fuel %', fuelL: 'fuel litres',
        gear: 'gear', unit: 'speed unit', outside: 'outside °C', range: 'range', odometer: 'odometer', clock: 'clock',
        torque: 'torque Nm', power: 'power kW', hp: 'power hp', ready: 'READY (engine running)', static: 'fixed text' };
    const TYPE_NAMES = { dial: 'Dial', text: 'Readout', icon: 'Icon', bar: 'Bar', arc: 'Arc', shape: 'Shape', map: 'Map window' };

    /* ---------- the design ---------- */
    let raw = null, sel = -1, compiled = null, problems = [];
    const sim = { rpm: 4200, kmh: 120, gear: 'D4', fuel: 58, coolant: 92, oil: 104, outside: 14, torque: 420, unit: 'kmh', speedMax: 260, tachMax: 8000, redline: 7000,
        maxPower: 250, maxTorque: 500,
        tank: 60, demo: false, map: true };
    const clone = (x) => JSON.parse(JSON.stringify(x));

    function env() {
        return { unit: sim.unit, speedMax: sim.speedMax, tachMax: sim.tachMax, redline: sim.redline < sim.tachMax ? sim.redline : null, tankSize: sim.tank,
            maxPower: sim.maxPower, maxTorque: sim.maxTorque };
    }
    function values() {
        const ind = sim.kmh <= 0 ? 0 : sim.kmh * 1.03 + 1;            // the app's default speedometer (driver.js indicated)
        const d = new Date(), two = (n) => (n < 10 ? '0' : '') + n;
        return { speed: sim.unit === 'mph' ? ind / 1.609344 : ind, rpm: sim.rpm, gear: sim.gear, coolant: sim.coolant, oil: sim.oil,
            fuel: sim.fuel / 100, fuelL: sim.fuel / 100 * sim.tank, outside: sim.outside, range: 412, odometer: 48213,
            clock: two(d.getHours()) + ':' + two(d.getMinutes()),
            torque: sim.torque, power: sim.torque * sim.rpm / 9549, hp: sim.torque * sim.rpm / 9549 * 1.34102 };
    }

    /** The design without what equals the defaults: the file stays short and readable. */
    function minimal(theme) {
        const out = { schema: 1, name: theme.name, target: theme.target, background: {}, pieces: [] };
        Object.keys(T.BACKGROUND).forEach((k) => { if (theme.background[k] !== T.BACKGROUND[k][0]) out.background[k] = theme.background[k]; });
        theme.pieces.forEach((p) => {
            const spec = T.PIECES[p.type], q = { type: p.type };
            Object.keys(spec).forEach((k) => { if (k === 'value' || k === 'x' || k === 'y' || p[k] !== spec[k][0]) q[k] = p[k]; });
            out.pieces.push(q);
        });
        return out;
    }

    function setDesign(t) {
        raw = clone(t);
        sel = -1;
        changed(true);
    }

    function changed(structure) {
        const r = T.normalize(raw);
        problems = r.problems;
        compiled = L.compile(r.theme, env());
        compiled.theme = r.theme;
        compiled.layerCount = r.layers;
        if (sel >= r.theme.pieces.length) sel = -1;
        try { localStorage.setItem(STORE, JSON.stringify(raw)); } catch (e) { /* private mode */ }
        if (structure) { listPieces(); fields(); }
        status();
        redraw();
    }

    /* ---------- drawing (WebGL, the app's shaders) ---------- */
    const canvas = $('#cluster'), gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    let glyphTex = null;
    const VS = 'attribute vec2 a_uv; uniform mat3 u_place; varying vec2 v_uv; void main() { vec3 q = u_place * vec3(a_uv, 1.0); gl_Position = vec4(q.xy, 0.0, 1.0); v_uv = a_uv; }';
    const programs = {};
    function program(name) {
        if (programs[name]) return programs[name];
        const sh = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src); gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s));
            return s;
        };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, S[name]));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(name + ': ' + gl.getProgramInfoLog(p));
        const uniforms = {};
        for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
            const u = gl.getActiveUniform(p, i);
            uniforms[u.name.replace(/\[0\]$/, '')] = { loc: gl.getUniformLocation(p, u.name), type: u.type };
        }
        programs[name] = { p, uniforms, at: gl.getAttribLocation(p, 'a_uv') };
        return programs[name];
    }
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    function draw() {
        if (!compiled || !glyphTex) return;
        const W = compiled.size[0], H = compiled.size[1], v = values(), e = env();
        if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
        gl.viewport(0, 0, W, H);
        gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        const layers = compiled.layers.slice().sort((a, b) => (a.klass === 'ambient' ? -1 : 0) - (b.klass === 'ambient' ? -1 : 0) || a.z - b.z);
        // Maps on cluster, made up: drawn where cluster-render draws a live host's picture, under the design's layers
        const mapLive = !!(compiled.map && sim.map);
        if (mapLive) {
            const m = compiled.map;
            layers.unshift({ shader: 'DEMO_MAP', x: m.x, y: m.y, w: m.w, h: m.h, uniforms: { u_size: [m.w, m.h] } });
        }
        layers.forEach((l) => {
            const pr = program(l.shader);
            gl.useProgram(pr.p);
            const u = Object.assign({}, l.uniforms);
            let rotate = l.rotate || 0;
            const r = l.role;
            if (mapLive && r && r.background) u.u_holer = [l.uniforms.u_holer[0], 0, 1];
            if (mapLive && r && r.map) u.u_win = l.uniforms.u_win.slice(0, 3).concat([1]);
            if (r && r.needle) {
                const x = L.valueOf(r.needle, v);
                const f = x === null ? 0 : Math.max(0, Math.min(1, (x - r.min) / (r.max - r.min)));
                rotate = r.start + r.sweep * f;
            } else if (r && r.text && r.text !== 'static') u.u_text = L.textCodes(r, v, e);
            else if (r && r.bar) { const st = L.barState(r, v); if (st) { u.u_level = [st.level]; u.u_color = st.color; } }
            // the quad: x, y, w, h, turned by rotate degrees clockwise about (px, py), to clip space
            const px = l.px === undefined ? l.w / 2 : l.px, py = l.py === undefined ? l.h / 2 : l.py;
            const a = rotate * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), ox = l.x + px, oy = l.y + py;
            const m = (uu, vv) => { const lx = uu * l.w - px, ly = vv * l.h - py; return [ox + lx * c - ly * s, oy + lx * s + ly * c]; };
            const o = m(0, 0), ux = m(1, 0), vy = m(0, 1), cx = (X) => X / W * 2 - 1, cy = (Y) => 1 - Y / H * 2;
            gl.uniformMatrix3fv(pr.uniforms.u_place.loc, false, [cx(ux[0]) - cx(o[0]), cy(ux[1]) - cy(o[1]), 0,
                cx(vy[0]) - cx(o[0]), cy(vy[1]) - cy(o[1]), 0, cx(o[0]), cy(o[1]), 1]);
            Object.keys(pr.uniforms).forEach((name) => {
                const info = pr.uniforms[name], val = u[name];
                if (info.type === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, glyphTex); gl.uniform1i(info.loc, 0); return; }
                if (!val) return;
                if (info.type === gl.FLOAT) gl.uniform1fv(info.loc, val);
                else if (info.type === gl.FLOAT_VEC2) gl.uniform2fv(info.loc, val);
                else if (info.type === gl.FLOAT_VEC3) gl.uniform3fv(info.loc, val);
                else if (info.type === gl.FLOAT_VEC4) gl.uniform4fv(info.loc, val);
            });
            gl.bindBuffer(gl.ARRAY_BUFFER, quad);
            gl.enableVertexAttribArray(pr.at);
            gl.vertexAttribPointer(pr.at, 2, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        });
        overlay();
    }
    let pending = false;
    function redraw() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            try { draw(); $('#glerror').textContent = ''; } catch (err) { $('#glerror').textContent = String(err.message || err); }
        });
    }

    /* ---------- selection, drag ---------- */
    function scaleNow() { return canvas.getBoundingClientRect().width / (compiled ? compiled.size[0] : 1920); }
    function boundsOf(i) {
        let b = null;
        compiled.layers.forEach((l) => {
            if (l.piece !== i || l.shader === 'NEEDLE') return;
            b = b ? { x0: Math.min(b.x0, l.x), y0: Math.min(b.y0, l.y), x1: Math.max(b.x1, l.x + l.w), y1: Math.max(b.y1, l.y + l.h) }
                : { x0: l.x, y0: l.y, x1: l.x + l.w, y1: l.y + l.h };
        });
        return b;
    }
    function overlay() {
        const box = $('#selbox');
        const b = sel >= 0 && compiled ? boundsOf(sel) : null;
        if (!b) { box.style.display = 'none'; return; }
        const k = scaleNow();
        Object.assign(box.style, { display: 'block', left: (b.x0 * k) + 'px', top: (b.y0 * k) + 'px', width: ((b.x1 - b.x0) * k) + 'px', height: ((b.y1 - b.y0) * k) + 'px' });
    }
    function hit(x, y) {
        const order = compiled.layers.filter((l) => l.piece !== undefined && l.shader !== 'NEEDLE').sort((a, b) => b.z - a.z);
        for (const l of order) if (x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h) return l.piece;
        return -1;
    }
    let drag = null;
    const stage = $('#stage');
    stage.addEventListener('pointerdown', (ev) => {
        const r = canvas.getBoundingClientRect(), k = scaleNow();
        const x = (ev.clientX - r.left) / k, y = (ev.clientY - r.top) / k;
        const i = hit(x, y);
        if (i !== sel) { sel = i; listPieces(); fields(); }
        if (i >= 0) {
            const p = raw.pieces[i];
            drag = { x0: x, y0: y, px: Number(p.x) || 0, py: Number(p.y) || 0 };
            stage.setPointerCapture(ev.pointerId);
        }
        overlay();
    });
    stage.addEventListener('pointermove', (ev) => {
        if (!drag || sel < 0) return;
        const r = canvas.getBoundingClientRect(), k = scaleNow();
        const x = (ev.clientX - r.left) / k, y = (ev.clientY - r.top) / k;
        raw.pieces[sel].x = Math.round(drag.px + x - drag.x0);
        raw.pieces[sel].y = Math.round(drag.py + y - drag.y0);
        changed(false);
        syncXY();
    });
    stage.addEventListener('pointerup', () => { drag = null; });
    document.addEventListener('keydown', (ev) => {
        if (sel < 0 || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
        const d = ev.shiftKey ? 10 : 1, p = raw.pieces[sel];
        const mv = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[ev.key];
        if (mv) { p.x = (Number(p.x) || 0) + mv[0]; p.y = (Number(p.y) || 0) + mv[1]; changed(false); syncXY(); ev.preventDefault(); }
        if (ev.key === 'Delete' || ev.key === 'Backspace') { removePiece(); ev.preventDefault(); }
    });
    window.addEventListener('resize', () => { overlay(); placeReference(); });

    /* ---------- a reference picture: a photo of the look you're after, over the cluster, to line pieces up with ----------
     * Only on this page (never in the design): its place and size in the cluster's pixels, how much it shows. */
    const ref = { x: 0, y: 0, w: 1920, opacity: 0.5, on: false };
    function placeReference() {
        const img = $('#refimg');
        if (!img) return;
        img.hidden = !ref.on;
        const k = scaleNow();
        Object.assign(img.style, { left: (ref.x * k) + 'px', top: (ref.y * k) + 'px', width: (ref.w * k) + 'px', opacity: String(ref.opacity) });
    }
    function referenceControls() {
        const file = $('#ref-file');
        if (!file) return;
        file.addEventListener('change', () => {
            const f = file.files && file.files[0];
            if (!f) return;
            const rd = new FileReader();
            rd.onload = () => {
                const img = $('#refimg');
                img.onload = () => { ref.on = true; ref.x = 0; ref.y = 0; ref.w = compiled ? compiled.size[0] : 1920; syncRef(); placeReference(); $('#ref-box').hidden = false; };
                img.src = String(rd.result);
            };
            rd.readAsDataURL(f);
            file.value = '';
        });
        ['x', 'y', 'w', 'opacity'].forEach((k) => {
            $('#ref-' + k).addEventListener('input', (e) => { ref[k] = Number(e.target.value) || 0; placeReference(); });
        });
        $('#ref-show').addEventListener('change', (e) => { ref.on = e.target.checked; placeReference(); });
        $('#ref-clear').addEventListener('click', () => { ref.on = false; $('#refimg').removeAttribute('src'); $('#ref-box').hidden = true; placeReference(); });
    }
    function syncRef() { ['x', 'y', 'w', 'opacity'].forEach((k) => { $('#ref-' + k).value = ref[k]; }); $('#ref-show').checked = ref.on; }
    function syncXY() {
        ['x', 'y'].forEach((k) => { const el = $('#f-' + k); if (el) el.value = raw.pieces[sel][k]; });
    }

    /* ---------- pieces ---------- */
    function describe(p) {
        if (p.type === 'map') return 'Map window';
        if (p.type === 'shape') return 'Shape · ' + (p.kind || 'rect');
        if (p.type === 'icon') return 'Icon · ' + (p.icon || 'fuel');
        if (p.type === 'text' && p.value === 'static') return 'Readout · "' + (p.text || '') + '"';
        return (TYPE_NAMES[p.type] || p.type) + ' · ' + (VALUE_NAMES[p.value] || p.value || '');
    }
    function listPieces() {
        const ul = $('#pieces');
        ul.innerHTML = '';
        ul.appendChild(h('li', { class: sel === -1 ? 'on' : '', on: { click: () => { sel = -1; listPieces(); fields(); overlay(); } } }, ['Background']));
        (raw.pieces || []).forEach((p, i) => ul.appendChild(h('li', { class: sel === i ? 'on' : '', on: { click: () => { sel = i; listPieces(); fields(); overlay(); } } },
            [h('span', { class: 'n', text: String(i + 1) }), describe(p)])));
        $('#piece-actions').style.visibility = sel >= 0 ? 'visible' : 'hidden';
    }
    function addPiece(type) {
        const size = compiled ? compiled.size : [1920, 720];
        const p = { dial: { type: 'dial', value: 'rpm', x: size[0] / 2, y: size[1] / 2, size: 400 },
            text: { type: 'text', value: 'static', text: 'TEXT', x: size[0] / 2, y: size[1] / 2, height: 60, cells: 4, align: 'center', tight: false },
            bar: { type: 'bar', value: 'fuel', x: size[0] / 2, y: size[1] / 2, w: 400, h: 16 },
            arc: { type: 'arc', value: 'fuel', x: size[0] / 2, y: size[1] / 2, radius: 200, width: 12, start: -60, sweep: 120 },
            map: { type: 'map', x: size[0] / 2, y: size[1] / 2, w: 900, h: 520 },
            shape: { type: 'shape', kind: 'rect', x: size[0] / 2, y: size[1] / 2, w: 400, h: 200 },
            icon: { type: 'icon', icon: 'fuel', x: size[0] / 2, y: size[1] / 2, size: 48 } }[type];
        if (type === 'map') {
            if (raw.target === 'map') { note('A map window goes on a design for the whole cluster (Draws on)'); return; }
            const had = (raw.pieces || []).findIndex((q) => q.type === 'map');
            if (had >= 0) { sel = had; listPieces(); fields(); overlay(); note('A design has one map window: here it is'); return; }
        }
        raw.pieces = raw.pieces || [];
        raw.pieces.push(p);
        sel = raw.pieces.length - 1;
        changed(true);
    }
    function removePiece() { if (sel < 0) return; raw.pieces.splice(sel, 1); sel = -1; changed(true); }
    function movePiece(d) {
        const j = sel + d;
        if (sel < 0 || j < 0 || j >= raw.pieces.length) return;
        const t = raw.pieces[sel]; raw.pieces[sel] = raw.pieces[j]; raw.pieces[j] = t; sel = j;
        changed(true);
    }
    function duplicate() {
        if (sel < 0) return;
        const p = clone(raw.pieces[sel]); p.x = (Number(p.x) || 0) + 30; p.y = (Number(p.y) || 0) + 30;
        raw.pieces.splice(sel + 1, 0, p); sel++;
        changed(true);
    }

    /* ---------- the properties form, from theme.js's PIECES ---------- */
    function hex8(c, a) { const n = Math.round(a); return n >= 255 ? c : c + (n < 16 ? '0' : '') + n.toString(16); }
    function field(obj, key, spec, onSet) {
        const def = spec[0], kind = spec[1], cur = obj[key] === undefined ? def : obj[key], id = 'f-' + key;
        const set = (v) => { if (JSON.stringify(v) === JSON.stringify(def)) delete obj[key]; else obj[key] = v; onSet(key); };
        let input;
        if (kind === 'c') {
            const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(cur) || [0, '000000', 'ff'];
            const col = h('input', { type: 'color', id, value: '#' + m[1] }), alpha = h('input', { type: 'range', min: 0, max: 255, value: parseInt(m[2] || 'ff', 16), title: 'Opacity' });
            const upd = () => set(hex8(col.value, Number(alpha.value)));
            col.addEventListener('input', upd); alpha.addEventListener('input', upd);
            input = h('span', { class: 'colour' }, [col, alpha]);
        } else if (kind === 'e') {
            input = h('select', { id }, spec[2].map((o) => h('option', { value: o, selected: o === cur, text: VALUE_NAMES[o] && key === 'value' ? o + ' (' + VALUE_NAMES[o] + ')' : o })));
            input.addEventListener('change', () => set(input.value));
        } else if (kind === 'b') {
            input = h('input', { type: 'checkbox', id, checked: !!cur });
            input.addEventListener('change', () => set(input.checked));
        } else if (kind === 's') {
            input = h('input', { type: 'text', id, value: cur, maxlength: spec[2] });
            input.addEventListener('input', () => set(input.value));
        } else {
            const special = kind === 'v' ? (key === 'red' ? ['redline', 'off', 'value'] : ['auto', 'value']) : null;
            const num = h('input', { type: 'number', id, step: 'any', value: typeof cur === 'number' ? cur : '', min: spec[2], max: spec[3] });
            const mode = special ? h('select', {}, special.map((o) => h('option', { value: o, text: o === 'value' ? 'number:' : o,
                selected: (o === 'value' && typeof cur === 'number') || (o === 'off' && cur === false) || o === cur }))) : null;
            const upd = () => {
                const m = mode ? mode.value : 'value';
                num.disabled = m !== 'value';
                if (m === 'value') { if (num.value !== '' && isFinite(Number(num.value))) set(Number(num.value)); }
                else set(m === 'off' ? false : m);
            };
            num.addEventListener('input', upd);
            if (mode) mode.addEventListener('change', upd);
            num.disabled = mode && mode.value !== 'value';
            input = h('span', { class: 'num' }, [mode, num]);
        }
        return h('label', { class: 'row' }, [h('span', { text: LABELS[key] || key }), input]);
    }
    function fields() {
        const box = $('#fields');
        box.innerHTML = '';
        const onSet = (key) => {
            changed(key === 'type' || key === 'value' || key === 'text');
            if (key === 'value' || key === 'text' || key === 'icon' || key === 'kind') listPieces();
            if (key === 'percent' || key === 'font') fields();
        };
        if (sel < 0) {
            box.appendChild(h('h3', { text: 'Background' }));
            raw.background = raw.background || {};
            Object.keys(T.BACKGROUND).forEach((k) => box.appendChild(field(raw.background, k, T.BACKGROUND[k], () => changed(false))));
            box.appendChild(h('p', { class: 'hint', text: 'Click a piece on the cluster or in the list to change it. Drag to move; arrow keys nudge (Shift: 10 px).' }));
            return;
        }
        const p = raw.pieces[sel], spec = T.PIECES[p.type];
        box.appendChild(h('h3', { text: (sel + 1) + '. ' + describe(p) }));
        Object.keys(spec).forEach((k) => {
            if (p.type === 'text' && k === 'text' && p.value !== 'static') return;
            if (p.type === 'text' && k === 'of' && !p.percent) return;
            if (p.type === 'text' && k === 'tight' && p.font === 'proportional') return;
            box.appendChild(field(p, k, spec[k], onSet));
        });
    }

    /* ---------- status, simulation ---------- */
    function status() {
        $('#layers').textContent = compiled.layerCount + ' of ' + T.MAX_LAYERS + ' layers · ' + (raw.pieces || []).length + ' of ' + T.MAX_PIECES + ' pieces';
        const ul = $('#problems');
        ul.innerHTML = '';
        problems.forEach((p) => ul.appendChild(h('li', { text: p })));
        $('#problems-box').style.display = problems.length ? 'block' : 'none';
        $('#name').value = raw.name || '';
        $('#target').value = raw.target === 'map' ? 'map' : 'panel';
        $('#stage').className = 'stage ' + (raw.target === 'map' ? 'map' : 'panel');
        const s3 = $('#scene3d');
        if (s3) s3.hidden = !raw.scene;
    }
    function simControls() {
        const box = $('#sim');
        const slider = (key, label, min, max, step) => {
            const out = h('output', { text: String(sim[key]) });
            const inp = h('input', { type: 'range', min, max, step: step || 1, value: sim[key], id: 'sim-' + key });
            inp.addEventListener('input', () => { sim[key] = Number(inp.value); out.textContent = inp.value; redraw(); });
            return h('label', { class: 'sim' }, [h('span', { text: label }), inp, out]);
        };
        const choose = (key, label, opts, rebuild) => {
            const s = h('select', { id: 'sim-' + key }, opts.map((o) => h('option', { value: o[0], selected: String(sim[key]) === String(o[0]), text: o[1] })));
            s.addEventListener('change', () => { sim[key] = isNaN(Number(s.value)) ? s.value : Number(s.value); if (rebuild) changed(false); else redraw(); });
            return h('label', { class: 'sim' }, [h('span', { text: label }), s]);
        };
        [slider('rpm', 'Engine speed', 0, 10000, 10), slider('kmh', 'Speed (true km/h)', 0, 330), slider('fuel', 'Fuel %', 0, 100),
            slider('coolant', 'Coolant °C', 30, 140), slider('oil', 'Oil °C', 30, 160), slider('outside', 'Outside °C', -20, 45), slider('torque', 'Torque Nm', 0, 800),
            choose('gear', 'Gear', [['P', 'P'], ['R', 'R'], ['N', 'N']].concat([1, 2, 3, 4, 5, 6, 7, 8].map((g) => ['D' + g, 'D' + g]))),
            choose('unit', 'Unit', [['kmh', 'km/h'], ['mph', 'mph']], true),
            choose('speedMax', 'Speedometer to', [[260, '260 km/h'], [330, '330 km/h'], [160, '160 mph'], [200, '200 mph']], true),
            choose('tachMax', 'Rev counter to', [[6000, '6000'], [7000, '7000'], [8000, '8000'], [9000, '9000'], [10000, '10000']], true),
            choose('maxPower', 'Most power (100 %)', [150, 200, 250, 300, 350, 400, 450, 500, 600].map((x) => [x, x + ' kW']), true),
            choose('maxTorque', 'Most torque (100 %)', [300, 400, 500, 600, 700, 800, 1000].map((x) => [x, x + ' Nm']), true),
            choose('redline', 'Red from', [[0, 'none'], [5000, '5000'], [5500, '5500'], [6000, '6000'], [6500, '6500'], [7000, '7000'], [7200, '7200'], [7500, '7500'], [8000, '8000'], [8500, '8500'], [9000, '9000']], true),
        ].forEach((e) => box.appendChild(e));
        const map = h('input', { type: 'checkbox', id: 'sim-map', checked: sim.map });
        map.addEventListener('change', () => { sim.map = map.checked; redraw(); });
        box.appendChild(h('label', { class: 'sim' }, [h('span', { text: 'Map running' }), map]));
        const demo = h('input', { type: 'checkbox', id: 'sim-demo' });
        demo.addEventListener('change', () => { sim.demo = demo.checked; if (sim.demo) tick(); });
        box.appendChild(h('label', { class: 'sim' }, [h('span', { text: 'Demo drive' }), demo]));
    }
    let t0 = 0;
    function tick(now) {
        if (!sim.demo) return;
        t0 = t0 || now || 0;
        const t = ((now || 0) - t0) / 1000, k = (t % 6) / 6, gear = 1 + Math.floor((t / 6) % 6);
        sim.rpm = Math.round(1500 + 5600 * k);
        sim.kmh = Math.round(20 + gear * 22 + k * 20);
        sim.gear = 'D' + gear;
        ['rpm', 'kmh'].forEach((key) => { const el = $('#sim-' + key); if (el) { el.value = sim[key]; el.nextSibling.textContent = sim[key]; } });
        redraw();
        requestAnimationFrame(tick);
    }

    /* ---------- files ---------- */
    function slug(s) { return (String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'my-design').slice(0, 40); }
    function exportText() { return JSON.stringify(minimal(compiled.theme), null, 2) + '\n'; }
    function download() {
        const a = h('a', { href: URL.createObjectURL(new Blob([exportText()], { type: 'application/json' })), download: slug(raw.name) + '.json' });
        document.body.appendChild(a); a.click(); a.remove();
        note('Saved ' + slug(raw.name) + '.json');
    }
    function note(s) { const n = $('#note'); n.textContent = s; clearTimeout(note.t); note.t = setTimeout(() => { n.textContent = ''; }, 4000); }

    /* ---------- start ---------- */
    async function glyphs() {
        const bin = atob(DATA.glyphs), b = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        const dv = new DataView(b.buffer), w = dv.getUint16(4, true), hh = dv.getUint16(6, true);
        const stream = new Blob([b.slice(12)]).stream().pipeThrough(new DecompressionStream('gzip'));
        const px = new Uint8Array(await new Response(stream).arrayBuffer());
        glyphTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, glyphTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, hh, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, px);
        [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR));
        [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.CLAMP_TO_EDGE));
    }

    function start() {
        const tpl = $('#template');
        Object.keys(DATA.themes).forEach((id) => tpl.appendChild(h('option', { value: id, text: DATA.themes[id].name })));
        tpl.appendChild(h('option', { value: '', text: 'Blank' }));
        // (no confirm(): a sandboxed page can't show one) a bar asks before the design is replaced
        let shownTpl = tpl.value;
        const startFrom = (id) => { shownTpl = id; setDesign(id ? DATA.themes[id] : { schema: 1, name: 'My design', target: 'panel', pieces: [] }); };
        tpl.addEventListener('change', () => {
            const want = tpl.value, label = tpl.options[tpl.selectedIndex].text;
            if (!(raw && raw.pieces && raw.pieces.length)) { startFrom(want); return; }
            tpl.value = shownTpl;
            $('#ask-text').textContent = 'Start again from "' + label + '"? Your changes to this design go (Download or Copy them first to keep them).';
            $('#ask').hidden = false;
            $('#ask-yes').onclick = () => { $('#ask').hidden = true; tpl.value = want; startFrom(want); };
            $('#ask-no').onclick = () => { $('#ask').hidden = true; };
        });
        $('#name').addEventListener('input', (e) => { raw.name = e.target.value; changed(false); });
        $('#target').addEventListener('change', (e) => { raw.target = e.target.value; changed(true); });
        $('#add-dial').addEventListener('click', () => addPiece('dial'));
        $('#add-text').addEventListener('click', () => addPiece('text'));
        $('#add-bar').addEventListener('click', () => addPiece('bar'));
        $('#add-arc').addEventListener('click', () => addPiece('arc'));
        $('#add-map').addEventListener('click', () => addPiece('map'));
        $('#add-shape').addEventListener('click', () => addPiece('shape'));
        $('#add-icon').addEventListener('click', () => addPiece('icon'));
        referenceControls();
        $('#up').addEventListener('click', () => movePiece(-1));
        $('#down').addEventListener('click', () => movePiece(1));
        $('#dup').addEventListener('click', duplicate);
        $('#del').addEventListener('click', removePiece);
        $('#download').addEventListener('click', download);
        $('#copy').addEventListener('click', () => {
            const text = exportText();
            const fail = () => { $('#export-text').value = text; $('#export').hidden = false; $('#export-text').select(); note('Select all and copy it from the box below'); };
            try { navigator.clipboard.writeText(text).then(() => note('Copied: paste it into a new file on GitHub (see Putting it on the car)'), fail); } catch (e) { fail(); }
        });
        $('#import').addEventListener('change', (e) => {
            const f = e.target.files[0];
            if (!f) return;
            f.text().then((txt) => { setDesign(JSON.parse(txt)); note('Opened ' + f.name); }, () => note('Could not read ' + f.name))
                .catch((err) => note('Not a design file: ' + err.message));
            e.target.value = '';
        });
        simControls();
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(STORE)); } catch (e) { saved = null; }
        setDesign(saved && saved.pieces ? saved : DATA.themes[Object.keys(DATA.themes)[0]]);
        if (saved && saved.pieces) note('Your last design, kept in this browser');
    }

    window.SwcDesigner = { get raw() { return raw; }, get compiled() { return compiled; }, exportText, setDesign, select: (i) => { sel = i; listPieces(); fields(); overlay(); }, sim, ref,
        placeReference };
    glyphs().then(start, (e) => { $('#glerror').textContent = 'The glyphs could not be loaded: ' + e.message; start(); });
})();
