'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * sampler.js - CPU and memory per process and per service, from two looks at /proc (procfs.js) a few seconds apart.
 *
 *   const s = new Sampler(procfs, { history: 600, ownUid })
 *   s.sample(now)  one look; returns s.snap (null without /proc)
 *   s.snap         { at, since, samples, cpu, cores: [%], mem, load, uptime, procs: [...], groups: [...], hidden,
 *                    own: { cpu, ms } }
 *   s.history      [{ at, cpu, mem }] the processor's and the memory's use, oldest first
 *   s.reset()      forget the averages and peaks (start watching again)
 *
 * Percentages are of the WHOLE processor (all its cores together: the processes' together and idle make 100 %), so
 * a process using one core of four in full shows 25 %. "now" is since the look before; "average" since the app first
 * saw it (or since Reset), counting the time between looks (screen closed) too; "peak" the highest "now".
 *
 * A group is what one would turn off as a whole: an app of the app platform (they all run under oapcontroller, each
 * its own user), the kernel's own threads, a systemd service, or else the process itself. A group's average keeps
 * the CPU of its processes that have ended since.
 */
const path = require('path');

// the programs that run others: their name is the script's ("node app.js" is app.js)
const RUNNERS = ['node', 'nodejs', 'python', 'python2', 'python3', 'sh', 'bash', 'ash', 'dash', 'busybox', 'java', 'lua', 'perl'];

/** A process's name to show: its app, [kernel thread], its program (and script), or its short name. */
function nameOf(p, about) {
    if (about.app) return about.app.name || 'app ' + about.app.uid;
    if (about.kernel) return '[' + p.comm + ']';
    const args = about.cmdline ? about.cmdline.split(' ').filter(Boolean) : [];
    if (!args.length) return p.comm;
    let n = path.basename(args[0]).replace(/:$/, '');
    if (RUNNERS.indexOf(n) >= 0) {
        // (sh -c "...": a command, not a script)
        const script = args.indexOf('-c') > 0 ? null : args.slice(1).filter((a) => a[0] !== '-')[0];
        if (script) n += ' ' + path.basename(script);
    }
    return n || p.comm;
}
/** The group a process belongs to: { key, name, kind: 'app' | 'kernel' | 'service' | 'process' } */
function groupOf(p, about, name) {
    if (about.app) return { key: 'app:' + about.app.uid, name, kind: 'app' };
    if (about.kernel) return { key: 'kernel', name: 'Kernel threads', kind: 'kernel' };
    if (about.unit) {
        const u = about.unit.replace(/\.service$/, '');
        return { key: 'unit:' + about.unit, name: u, kind: /\.scope$/.test(about.unit) ? 'process' : 'service' };
    }
    return { key: 'proc:' + name, name, kind: 'process' };
}

const pct = (ticks, total) => (total > 0 ? Math.max(0, Math.min(100, ticks / total * 100)) : null);

class Sampler {
    constructor(proc, opts) {
        this.proc = proc;
        this.keep = (opts && opts.history) || 600;
        this.ownUid = opts && opts.ownUid !== undefined ? opts.ownUid : (process.getuid ? process.getuid() : null);
        this.reset();
        this.history = [];
        this.lastCpu = null;
        this.lastAt = 0;
        this.ownLast = null;
    }

    reset() {
        this.procs = new Map();      // pid:start -> entry
        this.groups = new Map();     // key -> { key, name, kind, acc, total0, peak, members }
        this.since = null;           // when watching started
        this.total0 = null;          // the processor's jiffies then, and its busy ones
        this.busy0 = null;
        this.samples = 0;
        this.snap = null;
    }

    sample(now) {
        now = now || Date.now();
        const t0 = Date.now(), own0 = process.cpuUsage ? process.cpuUsage() : null;
        const cpu = this.proc.cpu();
        if (!cpu) { this.snap = null; return null; }
        const prev = this.lastCpu, dTotal = prev ? cpu.total - prev.total : 0;
        // a look long after the one before (the screen was closed): no "now" from it, the averages still count it
        const fresh = prev && dTotal > 0 && (!this.interval || now - this.lastAt < Math.max(3 * this.interval, 4000));
        if (this.since === null) { this.since = now; this.total0 = cpu.total; this.busy0 = cpu.total - cpu.idle; }

        const seen = new Set(), procs = [];
        this.proc.pids().forEach((pid) => {
            const p = this.proc.process(pid);
            if (!p) return;
            const key = pid + ':' + p.start;
            seen.add(key);
            let e = this.procs.get(key);
            if (!e) {
                const about = this.proc.about(pid, p.comm);
                const name = nameOf(p, about), g = groupOf(p, about, name);
                e = { key, pid, name, about, group: g.key, ticks0: p.ticks, total0: prev ? prev.total : cpu.total, ticks: p.ticks, peak: null };
                // a process seen for the first time after the first look started since: what it used counts from 0
                if (prev && this.samples > 0) { e.ticks0 = 0; e.ticks = 0; e.total0 = prev.total; e.born = true; }
                this.procs.set(key, e);
                let gr = this.groups.get(g.key);
                if (!gr) this.groups.set(g.key, gr = { key: g.key, name: g.name, kind: g.kind, acc: 0, total0: e.total0, peak: null });
                // (an app's name may arrive later: uids.txt read again)
                if (g.kind === 'app' && about.app.name) gr.name = g.name;
            }
            const d = Math.max(0, p.ticks - e.ticks);
            e.ticks = p.ticks;
            e.now = fresh ? pct(d, dTotal) : null;
            if (e.now !== null && (e.peak === null || e.now > e.peak)) e.peak = e.now;
            e.avg = pct(p.ticks - e.ticks0, cpu.total - e.total0);
            e.rss = p.rss; e.threads = p.threads; e.state = p.state; e.ppid = p.ppid; e.start = p.start;
            const gr = this.groups.get(e.group);
            gr.acc += d;
            procs.push(e);
        });
        this.procs.forEach((e, k) => { if (!seen.has(k)) this.procs.delete(k); });

        // groups: the sums of their processes now, their averages from all they used while watched
        const sums = new Map();
        procs.forEach((e) => {
            let s = sums.get(e.group);
            if (!s) sums.set(e.group, s = { now: fresh ? 0 : null, rss: 0, count: 0, threads: 0, pids: [] });
            if (fresh && e.now !== null) s.now += e.now;
            s.rss += e.rss; s.count++; s.threads += e.threads; s.pids.push(e.pid);
        });
        const groups = [];
        this.groups.forEach((g) => {
            const s = sums.get(g.key) || { now: fresh ? 0 : null, rss: 0, count: 0, threads: 0, pids: [] };
            const nowPct = s.now === null ? null : Math.min(100, s.now);
            if (nowPct !== null && (g.peak === null || nowPct > g.peak)) g.peak = nowPct;
            groups.push({ key: g.key, name: g.name, kind: g.kind, now: nowPct, avg: pct(g.acc, cpu.total - g.total0), peak: g.peak,
                rss: s.rss, count: s.count, threads: s.threads, pids: s.pids, ended: s.count === 0 });
        });

        const cores = prev ? cpu.cores.map((c, i) => {
            const p = prev.cores[i];
            return p && c.total > p.total ? pct((c.total - p.total) - (c.idle - p.idle), c.total - p.total) : null;
        }) : cpu.cores.map(() => null);
        const busyNow = fresh ? pct(dTotal - (cpu.idle - prev.idle), dTotal) : null;
        const mem = this.proc.memory();
        // the head unit may hide other users' processes from apps (mounted with hidepid): then only this app's show
        const others = procs.filter((e) => e.about.uid !== null && e.about.uid !== this.ownUid).length;
        this.samples++;
        if (prev) this.interval = now - this.lastAt;
        this.lastCpu = cpu; this.lastAt = now;

        if (busyNow !== null) {
            this.history.push({ at: now, cpu: busyNow, mem: mem ? (1 - mem.available / mem.total) * 100 : null });
            if (this.history.length > this.keep) this.history.splice(0, this.history.length - this.keep);
        }
        // what this app's own looking costs: its CPU between looks (of the whole processor), and this look's time
        const ownNow = process.cpuUsage ? process.cpuUsage() : null, ncpu = Math.max(1, cpu.cores.length);
        let ownPct = null;
        if (this.ownLast && ownNow && now > this.ownLast.at) {
            const us = (ownNow.user + ownNow.system) - (this.ownLast.u.user + this.ownLast.u.system);
            ownPct = Math.max(0, us / ((now - this.ownLast.at) * 1000 * ncpu) * 100);
        }
        if (own0) this.ownLast = { at: now, u: ownNow };

        this.snap = {
            at: now, since: this.since, samples: this.samples, fresh: !!fresh,
            cpu: busyNow, avg: pct((cpu.total - cpu.idle) - this.busy0, cpu.total - this.total0), cores,
            mem, load: this.proc.load(), uptime: this.proc.uptime(),
            procs, groups, threads: procs.reduce((s, e) => s + e.threads, 0),
            hidden: procs.length > 0 && others === 0,
            own: { cpu: ownPct, ms: Date.now() - t0 },
        };
        return this.snap;
    }
}

/** procs or groups sorted: by 'now' (CPU now, then average), 'avg', or 'mem'. */
function sorted(list, by) {
    const v = (x) => (x === null || x === undefined ? -1 : x);
    const f = by === 'mem' ? (a, b) => b.rss - a.rss
        : by === 'avg' ? (a, b) => v(b.avg) - v(a.avg) || v(b.now) - v(a.now)
            : (a, b) => v(b.now) - v(a.now) || v(b.avg) - v(a.avg);
    return list.slice().sort((a, b) => f(a, b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

module.exports = { Sampler, sorted, nameOf, groupOf };
