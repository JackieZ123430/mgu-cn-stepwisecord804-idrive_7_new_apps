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
    const T = window.SwcTheme, L = window.SwcLayout, S = window.SwcShaders, A = window.SwcArt2D, DATA = window.SWC_DATA;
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
    const TYPE_NAMES = { dial: 'Dial', text: 'Readout', icon: 'Icon', bar: 'Bar', arc: 'Arc', shape: 'Shape', map: 'Map window', path: 'Path', label: 'Label', image: 'Picture' };
    // artwork's own names for fields other pieces share
    const TYPE_LABELS = {
        path: { d: 'Path (SVG d)', x: 'Moved by x', y: 'Moved by y', scale: 'Scale', fill: 'Fill', fill2: 'Second colour (gradient)', gradient: 'Gradient',
            angle: 'Gradient angle (90: down)', mid: 'Gradient middle', rule: 'Fill rule (holes)', stroke: 'Outline', strokeWidth: 'Outline width',
            opacity: 'Opacity', glow: 'Glow (px)', glowColor: 'Glow colour' },
        label: { text: 'Text', x: 'x (by Align)', y: 'Centre y', size: 'Size (line height)', spacing: 'Letter spacing', weight: 'Weight (boldness)',
            opacity: 'Opacity', glow: 'Glow (px)', glowColor: 'Glow colour', slant: 'Slant (italic)' },
        image: { src: 'Picture', w: 'Width', h: 'Height', opacity: 'Opacity' },
    };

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
        artwork();
        redraw();
    }

    /* ---------- drawing (WebGL, the app's shaders) ---------- */
    const canvas = $('#cluster'), gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    let glyphTex = null;

    /* ---------- artwork: each run drawn by art2d.js (as on the car), shown as a texture ---------- */
    let sdfAtlas = null;
    const pics = {};            // a picture's data: URL -> { w, h, px } once decoded, 'loading', or null
    const artTex = {};          // run -> { key, tex, drawing }
    function picOf(src) {
        if (src in pics) return pics[src] === 'loading' ? null : pics[src];
        pics[src] = 'loading';
        const im = new Image();
        im.onload = () => {
            const c = document.createElement('canvas');
            c.width = im.naturalWidth; c.height = im.naturalHeight;
            const x = c.getContext('2d');
            x.drawImage(im, 0, 0);
            pics[src] = { w: c.width, h: c.height, px: x.getImageData(0, 0, c.width, c.height).data };
            Object.keys(artTex).forEach((k) => { artTex[k].key = null; });
            artwork();
        };
        im.onerror = () => { pics[src] = null; };
        im.src = src;
        return null;
    }
    function artOpts() {
        return { atlas: sdfAtlas, chars: L.CHARS, cell: [L.ATLAS.cellW, L.ATLAS.cellH], cols: L.ATLAS.cols, spread: L.SDF_SPREAD, image: picOf };
    }
    // (what a run looks like: a picture counted by its length and ends, not its megabytes)
    const keyOf = (l) => JSON.stringify([l.role.rect, l.role.pieces.map((i) => {
        const p = compiled.theme.pieces[i];
        return p.type === 'image' ? Object.assign({}, p, { src: p.src.length + p.src.slice(-64) }) : p;
    })]);
    let artTimer = null;
    /** the runs whose look changed drawn again, shortly after the last change (a drag draws once it rests) */
    function artwork() {
        clearTimeout(artTimer);
        artTimer = setTimeout(() => {
            artTimer = null;
            if (!compiled) return;
            const t0 = performance.now();
            compiled.layers.filter((l) => l.role && l.role.art !== undefined).forEach((l) => {
                const key = keyOf(l), have = artTex[l.role.art];
                if (have && have.key === key) return;
                const pic = A.render(l.role.pieces.map((i) => compiled.theme.pieces[i]), l.role.rect, artOpts());
                const tex = (have && have.tex) || gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, tex);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pic.w, pic.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pic.px);
                [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.NEAREST));
                [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach((f) => gl.texParameteri(gl.TEXTURE_2D, f, gl.CLAMP_TO_EDGE));
                artTex[l.role.art] = { key, tex };
            });
            artMs = Math.round(performance.now() - t0);
            status();
            redraw();
        }, 90);
    }
    let artMs = 0;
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
            if (l.role && l.role.art !== undefined && !artTex[l.role.art]) return;       // (still being drawn)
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
                if (info.type === gl.SAMPLER_2D) {
                    const tex = name === 'u_art' ? (artTex[r.art] && artTex[r.art].tex) : glyphTex;
                    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(info.loc, 0); return;
                }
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
        const p = compiled.theme.pieces[i];
        if (T.isArt(p)) return A.bounds(p, artOpts());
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
        // layers, and each artwork piece by what it covers (its run's layer would take all of them)
        const boxes = compiled.layers.filter((l) => l.piece !== undefined && l.shader !== 'NEEDLE' && l.shader !== 'ART')
            .map((l) => ({ z: l.z, piece: l.piece, x0: l.x, y0: l.y, x1: l.x + l.w, y1: l.y + l.h }));
        compiled.theme.pieces.forEach((p, i) => {
            if (!T.isArt(p)) return;
            const b = A.bounds(p, artOpts());
            if (b) boxes.push({ z: 1 + i * 4, piece: i, x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 });
        });
        boxes.sort((a, b) => b.z - a.z);
        for (const b of boxes) if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return b.piece;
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
        if (p.type === 'path') return 'Path · ' + String(p.d || '').replace(/\s+/g, ' ').slice(0, 24);
        if (p.type === 'label') return 'Label · "' + (p.text || '') + '"';
        if (p.type === 'image') return 'Picture';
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
            icon: { type: 'icon', icon: 'fuel', x: size[0] / 2, y: size[1] / 2, size: 48 },
            path: { type: 'path', x: size[0] / 2 - 150, y: size[1] / 2 - 60,
                d: 'M 20 0 H 280 A 20 20 0 0 1 300 20 V 100 A 20 20 0 0 1 280 120 H 20 A 20 20 0 0 1 0 100 V 20 A 20 20 0 0 1 20 0 Z',
                fill: '#1d2533', fill2: '#0b0e14', gradient: 'linear', stroke: '#3a4456', strokeWidth: 2 },
            label: { type: 'label', text: 'LABEL', x: size[0] / 2, y: size[1] / 2, size: 40 } }[type];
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
    function field(obj, key, spec, onSet, type) {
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
        } else if (kind === 'p') {
            input = h('textarea', { id, spellcheck: 'false', maxlength: spec[2] });
            input.value = cur;
            input.addEventListener('input', () => set(input.value));
        } else if (kind === 'i') {
            const file = h('input', { type: 'file', accept: 'image/*' });
            file.addEventListener('change', () => {
                const f = file.files[0];
                if (f) pictureOf(f).then((pic) => { set(pic.src); fields(); }, (e) => note('Could not read ' + f.name + ': ' + e.message));
            });
            input = h('span', { class: 'pic' }, [cur ? h('img', { src: cur, alt: '' }) : null,
                h('label', { class: 'button' }, ['Replace… ', file]), h('span', { class: 'art-note', text: cur ? Math.round(cur.length / 1024) + ' KB' : 'none' })]);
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
        const name = (TYPE_LABELS[type] && TYPE_LABELS[type][key]) || LABELS[key] || key;
        return h('label', { class: 'row' }, [h('span', { text: name }), input]);
    }
    function fields() {
        const box = $('#fields');
        box.innerHTML = '';
        const onSet = (key) => {
            changed(key === 'type' || key === 'value' || key === 'text');
            if (key === 'value' || key === 'text' || key === 'icon' || key === 'kind') listPieces();
            if (key === 'percent' || key === 'font' || key === 'gradient' || key === 'glow') fields();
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
            if (p.type === 'path' && (k === 'fill2' || k === 'angle' || k === 'mid') && (p.gradient || 'none') === 'none') return;
            if (p.type === 'path' && k === 'angle' && p.gradient === 'radial') return;
            if ((k === 'glowColor') && !(Number(p.glow) > 0)) return;
            box.appendChild(field(p, k, spec[k], onSet, p.type));
        });
        if (T.isArt(p)) box.appendChild(h('p', { class: 'hint', text: 'Artwork: drawn once into a picture with the artwork next to it in the list, so it costs no layer of its own. Keep artwork pieces together: each separate run of them takes a layer (at most ' + T.MAX_ART_RUNS + ' runs).' }));
    }

    /* ---------- status, simulation ---------- */
    function status() {
        const nArt = compiled.theme.pieces.filter(T.isArt).length, runs = T.artRuns(compiled.theme.pieces).length;
        $('#layers').textContent = compiled.layerCount + ' of ' + T.MAX_LAYERS + ' layers · ' + (raw.pieces || []).length + ' of ' + T.MAX_PIECES + ' pieces'
            + (nArt ? ' · ' + nArt + ' artwork in ' + runs + ' of ' + T.MAX_ART_RUNS + ' pictures (drawn in ' + artMs + ' ms)' : '');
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



    /* ---------- decoration made artwork: the same look, no layer of its own ---------- */
    const one = (p) => T.normalize({ schema: 1, pieces: [p] }).theme.pieces[0];
    /** a shape (not the car, no faded ends), a fixed readout or an icon as artwork; else null */
    function toArt(raw0) {
        const p = one(raw0);
        if (!p) return null;
        if (p.type === 'icon') return { type: 'label', text: L.ICONS[p.icon], x: p.x, y: p.y, size: r1(p.size * L.ATLAS.cellH / 60), color: p.color, font: 'mono' };
        if (p.type === 'text' && p.value === 'static') {
            // the readout's box: its cells (cropped) centred on x; the label anchored where the text sits in it
            const prop = p.font === 'proportional', crop = prop ? 0.75 : 0.9, cellW = p.height * L.ATLAS.cellW / L.ATLAS.cellH;
            const W = cellW * crop * p.cells, x = p.align === 'left' ? p.x - W / 2 : p.align === 'right' ? p.x + W / 2 : p.x;
            const q = { type: 'label', text: p.upper ? String(p.text).toUpperCase() : p.text, x: r1(x), y: p.y, size: p.height, color: p.color, align: p.align,
                font: prop ? 'proportional' : 'mono', slant: p.slant };
            if (!prop) q.spacing = r1((crop - 1) * cellW);
            return q;
        }
        if (p.type === 'shape' && p.kind !== 'car' && !(p.fadeX > 0)) {
            const w = p.kind === 'circle' ? Math.min(p.w, p.h) : p.w, hh = p.kind === 'circle' ? w : p.h;
            const r = p.kind === 'circle' ? w / 2 : Math.min(p.radius, w / 2, hh / 2);
            const d = r > 0 ? ['M', r, 0, 'H', w - r, 'A', r, r, 0, 0, 1, w, r, 'V', hh - r, 'A', r, r, 0, 0, 1, w - r, hh, 'H', r, 'A', r, r, 0, 0, 1, 0, hh - r,
                'V', r, 'A', r, r, 0, 0, 1, r, 0, 'Z'].map((v) => (typeof v === 'number' ? r1(v) : v)).join(' ') : 'M 0 0 H ' + r1(w) + ' V ' + r1(hh) + ' H 0 Z';
            const q = { type: 'path', d, x: r1(p.x - w / 2), y: r1(p.y - hh / 2), fill: p.fill };
            if (T.color(p.fill2)[3] > 0) { q.fill2 = p.fill2; q.gradient = 'linear'; q.angle = 90; }
            if (p.borderWidth > 0 && T.color(p.border)[3] > 0) { q.stroke = p.border; q.strokeWidth = p.borderWidth; }
            return q;
        }
        return null;
    }
    function makeArt() {
        if (sel < 0) return;
        const q = toArt(raw.pieces[sel]);
        if (!q) { note('This piece can\'t be artwork: it moves, or it is the car shape or a shape with faded ends'); return; }
        raw.pieces[sel] = q;
        changed(true);
        note('Now artwork: one layer less (unless it starts a run of artwork of its own)');
    }
    /** every piece that can be, made artwork, then moved down the list past what it doesn't overlap, so the
     * artwork comes together into few pictures (the look doesn't change: only pieces that don't touch swap) */
    function makeAllArt() {
        const before = compiled.layerCount, box = new Map();
        raw.pieces.forEach((p, i) => box.set(p, boundsOf(i)));
        let n = 0;
        const ps = raw.pieces.map((p) => { const q = toArt(p); if (!q) return p; n++; box.set(q, A.bounds(one(q), artOpts())); return q; });
        const meets = (a, b) => !a || !b || !(a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0);
        for (let i = 0; i < ps.length; i++) {
            if (!T.isArt(ps[i])) continue;
            for (let j = i; j > 0 && !T.isArt(ps[j - 1]) && !meets(box.get(ps[j]), box.get(ps[j - 1])); j--) { const t = ps[j - 1]; ps[j - 1] = ps[j]; ps[j] = t; }
        }
        raw.pieces = ps;
        sel = -1;
        changed(true);
        note(n + ' pieces made artwork: ' + before + ' layers before, ' + compiled.layerCount + ' now');
        return { n, before, after: compiled.layerCount };
    }

    /* ---------- pictures and SVG files ---------- */
    /** an image file as a PNG data: URL, at most the cluster's size: { src, w, h } */
    function pictureOf(file) {
        return new Promise((res, rej) => {
            const rd = new FileReader();
            rd.onerror = () => rej(new Error('not readable'));
            rd.onload = () => pngOf(rd.result).then(res, rej);
            rd.readAsDataURL(file);
        });
    }
    function pngOf(url, maxW, maxH) {
        return new Promise((res, rej) => {
            const im = new Image();
            im.onerror = () => rej(new Error('not a picture this browser can read'));
            im.onload = () => {
                const k = Math.min(1, (maxW || 1920) / im.naturalWidth, (maxH || 720) / im.naturalHeight);
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
                c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
                res({ src: c.toDataURL('image/png'), w: c.width, h: c.height });
            };
            im.src = url;
        });
    }

    // a CSS colour as #rrggbbaa (through the browser's own parser), times opacity; none / transparent -> null
    const cssCtx = document.createElement('canvas').getContext('2d');
    function cssColour(v, opacity) {
        v = String(v || '').trim();
        if (!v || v === 'none' || v === 'transparent') return null;
        cssCtx.fillStyle = '#000000'; cssCtx.fillStyle = v;
        const c = cssCtx.fillStyle;
        let r, g, b, a = 1;
        if (c[0] === '#') { const n = parseInt(c.slice(1, 7), 16); r = n >> 16; g = (n >> 8) & 255; b = n & 255; }
        else { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const q = m[1].split(',').map(Number); r = q[0]; g = q[1]; b = q[2]; a = q.length > 3 ? q[3] : 1; }
        const x = (n) => ('0' + Math.max(0, Math.min(255, Math.round(n))).toString(16)).slice(-2);
        return '#' + x(r) + x(g) + x(b) + x(255 * a * (opacity === undefined ? 1 : opacity));
    }
    // 2D transforms as [a, b, c, d, e, f]
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    function parseTransform(t) {
        let m = [1, 0, 0, 1, 0, 0];
        const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
        let x;
        while ((x = re.exec(String(t || '')))) {
            const a = x[2].split(/[\s,]+/).filter(Boolean).map(Number);
            let n = [1, 0, 0, 1, 0, 0];
            if (x[1] === 'matrix' && a.length === 6) n = a;
            else if (x[1] === 'translate') n = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
            else if (x[1] === 'scale') n = [a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0];
            else if (x[1] === 'rotate') {
                const r = (a[0] || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
                n = [c, s, -s, c, 0, 0];
                if (a.length === 3) n = mul(mul([1, 0, 0, 1, a[1], a[2]], n), [1, 0, 0, 1, -a[1], -a[2]]);
            } else if (x[1] === 'skewX') n = [1, 0, Math.tan((a[0] || 0) * Math.PI / 180), 1, 0, 0];
            else if (x[1] === 'skewY') n = [1, Math.tan((a[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
            m = mul(m, n);
        }
        return m;
    }
    const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const r1 = (v) => Math.round(v * 10) / 10;

    /** an SVG arc as cubic Béziers (each up to 90 degrees): [[x1, y1, x2, y2, x, y], ...] */
    function arcCubics(x0, y0, rx, ry, phi, large, sweep, x, y) {
        if (!rx || !ry) return [[x0, y0, x, y, x, y]];
        rx = Math.abs(rx); ry = Math.abs(ry);
        const c = Math.cos(phi), s = Math.sin(phi), dx = (x0 - x) / 2, dy = (y0 - y) / 2, x1 = c * dx + s * dy, y1 = -s * dx + c * dy;
        const L2 = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
        if (L2 > 1) { rx *= Math.sqrt(L2); ry *= Math.sqrt(L2); }
        const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
        let k = den ? Math.sqrt(Math.max(0, num / den)) : 0;
        if (large === sweep) k = -k;
        const cx1 = k * rx * y1 / ry, cy1 = -k * ry * x1 / rx, cx = c * cx1 - s * cy1 + (x0 + x) / 2, cy = s * cx1 + c * cy1 + (y0 + y) / 2;
        const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
        let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
        if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
        const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9)), d = dt / n, q = 4 / 3 * Math.tan(d / 4), out = [];
        const pt = (t) => [cx + rx * Math.cos(t) * c - ry * Math.sin(t) * s, cy + rx * Math.cos(t) * s + ry * Math.sin(t) * c];
        const dv = (t) => [-rx * Math.sin(t) * c - ry * Math.cos(t) * s, -rx * Math.sin(t) * s + ry * Math.cos(t) * c];
        for (let i = 0; i < n; i++) {
            const a = t1 + i * d, b = a + d, p0 = pt(a), p1 = pt(b), d0 = dv(a), d1 = dv(b);
            out.push([p0[0] + q * d0[0], p0[1] + q * d0[1], p1[0] - q * d1[0], p1[1] - q * d1[1], p1[0], p1[1]]);
        }
        return out;
    }
    /** a path's d in absolute M, L, C, Q, Z with every point through m (curves stay curves) */
    function transformPath(d, m) {
        const out = [];
        let x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, qx = 0, qy = 0, last = '';
        const P = (px, py) => { const q = ap(m, px, py); return r1(q[0]) + ' ' + r1(q[1]); };
        A.tokens(d).forEach(([cmd, a]) => {
            const C = cmd.toUpperCase(), rel = cmd !== C, ox = rel ? x : 0, oy = rel ? y : 0;
            if (C === 'M') { x = a[0] + ox; y = a[1] + oy; sx = x; sy = y; out.push('M ' + P(x, y)); }
            else if (C === 'L') { x = a[0] + ox; y = a[1] + oy; out.push('L ' + P(x, y)); }
            else if (C === 'H') { x = a[0] + (rel ? x : 0); out.push('L ' + P(x, y)); }
            else if (C === 'V') { y = a[0] + (rel ? y : 0); out.push('L ' + P(x, y)); }
            else if (C === 'C' || C === 'S') {
                let x1, y1;
                if (C === 'C') { x1 = a[0] + ox; y1 = a[1] + oy; a = a.slice(2); } else { x1 = /[CS]/.test(last) ? 2 * x - cx : x; y1 = /[CS]/.test(last) ? 2 * y - cy : y; }
                const x2 = a[0] + ox, y2 = a[1] + oy, ex = a[2] + ox, ey = a[3] + oy;
                out.push('C ' + P(x1, y1) + ' ' + P(x2, y2) + ' ' + P(ex, ey));
                cx = x2; cy = y2; x = ex; y = ey;
            } else if (C === 'Q' || C === 'T') {
                let x1, y1;
                if (C === 'Q') { x1 = a[0] + ox; y1 = a[1] + oy; a = a.slice(2); } else { x1 = /[QT]/.test(last) ? 2 * x - qx : x; y1 = /[QT]/.test(last) ? 2 * y - qy : y; }
                const ex = a[0] + ox, ey = a[1] + oy;
                out.push('Q ' + P(x1, y1) + ' ' + P(ex, ey));
                qx = x1; qy = y1; x = ex; y = ey;
            } else if (C === 'A') {
                const ex = a[5] + ox, ey = a[6] + oy;
                arcCubics(x, y, a[0], a[1], a[2] * Math.PI / 180, a[3] ? 1 : 0, a[4] ? 1 : 0, ex, ey)
                    .forEach((b) => out.push('C ' + P(b[0], b[1]) + ' ' + P(b[2], b[3]) + ' ' + P(b[4], b[5])));
                x = ex; y = ey;
            } else if (C === 'Z') { out.push('Z'); x = sx; y = sy; }
            last = C;
        });
        return out.join(' ');
    }
    /** an SVG shape element's outline as a path's d (its own coordinates) */
    function shapeD(el) {
        const n = (k) => parseFloat(el.getAttribute(k)) || 0, tag = el.localName;
        if (tag === 'path') return el.getAttribute('d') || '';
        if (tag === 'rect') {
            const x = n('x'), y = n('y'), w = n('width'), hh = n('height');
            let rx = el.hasAttribute('rx') ? n('rx') : n('ry'), ry = el.hasAttribute('ry') ? n('ry') : rx;
            rx = Math.min(rx, w / 2); ry = Math.min(ry, hh / 2);
            if (!rx || !ry) return 'M ' + x + ' ' + y + ' H ' + (x + w) + ' V ' + (y + hh) + ' H ' + x + ' Z';
            return ['M', x + rx, y, 'H', x + w - rx, 'A', rx, ry, 0, 0, 1, x + w, y + ry, 'V', y + hh - ry, 'A', rx, ry, 0, 0, 1, x + w - rx, y + hh,
                'H', x + rx, 'A', rx, ry, 0, 0, 1, x, y + hh - ry, 'V', y + ry, 'A', rx, ry, 0, 0, 1, x + rx, y, 'Z'].join(' ');
        }
        if (tag === 'circle' || tag === 'ellipse') {
            const cx = n('cx'), cy = n('cy'), rx = tag === 'circle' ? n('r') : n('rx'), ry = tag === 'circle' ? n('r') : n('ry');
            return ['M', cx - rx, cy, 'A', rx, ry, 0, 1, 0, cx + rx, cy, 'A', rx, ry, 0, 1, 0, cx - rx, cy, 'Z'].join(' ');
        }
        if (tag === 'line') return 'M ' + n('x1') + ' ' + n('y1') + ' L ' + n('x2') + ' ' + n('y2');
        if (tag === 'polyline' || tag === 'polygon') {
            const q = String(el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
            if (q.length < 4) return '';
            let d = 'M ' + q[0] + ' ' + q[1];
            for (let i = 2; i + 1 < q.length; i += 2) d += ' L ' + q[i] + ' ' + q[i + 1];
            return d + (tag === 'polygon' ? ' Z' : '');
        }
        return '';
    }
    const INHERIT = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'font-size', 'text-anchor', 'visibility', 'font-style'];
    function styleOf(el, parent) {
        const st = Object.assign({}, parent, { opacity: (parent.opacity === undefined ? 1 : parent.opacity) });
        const set = (k, v) => { if (v === undefined || v === null || v === '' || v === 'inherit') return; if (k === 'opacity') st.opacity *= parseFloat(v); else st[k] = String(v).trim(); };
        INHERIT.concat(['opacity', 'display']).forEach((k) => set(k, el.getAttribute(k)));
        String(el.getAttribute('style') || '').split(';').forEach((kv) => { const i = kv.indexOf(':'); if (i > 0) set(kv.slice(0, i).trim(), kv.slice(i + 1)); });
        return st;
    }
    /** a fill: a colour, or url(#gradient) as our two-colour gradient */
    function fillOf(doc, v, opacity, piece) {
        const m = /url\(\s*#([^)\s]+)\s*\)/.exec(String(v || ''));
        if (!m) { const c = cssColour(v === undefined ? 'black' : v, opacity); if (c) piece.fill = c; else piece.fill = '#00000000'; return; }
        const g = doc.querySelector('[id="' + m[1] + '"]');
        let el = g, stops = [];
        // stops may come from the gradient it refers to
        for (let k = 0; el && k < 4 && !stops.length; k++) {
            stops = Array.prototype.slice.call(el.querySelectorAll('stop'));
            const href = el.getAttribute('href') || el.getAttribute('xlink:href');
            el = !stops.length && href ? doc.querySelector('[id="' + href.replace(/^#/, '') + '"]') : null;
        }
        if (!g || !stops.length) { piece.fill = '#808080' + 'ff'; return; }
        const col = (s) => {
            const st = styleOf(s, {});
            return cssColour(st['stop-color'] || s.getAttribute('stop-color') || 'black', (parseFloat(st['stop-opacity'] || s.getAttribute('stop-opacity') || '1') || 0) * opacity) || '#00000000';
        };
        piece.fill = col(stops[0]); piece.fill2 = col(stops[stops.length - 1]);
        if (stops.length > 2) piece.mid = Math.max(0.01, Math.min(0.99, parseFloat(stops[Math.floor(stops.length / 2)].getAttribute('offset')) || 0.5));
        if (g.localName === 'radialGradient') piece.gradient = 'radial';
        else {
            const n = (k, d) => (g.hasAttribute(k) ? parseFloat(g.getAttribute(k)) : d);
            piece.gradient = 'linear';
            piece.angle = Math.round(Math.atan2(n('y2', 0) - n('y1', 0), n('x2', 1) - n('x1', 0)) * 180 / Math.PI);
        }
    }
    /** an SVG file's shapes, gradients, text and pictures as artwork pieces, fitted into the design; -> how many */
    async function importSvg(text) {
        const doc = new DOMParser().parseFromString(text, 'image/svg+xml'), svg = doc.documentElement;
        if (!svg || svg.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('not an SVG file');
        const size = compiled.size;
        let vb = String(svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        if (vb.length !== 4 || !(vb[2] > 0 && vb[3] > 0)) vb = [0, 0, parseFloat(svg.getAttribute('width')) || size[0], parseFloat(svg.getAttribute('height')) || size[1]];
        const k = Math.min(size[0] / vb[2], size[1] / vb[3]);
        const root = [k, 0, 0, k, (size[0] - vb[2] * k) / 2 - vb[0] * k, (size[1] - vb[3] * k) / 2 - vb[1] * k];
        const room = T.MAX_PIECES - (raw.pieces || []).length, out = [], waits = [];
        let skipped = 0;
        const SKIP = ['defs', 'clipPath', 'mask', 'metadata', 'title', 'desc', 'style', 'linearGradient', 'radialGradient', 'symbol', 'pattern', 'filter', 'marker'];
        const walk = (el, m, st) => {
            Array.prototype.forEach.call(el.children, (c) => {
                if (SKIP.indexOf(c.localName) >= 0) return;
                const cs = styleOf(c, st), cm = mul(m, parseTransform(c.getAttribute('transform')));
                if (cs.display === 'none' || cs.visibility === 'hidden') return;
                if (c.localName === 'g' || c.localName === 'a' || c.localName === 'svg' || c.localName === 'switch') { walk(c, cm, cs); return; }
                if (out.length >= room) { skipped++; return; }
                const scale = Math.sqrt(Math.abs(cm[0] * cm[3] - cm[1] * cm[2]));
                if (c.localName === 'text') {
                    const fs = (parseFloat(cs['font-size']) || 16) * scale, cell = fs / 0.74;
                    const p0 = ap(cm, parseFloat(c.getAttribute('x')) || 0, parseFloat(c.getAttribute('y')) || 0);
                    const anchor = { start: 'left', middle: 'center', end: 'right' }[cs['text-anchor']] || 'left';
                    const txt = (c.textContent || '').replace(/\s+/g, ' ').trim();
                    if (txt) out.push({ type: 'label', text: txt.slice(0, 60), x: r1(p0[0]), y: r1(p0[1] - 0.3 * cell), size: r1(Math.max(6, cell)), align: anchor,
                        color: cssColour(cs.fill === undefined ? 'black' : cs.fill, (parseFloat(cs['fill-opacity'] || '1')) * cs.opacity) || '#ffffff',
                        slant: cs['font-style'] === 'italic' ? 0.15 : 0 });
                    return;
                }
                if (c.localName === 'image') {
                    const href = c.getAttribute('href') || c.getAttribute('xlink:href') || '';
                    if (!/^data:image\//.test(href)) { skipped++; return; }
                    const x = parseFloat(c.getAttribute('x')) || 0, y = parseFloat(c.getAttribute('y')) || 0, w = parseFloat(c.getAttribute('width')) || 0, hh = parseFloat(c.getAttribute('height')) || 0;
                    const a = ap(cm, x, y), b = ap(cm, x + w, y + hh), piece = { type: 'image', src: '', x: r1((a[0] + b[0]) / 2), y: r1((a[1] + b[1]) / 2), w: r1(Math.abs(b[0] - a[0])), h: r1(Math.abs(b[1] - a[1])), opacity: cs.opacity };
                    out.push(piece);
                    waits.push(pngOf(href, Math.max(2, piece.w), Math.max(2, piece.h)).then((p) => { piece.src = p.src; }, () => { piece.src = ''; }));
                    return;
                }
                const d = shapeD(c);
                if (!d) return;
                const piece = { type: 'path', d: transformPath(d, cm), x: 0, y: 0, rule: cs['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero' };
                fillOf(doc, c.localName === 'line' ? 'none' : cs.fill, (parseFloat(cs['fill-opacity'] || '1')) * cs.opacity, piece);
                const sc = cssColour(cs.stroke, (parseFloat(cs['stroke-opacity'] || '1')) * cs.opacity);
                if (sc) { piece.stroke = sc; piece.strokeWidth = r1((parseFloat(cs['stroke-width']) || 1) * scale); }
                if (piece.d.length > T.PIECES.path.d[2]) { skipped++; return; }
                out.push(piece);
            });
        };
        walk(svg, root, styleOf(svg, {}));
        await Promise.all(waits);
        const keep = out.filter((p) => p.type !== 'image' || p.src);
        raw.pieces = (raw.pieces || []).concat(keep);
        sel = -1;
        changed(true);
        if (skipped) note('Imported ' + keep.length + '; ' + skipped + ' left out (no room, too long, or a picture that is a link, not inside the file)');
        return keep.length;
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
    async function wad(b64) {
        const bin = atob(b64), b = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        const dv = new DataView(b.buffer), w = dv.getUint16(4, true), hh = dv.getUint16(6, true);
        const stream = new Blob([b.slice(12)]).stream().pipeThrough(new DecompressionStream('gzip'));
        return { w, h: hh, px: new Uint8Array(await new Response(stream).arrayBuffer()) };
    }
    async function glyphs() {
        if (DATA.sdf) sdfAtlas = await wad(DATA.sdf);
        const g = await wad(DATA.glyphs), w = g.w, hh = g.h, px = g.px;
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
        $('#add-path').addEventListener('click', () => addPiece('path'));
        $('#to-art').addEventListener('click', makeArt);
        $('#all-art').addEventListener('click', makeAllArt);
        $('#add-label').addEventListener('click', () => addPiece('label'));
        $('#add-image').addEventListener('change', (e) => {
            const f = e.target.files[0];
            e.target.value = '';
            if (!f) return;
            pictureOf(f).then((pic) => {
                const size = compiled.size, k = Math.min(1, size[0] * 0.5 / pic.w, size[1] * 0.5 / pic.h);
                raw.pieces = raw.pieces || [];
                raw.pieces.push({ type: 'image', src: pic.src, x: size[0] / 2, y: size[1] / 2, w: Math.round(pic.w * k), h: Math.round(pic.h * k) });
                sel = raw.pieces.length - 1;
                changed(true);
                note('Added ' + f.name + ' (' + Math.round(pic.src.length / 1024) + ' KB in the design file)');
            }, (err) => note('Could not read ' + f.name + ': ' + err.message));
        });
        $('#import-svg').addEventListener('change', (e) => {
            const f = e.target.files[0];
            e.target.value = '';
            if (!f) return;
            f.text().then((txt) => importSvg(txt)).then((n) => note('Imported ' + n + ' pieces of artwork from ' + f.name), (err) => note('Could not import ' + f.name + ': ' + err.message));
        });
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

    window.SwcDesigner = { get raw() { return raw; }, get compiled() { return compiled; }, exportText, setDesign, importSvg, makeAllArt, get artReady() { return !artTimer || Object.keys(artTex).length; }, select: (i) => { sel = i; listPieces(); fields(); overlay(); }, sim, ref,
        placeReference };
    glyphs().then(start, (e) => { $('#glerror').textContent = 'The glyphs could not be loaded: ' + e.message; start(); });
})();
