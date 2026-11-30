'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * demo.js - a made-up /proc for the emulator and the README's pictures (procfs.js's methods): a few services and
 * apps whose use wanders. Not the head unit's real processes: the app marks it DEMO.
 */
const HZ = 100, CORES = 4, MB = 1024 * 1024;
// name, service (or app id with app: true), share of the whole processor (%), memory (MB), threads
const LIST = [
    ['hmi', 'hmi.service', 9, 610, 64],
    ['navigation', 'navigation.service', 6, 420, 40],
    ['media-player', 'media.service', 2.5, 180, 22],
    ['satradio-tuner', 'satradio.service', 1.8, 96, 14],
    ['speech', 'speech.service', 0.6, 150, 18],
    ['bluetooth-stack', 'bluetooth.service', 0.9, 48, 9],
    ['mgu-renderd', 'mgu-renderd.service', 2.2, 70, 6],
    ['cluster-render', 'cluster-render.service', 1.1, 52, 5],
    ['systemd-journald', 'systemd-journald.service', 0.4, 24, 1],
    ['oapcontroller', 'oapcontroller.service', 0.7, 90, 12],
    ['swc_cluster', 'app', 1.4, 64, 11],
    ['swc_flex', 'app', 0.2, 48, 10],
    ['swc_tasks', 'app', 0.3, 44, 10],
    ['weather', 'app', 0.1, 40, 9],
    ['kworker/0:1', 'kernel', 0.3, 0, 1],
    ['ksoftirqd/0', 'kernel', 0.2, 0, 1],
];

class DemoProc {
    constructor() {
        this.t0 = Date.now() - 3600 * 1000;      // "booted" an hour ago
        this.list = LIST.map((r, i) => ({ pid: 300 + i * 37, name: r[0], unit: r[1], share: r[2], mb: r[3], threads: r[4], phase: i * 1.7 }));
    }
    available() { return true; }
    _s() { return (Date.now() - this.t0) / 1000; }
    /** A process's share now (%), wandering about its usual one; the navigation and the HMI with bursts. */
    _share(p, s) {
        const burst = (p.name === 'hmi' || p.name === 'navigation') && Math.sin(s / 23 + p.phase) > 0.8 ? 2.2 : 1;
        return Math.max(0, p.share * burst * (1 + 0.35 * Math.sin(s / 7 + p.phase) + 0.15 * Math.sin(s / 1.3 + p.phase)));
    }
    /** Jiffies a process has used in s seconds: its share integrated (one step a second is close enough). */
    _ticks(p, s) {
        let t = 0;
        for (let k = 0; k < s; k++) t += this._share(p, k) / 100 * HZ * CORES;
        return Math.round(t + this._share(p, s) / 100 * HZ * CORES * (s % 1));
    }
    cpu() {
        const s = this._s(), total = Math.round(s * HZ * CORES);
        const busy = this.list.reduce((a, p) => a + this._ticks(p, s), 0);
        const cores = [];
        for (let i = 0; i < CORES; i++) {
            const w = [0.34, 0.27, 0.22, 0.17][i];
            cores.push({ total: Math.round(s * HZ), idle: Math.round(s * HZ - busy * w) });
        }
        return { total, idle: total - busy, cores };
    }
    memory() {
        const used = this.list.reduce((a, p) => a + p.mb, 0) * MB + 520 * MB;
        return { total: 3800 * MB, available: 3800 * MB - used, free: 900 * MB, cached: 1200 * MB, swapTotal: 0, swapFree: 0 };
    }
    load() { const s = this._s(); return [1.4 + 0.3 * Math.sin(s / 30), 1.3, 1.2]; }
    uptime() { return this._s(); }
    pids() { return this.list.map((p) => p.pid); }
    process(pid) {
        const p = this.list.filter((x) => x.pid === pid)[0];
        if (!p) return null;
        return { pid, comm: p.name.slice(0, 15), state: 'S', ppid: p.unit === 'kernel' ? 2 : 1, ticks: this._ticks(p, this._s()),
            threads: p.threads, start: pid * 10, rss: Math.round(p.mb * MB * (1 + 0.02 * Math.sin(this._s() / 40 + p.phase))) };
    }
    about(pid) {
        const p = this.list.filter((x) => x.pid === pid)[0];
        if (!p) return { uid: null, cmdline: '', unit: null, app: null, kernel: false };
        if (p.unit === 'kernel') return { uid: 0, cmdline: '', unit: null, app: null, kernel: true };
        if (p.unit === 'app') {
            const uid = 12400 + p.pid % 50;
            return { uid, cmdline: 'node /var/opt/public/oap/oap_' + uid + '/source/javascript/app.js', unit: 'oapcontroller.service',
                app: { uid, name: p.name }, kernel: false };
        }
        return { uid: 1000, cmdline: '/usr/bin/' + p.name, unit: p.unit, app: null, kernel: false };
    }
}

module.exports = { DemoProc };
