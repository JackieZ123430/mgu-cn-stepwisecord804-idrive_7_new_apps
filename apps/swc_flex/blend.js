'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * blend.js - what to put in the tank to reach an ethanol share (the idea from Car Vitals' Fuel mix page in
 * cauliflowermossgrape/idrive7-apps; here with the share in the tank measured instead of typed in).
 *
 *   plan({ tank, nowL, nowE, target, e85, pump })
 *     tank    the tank's size, l
 *     nowL    fuel in it now, l
 *     nowE    its ethanol share now, %
 *     target  the share wanted after filling up to full, %
 *     e85     the ethanol share of the station's E85, % (often 70 - 85, lower in winter)
 *     pump    the ethanol share of its pump fuel, % (10 for E10, 5 for E5)
 *   -> { room, e85L, pumpL, result, reachable, why, e85Only, pumpOnly }
 *     room       litres that fit
 *     e85L/pumpL litres of each for the target (rounded to 0.1 l)
 *     result     the share the full tank ends at with them, %
 *     reachable  the target can be hit; else why says which way it misses
 *     e85Only    the share after filling the room with E85 only, pumpOnly with pump fuel only, %
 *
 * The arithmetic: nowL * nowE + x * e85 + (room - x) * pump = tank * target, for x litres of E85.
 */
const r1 = (x) => Math.round(x * 10) / 10;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function plan(o) {
    const tank = Number(o.tank), e85 = Number(o.e85), pump = Number(o.pump) || 0, target = Number(o.target);
    const nowL = clamp(Number(o.nowL) || 0, 0, tank > 0 ? tank : 0), nowE = clamp(Number(o.nowE) || 0, 0, 100);
    const none = { room: 0, e85L: 0, pumpL: 0, result: r1(nowE), reachable: false, e85Only: r1(nowE), pumpOnly: r1(nowE) };
    if (!(tank > 0) || !(e85 > pump)) return Object.assign(none, { why: 'check the tank size and the fuels\' ethanol shares' });
    const room = tank - nowL;
    if (room < 0.5) return Object.assign(none, { reachable: Math.abs(nowE - target) < 0.5, why: 'the tank is full' });
    const mix = (x) => (nowL * nowE + x * e85 + (room - x) * pump) / tank;
    const x = (tank * target - nowL * nowE - room * pump) / (e85 - pump);
    const reachable = x >= -0.05 && x <= room + 0.05;
    const e85L = clamp(x, 0, room);
    const result = mix(e85L);
    const why = reachable ? null
        : x < 0 ? 'too much ethanol in the tank: pump fuel alone ends at ' + Math.round(result) + ' %'
            : 'not enough room: E85 alone ends at ' + Math.round(result) + ' %';
    return { room: r1(room), e85L: r1(e85L), pumpL: r1(room - e85L), result: r1(result), reachable, why,
        e85Only: r1(mix(room)), pumpOnly: r1(mix(0)) };
}

module.exports = { plan };
