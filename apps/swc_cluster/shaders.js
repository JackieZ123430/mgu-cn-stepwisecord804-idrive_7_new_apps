'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * shaders.js - the fragment shaders of Cluster's layers (GLSL ES 1.00, as cluster-render takes them).
 *
 * Each is small and draws one piece: the cluster's GPU runs it for every pixel of its layer every frame, and one
 * large shader drawing many pieces has made a cluster restart (cluster-render's notes). v_uv is (0,0) at the
 * layer's top left. The shaders that cover pixels partly give premultiplied colour (their layers are made with
 * blend 'premultiplied').
 */

/* The whole panel, opaque: what is under it (the factory gauges) doesn't show through. */
const BACKGROUND = `#version 100
precision mediump float;
varying vec2 v_uv;
void main() {
    vec2 d = v_uv - vec2(0.5, 0.55);
    float v = clamp(1.0 - dot(d, d) * 1.6, 0.0, 1.0);
    gl_FragColor = vec4(mix(vec3(0.010, 0.012, 0.018), vec3(0.035, 0.042, 0.060), v), 1.0);
}`;

/* A dial face: the artwork, sampled. */
const FACE = `#version 100
precision mediump float;
uniform sampler2D u_face;
varying vec2 v_uv;
void main() {
    gl_FragColor = texture2D(u_face, v_uv);
}`;

/* A needle pointing up, its pivot at the bottom centre: a tapered bar with a soft edge and a bright tip. */
const NEEDLE = `#version 100
precision mediump float;
uniform vec4 u_color;
varying vec2 v_uv;
void main() {
    float w = mix(0.3, 1.0, v_uv.y);           /* narrow at the tip (top), full width at the pivot */
    float d = abs(v_uv.x - 0.5) * 2.0 - w;
    float a = clamp(-d * 6.0, 0.0, 1.0) * u_color.a;
    vec3 c = mix(u_color.rgb, vec3(1.0), (1.0 - v_uv.y) * 0.35);
    gl_FragColor = vec4(c * a, a);
}`;

/* The cap over a needle's pivot: a dark disc with a light rim. */
const CAP = `#version 100
precision mediump float;
varying vec2 v_uv;
void main() {
    float r = length(v_uv - 0.5) * 2.0;
    float a = clamp((1.0 - r) * 20.0, 0.0, 1.0);
    vec3 c = mix(vec3(0.06, 0.07, 0.09), vec3(0.55, 0.58, 0.64), smoothstep(0.72, 0.9, r));
    gl_FragColor = vec4(c * a, a);
}`;

/* The red zone of a dial: a band from angle u_arc.x to u_arc.y (degrees, 0 straight up, clockwise, as the
 * needles), between radius u_arc.z and u_arc.w (of the layer's half width). */
const ARC = `#version 100
precision mediump float;
uniform vec4 u_arc;
uniform vec4 u_color;
varying vec2 v_uv;
void main() {
    vec2 d = v_uv - 0.5;
    float r = length(d) * 2.0;
    float ang = degrees(atan(d.x, -d.y));
    float inBand = clamp((r - u_arc.z) * 300.0, 0.0, 1.0) * clamp((u_arc.w - r) * 300.0, 0.0, 1.0);
    float inArc = step(u_arc.x, ang) * step(ang, u_arc.y);
    float a = inBand * inArc * u_color.a;
    gl_FragColor = vec4(u_color.rgb * a, a);
}`;

/* A line of up to 8 glyphs from the atlas (one fixed cell each): u_text holds their indices in the atlas, 4 to a
 * vec4; u_n is how many glyphs the atlas has, u_cells how many cells the layer is wide, u_crop how much of each
 * atlas cell's width a cell shows (below 1: digits closer together; wide letters need 1). */
const TEXT = `#version 100
precision mediump float;
uniform sampler2D u_glyphs;
uniform vec4 u_text[2];
uniform float u_n;
uniform float u_cells;
uniform float u_crop;
uniform vec4 u_color;
varying vec2 v_uv;
float code(float cell) {
    vec4 v = cell < 4.0 ? u_text[0] : u_text[1];
    float lane = mod(cell, 4.0);
    return lane < 0.5 ? v.x : lane < 1.5 ? v.y : lane < 2.5 ? v.z : v.w;
}
void main() {
    float x = v_uv.x * u_cells;
    float c = code(floor(x));
    float cx = 0.5 + (fract(x) - 0.5) * u_crop;
    float ink = texture2D(u_glyphs, vec2((c + cx) / u_n, v_uv.y)).r * u_color.a;
    gl_FragColor = vec4(u_color.rgb * ink, ink);
}`;

/* A horizontal bar: its track, and filled to u_level (0..1) in u_color. u_size: the layer in pixels. */
const BAR = `#version 100
precision mediump float;
uniform float u_level;
uniform vec4 u_color;
uniform vec2 u_size;
varying vec2 v_uv;
void main() {
    vec2 p = v_uv * u_size, h = u_size * 0.5;
    float rad = h.y;
    vec2 q = abs(p - h) - (h - vec2(rad));
    float dist = length(max(q, 0.0)) - rad;
    float inside = clamp(-dist, 0.0, 1.0);
    float fill = step(v_uv.x, u_level);
    vec3 c = mix(vec3(0.16, 0.18, 0.22), u_color.rgb, fill);
    gl_FragColor = vec4(c * inside, inside);
}`;

module.exports = { BACKGROUND, FACE, NEEDLE, CAP, ARC, TEXT, BAR };
