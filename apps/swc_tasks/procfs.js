'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * procfs.js - what Linux tells any process about the others, from /proc. READ ONLY: it opens files for reading
 * and nothing else (no signals, no writes, no priorities).
 *
 *   const p = new Procfs('/proc', { oap: '/var/opt/public/oap' })
 *   p.available()        /proc/stat can be read (false on a computer without /proc: the app's demo then)
 *   p.cpu()              { total, idle, cores: [{ total, idle }] }   jiffies since boot (all cores together, then each)
 *   p.memory()           { total, available, free, cached, swapTotal, swapFree }   bytes
 *   p.load()             [1, 5, 15 minutes] load average
 *   p.uptime()           seconds since boot
 *   p.pids()             the processes' numbers
 *   p.process(pid)       { pid, comm, state, ppid, ticks, threads, start, rss } from /proc/<pid>/stat (null: gone)
 *   p.about(pid)         { uid, cmdline, unit, app } that don't change in a process's life (read once per process):
 *                        unit is its systemd service (cgroup), app the app platform's app it is (its uid, or an
 *                        oap_<uid> path in its command line)
 *
 * The app platform's apps all run under one service (oapcontroller), each with its own user id (12201 up); their
 * names come from oap_12201/security/uids.txt ("uid=app id") or the app's own package.json, where this app may read
 * them, else "app <uid>".
 *
 * Every read can fail (a process ended, a file this app may not read): it then gives null, it never throws.
 */
const fs = require('fs');
const path = require('path');

const PAGE = 4096;                       // bytes a page (ARM and x86 Linux, the head unit's)
const OAP_UIDS = [12201, 12999];         // the app platform's user ids
const UNIT = /([^/]+\.(?:service|scope))$/;

function read(file) {
    try { return fs.readFileSync(file, 'latin1'); } catch (e) { return null; }
}
const int = (s) => { const n = parseInt(s, 10); return isFinite(n) ? n : 0; };

/** The systemd unit a process belongs to, from its /proc/<pid>/cgroup ("4:cpu:/system.slice/x.service"). */
function unitOf(cgroup) {
    if (!cgroup) return null;
    let found = null;
    cgroup.split('\n').forEach((line) => {
        const p = line.split(':').slice(2).join(':');
        if (!p) return;
        // the deepest .service or .scope in the path (a user session's scope, a service's own)
        const parts = p.split('/').filter(Boolean);
        for (let i = parts.length - 1; i >= 0; i--) {
            const m = UNIT.exec(parts[i]);
            if (m) { if (!found || /name=systemd|^0::/.test(line)) found = m[1]; break; }
        }
    });
    return found;
}

/** /proc/<pid>/stat: the name in brackets may hold spaces and brackets, so the fields count from its last ')'. */
function parseStat(text, pid) {
    if (!text) return null;
    const a = text.indexOf('('), b = text.lastIndexOf(')');
    if (a < 0 || b < a) return null;
    const f = text.slice(b + 2).trim().split(/\s+/);
    if (f.length < 22) return null;
    return {
        pid, comm: text.slice(a + 1, b), state: f[0], ppid: int(f[1]),
        ticks: int(f[11]) + int(f[12]),           // utime + stime
        threads: int(f[17]), start: int(f[19]), rss: int(f[21]) * PAGE,
    };
}

function parseCpu(text) {
    if (!text) return null;
    const out = { total: 0, idle: 0, cores: [] };
    text.split('\n').forEach((line) => {
        const m = /^cpu(\d*)\s+(.*)$/.exec(line);
        if (!m) return;
        const v = m[2].trim().split(/\s+/).map(int);
        // user nice system idle iowait irq softirq steal (guest is counted in user already)
        const total = v.slice(0, 8).reduce((s, x) => s + x, 0), idle = (v[3] || 0) + (v[4] || 0);
        if (m[1] === '') { out.total = total; out.idle = idle; } else out.cores[int(m[1])] = { total, idle };
    });
    out.cores = out.cores.filter(Boolean);
    return out.total ? out : null;
}

function parseMem(text) {
    if (!text) return null;
    const kb = {};
    text.split('\n').forEach((line) => {
        const m = /^(\w+):\s+(\d+)/.exec(line);
        if (m) kb[m[1]] = int(m[2]) * 1024;
    });
    if (!kb.MemTotal) return null;
    const cached = (kb.Cached || 0) + (kb.Buffers || 0) + (kb.SReclaimable || 0);
    return {
        total: kb.MemTotal, free: kb.MemFree || 0, cached,
        // MemAvailable is the kernel's own guess (3.14 on); older kernels: free + caches
        available: kb.MemAvailable !== undefined ? kb.MemAvailable : (kb.MemFree || 0) + cached,
        swapTotal: kb.SwapTotal || 0, swapFree: kb.SwapFree || 0,
    };
}

class Procfs {
    constructor(root, opts) {
        this.root = root || '/proc';
        this.oap = (opts && opts.oap) || '/var/opt/public/oap';
        this.names = null;                   // uid -> app id, from uids.txt (read once, again when one is missing)
        this.namesAt = 0;
    }
    _p() { return path.join.apply(path, [this.root].concat(Array.prototype.slice.call(arguments).map(String))); }

    available() { return !!this.cpu(); }
    cpu() { return parseCpu(read(this._p('stat'))); }
    memory() { return parseMem(read(this._p('meminfo'))); }
    load() {
        const t = read(this._p('loadavg'));
        return t ? t.trim().split(/\s+/).slice(0, 3).map(Number) : null;
    }
    uptime() {
        const t = read(this._p('uptime'));
        return t ? Number(t.trim().split(/\s+/)[0]) : null;
    }
    pids() {
        try { return fs.readdirSync(this.root).filter((d) => /^\d+$/.test(d)).map(Number); } catch (e) { return []; }
    }
    process(pid) { return parseStat(read(this._p(pid, 'stat')), pid); }

    about(pid, comm) {
        const status = read(this._p(pid, 'status'));
        const m = status && /^Uid:\s+(\d+)/m.exec(status);
        const uid = m ? int(m[1]) : null;
        const raw = read(this._p(pid, 'cmdline'));
        const cmdline = raw ? raw.replace(/\0+$/, '').split('\0').join(' ') : '';
        const unit = unitOf(read(this._p(pid, 'cgroup')));
        // an app platform's app: its own user id, or its folder in the command line
        const om = /\boap_(\d{5})\b/.exec(cmdline);
        let appUid = om ? int(om[1]) : null;
        if (appUid === null && uid !== null && uid > OAP_UIDS[0] && uid <= OAP_UIDS[1]) appUid = uid;
        const app = appUid !== null && appUid !== OAP_UIDS[0] ? { uid: appUid, name: this.appName(appUid) } : null;
        return { uid, cmdline, unit, app, kernel: !raw && pid !== 1 };
    }

    /** An app platform app's id: from uids.txt, else its package.json, else null. */
    appName(uid) {
        if (!this.names || (!this.names[uid] && Date.now() - this.namesAt > 60000)) {
            this.names = {}; this.namesAt = Date.now();
            const t = read(path.join(this.oap, 'oap_12201', 'security', 'uids.txt'));
            if (t) t.split(/\r?\n/).forEach((l) => { const m = /^(\d+)=(.+)$/.exec(l.trim()); if (m) this.names[int(m[1])] = m[2]; });
        }
        if (this.names[uid]) return this.names[uid];
        const pkg = read(path.join(this.oap, 'oap_' + uid, 'source', 'package.json'));
        if (pkg) {
            try { const j = JSON.parse(pkg); if (j && j.name) return (this.names[uid] = String(j.name)); } catch (e) { /* not JSON */ }
        }
        return null;
    }
}

module.exports = { Procfs, parseStat, parseCpu, parseMem, unitOf, PAGE };
