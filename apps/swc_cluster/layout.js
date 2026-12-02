// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * layout.js - a theme (theme.js) made into the layers cluster-render draws: their rects, shaders and uniforms, and
 * what each needle, readout and bar shows. The car app (cluster.js) and the designer page (tools/designer) both use
 * it, so the designer shows what the cluster will.
 *
 *   compile(theme, env) -> { target, size: [w, h], layers: [spec], map }      theme: normalize()d
 *     map: where the phone's map is hosted (a map window piece): { x, y, w, h, src_x, src_y, src_w, src_h }, or null
 *     env: { unit: 'kmh' | 'mph', speedMax, tachMax, redline, tankSize }  (the app's settings)
 *     spec: { shader: 'DIAL' | 'NEEDLE' | ..., klass, z, x, y, w, h, px?, py?, rotate?, uniforms, binds?, role?, piece? }
 *       piece: the index of the theme piece it draws (the designer selects and drags by it)
 *       role: { needle: value, min, max, start, sweep } | { text: value, cells, align, text } | { bar: value, ... } (bars
 *       and arcs) | { background: true } | { map: true } (the hole and the window, switched on while the map shows)
 *       | { art: run, pieces: [index, ...], rect: { x, y, w, h }, underMap } (artwork drawn into a picture: shader ART,
 *       its texture bound as u_art; w and h whole 4 x 4 blocks; underMap: the run comes before the map window)
 *   valueOf(name, values)                  a dial's value (speed in the unit shown, rpm, coolant, oil, fuel %)
 *   textCodes(role, values, env)           the glyph codes of a readout now (12 numbers)
 *   barState(role, values) -> { level, color }
 *   CHARS, ATLAS                            the glyph atlas (glyphs.wad, drawn by tools/make_cluster_art.js): glyphs
 *                                          in rows 0..2, each glyph's advance (proportional letters) in row 3
 *   ICONS                                   icon name -> its character in CHARS (the icon piece)
 *
 *   values: { speed (shown, in the unit), rpm, gear ('D4', 'P', ...), coolant, oil, outside (°C), fuelL (l),
 *             range, odometer (km), clock ('14:05') }   readout 'ready': READY while the engine runs
 *   MAP_SIZE    the map's own picture (cluster-render's map target), the most a window shows of it
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./theme'), require('./art2d'));
    else root.SwcLayout = factory(root.SwcTheme, root.SwcArt2D);
}(this, function (T, A) {
    'use strict';
    // icons: the app's own simple drawings (tools/make_cluster_art.js), in the private use area after the letters
    const ICON_NAMES = T.ICON_NAMES;
    const ICONS = {};
    ICON_NAMES.forEach((n, i) => { ICONS[n] = String.fromCharCode(0xe000 + i); });
    const CHARS = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-/%°.:×+' + ICON_NAMES.map((n) => ICONS[n]).join('');
    // rows: 3 of glyphs, then one whose first pixels hold each glyph's advance (shaders.js reads them)
    const ATLAS = { cellW: 64, cellH: 96, cols: 32, rows: 4, glyphRows: 3 };
    const SDF_SPREAD = 6;       // glyphs-sdf.wad: atlas px of distance each side of a glyph's edge (0..1 = -6..+6)
    const ASPECT = ATLAS.cellW / ATLAS.cellH;
    const KLASS = 'content';
    const MAP_SIZE = [1088, 480];
    const KM_PER_MI = 1.609344;
    // how much of a glyph's cell a readout shows: digits close together; °, % and letters need more of it
    const CROP = { speed: 0.72, rpm: 0.72, torque: 0.72, power: 0.72, hp: 0.72, coolant: 0.85, oil: 0.85, outside: 0.85, fuel: 0.88, fuelL: 0.85, gear: 0.82, clock: 0.8, letters: 0.9 };

    function codeOf(ch) { const i = CHARS.indexOf(ch); return i < 0 ? 0 : i; }

    /** str as n glyph codes, aligned, then 0 (space) up to `lanes`. */
    function codes(str, n, align, lanes) {
        let s = Array.from(String(str == null ? '' : str)).slice(0, n);
        const pad = n - s.length, sp = (k) => new Array(k + 1).join(' ').split('').slice(0, k);
        if (align === 'right') s = sp(pad).concat(s);
        else if (align === 'center') s = sp(Math.floor(pad / 2)).concat(s, sp(Math.ceil(pad / 2)));
        else s = s.concat(sp(pad));
        const out = s.map(codeOf);
        while (out.length < (lanes || 12)) out.push(0);
        return out;
    }

    /* the most hp: the engine's most power (the setting) in hp, else 600 */
    function hpMax(env) { return env.maxPower ? Math.round(env.maxPower * 1.34102) : 600; }

    /* A dial's scale: auto values from what it shows and the settings. */
    function scale(p, env) {
        const v = p.value, auto = (x, d) => (x === 'auto' ? d : x);
        let max, major, minor, div;
        if (v === 'speed') { max = auto(p.max, env.speedMax || 260); major = auto(p.major, max >= 300 ? 30 : 20); }
        else if (v === 'rpm') { max = auto(p.max, env.tachMax || 8000); major = auto(p.major, 1000); }
        else if (v === 'fuel') { max = auto(p.max, 100); major = auto(p.major, 25); }
        else if (v === 'torque') { max = auto(p.max, env.maxTorque || 800); major = auto(p.major, max > 600 ? 200 : 100); }
        else if (v === 'power') { max = auto(p.max, env.maxPower || 450); major = auto(p.major, max > 400 ? 100 : 50); }
        else if (v === 'hp') { max = auto(p.max, hpMax(env)); major = auto(p.major, 100); }
        else { max = auto(p.max, 150); major = auto(p.major, 50); }
        minor = auto(p.minor, v === 'rpm' ? (max <= 8000 ? major / 4 : major / 2) : major % 30 === 0 ? major / 3 : major / 2);
        div = auto(p.labelDiv, v === 'rpm' ? 1000 : 1);
        const min = Math.min(p.min, max - 1e-6), span = max - min;
        const step = major * Math.max(1, Math.ceil((span / major) / 15));          // at most 16 labels
        return { min, max, span, major, minor, div, step, labels: Math.floor(span / step + 1e-6) + 1 };
    }

    function label(x) {
        const r = Math.round(x * 10) / 10;
        return (Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : String(r)).slice(0, 3);
    }

    function caption(p, env, sc) {
        if (p.caption !== 'auto') return p.caption;
        return { speed: env.unit === 'mph' ? 'mph' : 'km/h', rpm: sc.div === 1000 ? '×1000 rpm' : 'rpm', coolant: '°C', oil: 'OIL °C', fuel: 'FUEL %',
            torque: 'Nm', power: 'kW', hp: 'hp' }[p.value] || '';
    }

    /* A text layer. style: { proportional, slant } (letters close as the font sets them; leaning: + to the right, as a
     * share of the height). The box is cells x the cell's width x crop; a slant widens the layer by what leans out. */
    function textSpec(cx, cy, h, cells, crop, color, z, role, style) {
        style = style || {};
        const inner = Math.max(1, Math.round(h * ASPECT * crop * cells)), pad = Math.ceil(Math.abs(style.slant || 0) * h * 0.5) + (style.slant ? 2 : 0);
        const w = inner + 2 * pad, align = { left: 0, center: 0.5, right: 1 }[role.align || 'center'];
        return { shader: 'TEXT', klass: KLASS, z, x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h: Math.round(h),
            uniforms: { u_cells: [cells], u_crop: [crop], u_color: T.color(color), u_atlas: [ATLAS.cols, ATLAS.rows, ASPECT],
                u_style: [style.proportional ? 1 : 0, align === undefined ? 0.5 : align, style.slant || 0, pad / w],
                u_text: codes(role.text || '', cells, role.align || 'center') },
            binds: { u_glyphs: 'glyphs' }, role };
    }

    /* 100 % of a readout shown as a percentage: its own "of", else the most the value goes to */
    function fullOf(value, of, env) {
        if (of !== 'auto') return of;
        return { torque: env.maxTorque || 800, power: env.maxPower || 450, hp: hpMax(env), rpm: env.tachMax || 8000,
            speed: env.speedMax || 260, coolant: 130, oil: 150 }[value] || 100;
    }

    /* A bar's or an arc's role: its value's range and warnings (auto from the value and the settings). */
    function gaugeRole(p, env) {
        const auto = (x, d) => (x === 'auto' ? d : x);
        const R0 = { fuel: [0, 1, 0.12, null], coolant: [50, 130, 70, 118], oil: [50, 150, null, 135],
            rpm: [0, env.tachMax || 8000, null, env.redline || null], speed: [0, env.speedMax || 260, null, null],
            torque: [0, env.maxTorque || 800, null, null], power: [0, env.maxPower || 450, null, null],
            hp: [0, hpMax(env), null, null] }[p.value];
        return { bar: p.value, min: auto(p.min, R0[0]), max: auto(p.max, R0[1]), low: auto(p.low, R0[2]), high: auto(p.high, R0[3]),
            color: T.color(p.color), lowColor: T.color(p.lowColor), highColor: T.color(p.highColor) };
    }

    /* The part of the map's picture a window shows: its middle, in the window's proportions (filling it). */
    function mapPart(w, h) {
        let sw = MAP_SIZE[0], sh = Math.round(MAP_SIZE[0] * h / w);
        if (sh > MAP_SIZE[1]) { sh = MAP_SIZE[1]; sw = Math.round(MAP_SIZE[1] * w / h); }
        sw = Math.max(64, sw); sh = Math.max(32, sh);
        return { src_x: Math.round((MAP_SIZE[0] - sw) / 2), src_y: Math.round((MAP_SIZE[1] - sh) / 2), src_w: sw, src_h: sh };
    }

    function compile(theme, env) {
        env = env || {};
        const size = T.SIZES[theme.target] || T.SIZES.panel, layers = [];
        const bg = theme.background;
        const win = theme.pieces.filter((p) => p.type === 'map')[0];
        let map = null, hole = [0, 0, 0, 0];
        if (win) {
            const w = Math.round(win.w), h = Math.round(win.h);
            map = Object.assign({ x: Math.round(win.x - w / 2), y: Math.round(win.y - h / 2), w, h }, mapPart(w, h));
            hole = [map.x, map.y, map.w, map.h];
        }
        layers.push({ shader: 'BACKGROUND', klass: 'ambient', z: 0, x: 0, y: 0, w: size[0], h: size[1],
            uniforms: { u_top: T.color(bg.top), u_bottom: T.color(bg.bottom), u_glow: T.color(bg.glow), u_size: [size[0], size[1]],
                u_hole: hole, u_holer: [win ? win.radius : 0, 0, 0] },
            role: { background: true } });
        const runs = T.artRuns(theme.pieces), mapAt = theme.pieces.findIndex((p) => p.type === 'map');
        theme.pieces.forEach((p, i) => {
            const z = 1 + i * 4;
            const run = runs.findIndex((r) => r[0] === i);
            if (T.isArt(p)) {
                // artwork: the run's first piece makes its layer, the picture of the whole run
                if (run >= 0) {
                    const rect = artRect(runs[run].map((k) => theme.pieces[k]), size);
                    if (rect) {
                        layers.push({ shader: 'ART', klass: KLASS, z, x: rect.x, y: rect.y, w: rect.w, h: rect.h,
                            uniforms: { u_uv: [1, 1] }, binds: { u_art: 'art' + run },
                            role: { art: run, pieces: runs[run], rect, underMap: mapAt > i } });
                    }
                }
            } else if (p.type === 'dial') {
                const S = p.size, R = S / 2, sc = scale(p, env);
                const labelCodes = [];
                // numbers from labelFrom (the photo's scale: 0 has a tick, the numbers start at 1)
                const from = p.labelFrom === 'auto' ? sc.min : Math.max(sc.min, Math.min(sc.max, p.labelFrom));
                const nLabels = Math.min(16, Math.floor((sc.max - from) / sc.step + 1e-6) + 1);
                let longest = 1;
                for (let k = 0; k < 16; k++) {
                    const s = k < nLabels ? label((from + k * sc.step) / sc.div) : '';
                    longest = Math.max(longest, s.length);
                    codes(s, 3, 'left', 3).forEach((c) => labelCodes.push(c));
                }
                // auto: three-digit numbers (speed) smaller, so neighbours at the top don't touch
                const labelSize = p.labelSize === 'auto' ? (longest >= 3 ? 0.058 : 0.075) : p.labelSize;
                let red = p.red === 'redline' ? (p.value === 'rpm' ? env.redline : null) : p.red;
                if (red === 'auto') red = null;
                const redFrom = red ? (red - sc.min) / sc.span : 1;
                layers.push({ shader: 'DIAL', klass: KLASS, z, x: Math.round(p.x - R), y: Math.round(p.y - R), w: S, h: S,
                    uniforms: {
                        u_size: [S, S], u_arc: [p.start, p.sweep, p.ringRadius, p.ringWidth],
                        u_tick: [Math.min(400, Math.round(sc.span / sc.minor)), Math.max(1, Math.round(sc.major / sc.minor)), p.tickLength, p.minorLength],
                        u_tickw: [p.tickWidth, p.minorWidth, p.tickOuter],
                        u_lab: [p.labels ? nLabels : 0, p.labelRadius, labelSize * 2, sc.step / sc.span], u_labx: [0.75, (from - sc.min) / sc.span, p.labelSlant, 0],
                        u_redt: T.color(p.redTickColor),
                        u_codes: labelCodes, u_red: [Math.max(0, Math.min(1, redFrom)), red ? 1 : 0, p.redInner, p.redOuter],
                        u_face: T.color(p.face), u_ringc: T.color(p.ring), u_tickc: T.color(p.tickColor), u_minorc: T.color(p.minorColor),
                        u_labc: T.color(p.labelColor), u_redc: T.color(p.redColor), u_atlas: [ATLAS.cols, ATLAS.rows, ASPECT],
                    },
                    binds: { u_glyphs: 'glyphs' } });
                const cap = caption(p, env, sc);
                if (cap) layers.push(textSpec(p.x, p.y + p.captionY * R, p.captionSize * S, Array.from(cap).length, CROP.letters, p.captionColor, z + 1,
                    { text: 'static', cells: Array.from(cap).length, align: 'center', textValue: cap }));
                const len = p.needleLength * R, tail = p.needleTail * R, w = Math.round(p.needleWidth + 2 * p.needleGlow), h = Math.round(len + tail);
                layers.push({ shader: 'NEEDLE', klass: KLASS, z: z + 2, x: Math.round(p.x - w / 2), y: Math.round(p.y - len), w, h,
                    px: w / 2, py: Math.round(len), rotate: p.start,
                    uniforms: { u_color: T.color(p.needleColor), u_shape: [p.needleTip, p.needleShine], u_size: [w, h], u_pivot: [Math.round(len)],
                        u_line: [p.needleWidth, p.needleGlow, Math.round(p.needleInner * R)] },
                    role: { needle: p.value, min: sc.min, max: sc.max, start: p.start, sweep: p.sweep } });
                if (p.capSize > 0) {
                    const c = Math.max(2, Math.round(p.capSize * S));
                    layers.push({ shader: 'CAP', klass: KLASS, z: z + 3, x: Math.round(p.x - c / 2), y: Math.round(p.y - c / 2), w: c, h: c,
                        uniforms: { u_color: T.color(p.capColor), u_rim: T.color(p.capRim), u_size: [c, c] } });
                }
            } else if (p.type === 'text') {
                const prop = p.font === 'proportional';
                const crop = prop ? 0.75 : !p.tight ? CROP.letters : CROP[p.value] || CROP.letters;
                const role = { text: p.value, cells: p.cells, align: p.align, textValue: p.text };
                if (p.upper) role.upper = true;
                if (p.percent) { role.percent = true; role.of = fullOf(p.value, p.of, env); }
                layers.push(textSpec(p.x, p.y, p.height, p.cells, crop, p.color, z, role, { proportional: prop, slant: p.slant }));
            } else if (p.type === 'icon') {
                // an icon fills its glyph's cell's middle: size is the icon's height
                layers.push(textSpec(p.x, p.y, p.size * ATLAS.cellH / 60, 1, 1, p.color, z,
                    { text: 'static', cells: 1, align: 'center', textValue: ICONS[p.icon] }, { slant: 0 }));
            } else if (p.type === 'bar') {
                // bend: the middle pushed sideways (upright: + right; across: + down); the layer takes the curve in
                const b = Math.round(p.bend), lw = p.vertical ? p.w + Math.abs(b) : p.w, lh = p.vertical ? p.h : p.h + Math.abs(b);
                const lx = Math.round(p.x - p.w / 2) - (p.vertical && b < 0 ? -b : 0), ly = Math.round(p.y - p.h / 2) - (!p.vertical && b < 0 ? -b : 0);
                layers.push({ shader: 'BAR', klass: KLASS, z, x: lx, y: ly, w: lw, h: lh,
                    uniforms: { u_level: [0], u_color: T.color(p.color), u_track: T.color(p.track), u_size: [p.w, p.h],
                        u_bar: [p.vertical ? 1 : 0, Math.round(p.segments), p.gap, b] },
                    role: gaugeRole(p, env) });
            } else if (p.type === 'shape') {
                const w = p.kind === 'circle' ? Math.min(p.w, p.h) : p.w, h = p.kind === 'circle' ? w : p.h;
                layers.push({ shader: 'SHAPE', klass: KLASS, z, x: Math.round(p.x - w / 2), y: Math.round(p.y - h / 2), w, h,
                    uniforms: { u_size: [w, h], u_shape: [{ rect: 0, circle: 1, car: 2 }[p.kind], p.radius, p.borderWidth, p.fadeX],
                        u_fill: T.color(p.fill), u_fill2: T.color(p.fill2), u_border: T.color(p.border) } });
            } else if (p.type === 'arc') {
                const S = Math.ceil(2 * (p.radius + p.width / 2) + 4);
                layers.push({ shader: 'ARC', klass: KLASS, z, x: Math.round(p.x - S / 2), y: Math.round(p.y - S / 2), w: S, h: S,
                    uniforms: { u_size: [S, S], u_arc: [p.start, p.sweep, p.radius, p.width], u_level: [0], u_color: T.color(p.color), u_track: T.color(p.track),
                        u_seg: [Math.round(p.segments), p.gap] },
                    role: gaugeRole(p, env) });
            } else if (p.type === 'map') {
                // the window: its edge fading into the background's colour there, a frame; filled until the map shows
                const m = Math.ceil(p.frameWidth / 2) + 2, x = map.x - m, y = map.y - m, w = map.w + 2 * m, h = map.h + 2 * m;
                const top = T.color(bg.top), bot = T.color(bg.bottom), k = Math.max(0, Math.min(1, (map.y + map.h / 2) / size[1]));
                const fadec = top.map((c, j) => c + (bot[j] - c) * k);
                layers.push({ shader: 'MAPWIN', klass: KLASS, z, x, y, w, h,
                    uniforms: { u_size: [w, h], u_rect: [m, m, map.w, map.h], u_win: [p.radius, p.fade, p.frameWidth, 0], u_fill: T.color(p.fill),
                        u_fadec: fadec, u_frame: T.color(p.frame) },
                    role: { map: true } });
            }
        });
        // which piece each layer draws: from its z (1 + 4 x the piece's index, + 0..3)
        layers.forEach((l) => { if (l.klass !== 'ambient') l.piece = Math.floor((l.z - 1) / 4); });
        // a static text's codes now (the others are set as values come)
        layers.forEach((l) => {
            if (l.role && l.role.text === 'static') l.uniforms.u_text = codes(l.role.upper ? String(l.role.textValue).toUpperCase() : l.role.textValue, l.role.cells, l.role.align);
        });
        return { target: theme.target, size, layers, map };
    }

    function valueOf(name, v) {
        if (name === 'fuel') return v.fuel == null ? null : v.fuel * 100;
        const x = v[name];
        return typeof x === 'number' && isFinite(x) ? x : null;
    }

    function textCodes(role, v, env) {
        const n = (x) => (typeof x === 'number' && isFinite(x));
        let s;
        switch (role.text) {
            case 'static': s = role.textValue; break;
            case 'speed': s = n(v.speed) ? String(Math.round(v.speed)) : '--'; break;
            case 'rpm': s = n(v.rpm) ? String(Math.round(v.rpm / 10) * 10) : '--'; break;
            case 'gear': s = v.gear || ''; break;
            case 'unit': s = (env && env.unit === 'mph') ? 'mph' : 'km/h'; break;
            case 'coolant': case 'oil': s = n(v[role.text]) ? Math.round(v[role.text]) + '°' : '--'; break;
            case 'fuel': s = n(v.fuel) ? Math.round(v.fuel * 100) + '%' : '--'; break;
            case 'fuelL': s = n(v.fuelL) ? Math.round(v.fuelL) + 'l' : '--'; break;
            case 'outside': s = n(v.outside) ? Math.round(v.outside) + '\u00b0C' : '--'; break;
            case 'range': case 'odometer': {
                const mi = env && env.unit === 'mph', x = v[role.text];
                s = n(x) ? Math.round(mi ? x / KM_PER_MI : x) + (mi ? ' mi' : ' km') : '--';
                break;
            }
            case 'clock': s = v.clock || '--:--'; break;
            case 'ready': s = n(v.rpm) && v.rpm >= 400 ? 'READY' : ''; break;          // the engine running
            case 'torque': case 'power': case 'hp': s = n(v[role.text]) ? String(Math.round(v[role.text])) : '--'; break;
            default: s = '';
        }
        if (role.percent && role.text !== 'static') {
            const x = role.text === 'fuel' ? (n(v.fuel) ? v.fuel * 100 : null) : v[role.text];
            s = n(x) ? String(Math.max(0, Math.round(x / (role.of || 100) * 100))) : '--';
        }
        if (role.upper && typeof s === 'string') s = s.toUpperCase();
        return codes(s, role.cells, role.align);
    }

    function barState(role, v) {
        const x = role.bar === 'fuel' ? v.fuel : v[role.bar];
        if (typeof x !== 'number' || !isFinite(x)) return null;
        const level = Math.max(0, Math.min(1, (x - role.min) / ((role.max - role.min) || 1)));
        const color = role.low != null && x < role.low ? role.lowColor : role.high != null && x > role.high ? role.highColor : role.color;
        return { level: Math.round(level * 200) / 200, color };
    }

    /** The picture's rect for a run of artwork pieces: what they cover, cut to the target, in whole 4 x 4 blocks. */
    function artRect(pieces, size) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        pieces.forEach((p) => {
            const b = A.bounds(p, { cell: [ATLAS.cellW, ATLAS.cellH], chars: CHARS });
            if (!b) return;
            x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
        });
        x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
        x1 = Math.min(size[0], Math.ceil(x1)); y1 = Math.min(size[1], Math.ceil(y1));
        if (!(x1 > x0 && y1 > y0)) return null;
        let w = Math.ceil((x1 - x0) / 4) * 4, h = Math.ceil((y1 - y0) / 4) * 4;
        // (whole blocks: moved back from the edge where the target ends first)
        const x = Math.max(0, Math.min(x0, size[0] - w)), y = Math.max(0, Math.min(y0, size[1] - h));
        w = Math.min(w, size[0]); h = Math.min(h, size[1]);
        return { x, y, w, h };
    }

    return { compile, artRect, codes, codeOf, valueOf, textCodes, barState, scale, mapPart, fullOf, gaugeRole, CHARS, ATLAS, ICONS, ICON_NAMES, MAP_SIZE, SDF_SPREAD };
}));
