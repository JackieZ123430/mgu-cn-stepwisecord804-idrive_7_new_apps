'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * lyrics.js - a song's lyrics: from the cache on the head unit, else from LRCLIB (lrclib.net: a free, open
 * database of synced lyrics, no account or key), then kept in the cache.
 *
 *   const L = new Lyrics({ dir, get?, log?, now? })
 *   await L.find({ title, artist, album, duration })
 *       -> { state: 'synced' | 'plain' | 'instrumental' | 'none' | 'error', lines, source, why }
 *          lines: lrc.js lines (synced: times from the lyrics; plain: no times, the page spreads them)
 *   L.net   { ok, at, why }: the last request to LRCLIB, for the Song page
 *   uplink(opts?) -> the Store's internet uplink (mgu-uplink) as the Song page says it: { installed, state, device, why }
 *
 * The internet: through the Store's internet uplink (mgu-uplink: a phone's hotspot over Wi-Fi, an Android phone's
 * USB tethering, an iPhone, a USB LTE stick), which lets this app out because app.json says "internet": true. The
 * head unit's own name lookup doesn't reach the internet, so lrclib.net is looked up through the DNS servers of
 * the uplink's lease (<data>/uplink.json, which mgu-uplink writes for the app while online), then connected to by
 * its address, with its name for the certificate. Without a lease: the head unit's own lookup (it may have
 * internet of its own).
 *
 * What goes out: only the song's title, artist, album and length, to lrclib.net, once per song (then the cache;
 * a song not found is asked again after a day). Nothing about the car or the driver; a generic User-Agent.
 * Lyrics are kept only on the head unit, never in this repository.
 *
 * Written for Node 8.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const querystring = require('querystring');
const lrc = require('./lrc');

const HOST = 'lrclib.net';
const UA = 'Karaoke/0.1 (iDrive 7 head-unit app)';
const TIMEOUT_MS = 8000;
const RETRY_MISS_MS = 24 * 3600 * 1000;
const RETRY_ERROR_MS = 60 * 1000;

const UPLINK_STATUS = '/run/mgu-uplink/status.json';

/** The uplink's lease for this app ({ dns: [...], ... }), or null: not installed, offline, or not let out. */
function lease(dataDir) {
    try { const l = JSON.parse(fs.readFileSync(path.join(dataDir, 'uplink.json'), 'utf8')); return l && Array.isArray(l.dns) && l.dns.length ? l : null; } catch (e) { return null; }
}

/** lrclib.net's address: through the lease's DNS servers when there is a lease, else the head unit's lookup. */
function resolve(dataDir) {
    const dns = require('dns');
    const l = dataDir ? lease(dataDir) : null;
    return new Promise((res, rej) => {
        if (l && dns.Resolver) {
            const r = new dns.Resolver();
            try { r.setServers(l.dns); } catch (e) { return rej(e); }
            return r.resolve4(HOST, (e, a) => (e ? rej(e) : res(a[0])));
        }
        dns.lookup(HOST, 4, (e, a) => (e ? rej(e) : res(a)));
    });
}

/** GET https://lrclib.net<p> -> { status, body } (Node's https; tests pass their own). */
function httpsGet(p, dataDir) {
    const https = require('https');
    return resolve(dataDir).then((ip) => new Promise((resolve, reject) => {
        const req = https.get({ host: ip, servername: HOST, path: p, headers: { Host: HOST, 'User-Agent': UA, Accept: 'application/json' } }, (res) => {
            const chunks = [];
            let size = 0;
            res.on('data', (c) => { size += c.length; if (size < 512 * 1024) chunks.push(c); });
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
        });
        req.setTimeout(TIMEOUT_MS, () => req.abort());
        req.on('error', reject);
    }));
}

/** The Store's internet uplink, for the Song page: { installed, state, device, why }. */
function uplink(opts) {
    const file = (opts && opts.status) || UPLINK_STATUS;
    let st;
    try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        return { installed: false, state: null, device: '', why: 'not installed (the Store: Internet uplink)' };
    }
    const d = st && st.device;
    const kinds = { wifi: 'Wi-Fi', usb: 'USB adapter', usbecm: 'LTE stick', rndis: 'phone over USB', ncm: 'phone over USB', iphone: 'iPhone', netdev: 'network' };
    return { installed: true, state: (st && st.state) || 'unknown', device: d ? (kinds[d.kind] || d.kind) + (d.name ? ' (' + d.name + ')' : '') : '', why: (st && st.error) || '' };
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s*[([].*?(remaster|live|version|edit|mono|stereo|explicit|feat\.?|ft\.?)[^)\]]*[)\]]/g, '')
    .replace(/[^a-z0-9À-ɏЀ-ӿ぀-ヿ一-鿿]+/g, ' ').trim();

class Lyrics {
    constructor(opts) {
        this.dir = opts.dir;
        this.get = opts.get || ((p) => httpsGet(p, opts.dataDir));
        this.log = opts.log || null;
        this.now = opts.now || Date.now;
        this.net = { ok: null, at: 0, why: '' };
        this.misses = {};       // key -> when a failed request may be tried again (this run)
        try { fs.mkdirSync(this.dir); } catch (e) { /* there already */ }
    }
    keyOf(song) { return norm(song.artist) + '|' + norm(song.title); }
    file(key) { return path.join(this.dir, crypto.createHash('sha1').update(key).digest('hex').slice(0, 16) + '.json'); }

    load(key) {
        try { const c = JSON.parse(fs.readFileSync(this.file(key), 'utf8')); return c && c.key === key ? c : null; } catch (e) { return null; }
    }
    save(key, rec) {
        try { fs.writeFileSync(this.file(key), JSON.stringify(Object.assign({ key, at: this.now() }, rec))); } catch (e) { if (this.log) this.log.warn('lyrics cache: ' + e); }
    }

    /** a record ({ synced, plain, instrumental }) as what the page shows */
    shape(rec, source, song) {
        if (rec.instrumental) return { state: 'instrumental', lines: [], source };
        if (rec.synced && lrc.looksSynced(rec.synced)) {
            const p = lrc.parse(rec.synced);
            if (p.lines.length) return { state: 'synced', lines: p.lines, source };
        }
        if (rec.plain) {
            const p = lrc.plain(rec.plain);
            if (p.lines.length) return { state: 'plain', lines: p.lines, source, duration: rec.duration || (song && song.duration) || null };
        }
        return { state: 'none', lines: [], source, why: 'no lyrics for this song' };
    }

    async ask(p) {
        try {
            const r = await this.get(p);
            this.net = { ok: true, at: this.now(), why: 'HTTP ' + r.status };
            return r;
        } catch (e) {
            this.net = { ok: false, at: this.now(), why: String((e && (e.code || e.message)) || e) };
            throw e;
        }
    }

    async find(song) {
        if (!song || !song.title) return { state: 'none', lines: [], why: 'no song' };
        const key = this.keyOf(song);
        const cached = this.load(key);
        if (cached && (cached.found || this.now() - cached.at < RETRY_MISS_MS)) return this.shape(cached, 'cache', song);
        if (this.misses[key] && this.now() < this.misses[key]) return { state: 'error', lines: [], why: this.net.why || 'LRCLIB not reached' };
        try {
            const q = { track_name: song.title, artist_name: song.artist || '' };
            if (song.album) q.album_name = song.album;
            if (song.duration > 0) q.duration = Math.round(song.duration);
            let hit = null;
            const r = await this.ask('/api/get?' + querystring.stringify(q));
            if (r.status === 200) hit = JSON.parse(r.body);
            else if (r.status !== 404) throw new Error('LRCLIB answered HTTP ' + r.status);
            if (!hit || (!hit.syncedLyrics && !hit.instrumental)) {
                // not that exact song (album or length differ): the closest in a search
                const s = await this.ask('/api/search?' + querystring.stringify({ track_name: song.title, artist_name: song.artist || '' }));
                const list = s.status === 200 ? JSON.parse(s.body) : [];
                hit = best(Array.isArray(list) ? list : [], song) || hit;
            }
            const rec = hit ? { found: true, synced: hit.syncedLyrics || '', plain: hit.plainLyrics || '', instrumental: !!hit.instrumental, duration: hit.duration || null }
                : { found: false };
            this.save(key, rec);
            return this.shape(rec, 'LRCLIB', song);
        } catch (e) {
            this.misses[key] = this.now() + RETRY_ERROR_MS;
            if (this.log) this.log.warn('lyrics: ' + ((e && e.message) || e));
            return { state: 'error', lines: [], why: this.net.ok === false ? 'no internet from the head unit (' + this.net.why + ')' : String((e && e.message) || e) };
        }
    }
}

/** The search result for this song: same artist and title, synced first, then the closest length. */
function best(list, song) {
    const t = norm(song.title), a = norm(song.artist);
    const same = list.filter((x) => norm(x.trackName) === t && (!a || norm(x.artistName) === a));
    if (!same.length) return null;
    const score = (x) => (x.syncedLyrics ? 0 : 1000) + (song.duration > 0 && x.duration ? Math.abs(x.duration - song.duration) : 500);
    return same.slice().sort((x, y) => score(x) - score(y))[0];
}

module.exports = { Lyrics, best, norm, uplink, lease, HOST, UA };
