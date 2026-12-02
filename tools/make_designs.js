'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * make_designs.js - writes the built-in designs drawn mostly with artwork (theme.js ART: paths, labels), whose
 * geometry (tick rings, textures, number positions) is easier computed than typed:
 *
 *   apps/swc_cluster/themes/circuit.json   a lap-timer cockpit: one big rev counter with the speed inside, a
 *                                          trip panel left, power and torque rings right, shift lights
 *   apps/swc_cluster/themes/tri-dial.json  three round dials: speedometer, a yellow rev counter in the middle,
 *                                          a vehicle-data dial
 *
 *   node tools/make_designs.js            (then node tools/build_designer.js: the designer lists them)
 *
 * Laid out after photos of factory clusters, with this app's own drawing and font only: no maker's logo, name,
 * typeface or picture. Every number shown is live (no made-up lap times or media titles).
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'apps', 'swc_cluster', 'themes');
const r1 = (v) => Math.round(v * 10) / 10;
const rad = (deg) => deg * Math.PI / 180;
// angles as the dials take them: degrees clockwise from straight up
const at = (cx, cy, r, deg) => [r1(cx + r * Math.sin(rad(deg))), r1(cy - r * Math.cos(rad(deg)))];

/* ---------- path helpers (design px) ---------- */
const rrect = (x, y, w, h, r) => (r > 0 ? ['M', x + r, y, 'H', x + w - r, 'A', r, r, 0, 0, 1, x + w, y + r, 'V', y + h - r, 'A', r, r, 0, 0, 1, x + w - r, y + h,
    'H', x + r, 'A', r, r, 0, 0, 1, x, y + h - r, 'V', y + r, 'A', r, r, 0, 0, 1, x + r, y, 'Z'] : ['M', x, y, 'H', x + w, 'V', y + h, 'H', x, 'Z']).map((v) => (typeof v === 'number' ? r1(v) : v)).join(' ');
const circle = (cx, cy, r) => ['M', r1(cx - r), r1(cy), 'A', r1(r), r1(r), 0, 1, 0, r1(cx + r), r1(cy), 'A', r1(r), r1(r), 0, 1, 0, r1(cx - r), r1(cy), 'Z'].join(' ');
const ring = (cx, cy, r0, r1_) => circle(cx, cy, r1_) + ' ' + circle(cx, cy, r0);          // (evenodd)
/** an annulus sector from a0 to a1 degrees (clockwise from up), r0..r1 */
function sector(cx, cy, r0, r1_, a0, a1) {
    const large = Math.abs(a1 - a0) > 180 ? 1 : 0, p = (r, a) => at(cx, cy, r, a).join(' ');
    return 'M ' + p(r1_, a0) + ' A ' + r1_ + ' ' + r1_ + ' 0 ' + large + ' 1 ' + p(r1_, a1) + ' L ' + p(r0, a1) + ' A ' + r0 + ' ' + r0 + ' 0 ' + large + ' 0 ' + p(r0, a0) + ' Z';
}
/** ticks as one path of short lines (stroked): from a0 to a1 every step degrees, r0..r1 */
function ticks(cx, cy, r0, r1_, a0, a1, step, skip) {
    const out = [];
    for (let a = a0, i = 0; a <= a1 + 1e-6; a += step, i++) {
        if (skip && skip(i)) continue;
        out.push('M ' + at(cx, cy, r0, a).join(' ') + ' L ' + at(cx, cy, r1_, a).join(' '));
    }
    return out.join(' ');
}
/** diagonal lines across a box, every gap px (a carbon-like weave when two crossed sets are drawn faintly) */
function hatch(x, y, w, h, gap, dir) {
    const out = [];
    for (let s = -h; s < w; s += gap) {
        const xa = x + s, xb = x + s + h;
        out.push(dir > 0 ? 'M ' + r1(xa) + ' ' + r1(y + h) + ' L ' + r1(xb) + ' ' + r1(y) : 'M ' + r1(xa) + ' ' + r1(y) + ' L ' + r1(xb) + ' ' + r1(y + h));
    }
    return out.join(' ');
}
/** flat-topped hexagons in a box */
function hexes(x, y, w, h, s) {
    const out = [], hw = s * Math.sqrt(3) / 2;
    for (let row = 0, yy = y; yy < y + h; row++, yy += s * 1.5) {
        for (let xx = x + (row % 2 ? hw : 0); xx < x + w; xx += 2 * hw) {
            const pts = [0, 60, 120, 180, 240, 300].map((a) => at(xx, yy, s, a));
            out.push('M ' + pts.map((q) => q.join(' ')).join(' L ') + ' Z');
        }
    }
    return out.join(' ');
}
/** a line fading out at both ends: two halves with a gradient each */
function fadeLine(x, y, w, h, color) {
    const clear = color.slice(0, 7) + '00';
    return [{ type: 'path', d: rrect(x, y, w / 2, h, 0), fill: clear, fill2: color, gradient: 'linear', angle: 0 },
        { type: 'path', d: rrect(x + w / 2, y, w / 2, h, 0), fill: color, fill2: clear, gradient: 'linear', angle: 0 }];
}
const label = (text, x, y, size, color, o) => Object.assign({ type: 'label', text, x: r1(x), y: r1(y), size: r1(size), color }, o || {});
// the glyph atlas's icons: their characters (layout.ICONS), drawn as labels
const L = require('../apps/swc_cluster/layout');
const icon = (name, x, y, h, color) => label(L.ICONS[name], x, y, h * L.ATLAS.cellH / 60, color, { font: 'mono' });

/* =====================================================================================================
 * Circuit: a lap-timer cockpit
 * ===================================================================================================== */
function circuit() {
    // measured on the reference photo scaled to 1920 x 720 (the screen between its edge scales)
    const CX = 960, CY = 382, R = 335, P = [];
    const TXT = '#e8e8ea', DIM = '#7d7f84', RED = '#e5241b', REG = { weight: 0.4 };
    const MAX = 10000, A0 = -116.5, SW = 233, rpmAngle = (v) => A0 + SW * v / MAX;
    // --- behind everything: the screen's grey, darker low down, a floor grid in perspective, the top bar
    P.push({ type: 'path', d: rrect(0, 0, 1920, 720, 0), fill: '#2e2e30', fill2: '#0f0f10', gradient: 'linear', angle: 90, mid: 0.55 });
    // (the grid: lines from a far point behind the dial, and rungs closer together towards it)
    const grid = [];
    for (let k = -14; k <= 14; k++) grid.push('M ' + (CX + k * 26) + ' 300 L ' + (CX + k * 330) + ' 720');
    for (let y = 330, g = 6; y < 720; y += g, g *= 1.32) grid.push('M 0 ' + r1(y) + ' H 1920');
    P.push({ type: 'path', d: grid.join(' '), fill: '#00000000', stroke: '#ffffff0c', strokeWidth: 1.2 });
    P.push({ type: 'path', d: rrect(0, 300, 1920, 420, 0), fill: '#00000000', fill2: '#0000008a', gradient: 'linear', angle: 90 });
    // the top bar: dark, rounded at its ends, the dial's rim rising into it
    P.push({ type: 'path', d: 'M 180 0 H 1740 V 62 C 1740 84 1722 96 1700 96 H 220 C 198 96 180 84 180 62 Z', fill: '#19191b', fill2: '#121213', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: 'M 220 96 H 1700', fill: '#00000000', stroke: '#ffffff14', strokeWidth: 1.5 });
    // left: separators between the rows, faded at their ends
    [166, 252, 448, 542].forEach((y) => P.push(...fadeLine(56, y, 590, 1.5, '#5e5f63')));
    // the stopwatch
    P.push({ type: 'path', d: circle(175, 216, 17), fill: '#00000000', stroke: TXT, strokeWidth: 3 });
    P.push({ type: 'path', d: 'M 175 216 V 205 M 175 216 L 183 221 M 170 194 H 180 M 175 194 V 199 M 160 203 L 164 199 M 190 203 L 186 199', fill: '#00000000', stroke: TXT, strokeWidth: 3 });
    P.push(label('Driving data', 322, 128, 46, '#ffffff'));
    P.push(label('Range', 88, 289, 50, TXT, Object.assign({ align: 'left' }, REG)));
    P.push(label('Fuel', 88, 349, 50, TXT, Object.assign({ align: 'left' }, REG)));
    // the box at the bottom, its red edge, and the scroll mark beside it
    P.push({ type: 'path', d: rrect(82, 467, 486, 56, 5), fill: '#0b0b0c', stroke: '#c81d16', strokeWidth: 2.5 });
    P.push(label('Odometer', 98, 495, 48, TXT, Object.assign({ align: 'left' }, REG)));
    P.push({ type: 'path', d: rrect(581, 460, 5, 26, 2.5), fill: '#e8e8ea' });
    // right: power and torque wells: a dark rim, a knurled ring, a lit disc
    [[1465, 'Power'], [1722, 'Torque']].forEach(([x, name]) => {
        P.push(label(name, x, 228, 44, TXT, REG));
        P.push({ type: 'path', d: circle(x, 383, 116), fill: '#00000070', glow: 10, glowColor: '#00000080' });
        P.push({ type: 'path', d: circle(x, 383, 112), fill: '#2b2b2d', fill2: '#111112', gradient: 'linear', angle: 90, stroke: '#3c3c3e', strokeWidth: 1.5 });
        P.push({ type: 'path', d: ring(x, 383, 84, 104), rule: 'evenodd', fill: '#101011' });
        P.push({ type: 'path', d: ticks(x, 383, 86, 102, 0, 357, 3), fill: '#00000000', stroke: '#2e2e30', strokeWidth: 1.6 });
        P.push({ type: 'path', d: circle(x, 383, 80), fill: '#3c3c3f', fill2: '#141415', gradient: 'radial', mid: 0.45, stroke: '#0a0a0a', strokeWidth: 2.5 });
        P.push(label('%', x, 341, 40, '#c9c9cc', REG));
    });
    // the dial's shadow, its brushed face and silver rim (lit from above)
    P.push({ type: 'path', d: circle(CX, CY, R + 10), fill: '#000000', glow: 22, glowColor: '#000000c0' });
    P.push({ type: 'path', d: circle(CX, CY, R - 4), fill: '#2c2c2e', fill2: '#060607', gradient: 'linear', angle: 60, mid: 0.42 });
    P.push({ type: 'path', d: ring(CX, CY, R - 5, R + 4), rule: 'evenodd', fill: '#bdbdbf', fill2: '#1a1a1b', gradient: 'linear', angle: 90, mid: 0.4 });
    P.push({ type: 'path', d: circle(CX, CY, R * 0.905), fill: '#00000000', stroke: '#ffffff12', strokeWidth: 1.2 });
    // the edges: coolant left, fuel right
    P.push(label('130', 34, 214, 34, RED), label('90', 34, 362, 34, TXT), label('50', 34, 508, 34, TXT), icon('coolant', 34, 440, 40, TXT));
    P.push(label('1/1', 1886, 214, 34, TXT), label('1/2', 1886, 362, 34, TXT), label('R', 1886, 508, 34, '#ff7a1a'), icon('fuel', 1886, 440, 34, TXT));
    P.push(icon('fuel', 1366, 57, 36, TXT));

    // --- the rev counter (layers): ticks every 200, numbers 1 to 10, red from the redline, the needle
    P.push({ type: 'dial', value: 'rpm', x: CX, y: CY, size: 2 * R, min: 0, max: MAX, start: A0, sweep: SW, major: 1000, minor: 200, labelDiv: 1000,
        labelFrom: 1000, labelSlant: 0.14, face: '#00000000', ring: '#00000000', ringWidth: 0, tickColor: '#ffffff', minorColor: '#bfc0c4', tickWidth: 4.5,
        minorWidth: 2, tickOuter: 0.975, tickLength: 0.07, minorLength: 0.035, labels: true, labelColor: '#ffffff', labelSize: 0.13, labelRadius: 0.765,
        caption: '', red: 'redline', redColor: '#a80808f0', redInner: 0.6, redOuter: 0.93, redTickColor: '#ff2a1e', needleColor: '#ff2414', needleWidth: 7,
        needleLength: 0.93, needleTail: 0, needleTip: 0.3, needleShine: 0.3, needleInner: 0.56, needleGlow: 8, capSize: 0 });
    // shift lights: wide blocks behind the numbers, lit as the revs pass them
    [[5600, 6300, '#11a812'], [6300, 7000, '#f0a014']].forEach(([a, b, c]) => {
        P.push({ type: 'arc', value: 'rpm', x: CX, y: CY, radius: r1(R * 0.75), width: r1(R * 0.27), start: r1(rpmAngle(a)), sweep: r1(rpmAngle(b) - rpmAngle(a)),
            min: a, max: b, color: c, track: '#00000000' });
    });

    // --- over the dial: the inner disc and its ring, the scale's name; the bottom strip over the dial's foot
    P.push({ type: 'path', d: circle(CX, CY, R * 0.56), fill: '#000000', glow: 10, glowColor: '#000000b0' });
    P.push({ type: 'path', d: ring(CX, CY, R * 0.505, R * 0.552), rule: 'evenodd', fill: '#5c5c5f', fill2: '#1c1c1d', gradient: 'linear', angle: 120 });
    P.push({ type: 'path', d: circle(CX, CY, R * 0.5), fill: '#141415', fill2: '#030303', gradient: 'radial', mid: 0.55 });
    P.push(label('1/min x 1000', CX, CY - R * 0.59, 28, '#8c8d91', REG));
    // the strip: grey corners, a darker band, the black middle with slanted ends
    P.push({ type: 'path', d: rrect(0, 596, 1920, 124, 0), fill: '#2a2a2c', fill2: '#1c1c1d', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: 'M 0 596 H 200 C 175 620 175 700 200 720 H 0 Z M 1920 596 H 1720 C 1745 620 1745 700 1720 720 H 1920 Z', fill: '#454547' });
    P.push({ type: 'path', d: 'M 430 588 H 1490 L 1460 720 H 460 Z', fill: '#060606' });
    P.push({ type: 'path', d: 'M 430 588 H 1490', fill: '#00000000', stroke: '#ffffff18', strokeWidth: 1.5 });
    P.push(icon('oil', 352, 662, 34, TXT), icon('coolant', 1556, 662, 36, TXT));

    // --- live readouts
    P.push({ type: 'text', value: 'unit', x: CX, y: 318, height: 38, cells: 4, align: 'center', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'speed', x: CX, y: 384, height: 140, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'gear', x: CX, y: 466, height: 68, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'ready', x: 736, y: 503, height: 32, cells: 5, align: 'center', color: TXT, font: 'proportional', upper: true });
    P.push({ type: 'text', value: 'clock', x: 372, y: 214, height: 72, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'range', x: r1(545 - 50 * 2 / 3 * 0.75 * 3), y: 289, height: 50, cells: 6, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'fuelL', x: r1(545 - 50 * 2 / 3 * 0.75 * 2.5), y: 349, height: 50, cells: 5, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'ready', x: r1(545 - 50 * 2 / 3 * 0.75 * 3), y: 409, height: 50, cells: 6, align: 'right', color: '#ff2b24', font: 'proportional', upper: true });
    P.push({ type: 'text', value: 'odometer', x: r1(556 - 40 * 2 / 3 * 0.75 * 4.5), y: 495, height: 40, cells: 9, align: 'right', color: '#ffffff', font: 'proportional' });
    [[1465, 'power'], [1722, 'torque']].forEach(([x, v]) => {
        P.push({ type: 'arc', value: v, x, y: 383, radius: 94, width: 13, start: -165, sweep: 325, color: '#e81c14', track: '#00000000' });
        P.push({ type: 'text', value: v, x, y: 386, height: 68, cells: 3, align: 'center', color: '#ececee', font: 'proportional', percent: true });
    });
    P.push({ type: 'text', value: 'range', x: 1446, y: 57, height: 44, cells: 6, align: 'center', color: TXT, font: 'proportional' });
    P.push({ type: 'bar', value: 'coolant', x: 74, y: 362, w: 8, h: 300, color: '#ffffff', track: '#343842', vertical: true, segments: 14, gap: 6, bend: -8, min: 50, max: 130, high: 120 });
    P.push({ type: 'bar', value: 'fuel', x: 1846, y: 362, w: 8, h: 300, color: '#ffffff', track: '#343842', vertical: true, segments: 14, gap: 6, bend: 8, low: 0.12 });
    P.push({ type: 'bar', value: 'oil', x: 252, y: 619, w: 306, h: 5, color: '#ffffff', track: '#3c3c3e', segments: 5, gap: 4, min: 50, max: 150 });
    P.push({ type: 'bar', value: 'coolant', x: 1655, y: 619, w: 306, h: 5, color: '#ffffff', track: '#3c3c3e', segments: 5, gap: 4, min: 50, max: 130 });
    P.push({ type: 'text', value: 'oil', x: 262, y: 655, height: 50, cells: 4, align: 'center', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'clock', x: 790, y: 645, height: 62, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'outside', x: 1107, y: 645, height: 62, cells: 6, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'coolant', x: 1668, y: 655, height: 50, cells: 4, align: 'center', color: TXT, font: 'proportional' });
    return { schema: 1, name: 'Circuit', target: 'panel', background: { top: '#2e2e30', bottom: '#0f0f10', glow: '#00000000' }, pieces: P };
}

function triDial() {
    // measured on the reference photo scaled to 1920 x 720
    const P = [], TXT = '#f2f2f4', RED = '#ff2a1e', YEL = '#ffcf1a', THIN = { weight: 0.38 };
    const C = [928, 368], RC = 338;                 // the rev counter
    const SL = [405, 478], RL = 300;                // the speedometer (its numbers on a circle of 218)
    const SR = [1460, 478], RR = 290;               // the vehicle dial
    const yAngle = (k) => -120 + 242 * k / 8;
    const sAngle = (v) => -145 + 172 * v / 300;

    // --- behind: black; the side dials' cases and faces
    P.push({ type: 'path', d: rrect(0, 0, 1920, 720, 0), fill: '#000000' });
    [[SL, RL], [SR, RR]].forEach(([[x, y], r]) => {
        P.push({ type: 'path', d: circle(x, y, r + 18), fill: '#2a2826', fill2: '#060606', gradient: 'linear', angle: 90 });
        P.push({ type: 'path', d: circle(x, y, r + 4), fill: '#000000' });
        P.push({ type: 'path', d: circle(x, y, r), fill: '#4a4542', fill2: '#0b0a0a', gradient: 'radial', mid: 0.6 });
    });
    // the speedometer: dense ticks, numbers on its own circle, its words
    P.push({ type: 'path', d: ticks(SL[0], SL[1], 236, 246, sAngle(0), sAngle(300), 172 / 60), fill: '#00000000', stroke: '#ffffff', strokeWidth: 2.4 });
    P.push({ type: 'path', d: ticks(SL[0], SL[1], 228, 248, sAngle(0), sAngle(300), 172 / 6), fill: '#00000000', stroke: '#ffffff', strokeWidth: 4 });
    for (let v = 50; v <= 300; v += 50) { const [x, y] = at(SL[0], SL[1], 198, sAngle(v)); P.push(label(String(v), x, y, 42, TXT, THIN)); }
    P.push(label('km/h', at(SL[0], SL[1], 160, 2)[0], at(SL[0], SL[1], 160, 2)[1], 30, TXT, THIN));
    P.push(label('ODO', SL[0] - 105, SL[1], 30, TXT, Object.assign({ align: 'left' }, THIN)));
    P.push(label('Range', SL[0] - 105, SL[1] + 38, 30, TXT, Object.assign({ align: 'left' }, THIN)));
    // the vehicle dial: coolant scale on top, the Vehicle header, five rows with red end marks, the fuel scale below
    const [rx, ry] = SR;
    P.push(label('50', rx - 150, ry - 160, 26, TXT, THIN), label('130', rx + 150, ry - 160, 26, TXT, THIN), icon('coolant', rx - 55, ry - 196, 30, TXT));
    P.push({ type: 'path', d: 'M ' + (rx - 175) + ' ' + (ry - 134) + ' H ' + (rx + 175) + ' L ' + (rx + 200) + ' ' + (ry - 96) + ' H ' + (rx - 175) + ' Z',
        fill: '#d8d8da', fill2: '#55565a', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: 'M ' + (rx - 175) + ' ' + (ry - 92) + ' H ' + (rx + 205) + ' V ' + (ry - 89) + ' H ' + (rx - 175) + ' Z', fill: '#e3241b' });
    P.push(label('Vehicle', rx - 20, ry - 115, 34, '#ffffff', { glow: 3, glowColor: '#00000090', weight: 0.44 }));
    const rows = [['coolant', 'icon'], ['oil', 'icon'], ['fuel', 'icon'], ['Nm', 'text'], ['kW', 'text']];
    rows.forEach(([n, kind], i) => {
        const y = ry - 30 + i * 38;
        P.push(kind === 'icon' ? icon(n, rx - 152, y, 26, TXT) : label(n, rx - 152, y, 28, TXT, THIN));
    });
    P.push(label('0', rx - 140, ry + 168, 26, TXT, THIN), label('4/4', rx + 140, ry + 168, 26, TXT, THIN), icon('fuel', rx - 66, ry + 192, 30, TXT));

    // --- the side dials' live parts
    // the speedometer: ticks and numbers are artwork; the needle a short red bar near the rim
    P.push({ type: 'dial', value: 'speed', x: SL[0], y: SL[1], size: 2 * RL, min: 0, max: 300, start: sAngle(0), sweep: 172, major: 50, minor: 10,
        face: '#00000000', ring: '#00000000', ringWidth: 0, tickWidth: 0, minorWidth: 0, labels: false, caption: '', red: false,
        needleColor: '#ff2a1e', needleWidth: 6, needleLength: 0.83, needleTail: 0, needleTip: 0.6, needleShine: 0.25, needleInner: 0.6, needleGlow: 5, capSize: 0 });
    P.push({ type: 'text', value: 'odometer', x: r1(SL[0] + 112 - 30 * 2 / 3 * 0.75 * 4.5), y: SL[1], height: 30, cells: 9, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'range', x: r1(SL[0] + 112 - 30 * 2 / 3 * 0.75 * 3.5), y: SL[1] + 38, height: 30, cells: 7, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'clock', x: SL[0] + 12, y: SL[1] + 176, height: 40, cells: 5, align: 'center', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'outside', x: SL[0] + 12, y: SL[1] + 208, height: 34, cells: 5, align: 'center', color: TXT, font: 'proportional' });
    // the vehicle dial: coolant arc, bars, values after them, fuel arc and range
    P.push({ type: 'arc', value: 'coolant', x: rx, y: ry, radius: 246, width: 8, start: -48, sweep: 96, min: 50, max: 130, color: '#ececee', track: '#3a3a3c', high: 115, highColor: RED });
    P.push({ type: 'text', value: 'coolant', x: rx + 20, y: ry - 196, height: 32, cells: 5, align: 'center', color: TXT, font: 'proportional' });
    [['coolant', 'coolant', { min: 50, max: 130, high: 115 }], ['oil', 'oil', { min: 50, max: 150, high: 130 }], ['fuel', 'fuelL', {}], ['torque', 'torque', {}], ['power', 'power', {}]]
        .forEach(([bar, text, range], i) => {
            const y = ry - 30 + i * 38;
            P.push(Object.assign({ type: 'bar', value: bar, x: rx - 30, y, w: 180, h: 13, color: '#ffffff', track: '#454548', highColor: RED, lowColor: '#ff8c1a' }, range));
            P.push({ type: 'text', value: text, x: r1(rx + 72 + 30 * 2 / 3 * 0.75 * 2.5), y, height: 30, cells: 5, align: 'left', color: TXT, font: 'proportional' });
        });
    P.push({ type: 'arc', value: 'fuel', x: rx, y: ry, radius: 246, width: 8, start: 228, sweep: -96, color: '#ececee', track: '#3a3a3c', low: 0.12 });
    P.push({ type: 'text', value: 'range', x: rx + 22, y: ry + 192, height: 30, cells: 7, align: 'center', color: TXT, font: 'proportional' });

    // --- the rev counter's case over the side dials; the dark tick ring; the yellow ring with its fine lines
    P.push({ type: 'path', d: circle(C[0], C[1], RC + 30), fill: '#000000', glow: 16, glowColor: '#000000ff' });
    P.push({ type: 'path', d: ring(C[0], C[1], RC + 2, RC + 26), rule: 'evenodd', fill: '#3a3836', fill2: '#0a0a0a', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: circle(C[0], C[1], RC + 2), fill: '#0c0b08', fill2: '#1d1a10', gradient: 'radial', mid: 0.7 });
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.5, RC * 0.93, -140, 140), fill: '#ffd83a', fill2: '#d99a00', gradient: 'radial', mid: 0.62 });
    const lines = [];
    for (let r = RC * 0.52; r < RC * 0.925; r += 4) lines.push(circle(C[0], C[1], r));
    P.push({ type: 'path', d: lines.join(' '), fill: '#00000000', stroke: '#6a4c0018', strokeWidth: 1.2 });
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.5, RC * 0.93, 116, 140), fill: '#00000000', fill2: '#0000005a', gradient: 'linear', angle: 0 });
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.5, RC * 0.93, -140, -116), fill: '#0000005a', fill2: '#00000000', gradient: 'linear', angle: 0 });
    // the red from 7000, outside the yellow
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.935, RC * 0.985, yAngle(7), yAngle(8)), fill: '#f0140c' });

    // --- the rev counter's ticks and needle (a layer)
    P.push({ type: 'dial', value: 'rpm', x: C[0], y: C[1], size: 2 * RC, min: 0, max: 8000, start: -120, sweep: 242, major: 1000, minor: 100,
        face: '#00000000', ring: '#00000000', ringWidth: 0, tickColor: '#ffffff', minorColor: '#ffffffe0', tickWidth: 4.5, minorWidth: 2, tickOuter: 0.975,
        tickLength: 0.085, minorLength: 0.045, labels: false, caption: '', red: false, needleColor: '#ff1a10', needleWidth: 5, needleLength: 0.93,
        needleTail: 0, needleTip: 0.7, needleShine: 0.2, needleInner: 0.5, needleGlow: 4, capSize: 0 });

    // --- over it: thin olive numbers (7 and 8 red), the black middle, the speed box in its honeycomb band, the gear box
    for (let k = 0; k <= 8; k++) {
        const [x, y] = at(C[0], C[1], RC * 0.735, yAngle(k));
        P.push(label(String(k), x, y, 62, k >= 7 ? '#e0140e' : '#5a4a14', { weight: 0.4 }));
    }
    P.push({ type: 'path', d: circle(C[0], C[1], RC * 0.5), fill: '#000000c0', glow: 8, glowColor: '#00000090' });
    P.push({ type: 'path', d: circle(C[0], C[1], RC * 0.49), fill: '#1a1a1a', fill2: '#030303', gradient: 'radial', mid: 0.6 });
    P.push({ type: 'path', d: hexes(C[0] - 130, C[1] + 20, 260, 60, 11), fill: '#00000000', stroke: '#ffffff14', strokeWidth: 1.2 });
    P.push({ type: 'path', d: 'M ' + (C[0] - 120) + ' ' + (C[1] + 88) + ' H ' + (C[0] - 34) + ' M ' + (C[0] + 34) + ' ' + (C[1] + 88) + ' H ' + (C[0] + 120), fill: '#00000000', stroke: '#ffffff30', strokeWidth: 1.5 });
    P.push(label('1/min x1000', C[0], C[1] - 72, 26, '#d8d8da', THIN));
    P.push({ type: 'path', d: rrect(C[0] - 46, C[1] + 8, 92, 72, 8), fill: '#000000', stroke: YEL, strokeWidth: 6 });
    P.push(label('km/h', C[0], C[1] + 88, 24, '#d8d8da', THIN));
    P.push({ type: 'path', d: rrect(C[0] - 74, C[1] + 166, 148, 104, 12), fill: '#060606', stroke: '#e8e8ea', strokeWidth: 5 });
    P.push({ type: 'path', d: rrect(C[0] - 62, C[1] + 220, 124, 38, 5), fill: '#2e2e30', fill2: '#4a4a4c', gradient: 'linear', angle: 90 });

    // --- live: the speed in the yellow box, the gear in its box
    P.push({ type: 'text', value: 'speed', x: C[0], y: C[1] + 44, height: 66, cells: 3, align: 'center', color: YEL, font: 'proportional' });
    P.push({ type: 'text', value: 'gear', x: C[0], y: C[1] + 206, height: 74, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
    return { schema: 1, name: 'Tri-dial', target: 'panel', background: { top: '#000000', bottom: '#000000', glow: '#00000000' }, pieces: P };
}

if (require.main === module) {
    const T = require('../apps/swc_cluster/theme');
    [['circuit', circuit()], ['tri-dial', triDial()]].forEach(([id, t]) => {
        const r = T.normalize(t);
        if (r.problems.length) { console.error(id + ':\n  ' + r.problems.join('\n  ')); process.exitCode = 1; }
        fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify(t, null, 1) + '\n');
        console.log(id + '.json: ' + t.pieces.length + ' pieces, ' + r.layers + ' layers, ' + T.artRuns(r.theme.pieces).length + ' pictures');
    });
}

module.exports = { circuit, triDial };
