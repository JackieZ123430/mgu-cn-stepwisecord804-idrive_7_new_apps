'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * catalog.js - which media services this head unit has: read from its interface catalog (the list BMW's installer
 * checks apps against), only to show them on the Services page. Nothing is called; this only reads a file.
 *
 *   media(file?) -> { ok, why, list: [{ name, instances: [..], fields: [{ name, get, notify }], methods: [..] }] }
 *
 * Written for Node 8.
 */
const fs = require('fs');

const FILE = '/etc/oap/someip/someip-interfaces.json';
const MEDIA = /media|audio|player|entertain|music|tuner|radio|a4a|carplay|androidauto|bluetooth\.?a2dp|sound|playback|track/i;

function media(file) {
    let db;
    try { db = JSON.parse(fs.readFileSync(file || FILE, 'utf8')); } catch (e) {
        return { ok: false, why: e.code === 'ENOENT' ? 'no interface catalog here' : 'catalog not readable: ' + (e.code || e.message), list: [] };
    }
    const have = (db && db.interfaces) || {}, inst = (db && db.instanceIDs) || {};
    const list = Object.keys(have).filter((n) => MEDIA.test(n)).sort().map((n) => {
        const i = have[n] || {}, f = i.fields || {};
        return {
            name: n,
            instances: Object.keys(inst[n] || {}),
            fields: Object.keys(f).map((k) => ({ name: k, get: !!(f[k] && f[k].getter && f[k].getter.id), notify: !!(f[k] && f[k].notifier) })),
            methods: Object.keys(i.methods || {}),
        };
    });
    return { ok: true, why: '', list };
}

module.exports = { media, FILE, MEDIA };
