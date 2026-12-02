'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * lrc.js - synced lyrics in the LRC format, and which line is sung when.
 *
 *   parse(text) -> { lines: [{ t, end, text }], offset }   lines with a time, in time order (seconds);
 *                  a line with two stamps ([00:12.00][01:30.00]chorus) is there twice; [offset:+/-ms] applied;
 *                  word stamps of enhanced LRC (<00:12.30>) taken out of the text; empty lines kept (a pause)
 *   plain(text) -> { lines: [{ text }] }                   lyrics without times (one entry per non-empty line)
 *   at(lines, s) -> index of the line sung at s seconds (-1 before the first)
 *   spread(lines, duration) -> the plain lines given times spread over the song (shown as approximate)
 *
 * Written for Node 8.
 */
const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;
const TAG = /^\[([a-z]+):(.*)\]\s*$/i;

function frac(s) { return s ? Number(s) / Math.pow(10, s.length) : 0; }

function parse(text) {
    const out = [];
    let offset = 0;
    String(text || '').split(/\r?\n/).forEach((raw) => {
        const row = raw.trim();
        const tag = row.match(TAG);
        if (tag && !/^\d/.test(tag[1])) {
            if (tag[1].toLowerCase() === 'offset' && /^[+-]?\d+$/.test(tag[2].trim())) offset = Number(tag[2].trim()) / 1000;
            return;
        }
        const times = [];
        let m, last = 0;
        STAMP.lastIndex = 0;
        while ((m = STAMP.exec(row)) && m.index === last) {
            times.push(Number(m[1]) * 60 + Number(m[2]) + frac(m[3]));
            last = STAMP.lastIndex;
        }
        if (!times.length) return;
        const words = row.slice(last).replace(WORD, '').replace(/\s+/g, ' ').trim();
        times.forEach((t) => out.push({ t, text: words }));
    });
    // [offset:+500] means the lyrics come 0.5 s earlier
    out.forEach((l) => { l.t = Math.max(0, l.t - offset); });
    out.sort((a, b) => a.t - b.t);
    out.forEach((l, i) => { l.end = i + 1 < out.length ? out[i + 1].t : l.t + 5; });
    return { lines: out, offset };
}

function plain(text) {
    return { lines: String(text || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s).map((s) => ({ text: s })) };
}

function at(lines, s) {
    let lo = 0, hi = lines.length - 1, found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lines[mid].t <= s) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
}

/** Plain lyrics over a song of `duration` seconds: the first ~8 % and the last ~5 % left out (intro, outro). */
function spread(lines, duration) {
    const n = lines.length;
    if (!n || !(duration > 0)) return [];
    const a = duration * 0.08, b = duration * 0.95, step = (b - a) / n;
    return lines.map((l, i) => ({ t: a + i * step, end: a + (i + 1) * step, text: l.text }));
}

/** Does the text look like LRC (a line starting with a time stamp)? */
function looksSynced(text) { return /^\s*\[\d{1,3}:\d{1,2}([.:]\d{1,3})?\]/m.test(String(text || '')); }

module.exports = { parse, plain, at, spread, looksSynced };
