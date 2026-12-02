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
    const CX = 960, CY = 372, R = 320, P = [];
    const TXT = '#e4e7ec', DIM = '#8e95a1', RED = '#e5241b';
    const rpmAngle = (v) => -113 + 229 * v / 8000;
    // --- artwork behind everything: the panel, its weave, the hood, the dial's shadow and bezel, the side panels
    P.push({ type: 'path', d: rrect(0, 0, 1920, 720, 0), fill: '#1c1e22', fill2: '#0b0c0e', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: hatch(0, 0, 1920, 720, 7, 1), fill: '#00000000', stroke: '#ffffff07', strokeWidth: 1 });
    P.push({ type: 'path', d: hatch(0, 0, 1920, 720, 7, -1), fill: '#00000000', stroke: '#00000030', strokeWidth: 1 });
    // the hood over the top: darker, with a lit edge
    P.push({ type: 'path', d: 'M 0 0 H 1920 V 74 C 1500 74 1360 70 1250 40 C 1150 12 770 12 670 40 C 560 70 420 74 0 74 Z', fill: '#0a0b0d', fill2: '#121418', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: 'M 0 74 C 420 74 560 70 670 40 C 770 12 1150 12 1250 40 C 1360 70 1500 74 1920 74', fill: '#00000000', stroke: '#ffffff1c', strokeWidth: 1.5 });
    // left panel: a trip computer
    P.push({ type: 'path', d: rrect(108, 96, 500, 470, 22), fill: '#22252b', fill2: '#121418', gradient: 'linear', angle: 90, stroke: '#ffffff12', strokeWidth: 1.5 });
    P.push(...fadeLine(138, 150, 440, 2, '#6a707b'));
    // right panel's floor under the two rings
    P.push({ type: 'path', d: rrect(1320, 96, 492, 470, 22), fill: '#1e2126', fill2: '#111316', gradient: 'linear', angle: 90, stroke: '#ffffff0e', strokeWidth: 1.5 });
    // the bottom strip
    P.push({ type: 'path', d: rrect(0, 596, 1920, 124, 0), fill: '#0b0c0e', fill2: '#050506', gradient: 'linear', angle: 90 });
    P.push(...fadeLine(380, 596, 1160, 2, '#4a505a'));
    // the rev counter's shadow and its metal bezel (light from above)
    P.push({ type: 'path', d: circle(CX, CY, R + 14), fill: '#000000d0', glow: 26, glowColor: '#000000e0' });
    P.push({ type: 'path', d: ring(CX, CY, R - 2, R + 12), rule: 'evenodd', fill: '#e2e6ec', fill2: '#3b3f46', gradient: 'linear', angle: 90, mid: 0.45 });
    P.push({ type: 'path', d: circle(CX, CY, R + 12), fill: '#00000000', stroke: '#00000080', strokeWidth: 1.5 });
    // power and torque: dark wells with a lit rim
    [[1470, 'Power', 'power'], [1730, 'Torque', 'torque']].forEach(([x, name]) => {
        P.push({ type: 'path', d: circle(x, 372, 112), fill: '#00000090', glow: 14, glowColor: '#00000090' });
        P.push({ type: 'path', d: circle(x, 372, 104), fill: '#2a2d33', fill2: '#0a0b0d', gradient: 'radial', stroke: '#5a5f68', strokeWidth: 3 });
        P.push({ type: 'path', d: circle(x, 372, 66), fill: '#15171b', fill2: '#24272d', gradient: 'linear', angle: 90, stroke: '#00000080', strokeWidth: 2 });
        P.push(label(name, x, 228, 46, TXT));
        P.push(label('%', x, 345, 34, DIM));
    });
    // left panel's words and the clock face beside the big time
    P.push(label('Driving data', 358, 126, 52, '#ffffff'));
    P.push({ type: 'path', d: circle(178, 214, 20), fill: '#00000000', stroke: TXT, strokeWidth: 3.5 });
    P.push({ type: 'path', d: 'M 178 214 V 201 M 178 214 L 188 220 M 172 190 H 184', fill: '#00000000', stroke: TXT, strokeWidth: 3.5 });
    P.push(label('Range', 150, 292, 46, TXT, { align: 'left' }));
    P.push(label('Fuel', 150, 350, 46, TXT, { align: 'left' }));
    P.push(label('Engine', 150, 408, 46, TXT, { align: 'left' }));
    P.push({ type: 'path', d: rrect(138, 466, 440, 64, 6), fill: '#0d0e1080', stroke: '#e0251c', strokeWidth: 3 });
    P.push(label('Odometer', 156, 498, 42, TXT, { align: 'left' }));
    // the edges: coolant left, fuel right, their scales
    P.push(label('130', 34, 214, 34, RED), label('90', 34, 362, 34, TXT), label('50', 34, 508, 34, TXT), icon('coolant', 34, 440, 40, TXT));
    P.push(label('1/1', 1886, 214, 34, TXT), label('1/2', 1886, 362, 34, TXT), label('R', 1886, 508, 34, '#ff7a1a'), icon('fuel', 1886, 440, 34, TXT));
    // bottom strip icons; the top right's fuel pump
    P.push(icon('oil', 318, 650, 40, TXT), icon('coolant', 1604, 650, 40, TXT), icon('fuel', 1400, 40, 34, TXT));

    // --- the rev counter: ticks, numbers, red from the redline, needle (layers)
    P.push({ type: 'dial', value: 'rpm', x: CX, y: CY, size: 2 * R, min: 0, max: 8000, start: -113, sweep: 229, major: 1000, minor: 250, labelDiv: 1000,
        labelFrom: 1000, labelSlant: 0.2, face: '#0b0c0ff4', ring: '#00000000', ringWidth: 0, tickColor: '#ffffff', minorColor: '#c3c7cf', tickWidth: 4,
        minorWidth: 2, tickOuter: 0.975, tickLength: 0.085, minorLength: 0.045, labels: true, labelColor: '#ffffff', labelSize: 0.115, labelRadius: 0.775,
        caption: '', red: 'redline', redColor: '#c3140ef2', redInner: 0.565, redOuter: 0.885, redTickColor: '#ff2a1e', needleColor: '#ff2414', needleWidth: 7,
        needleLength: 0.965, needleTail: 0, needleTip: 0.25, needleShine: 0.3, needleInner: 0.54, needleGlow: 9, capSize: 0 });
    // shift lights: three bands inside the numbers that light up as the revs pass them
    [[5500, 6000, '#2fc84a'], [6000, 6500, '#f5a21a'], [6500, 7000, '#ff2a1e']].forEach(([a, b, c]) => {
        P.push({ type: 'arc', value: 'rpm', x: CX, y: CY, radius: r1(R * 0.62), width: r1(R * 0.1), start: r1(rpmAngle(a)), sweep: r1(rpmAngle(b) - rpmAngle(a)),
            min: a, max: b, color: c, track: '#ffffff0a' });
    });

    // --- artwork over the dial: the inner disc, its silver ring, the scale's name
    P.push({ type: 'path', d: circle(CX, CY, R * 0.53), fill: '#000000a0', glow: 12, glowColor: '#00000080' });
    P.push({ type: 'path', d: circle(CX, CY, R * 0.51), fill: '#25282e', fill2: '#08090b', gradient: 'radial', mid: 0.6 });
    P.push({ type: 'path', d: ring(CX, CY, R * 0.495, R * 0.53), rule: 'evenodd', fill: '#f0f3f7', fill2: '#6c717a', gradient: 'linear', angle: 90 });
    P.push(label('1/min x 1000', CX, CY - R * 0.6, 26, DIM, { slant: 0 }));

    // --- live readouts
    P.push({ type: 'text', value: 'unit', x: CX, y: 316, height: 28, cells: 4, align: 'center', color: TXT, font: 'proportional', upper: true });
    P.push({ type: 'text', value: 'speed', x: CX, y: 386, height: 110, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'gear', x: CX, y: 462, height: 52, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'ready', x: CX - R * 0.52, y: CY + R * 0.52, height: 26, cells: 5, align: 'center', color: TXT, font: 'proportional', upper: true });
    // left panel: the time big, range, fuel, engine state, odometer in the box
    P.push({ type: 'text', value: 'clock', x: 388, y: 214, height: 78, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'range', x: 470, y: 292, height: 46, cells: 6, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'fuelL', x: 495, y: 350, height: 46, cells: 5, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'ready', x: 470, y: 408, height: 46, cells: 6, align: 'right', color: '#ff3b30', font: 'proportional', upper: true });
    P.push({ type: 'text', value: 'odometer', x: 462, y: 498, height: 42, cells: 9, align: 'right', color: '#ffffff', font: 'proportional' });
    // power and torque rings
    [[1470, 'power'], [1730, 'torque']].forEach(([x, v]) => {
        P.push({ type: 'arc', value: v, x, y: 372, radius: 86, width: 10, start: -140, sweep: 280, color: '#e3241b', track: '#2c2f35' });
        P.push({ type: 'text', value: v, x, y: 392, height: 64, cells: 3, align: 'center', color: '#ffffff', font: 'proportional', percent: true });
    });
    // edges and bottom
    P.push({ type: 'bar', value: 'coolant', x: 74, y: 362, w: 8, h: 300, color: '#ffffff', track: '#343842', vertical: true, segments: 14, gap: 6, bend: 10, min: 50, max: 130, high: 120 });
    P.push({ type: 'bar', value: 'fuel', x: 1846, y: 362, w: 8, h: 300, color: '#ffffff', track: '#343842', vertical: true, segments: 14, gap: 6, bend: -10, low: 0.12 });
    P.push({ type: 'bar', value: 'oil', x: 227, y: 606, w: 316, h: 4, color: '#ffffff', track: '#343842' });
    P.push({ type: 'bar', value: 'coolant', x: 1706, y: 606, w: 316, h: 4, color: '#ffffff', track: '#343842' });
    P.push({ type: 'text', value: 'oil', x: 215, y: 646, height: 36, cells: 4, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'clock', x: 800, y: 650, height: 40, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'outside', x: 1128, y: 650, height: 38, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'coolant', x: 1702, y: 646, height: 36, cells: 4, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'range', x: 1478, y: 40, height: 32, cells: 7, align: 'center', color: TXT, font: 'proportional' });
    return { schema: 1, name: 'Circuit', target: 'panel', background: { top: '#1c1e22', bottom: '#0b0c0e', glow: '#00000000' }, pieces: P };
}

/* =====================================================================================================
 * Tri-dial: three round dials, a yellow rev counter in the middle
 * ===================================================================================================== */
function triDial() {
    const P = [], TXT = '#eef0f3', DIM = '#9aa0a8', RED = '#ff2a1e', YEL = '#ffc81e';
    const C = [960, 350], RC = 340;              // the rev counter
    const SL = [455, 392], SR = [1465, 392], RS = 282;   // the side dials
    const yAngle = (k) => -126 + 252 * k / 8;     // rev counter: 0 .. 8 (x 1000)

    // --- artwork behind: black, the side dials' wells, faces and rims, the right dial's fixed parts
    P.push({ type: 'path', d: rrect(0, 0, 1920, 720, 0), fill: '#000000' });
    [SL, SR].forEach(([x, y]) => {
        P.push({ type: 'path', d: circle(x, y, RS + 16), fill: '#26272a', fill2: '#050505', gradient: 'linear', angle: 90 });
        P.push({ type: 'path', d: circle(x, y, RS + 3), fill: '#000000', stroke: '#3c3e43', strokeWidth: 2 });
        P.push({ type: 'path', d: circle(x, y, RS), fill: '#17181b', fill2: '#050506', gradient: 'radial', mid: 0.7 });
    });
    // left: the speedometer's words (the readouts come later)
    P.push(label('ODO', SL[0] - 112, SL[1] + 46, 28, TXT, { align: 'left' }));
    P.push(label('Range', SL[0] - 112, SL[1] + 92, 28, TXT, { align: 'left' }));
    // right: the coolant scale on top, the Vehicle panel, its rows, the fuel scale below
    const [rx, ry] = SR;
    const cA = at(rx, ry, 212, -38), cB = at(rx, ry, 212, 38);
    P.push(label('50', cA[0], cA[1], 28, TXT), label('130', cB[0], cB[1], 28, '#ff5a4f'), icon('coolant', rx - 40, ry - 214, 30, TXT));
    P.push({ type: 'path', d: 'M ' + (rx - 150) + ' ' + (ry - 148) + ' H ' + (rx + 160) + ' L ' + (rx + 186) + ' ' + (ry - 104) + ' H ' + (rx - 150) + ' Z',
        fill: '#d9dbdf', fill2: '#6c7078', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: 'M ' + (rx - 150) + ' ' + (ry - 101) + ' H ' + (rx + 186) + ' L ' + (rx + 236) + ' ' + (ry - 101) + ' V ' + (ry - 97) + ' H ' + (rx - 150) + ' Z', fill: '#e3241b' });
    P.push(label('Vehicle', rx + 10, ry - 126, 42, '#ffffff', { glow: 3, glowColor: '#00000080' }));
    const rows = [['coolant', 'icon'], ['oil', 'icon'], ['fuel', 'icon'], ['Nm', 'text'], ['kW', 'text']];
    rows.forEach(([n, kind], i) => {
        const y = ry - 52 + i * 46;
        P.push(kind === 'icon' ? icon(n, rx - 128, y, 28, TXT) : label(n, rx - 128, y, 30, TXT));
        P.push({ type: 'path', d: 'M ' + (rx - 100) + ' ' + (y + 15) + ' H ' + (rx + 150), fill: '#00000000', stroke: '#ffffff14', strokeWidth: 1 });
    });
    const fA = at(rx, ry, 212, -142), fB = at(rx, ry, 212, 142);
    P.push(label('0', fA[0], fA[1], 28, TXT), label('4/4', fB[0], fB[1], 28, TXT), icon('fuel', rx - 70, ry + 186, 30, TXT));

    // --- the side dials' live parts
    // left: the speedometer (to the speed the settings say), its needle red from a red hub
    P.push({ type: 'dial', value: 'speed', x: SL[0], y: SL[1], size: 2 * RS, min: 0, start: -152, sweep: 176, major: 50, minor: 10, labelFrom: 50,
        labelSlant: 0.12, face: '#00000000', ring: '#00000000', ringWidth: 0, tickColor: '#ffffff', minorColor: '#d0d3d8', tickWidth: 4, minorWidth: 2,
        tickOuter: 0.95, tickLength: 0.075, minorLength: 0.04, labels: true, labelColor: '#ffffff', labelSize: 0.085, labelRadius: 0.745, caption: '', red: false,
        needleColor: '#ff2a1e', needleWidth: 6, needleLength: 0.93, needleTail: 0.1, needleTip: 0.35, needleShine: 0.2, needleInner: 0, needleGlow: 6,
        capColor: '#ff2a1e', capRim: '#7a0d08', capSize: 0.07 });
    P.push({ type: 'text', value: 'unit', x: SL[0] + 40, y: SL[1] - 150, height: 30, cells: 4, align: 'center', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'odometer', x: SL[0] + 74, y: SL[1] + 46, height: 28, cells: 9, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'range', x: SL[0] + 84, y: SL[1] + 92, height: 28, cells: 7, align: 'right', color: TXT, font: 'proportional' });
    P.push({ type: 'text', value: 'clock', x: SL[0], y: SL[1] + 160, height: 40, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    P.push({ type: 'text', value: 'outside', x: SL[0], y: SL[1] + 202, height: 32, cells: 5, align: 'center', color: TXT, font: 'proportional' });
    // right: coolant arc on top, five bars with their values, fuel arc below with the range
    P.push({ type: 'arc', value: 'coolant', x: rx, y: ry, radius: 236, width: 9, start: -45, sweep: 90, min: 50, max: 130, color: '#e8eaee', track: '#34363b', high: 115, highColor: RED });
    P.push({ type: 'text', value: 'coolant', x: rx + 30, y: ry - 214, height: 32, cells: 5, align: 'center', color: '#ffffff', font: 'proportional' });
    [['coolant', 'coolant', { min: 50, max: 130, high: 115 }], ['oil', 'oil', { min: 50, max: 150, high: 130 }], ['fuel', 'fuelL', {}], ['torque', 'torque', {}], ['power', 'power', {}]]
        .forEach(([bar, text, range], i) => {
            const y = ry - 52 + i * 46;
            P.push(Object.assign({ type: 'bar', value: bar, x: rx + 25, y, w: 250, h: 14, color: '#ffffff', track: '#3a3c41', highColor: RED, lowColor: '#ff8c1a' }, range));
            P.push({ type: 'text', value: text, x: rx + 222, y, height: 30, cells: 5, align: 'right', color: TXT, font: 'proportional' });
        });
    // (fills from the left: 0 lower left, full lower right)
    P.push({ type: 'arc', value: 'fuel', x: rx, y: ry, radius: 236, width: 9, start: 225, sweep: -90, color: '#e8eaee', track: '#34363b', low: 0.12 });
    P.push({ type: 'text', value: 'range', x: rx + 30, y: ry + 186, height: 30, cells: 7, align: 'center', color: '#ffffff', font: 'proportional' });

    // --- the rev counter's case over the side dials, and its yellow ring
    P.push({ type: 'path', d: circle(C[0], C[1], RC + 26), fill: '#000000', glow: 18, glowColor: '#000000ff' });
    P.push({ type: 'path', d: ring(C[0], C[1], RC + 4, RC + 22), rule: 'evenodd', fill: '#3a3b3f', fill2: '#0b0b0c', gradient: 'linear', angle: 90 });
    P.push({ type: 'path', d: circle(C[0], C[1], RC + 4), fill: '#060606' });
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.53, RC * 0.965, -142, 142), fill: '#ffd23a', fill2: '#e0a800', gradient: 'radial', mid: 0.55 });
    // fine circular lines in the yellow
    const lines = [];
    for (let r = RC * 0.55; r < RC * 0.96; r += 4.5) lines.push(circle(C[0], C[1], r));
    P.push({ type: 'path', d: lines.join(' '), fill: '#00000000', stroke: '#7a5a0016', strokeWidth: 1.2 });
    // the ring's ends, darker, and its outer white ticks
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.53, RC * 0.965, 118, 142), fill: '#00000000', fill2: '#00000050', gradient: 'linear', angle: 0 });
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.53, RC * 0.965, -142, -118), fill: '#00000050', fill2: '#00000000', gradient: 'linear', angle: 0 });
    // the red from 7000
    P.push({ type: 'path', d: sector(C[0], C[1], RC * 0.91, RC * 0.965, yAngle(7), yAngle(8)), fill: '#e0140e' });

    // --- the rev counter's ticks and needle (a layer); its numbers are artwork, so 7 and 8 can be red
    P.push({ type: 'dial', value: 'rpm', x: C[0], y: C[1], size: 2 * RC, min: 0, max: 8000, start: -126, sweep: 252, major: 1000, minor: 250,
        face: '#00000000', ring: '#00000000', ringWidth: 0, tickColor: '#ffffff', minorColor: '#ffffffd0', tickWidth: 5, minorWidth: 2.5, tickOuter: 0.965,
        tickLength: 0.07, minorLength: 0.035, labels: false, caption: '', red: false, needleColor: '#ff1a10', needleWidth: 6, needleLength: 0.965,
        needleTail: 0, needleTip: 0.6, needleShine: 0.2, needleInner: 0.53, needleGlow: 5, capSize: 0 });

    // --- over it: the numbers, the dark middle with its honeycomb, the speed and gear frames
    for (let k = 0; k <= 8; k++) {
        const [x, y] = at(C[0], C[1], RC * 0.78, yAngle(k));
        P.push(label(String(k), x, y, 92, k >= 7 ? '#e0140e' : '#4a4436', { slant: 0 }));
    }
    P.push({ type: 'path', d: circle(C[0], C[1], RC * 0.53), fill: '#000000c0', glow: 10, glowColor: '#00000090' });
    P.push({ type: 'path', d: circle(C[0], C[1], RC * 0.515), fill: '#1c1c1e', fill2: '#050505', gradient: 'radial', stroke: '#2e2f33', strokeWidth: 3 });
    P.push({ type: 'path', d: hexes(C[0] - 150, C[1] + 40, 300, 120, 16), fill: '#00000000', stroke: '#ffffff10', strokeWidth: 1.2 });
    P.push(label('1/min x1000', C[0], C[1] - 112, 26, DIM));
    P.push({ type: 'path', d: rrect(C[0] - 58, C[1] - 76, 116, 86, 8), fill: '#00000000', stroke: YEL, strokeWidth: 4 });
    P.push(label('km/h', C[0], C[1] + 40, 28, TXT));
    P.push({ type: 'path', d: rrect(C[0] - 74, C[1] + 196, 148, 96, 10), fill: '#2a2b2e', fill2: '#0e0e10', gradient: 'linear', angle: 90, stroke: '#b9bcc2', strokeWidth: 3 });

    // --- live: the speed in the yellow frame, the gear in its box
    P.push({ type: 'text', value: 'speed', x: C[0], y: C[1] - 32, height: 82, cells: 3, align: 'center', color: YEL, font: 'proportional' });
    P.push({ type: 'text', value: 'gear', x: C[0], y: C[1] + 244, height: 74, cells: 3, align: 'center', color: '#ffffff', font: 'proportional' });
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
