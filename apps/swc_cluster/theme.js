// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * theme.js - Cluster's designs: what a theme file holds, and making any theme file safe to draw. Also loaded by the
 * designer page (tools/designer).
 *
 *   normalize(theme) -> { theme, problems }    never throws: unknown keys are dropped, numbers clamped, colours that
 *                                              aren't #rrggbb / #rrggbbaa replaced by the default; problems says what
 *                                              was changed or left out
 *   color(hex) -> [r, g, b, a] (0..1)
 *   PIECES        the piece types, each field's default and range (the designer builds its forms from it)
 *
 * A theme (themes/<id>.json):
 *   { "schema": 1, "name": "Classic", "target": "panel" | "map",
 *     "background": { "top", "bottom", "glow" },               colours (glow: its alpha is how strong)
 *     "pieces": [ { "type": "dial" | "text" | "icon" | "bar" | "arc" | "shape" | "map" | "path" | "label" | "image", ...see PIECES }, ... ] }   later on top
 * target: panel = the whole cluster (1920 x 720), over the factory gauges; map = the centre window (1088 x 480)
 * only, the factory dials stay (the cluster in map view).
 * A "map" piece (one, panel designs only) is a window where the phone's map from Maps on cluster
 * (robertnisipeanu/idrive-apps' waze-on-cluster) shows: cluster-render hosts it there (cluster.js). Pieces after it
 * that overlap it are drawn over the map.
 *
 * Artwork pieces (ART: path, label, image) cost no layer of their own: each run of them, one after another in the
 * list, is drawn into one picture (art2d.js) that the cluster gets once, compressed (etc2.js), as one layer. So a
 * design can have hundreds of them: SVG paths with gradients, strokes and glow, text in any size, your own
 * pictures. At most MAX_ART_RUNS runs (a run needs a texture, and cluster-render gives an app 16). What moves
 * (needles, readouts, bars, arcs) stays a layer of its own.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SwcTheme = factory();
}(this, function () {
    'use strict';
    const SIZES = { panel: [1920, 720], map: [1088, 480] };
    // 3D designs (scene3d.js): a design with "scene" is drawn as that scene on the car; its pieces are its flat look
    // (what the designer shows and edits)
    const SCENES = ['sport3d'];
    // torque (Nm, the engine unit's), power (kW, from torque and engine speed), hp (the same in hp)
    const GAUGE = ['fuel', 'coolant', 'oil', 'rpm', 'speed', 'torque', 'power', 'hp'];
    const VALUES = {
        dial: ['speed', 'rpm', 'coolant', 'oil', 'fuel', 'torque', 'power', 'hp'],
        text: ['speed', 'rpm', 'gear', 'unit', 'coolant', 'oil', 'fuel', 'fuelL', 'outside', 'range', 'odometer', 'clock',
            'torque', 'power', 'hp', 'ready', 'static'],
        bar: GAUGE,
        arc: GAUGE,
    };
    const MAX_PIECES = 400, MAX_LAYERS = 60, MAX_ART_RUNS = 8;
    // a design's pictures together (image pieces' data: URLs, in characters): the theme file stays loadable
    const MAX_IMAGE_CHARS = 8000000;
    const ART = ['path', 'label', 'image'];
    // the icon piece's pictures (drawn into the glyph atlas by tools/make_cluster_art.js; layout.ICONS)
    const ICON_NAMES = ['oil', 'coolant', 'fuel', 'gearbox', 'bluetooth', 'phone', 'battery', 'left', 'right', 'up', 'down', 'warning'];       // cluster-render: 64 effect layers a client

    /* Each field: [default, kind, a, b]: kind 'n' number a..b, 'c' colour, 'e' one of a, 's' text up to a chars,
     * 'b' true/false, 'v' a number a..b or the word 'auto', 'p' long text (an SVG path) up to a chars, 'i' a picture:
     * a PNG as a data: URL, up to a chars */
    const PIECES = {
        dial: {
            value: ['speed', 'e', VALUES.dial], x: [390, 'n', -400, 2400], y: [360, 'n', -400, 1200], size: [600, 'n', 60, 720],
            min: [0, 'n', -1000, 100000], max: ['auto', 'v', 1, 100000], start: [-135, 'n', -360, 360], sweep: [270, 'n', 30, 360],
            major: ['auto', 'v', 0.001, 100000], minor: ['auto', 'v', 0.001, 100000], labelDiv: ['auto', 'v', 0.001, 100000],
            face: ['#0b0e14f5', 'c'], ring: ['#7d8699', 'c'], ringWidth: [4, 'n', 0, 30], ringRadius: [0.955, 'n', 0.3, 1],
            tickColor: ['#ffffff', 'c'], minorColor: ['#aeb5c4', 'c'], tickWidth: [6.5, 'n', 0, 30], minorWidth: [3, 'n', 0, 30],
            tickOuter: [0.92, 'n', 0.2, 1], tickLength: [0.13, 'n', 0, 0.8], minorLength: [0.06, 'n', 0, 0.8],
            labels: [true, 'b'], labelColor: ['#ffffff', 'c'], labelSize: ['auto', 'v', 0.02, 0.3], labelRadius: [0.66, 'n', 0.1, 1.2],
            labelFrom: ['auto', 'v', -1000, 100000], labelSlant: [0, 'n', -0.5, 0.5],
            caption: ['auto', 's', 12], captionColor: ['#98a1b3', 'c'], captionSize: [0.045, 'n', 0.01, 0.3], captionY: [0.42, 'n', -1, 1],
            red: ['redline', 'v', 0, 100000], redColor: ['#e01a14e6', 'c'], redInner: [0.925, 'n', 0.1, 1.1], redOuter: [0.948, 'n', 0.1, 1.1],
            redTickColor: ['#00000000', 'c'],
            needleColor: ['#ff5c1f', 'c'], needleWidth: [18, 'n', 2, 80], needleLength: [0.84, 'n', 0.1, 1.2], needleTail: [0.12, 'n', 0, 0.6],
            needleTip: [0.3, 'n', 0, 1], needleShine: [0.35, 'n', 0, 1], needleInner: [0, 'n', 0, 0.95], needleGlow: [0, 'n', 0, 40],
            capColor: ['#101318', 'c'], capRim: ['#8c94a3', 'c'], capSize: [0.09, 'n', 0, 0.5],
        },
        text: {
            value: ['speed', 'e', VALUES.text], text: ['', 's', 12], x: [960, 'n', -400, 2400], y: [245, 'n', -400, 1200],
            height: [150, 'n', 8, 400], cells: [3, 'n', 1, 12], align: ['right', 'e', ['left', 'center', 'right']],
            color: ['#ffffff', 'c'], tight: [true, 'b'], font: ['mono', 'e', ['mono', 'proportional']], slant: [0, 'n', -0.5, 0.5],
            upper: [false, 'b'], percent: [false, 'b'], of: ['auto', 'v', 1, 100000],
        },
        icon: {
            icon: ['fuel', 'e', ICON_NAMES], x: [960, 'n', -400, 2400], y: [360, 'n', -400, 1200], size: [40, 'n', 8, 400], color: ['#ffffff', 'c'],
        },
        arc: {
            value: ['fuel', 'e', VALUES.arc], x: [960, 'n', -400, 2400], y: [360, 'n', -400, 1200], radius: [280, 'n', 10, 720],
            width: [12, 'n', 1, 200], start: [152, 'n', -360, 360], sweep: [56, 'n', -360, 360], segments: [0, 'n', 0, 60], gap: [4, 'n', 0, 40],
            min: ['auto', 'v', -1000, 100000], max: ['auto', 'v', -1000, 100000], color: ['#ffffff', 'c'], track: ['#292e38', 'c'],
            low: ['auto', 'v', -1000, 100000], lowColor: ['#ff8c1a', 'c'], high: ['auto', 'v', -1000, 100000], highColor: ['#ff3326', 'c'],
        },
        shape: {
            kind: ['rect', 'e', ['rect', 'circle', 'car']], x: [960, 'n', -400, 2400], y: [360, 'n', -400, 1200], w: [400, 'n', 2, 1920], h: [200, 'n', 2, 720],
            radius: [16, 'n', 0, 360], fill: ['#0b0e14', 'c'], fill2: ['#00000000', 'c'], border: ['#2a303b', 'c'], borderWidth: [2, 'n', 0, 40],
            fadeX: [0, 'n', 0, 960],
        },
        map: {
            x: [960, 'n', 0, 1920], y: [360, 'n', 0, 720], w: [900, 'n', 64, 1920], h: [520, 'n', 32, 720],
            radius: [28, 'n', 0, 360], fade: [80, 'n', 0, 300], fill: ['#070a10', 'c'], frame: ['#00000000', 'c'], frameWidth: [0, 'n', 0, 20],
        },
        // artwork (ART): drawn once into a picture, no layer each
        path: {
            d: ['M 0 0 H 200 V 100 H 0 Z', 'p', 60000], x: [0, 'n', -2000, 4000], y: [0, 'n', -2000, 4000], scale: [1, 'n', 0.01, 50],
            fill: ['#2a303b', 'c'], fill2: ['#00000000', 'c'], gradient: ['none', 'e', ['none', 'linear', 'radial']], angle: [90, 'n', -360, 360],
            mid: [0.5, 'n', 0.01, 0.99], rule: ['nonzero', 'e', ['nonzero', 'evenodd']], stroke: ['#00000000', 'c'], strokeWidth: [0, 'n', 0, 200],
            opacity: [1, 'n', 0, 1], glow: [0, 'n', 0, 60], glowColor: ['#ffffff80', 'c'],
        },
        label: {
            text: ['LABEL', 's', 60], x: [960, 'n', -400, 2400], y: [360, 'n', -400, 1200], size: [40, 'n', 6, 400], color: ['#ffffff', 'c'],
            align: ['center', 'e', ['left', 'center', 'right']], font: ['proportional', 'e', ['proportional', 'mono']], spacing: [0, 'n', -50, 200],
            slant: [0, 'n', -0.5, 0.5], weight: [0.5, 'n', 0.3, 0.7], opacity: [1, 'n', 0, 1], glow: [0, 'n', 0, 60], glowColor: ['#ffffff80', 'c'],
        },
        image: {
            src: ['', 'i', 4000000], x: [960, 'n', -400, 2400], y: [360, 'n', -400, 1200], w: [400, 'n', 2, 1920], h: [200, 'n', 2, 720],
            opacity: [1, 'n', 0, 1],
        },
        bar: {
            value: ['fuel', 'e', VALUES.bar], x: [960, 'n', -400, 2400], y: [590, 'n', -400, 1200], w: [400, 'n', 2, 1920], h: [16, 'n', 2, 720],
            vertical: [false, 'b'], segments: [0, 'n', 0, 60], gap: [4, 'n', 0, 40], bend: [0, 'n', -200, 200],
            min: ['auto', 'v', -1000, 100000], max: ['auto', 'v', -1000, 100000], color: ['#ffffff', 'c'], track: ['#292e38', 'c'],
            low: ['auto', 'v', -1000, 100000], lowColor: ['#ff8c1a', 'c'], high: ['auto', 'v', -1000, 100000], highColor: ['#ff3326', 'c'],
        },
    };
    const BACKGROUND = { top: ['#030406', 'c'], bottom: ['#0a0d14', 'c'], glow: ['#16203380', 'c'] };

    const HEX = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/;
    function color(hex) {
        const m = HEX.exec(String(hex || ''));
        if (!m) return [0, 0, 0, 0];
        const n = parseInt(m[1], 16), a = m[2] ? parseInt(m[2], 16) / 255 : 1;
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, Math.round(a * 1000) / 1000];
    }

    /* one field of a piece: the value given if it fits, else the default (and a problem) */
    function field(spec, given, where, problems) {
        const def = spec[0], kind = spec[1];
        if (given === undefined) return def;
        const bad = (why) => { problems.push(where + ': ' + why + ', ' + JSON.stringify(def) + ' used'); return def; };
        if (kind === 'n' || kind === 'v') {
            if (kind === 'v' && given === 'auto') return 'auto';
            if (kind === 'v' && given === 'redline') return 'redline';
            if (kind === 'v' && given === false) return false;
            const n = Number(given);
            if (typeof given === 'boolean' || given === null || given === '' || !isFinite(n)) return bad('not a number');
            if (n < spec[2] || n > spec[3]) { problems.push(where + ': ' + n + ' outside ' + spec[2] + '..' + spec[3] + ', clamped'); }
            return Math.max(spec[2], Math.min(spec[3], n));
        }
        if (kind === 'c') return HEX.test(String(given)) ? String(given) : bad('not a colour (#rrggbb or #rrggbbaa)');
        if (kind === 'e') return spec[2].indexOf(given) >= 0 ? given : bad('not one of ' + spec[2].join(', '));
        if (kind === 'b') return typeof given === 'boolean' ? given : bad('not true or false');
        if (kind === 's' || kind === 'p') {
            const str = String(given);
            if (str.length > spec[2]) problems.push(where + ': longer than ' + spec[2] + ' characters, cut');
            return str.slice(0, spec[2]);
        }
        if (kind === 'i') {
            const str = String(given);
            if (str && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(str)) return bad('not a PNG picture (data:image/png;base64,...)');
            if (str.length > spec[2]) return bad('a picture over ' + Math.round(spec[2] / 1e6) + ' million characters');
            return str;
        }
        return def;
    }

    /** The layers a piece makes on the cluster (cluster-render counts each). Artwork: none of its own (its run has one). */
    function layersOf(p) {
        if (p.type === 'dial') return 3 + (p.caption ? 1 : 0);
        if (ART.indexOf(p.type) >= 0) return 0;
        return 1;
    }
    const isArt = (p) => !!p && ART.indexOf(p.type) >= 0;

    /** The runs of artwork in a design's pieces: [[index, ...], ...], each drawn as one picture. */
    function artRuns(pieces) {
        const runs = [];
        let cur = null;
        pieces.forEach((p, i) => {
            if (isArt(p)) { if (!cur) { cur = []; runs.push(cur); } cur.push(i); } else cur = null;
        });
        return runs;
    }

    function normalize(input) {
        const problems = [];
        const t = input && typeof input === 'object' ? input : {};
        if (!(input && typeof input === 'object')) problems.push('not a theme: an empty one used');
        if (t.schema !== undefined && t.schema !== 1) problems.push('schema ' + t.schema + ': made for a newer version, read as schema 1');
        const out = { schema: 1, name: String(t.name || 'Untitled').slice(0, 40), target: SIZES[t.target] ? t.target : 'panel', background: {}, pieces: [] };
        if (t.scene !== undefined) {
            if (SCENES.indexOf(t.scene) >= 0 && out.target === 'panel') out.scene = t.scene;
            else problems.push('scene "' + t.scene + '": not a 3D scene this version has (or not on the whole cluster), drawn flat');
        }
        if (t.target !== undefined && !SIZES[t.target]) problems.push('target "' + t.target + '": panel used');
        const bg = t.background && typeof t.background === 'object' ? t.background : {};
        Object.keys(BACKGROUND).forEach((k) => { out.background[k] = field(BACKGROUND[k], bg[k], 'background.' + k, problems); });
        let layers = 1, runs = 0, imageChars = 0;
        (Array.isArray(t.pieces) ? t.pieces : []).forEach((p, i) => {
            const where = 'piece ' + (i + 1);
            if (!p || !PIECES[p.type]) { problems.push(where + ': unknown type ' + JSON.stringify(p && p.type) + ', left out'); return; }
            if (out.pieces.length >= MAX_PIECES) { problems.push(where + ': more than ' + MAX_PIECES + ' pieces, left out'); return; }
            const spec = PIECES[p.type], q = { type: p.type };
            Object.keys(spec).forEach((k) => { q[k] = field(spec[k], p[k], where + ' (' + p.type + ').' + k, problems); });
            Object.keys(p).forEach((k) => { if (k !== 'type' && !spec[k]) problems.push(where + ': unknown field ' + k + ', ignored'); });
            if (q.type === 'arc' && q.sweep === 0) { q.sweep = 1; problems.push(where + ': an arc needs a sweep, 1 used'); }
            if (q.type === 'map') {
                if (out.target !== 'panel') { problems.push(where + ': a map window only on the whole cluster (target panel), left out'); return; }
                if (out.pieces.some((x) => x.type === 'map')) { problems.push(where + ': one map window a design, left out'); return; }
            }
            if (q.type === 'image') {
                if (!q.src) { problems.push(where + ': a picture without its PNG, left out'); return; }
                if (imageChars + q.src.length > MAX_IMAGE_CHARS) { problems.push(where + ': the design\'s pictures together over ' + (MAX_IMAGE_CHARS / 1e6) + ' million characters, left out'); return; }
            }
            if (q.type === 'path' && !/[Mm]/.test(q.d)) { problems.push(where + ': a path needs a move (M), left out'); return; }
            // artwork: a new run (after something else) costs a layer and a texture
            const newRun = isArt(q) && !isArt(out.pieces[out.pieces.length - 1]);
            if (newRun && runs >= MAX_ART_RUNS) { problems.push(where + ': more than ' + MAX_ART_RUNS + ' separate runs of artwork (put artwork pieces next to each other), left out'); return; }
            const cost = layersOf(q) + (newRun ? 1 : 0);
            if (cost + layers > MAX_LAYERS) { problems.push(where + ': over cluster-render\'s layers, left out'); return; }
            layers += cost;
            if (newRun) runs++;
            if (q.type === 'image') imageChars += q.src.length;
            out.pieces.push(q);
        });
        if (!out.pieces.length) problems.push('no pieces: the cluster would be empty');
        return { theme: out, problems, layers };
    }

    return { normalize, color, PIECES, BACKGROUND, VALUES, SIZES, SCENES, MAX_PIECES, MAX_LAYERS, MAX_ART_RUNS, ICON_NAMES, ART, layersOf, isArt, artRuns };
}));
