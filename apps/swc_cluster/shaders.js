// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * shaders.js - the fragment shaders of Cluster's layers (GLSL ES 1.00, as cluster-render takes them). Also loaded by
 * the designer page (tools/designer), so what it previews is what the cluster draws.
 *
 * Each draws one piece and does a fixed amount of work per pixel: the cluster's GPU runs it for every pixel of its
 * layer every frame, and one large shader drawing many pieces has made a cluster restart (cluster-render's notes).
 * Uniform arrays are only read with constant indices or loop indices (all GLSL ES 1.00 promises). v_uv is (0,0) at
 * the layer's top left. They give premultiplied colour: their layers are made with blend 'premultiplied'.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SwcShaders = factory();
}(this, function () {
    'use strict';
    const HEAD = '#version 100\n#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';

    /* "over": a premultiplied colour c drawn over what's there (dst), with coverage a */
    const OVER = 'vec4 over(vec4 dst, vec4 c, float a) { a *= c.a; return vec4(c.rgb * a, a) + dst * (1.0 - a); }\n';

    /* Distance (px) from p to a rounded rect at r = (x, y, w, h) with corner radius rad: < 0 inside. */
    const RRECT = 'float rrect(vec2 p, vec4 r, float rad) {\n' +
        '    vec2 hh = r.zw * 0.5, q = abs(p - r.xy - hh) - (hh - vec2(rad));\n' +
        '    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;\n' +
        '}\n';

    /* The glyph atlas: u_atlas = (columns, rows, cell width / height). glyph(code, cell x 0..1, cell y 0..1). */
    const GLYPH = 'uniform sampler2D u_glyphs;\nuniform vec3 u_atlas;\n' +
        'float glyph(float code, float fx, float fy) {\n' +
        '    if (fx < 0.0 || fx > 1.0 || fy < 0.0 || fy > 1.0 || code < 0.5) return 0.0;\n' +
        '    float col = mod(code, u_atlas.x), row = floor(code / u_atlas.x + 0.001);\n' +
        '    return texture2D(u_glyphs, vec2((col + fx) / u_atlas.x, (row + fy) / u_atlas.y)).r;\n' +
        '}\n';

    /* The whole target: a vertical gradient with a soft glow in the middle. Opaque unless the theme says otherwise.
     * With a map window: u_hole its rect (px), u_holer (corner radius, -, on): on 1 = the map is hosted there, so
     * the background is cut out over it (cluster-render draws the map just under the design's lowest layer). */
    const BACKGROUND = HEAD + RRECT + `
uniform vec4 u_top;
uniform vec4 u_bottom;
uniform vec4 u_glow;
uniform vec2 u_size;
uniform vec4 u_hole;
uniform vec3 u_holer;
varying vec2 v_uv;
void main() {
    vec4 c = mix(u_top, u_bottom, v_uv.y);
    vec2 d = (v_uv - vec2(0.5, 0.55)) * vec2(1.6, 1.0);
    float g = clamp(1.0 - dot(d, d) * 2.2, 0.0, 1.0) * u_glow.a;
    c.rgb = mix(c.rgb, u_glow.rgb, g);
    if (u_holer.z > 0.5 && u_hole.z > 0.0) c.a *= clamp(rrect(v_uv * u_size, u_hole, u_holer.x) + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(c.rgb * c.a, c.a);
}`;

    /* The map window: over the rect u_rect (px in the layer), rounded by u_win.x, its edges fading into u_fadec over
     * u_win.y px (the map melts into the background), a frame u_win.z px wide. u_win.w: 1 = the map shows (the
     * middle is clear), 0 = no map yet (filled with u_fill). */
    const MAPWIN = HEAD + RRECT + `
uniform vec2 u_size;
uniform vec4 u_rect;
uniform vec4 u_win;
uniform vec4 u_fill;
uniform vec4 u_fadec;
uniform vec4 u_frame;
varying vec2 v_uv;
void main() {
    float dist = rrect(v_uv * u_size, u_rect, u_win.x);
    float inside = clamp(0.5 - dist, 0.0, 1.0);
    vec4 c = vec4(0.0);
    if (u_win.w < 0.5) c = vec4(u_fill.rgb * u_fill.a, u_fill.a) * inside;
    else if (u_win.y > 0.0) {
        float a = (1.0 - clamp(-dist / u_win.y, 0.0, 1.0)) * inside * u_fadec.a;
        a = a * a * (3.0 - 2.0 * a);
        c = vec4(u_fadec.rgb * a, a);
    }
    float f = clamp(u_win.z * 0.5 - abs(dist) + 0.5, 0.0, 1.0) * u_frame.a;
    c = vec4(u_frame.rgb * f, f) + c * (1.0 - f);
    gl_FragColor = c;
}`;

    /* An arc gauge: a band of width u_arc.w px at radius u_arc.z px about the layer's centre, from angle u_arc.x over
     * u_arc.y degrees (negative: anticlockwise; 0 up, clockwise), filled to u_level (0..1) in u_color; u_seg: (number
     * of segments, gap px between them; 0: one band). */
    const ARC = HEAD + `
uniform vec2 u_size;
uniform vec4 u_arc;
uniform float u_level;
uniform vec4 u_color;
uniform vec4 u_track;
uniform vec2 u_seg;
varying vec2 v_uv;
void main() {
    vec2 p = (v_uv - 0.5) * u_size;
    float r = length(p), ang = degrees(atan(p.x, -p.y));
    float dir = u_arc.y < 0.0 ? -1.0 : 1.0, sweep = abs(u_arc.y), gap = 360.0 - sweep;
    float rel = mod((ang - u_arc.x) * dir + gap * 0.5 + 720.0, 360.0) - gap * 0.5;
    float t = rel / sweep;
    float band = clamp(u_arc.w * 0.5 - abs(r - u_arc.z) + 0.5, 0.0, 1.0);
    float along = clamp(rel * 0.0174533 * r + 0.5, 0.0, 1.0) * clamp((sweep - rel) * 0.0174533 * r + 0.5, 0.0, 1.0);
    if (u_seg.x > 0.5) {
        // segments: a gap of u_seg.y px between them; one is lit when its middle is within the level
        float k = t * u_seg.x, edge = (0.5 - abs(fract(k) - 0.5)) * radians(sweep) / u_seg.x * r;
        along *= clamp(edge - u_seg.y * 0.5 + 0.5, 0.0, 1.0);
        t = (floor(k) + 0.5) / u_seg.x;
    }
    vec4 c = t <= u_level ? u_color : u_track;
    float a = band * along * c.a;
    gl_FragColor = vec4(c.rgb * a, a);
}`;

    /* A dial: face, ticks, numbers, red zone, ring. Angles in degrees, 0 straight up, clockwise.
     *   u_size  the layer in px (square); R = half of it
     *   u_arc   start, sweep, ring radius (of R), ring width (px)
     *   u_tick  minor intervals over the sweep, minors per major, major length, minor length (of R)
     *   u_tickw major width, minor width (px), tick outer radius (of R)
     *   u_lab   labels (0: none), radius (of R), cell height (of R), the sweep between two labels (0..1)
     *   u_labx  cell crop (0..1)
     *   u_codes 16 labels x 3 glyph codes, 4 to a vec4
     *   u_red   from, to (0..1 of the sweep; from >= to: none), inner, outer radius (of R) */
    const DIAL = HEAD + OVER + GLYPH + `
uniform vec2 u_size;
uniform vec4 u_arc;
uniform vec4 u_tick;
uniform vec3 u_tickw;
uniform vec4 u_lab;
uniform float u_labx;
uniform vec4 u_codes[12];
uniform vec4 u_red;
uniform vec4 u_face;
uniform vec4 u_ringc;
uniform vec4 u_tickc;
uniform vec4 u_minorc;
uniform vec4 u_labc;
uniform vec4 u_redc;
varying vec2 v_uv;
float lane(vec4 v, float i) { return i < 0.5 ? v.x : i < 1.5 ? v.y : i < 2.5 ? v.z : v.w; }
float codeAt(float i) {
    vec4 v = vec4(0.0);
    for (int k = 0; k < 12; k++) { if (float(k) == floor(i / 4.0)) v = u_codes[k]; }
    return lane(v, mod(i, 4.0));
}
void main() {
    vec2 p = (v_uv - 0.5) * u_size;
    float R = 0.5 * min(u_size.x, u_size.y);
    float r = length(p) / R;
    float ang = degrees(atan(p.x, -p.y));
    // degrees from the start along the sweep; the wrap sits in the middle of the gap, so both ends draw whole
    float gap = 360.0 - u_arc.y;
    float rel = mod(ang - u_arc.x + gap * 0.5 + 720.0, 360.0) - gap * 0.5;
    float t = rel / u_arc.y;
    vec4 c = vec4(0.0);
    // face
    c = over(c, u_face, clamp((u_arc.z - r) * R + 0.5, 0.0, 1.0));
    // red zone
    if (u_red.y > u_red.x && t >= u_red.x && t <= u_red.y)
        c = over(c, u_redc, clamp((r - u_red.z) * R + 0.5, 0.0, 1.0) * clamp((u_red.w - r) * R + 0.5, 0.0, 1.0));
    // ticks: the nearest one
    float n = u_tick.x;
    float k = floor(t * n + 0.5);
    if (n > 0.0 && k >= 0.0 && k <= n + 0.001) {
        float off = radians(rel - k / n * u_arc.y) * r * R;
        bool major = mod(k + 0.001, u_tick.y) < 0.01;
        float len = major ? u_tick.z : u_tick.w, w = major ? u_tickw.x : u_tickw.y;
        float a = clamp(w * 0.5 - abs(off) + 0.5, 0.0, 1.0) * clamp((r - (u_tickw.z - len)) * R + 0.5, 0.0, 1.0)
            * clamp((u_tickw.z - r) * R + 0.5, 0.0, 1.0);
        c = over(c, major ? u_tickc : u_minorc, a);
    }
    // numbers: the nearest label, upright, centred on its place on the arc
    if (u_lab.x > 0.5) {
        float i = clamp(floor(t / u_lab.w + 0.5), 0.0, u_lab.x - 1.0);
        float la = radians(u_arc.x + i * u_lab.w * u_arc.y);
        vec2 q = p - vec2(sin(la), -cos(la)) * u_lab.y * R;
        float h = u_lab.z * R, cw = h * u_atlas.z * u_labx;
        float c0 = codeAt(i * 3.0), c1 = codeAt(i * 3.0 + 1.0), c2 = codeAt(i * 3.0 + 2.0);
        float len = (c0 > 0.5 ? 1.0 : 0.0) + (c1 > 0.5 ? 1.0 : 0.0) + (c2 > 0.5 ? 1.0 : 0.0);
        float x = (q.x + len * cw * 0.5) / cw, j = floor(x);
        float code = j < 0.5 ? c0 : j < 1.5 ? c1 : c2;
        if (j >= 0.0 && j < len) c = over(c, u_labc, glyph(code, 0.5 + (fract(x) - 0.5) * u_labx, q.y / h + 0.5));
    }
    // ring
    c = over(c, u_ringc, clamp(u_arc.w * 0.5 - abs(r - u_arc.z) * R + 0.5, 0.0, 1.0));
    gl_FragColor = c;
}`;

    /* A needle pointing up, its pivot u_pivot px from the top: tapered from u_shape.x (of its width) at the tip to the
     * full width at the pivot; a tail below it. u_line: (core width px, glow px, inner px): the layer is the core
     * plus the glow each side; nothing is drawn within inner px of the pivot (a needle that starts at a ring). */
    const NEEDLE = HEAD + `
uniform vec4 u_color;
uniform vec2 u_shape;
uniform vec2 u_size;
uniform float u_pivot;
uniform vec3 u_line;
varying vec2 v_uv;
void main() {
    float y = v_uv.y * u_size.y;
    float k = clamp(y / max(u_pivot, 1.0), 0.0, 1.0);
    float w = mix(u_shape.x, 1.0, k) * u_line.x;
    float d = abs(v_uv.x - 0.5) * u_size.x * 2.0 - w;
    float core = clamp(-d * 0.5 + 0.5, 0.0, 1.0);
    float glow = u_line.y > 0.0 ? exp(-pow(max(d, 0.0) * 0.5 / u_line.y * 2.2, 2.0)) * 0.55 : 0.0;
    float a = max(core, glow) * u_color.a * clamp(u_pivot - y - u_line.z + 0.5, 0.0, 1.0);
    vec3 c = mix(u_color.rgb, vec3(1.0), (1.0 - k) * u_shape.y * core);
    gl_FragColor = vec4(c * a, a);
}`;

    /* Not for the car: a made-up map for the designer and tools/cluster_preview.js, where Maps on cluster isn't. */
    const DEMO_MAP = HEAD + `
uniform vec2 u_size;
varying vec2 v_uv;
float road(float d, float w) { return clamp(w - abs(d) + 0.5, 0.0, 1.0); }
void main() {
    vec2 p = v_uv * u_size;
    vec3 c = vec3(0.13, 0.15, 0.18);
    vec2 g = mod(p + vec2(17.0, 31.0), vec2(140.0, 110.0));
    c = mix(c, vec3(0.20, 0.22, 0.26), max(road(g.x - 70.0, 2.0), road(g.y - 55.0, 2.0)));
    c = mix(c, vec3(0.12, 0.25, 0.20), step(0.82, fract(sin(dot(floor((p + 9.0) / vec2(140.0, 110.0)), vec2(12.9, 78.2))) * 43758.5)) * 0.8);
    float main1 = road(p.y - u_size.y * 0.62 + (p.x - u_size.x * 0.5) * 0.18, 7.0);
    float main2 = road(p.x - u_size.x * 0.5 - (p.y - u_size.y) * 0.05, 6.0);
    c = mix(c, vec3(0.86, 0.74, 0.44), max(main1, main2 * step(p.y, u_size.y * 0.62)));
    float route = road(p.x - u_size.x * 0.5 - (p.y - u_size.y) * 0.05, 5.0) * step(u_size.y * 0.62, p.y);
    c = mix(c, vec3(0.20, 0.55, 1.0), route);
    float me = length(p - vec2(u_size.x * 0.5, u_size.y * 0.8));
    c = mix(c, vec3(1.0), clamp(14.0 - me, 0.0, 1.0));
    c = mix(c, vec3(0.20, 0.55, 1.0), clamp(10.0 - me, 0.0, 1.0));
    gl_FragColor = vec4(c, 1.0);
}`;

    /* The cap over a needle's pivot: a disc and a rim. */
    const CAP = HEAD + `
uniform vec4 u_color;
uniform vec4 u_rim;
uniform vec2 u_size;
varying vec2 v_uv;
void main() {
    float R = u_size.x * 0.5, r = length(v_uv - 0.5) * u_size.x;
    float a = clamp(R - r + 0.5, 0.0, 1.0);
    float rim = clamp(r - R * 0.78 + 0.5, 0.0, 1.0);
    vec4 c = mix(u_color, u_rim, rim);
    gl_FragColor = vec4(c.rgb * c.a * a, c.a * a);
}`;

    /* A line of up to 12 glyphs, one fixed cell each: u_text holds their codes, 4 to a vec4; u_cells how many cells
     * the layer is wide; u_crop how much of each atlas cell's width a cell shows. */
    const TEXT = HEAD + GLYPH + `
uniform vec4 u_text[3];
uniform float u_cells;
uniform float u_crop;
uniform vec4 u_color;
varying vec2 v_uv;
float code(float cell) {
    vec4 v = cell < 4.0 ? u_text[0] : cell < 8.0 ? u_text[1] : u_text[2];
    float l = mod(cell, 4.0);
    return l < 0.5 ? v.x : l < 1.5 ? v.y : l < 2.5 ? v.z : v.w;
}
void main() {
    float x = v_uv.x * u_cells;
    float ink = glyph(code(floor(x)), 0.5 + (fract(x) - 0.5) * u_crop, v_uv.y) * u_color.a;
    gl_FragColor = vec4(u_color.rgb * ink, ink);
}`;

    /* A bar: its track, filled to u_level (0..1). u_bar: (vertical: 1 fills from the bottom up, segments: 0 = one bar
     * with rounded ends, gap px between segments). */
    const BAR = HEAD + `
uniform float u_level;
uniform vec4 u_color;
uniform vec4 u_track;
uniform vec2 u_size;
uniform vec3 u_bar;
varying vec2 v_uv;
void main() {
    vec2 p = v_uv * u_size, h = u_size * 0.5;
    float along = u_bar.x > 0.5 ? 1.0 - v_uv.y : v_uv.x, len = u_bar.x > 0.5 ? u_size.y : u_size.x;
    float inside;
    if (u_bar.y > 0.5) {
        float k = along * u_bar.y, edge = (0.5 - abs(fract(k) - 0.5)) * len / u_bar.y;
        inside = clamp(edge - u_bar.z * 0.5 + 0.5, 0.0, 1.0);
        along = (floor(k) + 0.5) / u_bar.y;
    } else {
        float rad = min(h.x, h.y);
        vec2 q = abs(p - h) - (h - vec2(rad));
        inside = clamp(0.5 - (length(max(q, 0.0)) - rad), 0.0, 1.0);
    }
    vec4 c = along <= u_level ? u_color : u_track;
    gl_FragColor = vec4(c.rgb * c.a * inside, c.a * inside);
}`;

    /* A shape: a rounded rect (u_shape.x 0, corners u_shape.y px) or a circle (1) filling the layer, u_fill inside, a
     * border u_shape.z px wide in u_border along its edge. */
    const SHAPE = HEAD + RRECT + `
uniform vec2 u_size;
uniform vec3 u_shape;
uniform vec4 u_fill;
uniform vec4 u_border;
varying vec2 v_uv;
void main() {
    vec2 p = v_uv * u_size;
    float d = u_shape.x > 0.5 ? length(p - u_size * 0.5) - min(u_size.x, u_size.y) * 0.5 : rrect(p, vec4(0.0, 0.0, u_size), u_shape.y);
    float inside = clamp(0.5 - d, 0.0, 1.0);
    float edge = u_shape.z > 0.0 ? clamp(u_shape.z - abs(d + u_shape.z * 0.5) + 0.5, 0.0, 1.0) * inside : 0.0;
    vec4 c = vec4(u_fill.rgb * u_fill.a, u_fill.a) * inside;
    c = vec4(u_border.rgb * u_border.a * edge, u_border.a * edge) + c * (1.0 - edge * u_border.a);
    gl_FragColor = c;
}`;

    return { BACKGROUND, MAPWIN, ARC, DIAL, NEEDLE, CAP, TEXT, BAR, SHAPE, DEMO_MAP };
}));
