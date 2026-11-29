'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Task Manager (apps/swc_tasks): reading /proc and the sums, against a made-up /proc in a temporary folder.
 *
 *   node tests/test_tasks.js
 *
 * Written for Node 8 (no optional chaining, no fs recursive mkdir).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const APP = path.resolve(__dirname, '..', 'apps', 'swc_tasks');
const { Procfs, parseStat, parseCpu, parseMem, unitOf, PAGE } = require(path.join(APP, 'procfs'));
const { Sampler, sorted } = require(path.join(APP, 'sampler'));
const { DemoProc } = require(path.join(APP, 'demo'));

let failures = 0;
function check(name, fn) {
    try { fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
function eq(a, b, what) { if (a !== b) throw new Error((what || 'value') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function near(a, b, what) { if (!(Math.abs(a - b) < 1e-6)) throw new Error((what || 'value') + ': ' + a + ' != ' + b); }

/* ---------- a made-up /proc ---------- */
function mkdirp(d) { if (!fs.existsSync(d)) { mkdirp(path.dirname(d)); fs.mkdirSync(d); } }
function write(f, s) { mkdirp(path.dirname(f)); fs.writeFileSync(f, s); }
function rmrf(d) {
    if (!fs.existsSync(d)) return;
    fs.readdirSync(d).forEach((f) => { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); });
    fs.rmdirSync(d);
}
/** stat line: comm, state, ppid, utime, stime, threads, start, rss pages */
function statLine(pid, comm, o) {
    const f = [o.state || 'S', o.ppid || 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, o.utime || 0, o.stime || 0, 0, 0, 20, 0, o.threads || 1, 0, o.start || 100, 0, o.rss || 0];
    return pid + ' (' + comm + ') ' + f.join(' ') + ' 0 0 0\n';
}
class FakeProc {
    constructor() {
        this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swc-tasks-'));
        this.proc = path.join(this.dir, 'proc');
        this.oap = path.join(this.dir, 'oap');
        mkdirp(this.proc);
        write(path.join(this.proc, 'meminfo'), 'MemTotal:        4000000 kB\nMemFree:          500000 kB\nMemAvailable:    1000000 kB\nBuffers:           10000 kB\nCached:           200000 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n');
        write(path.join(this.proc, 'loadavg'), '1.50 1.25 1.00 2/300 1234\n');
        write(path.join(this.proc, 'uptime'), '3600.50 10000.00\n');
    }
    /** cores: [[busy, idle], ...] jiffies; the aggregate is their sum */
    cpu(cores) {
        const line = (n, busy, idle) => 'cpu' + n + ' ' + busy + ' 0 0 ' + idle + ' 0 0 0 0 0 0\n';
        const b = cores.reduce((s, c) => s + c[0], 0), i = cores.reduce((s, c) => s + c[1], 0);
        write(path.join(this.proc, 'stat'), 'cpu  ' + b + ' 0 0 ' + i + ' 0 0 0 0 0 0\n' + cores.map((c, k) => line(k, c[0], c[1])).join('') + 'intr 0\n');
    }
    add(pid, comm, o) {
        const d = path.join(this.proc, String(pid));
        write(path.join(d, 'stat'), statLine(pid, comm, o));
        write(path.join(d, 'status'), 'Name:\t' + comm + '\nUid:\t' + (o.uid || 0) + '\t' + (o.uid || 0) + '\t0\t0\n');
        write(path.join(d, 'cmdline'), o.cmdline ? o.cmdline.split(' ').join('\0') + '\0' : '');
        write(path.join(d, 'cgroup'), o.cgroup || '');
    }
    remove(pid) { rmrf(path.join(this.proc, String(pid))); }
    done() { rmrf(this.dir); }
}

/* ---------- parsing ---------- */
check('stat: a name with spaces and brackets', () => {
    const s = parseStat(statLine(42, 'my (odd) app', { utime: 30, stime: 12, threads: 7, start: 999, rss: 10, ppid: 5, state: 'R' }), 42);
    eq(s.comm, 'my (odd) app', 'comm'); eq(s.ticks, 42, 'ticks'); eq(s.threads, 7, 'threads');
    eq(s.start, 999, 'start'); eq(s.rss, 10 * PAGE, 'rss'); eq(s.ppid, 5, 'ppid'); eq(s.state, 'R', 'state');
    eq(parseStat('garbage', 1), null, 'garbage');
    eq(parseStat(null, 1), null, 'missing');
});
check('stat: the processor, all cores and each', () => {
    const c = parseCpu('cpu  10 1 5 100 4 1 1 0 3 0\ncpu0 6 1 3 50 2 1 0 0 0 0\ncpu1 4 0 2 50 2 0 1 0 0 0\nintr 5\n');
    eq(c.total, 122, 'total (guest not counted twice)'); eq(c.idle, 104, 'idle + iowait');
    eq(c.cores.length, 2, 'cores'); eq(c.cores[0].total, 63, 'core 0'); eq(c.cores[1].idle, 52, 'core 1 idle');
});
check('meminfo: available, and an old kernel without it', () => {
    const m = parseMem('MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nCached: 200 kB\n');
    eq(m.total, 1024000); eq(m.available, 409600, 'MemAvailable');
    const old = parseMem('MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 200 kB\n');
    eq(old.available, 350 * 1024, 'free + buffers + cached');
});
check('cgroup: the service, cgroup v1 and v2', () => {
    eq(unitOf('11:cpu,cpuacct:/system.slice/hmi.service\n1:name=systemd:/system.slice/hmi.service\n'), 'hmi.service');
    eq(unitOf('0::/system.slice/oapcontroller.service\n'), 'oapcontroller.service');
    eq(unitOf('0::/user.slice/user-0.slice/session-3.scope\n'), 'session-3.scope');
    eq(unitOf('1:name=systemd:/\n'), null, 'none');
    eq(unitOf(null), null, 'unreadable');
});

/* ---------- a process's name, its app, its group ---------- */
check('about: apps by uid (uids.txt, else package.json), kernel threads, scripts', () => {
    const f = new FakeProc();
    try {
        write(path.join(f.oap, 'oap_12201', 'security', 'uids.txt'), '12203=x_call\n12219=m_laptimer');
        write(path.join(f.oap, 'oap_12440', 'source', 'package.json'), JSON.stringify({ name: 'swc_tasks' }));
        f.cpu([[0, 100]]);
        f.add(10, 'node', { uid: 12219, cmdline: 'node /var/opt/public/oap/oap_12219/source/javascript/app.js', cgroup: '0::/system.slice/oapcontroller.service' });
        f.add(11, 'node', { uid: 12440, cmdline: 'node app.js', cgroup: '0::/system.slice/oapcontroller.service' });
        f.add(12, 'node', { uid: 12333, cmdline: 'node app.js' });
        f.add(13, 'kworker/0:1', { uid: 0, ppid: 2 });
        f.add(14, 'python3', { uid: 0, cmdline: 'python3 -u /opt/tool/watch.py --fast', cgroup: '0::/system.slice/watch.service' });
        f.add(15, 'oapcontroller', { uid: 12201, cmdline: '/usr/bin/oapcontroller', cgroup: '0::/system.slice/oapcontroller.service' });
        const p = new Procfs(f.proc, { oap: f.oap });
        const s = new Sampler(p, { ownUid: 12440 });
        const snap = s.sample(1000);
        const by = (pid) => snap.procs.filter((e) => e.pid === pid)[0];
        eq(by(10).name, 'm_laptimer', 'uids.txt'); eq(by(11).name, 'swc_tasks', 'package.json'); eq(by(12).name, 'app 12333', 'unknown app');
        eq(by(13).name, '[kworker/0:1]', 'kernel'); eq(by(14).name, 'python3 watch.py', 'script'); eq(by(15).name, 'oapcontroller', 'the platform itself');
        eq(by(10).group, 'app:12219', 'an app is its own group'); eq(by(13).group, 'kernel'); eq(by(14).group, 'unit:watch.service');
        eq(by(15).group, 'unit:oapcontroller.service', 'the platform (uid 12201) is not an app');
        eq(snap.hidden, false, 'others visible');
    } finally { f.done(); }
});

/* ---------- the sums ---------- */
check('sample: CPU now, average and peak, per process and per group, of the whole processor', () => {
    const f = new FakeProc();
    try {
        f.cpu([[0, 1000], [0, 1000]]);
        f.add(20, 'a', { utime: 100, cmdline: '/usr/bin/a', cgroup: '0::/system.slice/media.service', uid: 1000, rss: 100 });
        f.add(21, 'b', { utime: 50, cmdline: '/usr/bin/b', cgroup: '0::/system.slice/media.service', uid: 1000, rss: 50 });
        f.add(22, 'c', { utime: 0, cmdline: '/usr/bin/c', cgroup: '0::/system.slice/nav.service', uid: 1000 });
        const s = new Sampler(new Procfs(f.proc, { oap: f.oap }), { ownUid: 5 });
        let snap = s.sample(1000);
        eq(snap.cpu, null, 'no "now" from one look');
        // 2 s later: 400 jiffies passed (2 cores x 200); a used 100, b 20, c 60, the rest idle
        f.cpu([[100, 1100], [80, 1120]]);
        f.add(20, 'a', { utime: 200, cmdline: '/usr/bin/a', cgroup: '0::/system.slice/media.service', uid: 1000, rss: 100 });
        f.add(21, 'b', { utime: 70, cmdline: '/usr/bin/b', cgroup: '0::/system.slice/media.service', uid: 1000, rss: 50 });
        f.add(22, 'c', { utime: 60, cmdline: '/usr/bin/c', cgroup: '0::/system.slice/nav.service', uid: 1000 });
        snap = s.sample(3000);
        const by = (pid) => snap.procs.filter((e) => e.pid === pid)[0];
        near(snap.cpu, 45, 'the processor (180 of 400)');
        near(snap.cores[0], 50, 'core 0'); near(snap.cores[1], 40, 'core 1');
        near(by(20).now, 25, 'a now'); near(by(21).now, 5, 'b now'); near(by(22).now, 15, 'c now');
        near(by(20).avg, 25, 'a average'); near(by(20).peak, 25, 'a peak');
        const media = snap.groups.filter((g) => g.key === 'unit:media.service')[0];
        near(media.now, 30, 'media now'); eq(media.count, 2, 'media processes'); eq(media.rss, 150 * PAGE, 'media memory');
        eq(media.name, 'media', '.service left out');
        // 2 s more: a ends, b uses 40; a group keeps what a used
        f.remove(20);
        f.cpu([[150, 1250], [130, 1270]]);
        f.add(21, 'b', { utime: 110, cmdline: '/usr/bin/b', cgroup: '0::/system.slice/media.service', uid: 1000, rss: 50 });
        f.add(22, 'c', { utime: 60, cmdline: '/usr/bin/c', cgroup: '0::/system.slice/nav.service', uid: 1000 });
        snap = s.sample(5000);
        eq(snap.procs.length, 2, 'a gone');
        const m2 = snap.groups.filter((g) => g.key === 'unit:media.service')[0];
        near(m2.now, 10, 'media now (b only)');
        near(m2.avg, (100 + 20 + 40) / 800 * 100, 'media average keeps a');
        near(m2.peak, 30, 'media peak');
        const nav = snap.groups.filter((g) => g.key === 'unit:nav.service')[0];
        near(nav.now, 0, 'nav idle now'); near(nav.avg, 60 / 800 * 100, 'nav average');
        eq(sorted(snap.groups, 'avg')[0].key, 'unit:media.service', 'sorted by average');
        eq(sorted(snap.groups, 'now')[0].key, 'unit:media.service', 'sorted by now');
        eq(s.history.length, 2, 'history: one point a look after the first');
    } finally { f.done(); }
});
check('sample: a pid used again is a new process; one born between looks counts from 0', () => {
    const f = new FakeProc();
    try {
        f.cpu([[0, 1000]]);
        f.add(30, 'old', { utime: 500, start: 100, cmdline: '/bin/old', uid: 1 });
        const s = new Sampler(new Procfs(f.proc, { oap: f.oap }), { ownUid: 5 });
        s.sample(1000);
        f.cpu([[50, 1150]]);
        f.add(30, 'new', { utime: 50, start: 400, cmdline: '/bin/new', uid: 1 });
        const snap = s.sample(3000);
        eq(snap.procs.length, 1);
        eq(snap.procs[0].name, 'new', 'the new one');
        near(snap.procs[0].now, 25, 'its 50 jiffies of 200');
    } finally { f.done(); }
});
check('sample: a long pause gives no "now", the averages still count it', () => {
    const f = new FakeProc();
    try {
        f.cpu([[0, 1000]]);
        f.add(40, 'x', { utime: 0, cmdline: '/bin/x', uid: 1 });
        const s = new Sampler(new Procfs(f.proc, { oap: f.oap }), { ownUid: 5 });
        s.sample(1000);
        f.cpu([[20, 1180]]); f.add(40, 'x', { utime: 20, cmdline: '/bin/x', uid: 1 });
        s.sample(3000);
        f.cpu([[1020, 10180]]); f.add(40, 'x', { utime: 1020, cmdline: '/bin/x', uid: 1 });
        const snap = s.sample(600000);
        eq(snap.procs[0].now, null, 'no now after 10 minutes');
        near(snap.procs[0].avg, 1020 / 10200 * 100, 'average over all of it');
    } finally { f.done(); }
});
check('sample: only this app\'s processes visible (hidepid) is said', () => {
    const f = new FakeProc();
    try {
        f.cpu([[0, 1000]]);
        f.add(50, 'node', { uid: 12440, cmdline: 'node app.js' });
        const snap = new Sampler(new Procfs(f.proc, { oap: f.oap }), { ownUid: 12440 }).sample(1000);
        eq(snap.hidden, true);
    } finally { f.done(); }
});
check('no /proc: nothing, no error', () => {
    const p = new Procfs(path.join(os.tmpdir(), 'no-such-proc-' + process.pid));
    eq(p.available(), false);
    eq(new Sampler(p).sample(), null);
});
check('demo: two looks give sensible numbers', () => {
    const s = new Sampler(new DemoProc(), { ownUid: 5 });
    s.sample(Date.now());
    const t = Date.now() + 2000;
    const snap = s.sample(t);
    if (!(snap.procs.length > 10)) throw new Error('processes: ' + snap.procs.length);
    if (!(snap.groups.some((g) => g.kind === 'app') && snap.groups.some((g) => g.kind === 'kernel'))) throw new Error('groups');
    if (!(snap.mem.available > 0 && snap.mem.available < snap.mem.total)) throw new Error('memory');
});

console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
process.exit(failures ? 1 : 0);
