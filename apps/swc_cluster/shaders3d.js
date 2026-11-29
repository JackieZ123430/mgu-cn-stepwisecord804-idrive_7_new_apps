// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * shaders3d.js - the shaders of Cluster's 3D designs (scene3d.js): mesh parts in one cluster-render mesh layer.
 * GLSL ES 1.00, as every iDrive 7 cluster takes; cluster-render fills u_mvp, u_mv and u_normal (PROTOCOL.md
 * "Shaders"). Every part's geometry carries a_position, a_normal, a_texcoord and a_color (m3d.js).
 *
 *   VS       lit and unlit parts: the view-space position and normal, the texcoord, the vertex colour
 *   LIT      lit by a key light and a fill from above, a highlight, and a studio's reflection worked out from the
 *            reflected ray (no cube map needed): u_mat = (reflection, highlight sharpness, highlight, glow). A part with
 *            u_level.y 1 is a gauge: where its texcoord u is past u_level.x it takes u_off (unlit, dim) instead
 *   EMIT     unlit: its vertex colours as they are (the needle and its glow, light strips)
 *   LABEL_VS, LABEL   fixed text: each glyph a quad with its place in the distance-field atlas (u_glyphs), a_normal
 *            carrying (edge softness, where the edge is cut: < 0.5 bolder), its colour in a_color
 *   READOUT  a changing readout: one quad, the 2D designs' text layout (shaders.js TEXT_BODY: u_text, u_cells,
 *            u_crop, u_style) over the distance field, u_sdf = (edge softness, cut)
 *
 * Colours out are straight alpha (the parts blend 'alpha', which every cluster-render takes).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./shaders'));
    else root.SwcShaders3d = factory(root.SwcShaders);
}(this, function (S) {
    'use strict';
    const HEAD = S.HEAD;

    const VS = `#version 100
attribute vec3 a_position;
attribute vec3 a_normal;
attribute vec2 a_texcoord;
attribute vec4 a_color;
uniform mat4 u_mvp;
uniform mat4 u_mv;
uniform mat4 u_normal;
varying vec3 v_p;
varying vec3 v_n;
varying vec2 v_uv;
varying vec4 v_c;
void main() {
    gl_Position = u_mvp * vec4(a_position, 1.0);
    v_p = (u_mv * vec4(a_position, 1.0)).xyz;
    v_n = (u_normal * vec4(a_normal, 0.0)).xyz;
    v_uv = a_texcoord;
    v_c = a_color;
}`;

    /* The studio a polished part reflects (view space: y up, the driver at +z): dark below, a long soft light
     * overhead, a narrower one each side. */
    const ENV = `
vec3 studio(vec3 r) {
    vec3 c = mix(vec3(0.012, 0.014, 0.018), vec3(0.09, 0.10, 0.12), smoothstep(-0.6, 0.8, r.y));
    c += vec3(0.95, 0.97, 1.0) * exp(-pow((r.y - 0.45) * 6.0, 2.0)) * smoothstep(1.0, 0.25, abs(r.x));
    c += vec3(0.55, 0.57, 0.6) * exp(-pow((r.x + 0.65) * 5.0, 2.0)) * smoothstep(-0.5, 0.5, r.y);
    c += vec3(0.3, 0.31, 0.33) * exp(-pow((r.x - 0.7) * 5.0, 2.0)) * smoothstep(-0.3, 0.6, r.y);
    c += vec3(0.32, 0.33, 0.35) * smoothstep(0.55, 1.0, r.z);          // the cabin behind the driver, softly lit
    return c;
}`;

    const LIT = HEAD + ENV + `
uniform vec4 u_mat;
uniform vec4 u_level;
uniform vec4 u_off;
varying vec3 v_p;
varying vec3 v_n;
varying vec2 v_uv;
varying vec4 v_c;
void main() {
    vec4 base = v_c;
    float glow = u_mat.w;
    if (u_level.y > 0.5 && v_uv.x > u_level.x + 0.0005) { base = u_off; glow = 1.0; }
    vec3 n = normalize(v_n);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(-v_p);
    vec3 key = normalize(vec3(-0.35, 0.6, 0.72)), fill = normalize(vec3(0.5, 0.3, 0.8));
    float dif = max(dot(n, key), 0.0) * 0.7 + max(dot(n, fill), 0.0) * 0.3;
    float spec = pow(max(dot(n, normalize(key + v)), 0.0), max(u_mat.y, 1.0)) * u_mat.z;
    float fres = 0.08 + 0.92 * pow(1.0 - max(dot(n, v), 0.0), 4.0);
    vec3 col = base.rgb * (0.32 + 0.68 * dif) * (1.0 - 0.55 * u_mat.x) + studio(reflect(-v, n)) * u_mat.x * mix(0.55, 1.0, fres) + vec3(spec);
    col = mix(col, base.rgb, glow);
    gl_FragColor = vec4(col, base.a);
}`;

    const EMIT = HEAD + `
varying vec4 v_c;
void main() { gl_FragColor = v_c; }`;

    const LABEL_VS = `#version 100
attribute vec3 a_position;
attribute vec3 a_normal;
attribute vec2 a_texcoord;
attribute vec4 a_color;
uniform mat4 u_mvp;
varying vec2 v_uv;
varying vec4 v_c;
varying vec2 v_edge;
void main() {
    gl_Position = u_mvp * vec4(a_position, 1.0);
    v_uv = a_texcoord;
    v_c = a_color;
    v_edge = a_normal.xy;
}`;

    const LABEL = HEAD + `
uniform sampler2D u_glyphs;
varying vec2 v_uv;
varying vec4 v_c;
varying vec2 v_edge;
void main() {
    float d = texture2D(u_glyphs, v_uv).r;
    float a = smoothstep(v_edge.y - v_edge.x, v_edge.y + v_edge.x, d) * v_c.a;
    gl_FragColor = vec4(v_c.rgb, a);
}`;

    /* the 2D designs' glyph() and advance(), over the distance field */
    const GLYPH_SDF = 'uniform sampler2D u_glyphs;\nuniform vec3 u_atlas;\nuniform vec2 u_sdf;\n' +
        'float glyph(float code, float fx, float fy) {\n' +
        '    if (fx < 0.0 || fx > 1.0 || fy < 0.0 || fy > 1.0 || code < 0.5) return 0.0;\n' +
        '    float col = mod(code, u_atlas.x), row = floor(code / u_atlas.x + 0.001);\n' +
        '    float d = texture2D(u_glyphs, vec2((col + fx) / u_atlas.x, (row + fy) / u_atlas.y)).r;\n' +
        '    return smoothstep(u_sdf.y - u_sdf.x, u_sdf.y + u_sdf.x, d);\n' +
        '}\n' +
        'float advance(float code) {\n' +
        '    return texture2D(u_glyphs, vec2((code + 0.5) / (u_atlas.x * 64.0), (u_atlas.y - 1.0 + 0.5 / 96.0) / u_atlas.y)).r;\n' +
        '}\n';
    // (straight alpha out, as every 3D part)
    const READOUT = HEAD + GLYPH_SDF + S.TEXT_BODY.replace('gl_FragColor = vec4(u_color.rgb * ink, ink);', 'gl_FragColor = vec4(u_color.rgb, ink);');
    if (READOUT.indexOf('vec4(u_color.rgb, ink)') < 0) throw new Error('shaders3d: the text body changed');

    return { VS, LIT, EMIT, LABEL_VS, LABEL, READOUT };
}));
