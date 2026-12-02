'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * nowplaying.js - what the car is playing, from the head unit's media state, and where in the song it is.
 *
 * The media state's layout isn't documented and hasn't been seen on a car yet, so read() takes what it is given
 * apart without knowing it: every string and number in it (nested objects, arrays of { type, value } items),
 * then picks the title, artist, album, length, position and whether it plays by the names they come under.
 *
 *   read(meta) -> { title, artist, album, duration, position, playing, fields }
 *       duration, position: seconds or null; playing: true / false / null (not said); fields: every value found,
 *       'path: value', for the Song page (what the car sent, so a layout the picks miss can be fixed)
 *   new SongClock(now)
 *       .update(info)   the media state again: a new song starts the clock at 0 (or at the position it gives)
 *       .seconds()      where in the song it is now, with the nudge
 *       .nudge(ds)      lyrics later (+) or earlier (-) for this song; .restart() the song from 0 now
 *       .key            'artist|title' of the song, or ''
 *
 * Written for Node 8.
 */
const TITLE = /^(title|track_?title|song_?title|track_?name|song_?name|name|track|song)$/i;
const ARTIST = /^(artist|artist_?name|performer|interpret|singer|band)$/i;
const ALBUM = /^(album|album_?name|album_?title)$/i;
const DURATION = /^(duration|length|total_?time|track_?length|track_?duration|play_?length|total)$/i;
const POSITION = /^(position|elapsed|elapsed_?time|progress|play_?time|current_?time|current_?position|playback_?position|time)$/i;
const STATE = /^(state|status|play_?state|play_?status|playback_?state|playing|is_?playing)$/i;

/** Every leaf value: [{ path, key, value }]. Items like { type: 'TITLE', value: 'x' } give key 'TITLE'. */
function leaves(x, out, pathNow, depth) {
    out = out || []; pathNow = pathNow || ''; depth = depth || 0;
    if (x === null || x === undefined || depth > 5 || out.length > 200) return out;
    if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') {
        out.push({ path: pathNow, key: pathNow.split('.').pop().replace(/\[\d+\]$/, ''), value: x });
        return out;
    }
    if (Buffer.isBuffer(x)) return out;
    if (Array.isArray(x)) {
        x.forEach((v, i) => {
            const pair = pairOf(v);
            if (pair) out.push({ path: pathNow + '[' + i + ']', key: pair.key, value: pair.value });
            else leaves(v, out, pathNow + '[' + i + ']', depth + 1);
        });
        return out;
    }
    if (typeof x === 'object') Object.keys(x).forEach((k) => leaves(x[k], out, pathNow ? pathNow + '.' + k : k, depth + 1));
    return out;
}

/** { type|kind|id|key|tag: 'TITLE', value|text|data|string: 'x' } -> { key: 'TITLE', value: 'x' } */
function pairOf(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const ks = Object.keys(v);
    const k = ks.filter((n) => /^(type|kind|id|key|tag|attribute|field)$/i.test(n) && typeof v[n] === 'string')[0];
    const val = ks.filter((n) => /^(value|text|data|string|content)$/i.test(n) && (typeof v[n] === 'string' || typeof v[n] === 'number'))[0];
    // (METADATA_TITLE, MEDIA_ARTIST: the name without its prefix)
    return k && val ? { key: v[k].replace(/^(METADATA|META|MEDIA|TYPE|INFO)_/i, ''), value: v[val] } : null;
}

const pick = (ls, re, type) => ls.filter((l) => re.test(l.key) && typeof l.value === type && (type !== 'string' || l.value.trim()))[0];

/** A time as the car may give it: seconds, or milliseconds when larger than any song (over 3 h as seconds). */
function seconds(v, hintMs) {
    if (typeof v !== 'number' || !isFinite(v) || v < 0) return null;
    return hintMs || v > 3 * 3600 ? v / 1000 : v;
}

function read(meta) {
    const ls = leaves(meta);
    const str = (re) => { const l = pick(ls, re, 'string'); return l ? l.value.trim() : ''; };
    const dl = pick(ls, DURATION, 'number'), pl = pick(ls, POSITION, 'number');
    const ms = !!(dl && dl.value > 3 * 3600) || /ms|milli/i.test((dl && dl.path) || '');
    const st = ls.filter((l) => STATE.test(l.key))[0];
    let playing = null;
    if (st) {
        if (typeof st.value === 'boolean') playing = st.value;
        else if (/PAUS|STOP|IDLE|INACTIVE/i.test(String(st.value))) playing = false;
        else if (/PLAY|ACTIVE|RUN/i.test(String(st.value))) playing = true;
    }
    return {
        title: str(TITLE), artist: str(ARTIST), album: str(ALBUM),
        duration: dl ? seconds(dl.value, ms) : null,
        position: pl ? seconds(pl.value, ms) : null,
        playing,
        fields: ls.slice(0, 40).map((l) => l.path + ': ' + (typeof l.value === 'string' ? JSON.stringify(l.value.slice(0, 60)) : l.value)),
    };
}

class SongClock {
    constructor(now) {
        this.now = now || Date.now;
        this.key = '';
        this.info = null;
        this.base = 0;          // the song's seconds at baseAt
        this.baseAt = this.now();
        this.rate = 1;          // 0 while paused
        this.shift = 0;         // the nudge for this song
        this.fromCar = false;   // the car gave a position
    }
    update(info) {
        const key = info && info.title ? (info.artist || '') + '|' + info.title : '';
        const now = this.now();
        if (key !== this.key) {
            this.key = key;
            this.shift = 0;
            this.base = info && info.position !== null && info.position !== undefined ? info.position : 0;
            this.baseAt = now;
        } else if (info && info.position !== null && info.position !== undefined) {
            this.base = info.position; this.baseAt = now;
        } else if (info && info.playing !== null && (info.playing ? 1 : 0) !== this.rate) {
            this.base = this.raw(); this.baseAt = now;           // paused or playing again: keep where it was
        }
        this.fromCar = !!(info && info.position !== null && info.position !== undefined);
        this.rate = info && info.playing === false ? 0 : 1;
        this.info = info;
        return this;
    }
    raw() { return this.base + this.rate * (this.now() - this.baseAt) / 1000; }
    seconds() { return this.raw() + this.shift; }
    nudge(ds) { this.shift = Math.round((this.shift + ds) * 10) / 10; }
    restart() { this.base = 0; this.baseAt = this.now(); this.shift = 0; }
}

module.exports = { read, leaves, SongClock };
