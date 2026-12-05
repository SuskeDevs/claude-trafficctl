import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
const launcher = fileURLToPath(new URL('../src/launch.js', import.meta.url));
const fake = fileURLToPath(new URL('./fake-app-server.js', import.meta.url));
const alive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
};
async function gone(pid, ms = 8000) {
    for (const end = Date.now() + ms; alive(pid) && Date.now() < end;)
        await sleep(50);
    return !alive(pid);
}
// A short folder in the OS temp folder, since a socket path must stay under about 100 bytes.
function folder(t) {
    const dir = mkdtempSync(join(tmpdir(), 'csw-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}
// Launches a bridge on the fake app-server, as the plugin will. Whatever a test
// leaves running is killed by PID afterwards.
function launch(t, env = {}, dir = folder(t)) {
    const [socket, stateDir] = [join(dir, 'run', 'b.sock'), join(dir, 'state')];
    const out = execFileSync(process.execPath, [launcher, '--socket', socket, '--session', 'test', '--state-dir', stateDir], {
        encoding: 'utf8', timeout: 10_000, env: { ...process.env, CODEX_SWARM_CODEX: JSON.stringify([process.execPath, fake]), ...env },
    });
    const started = JSON.parse(out);
    t.after(() => void (alive(started.pid) && process.kill(started.pid, 'SIGKILL')));
    const call = (method, path, body) => new Promise((resolve, reject) => {
        const req = request({ socketPath: socket, path, method }, (res) => {
            let text = '';
            res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, ...JSON.parse(text) }));
        });
        req.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
    });
    const file = (...parts) => readFileSync(join(stateDir, ...parts), 'utf8');
    return { ...started, stateDir, call, file };
}
const types = (reply) => reply.events.map((event) => event.type);
test('the launcher starts a bridge that serves every route, and /shutdown interrupts and exits', async (t) => {
    const b = launch(t);
    assert.equal(b.file('pid').trim(), String(b.pid));
    assert.deepEqual([statSync(b.stateDir).mode & 0o777, statSync(dirname(b.socket)).mode & 0o777], [0o700, 0o700]);
    const health = await b.call('GET', '/health');
    assert.deepEqual([health.ok, health.version, health.pid, health.codexVersion, health.running], [true, b.version, b.pid, '0.0.0', 0]);
    const resetsAt = new Date(1_800_000_000_000).toISOString();
    assert.deepEqual(health.codex, { state: 'ready', reason: null, resetsAt, plan: 'pro', usedPercent: 2, windowMins: 10080 });
    const appServer = Number(/app-server (\d+) started/.exec(b.file('bridge.log'))?.[1]);
    const start = { owner: 'a-2', task: 'Keep going', cwd: '/work/repo' };
    assert.deepEqual([(await b.call('POST', '/sessions', start)).session.session_id, (await b.call('GET', '/nowhere')).status], ['cx-1', 404]);
    const bad = await b.call('POST', '/sessions', { owner: 'main', cwd: '/work/repo' });
    assert.deepEqual([bad.status, bad.ok, bad.error, bad.message], [400, false, 'bad_input', 'task must be a non-empty string']);
    const goals = [{ objective: '' }, { objective: 'x', token_budget: 1.5 }, { objective: 'x', due: 1 }, null].map((goal) => b.call('POST', '/sessions', { ...start, goal }));
    assert.deepEqual((await Promise.all(goals)).map((r) => [r.error, /^goal must be/.test(r.message)]), Array(4).fill(['bad_input', true]));
    assert.equal((await b.call('POST', '/sessions/cx-1/send', { caller: 'a-2', message: 'x', goal: { objective: 'y'.repeat(4001) } })).error, 'bad_input');
    assert.equal((await b.call('POST', '/sessions/cx-9/stop', { caller: 'main' })).error, 'not_found');
    assert.deepEqual((await b.call('GET', '/models')).models, [
        { id: 'model-a', model: 'model-a', hidden: false, efforts: ['low', 'high'], tiers: ['fast'] },
        { id: 'model-b', model: 'model-b', hidden: true, efforts: ['medium'], tiers: [] },
    ]);
    const agents = [{ id: 'a-1', parentId: null }, { id: 'a-2', parentId: 'a-1' }, { id: 'a-3', parentId: 'a-1' }];
    assert.equal((await b.call('POST', '/agents', { agents })).ok, true);
    assert.equal((await b.call('POST', '/sessions/cx-1/send', { caller: 'a-3', message: 'hi' })).error, 'not_owner');
    assert.equal((await b.call('POST', '/sessions/cx-1/send', { caller: 'a-1', message: 'hi' })).delivered, 'steered');
    // /events answers at once when it has events, waits for the next one, and times out empty.
    const first = await b.call('GET', '/events?after=0&timeout=1');
    assert.deepEqual(types(first), ['codex.state', 'session.started', 'turn.started']);
    const polling = b.call('GET', `/events?after=${first.next}&timeout=5`);
    await sleep(100);
    assert.deepEqual((await b.call('POST', '/owners/transfer', { from: 'a-2', to: 'a-1' })).moved, ['cx-1']);
    const woke = await polling;
    assert.deepEqual([types(woke), woke.next], [['session.owner'], first.next + 1]);
    const began = Date.now();
    assert.deepEqual(await b.call('GET', `/events?after=${woke.next}&timeout=0.5`), { status: 200, ok: true, events: [], next: woke.next });
    assert.ok(Date.now() - began >= 450);
    // /wait returns a turn end once to each owner, and times out on a turn still running.
    const waiting = b.call('GET', '/wait?owner=a-1&timeout=5');
    await sleep(100);
    assert.equal((await b.call('POST', '/sessions/cx-1/stop', { caller: 'main', mode: 'interrupt' })).state, 'interrupted');
    const ended = await waiting;
    assert.deepEqual([ended.reason, ended.sessions.map((r) => r.state)], ['completed', ['interrupted']]);
    assert.equal((await b.call('GET', '/wait?owner=a-1&timeout=1')).reason, 'nothing_running');
    assert.equal((await b.call('GET', '/wait?owner=main&ids=cx-1')).reason, 'completed');
    await b.call('POST', '/sessions', { ...start, owner: 'main' });
    assert.deepEqual(await b.call('GET', '/wait?owner=main&ids=cx-2&timeout=0.3'), { status: 200, ok: true, reason: 'timeout' });
    // A finished turn's full final message is saved, and log_path points at it.
    await b.call('POST', '/sessions', { ...start, task: 'finish:All done.' });
    const done = await b.call('GET', '/wait?owner=a-2&ids=cx-3&timeout=5');
    assert.deepEqual([done.reason, done.sessions[0].state, done.sessions[0].final_message], ['completed', 'completed', 'All done.']);
    assert.equal(done.sessions[0].log_path, join(b.stateDir, 'cx-3', 'final-turn-3.md'));
    assert.equal(b.file('cx-3', 'final-turn-3.md'), 'All done.');
    const status = await b.call('GET', '/status?owner=main');
    assert.deepEqual([status.codex.state, status.sessions.map((r) => r.session_id), status.approvals], ['ready', ['cx-2'], []]);
    assert.equal((await b.call('GET', '/status?all=true')).sessions.length, 3);
    const snapshot = await b.call('GET', '/snapshot');
    assert.deepEqual([snapshot.sessions.length, snapshot.agents, snapshot.seq], [3, agents, (await b.call('GET', '/events?after=0')).next]);
    assert.deepEqual(await b.call('POST', '/shutdown', { interrupt: true }), { status: 200, ok: true });
    assert.ok(await gone(b.pid), 'the bridge exited');
    assert.ok(await gone(appServer), 'the app-server exited');
    assert.equal(existsSync(b.socket) || existsSync(join(b.stateDir, 'pid')), false);
    assert.match(b.file('cx-2', 'events.jsonl'), /"type":"turn.completed","session_id":"cx-2".*"status":"interrupted"/);
});
test('an app-server exit ends the running turn for /wait, and the next send restarts it and resumes the thread', async (t) => {
    const b = launch(t);
    assert.equal((await b.call('POST', '/sessions', { owner: 'main', task: 'Keep going', cwd: '/work/repo' })).session.state, 'running');
    const pids = () => [...b.file('bridge.log').matchAll(/app-server (\d+) started/g)].map((match) => Number(match[1]));
    const [first] = pids();
    assert.ok(first !== undefined && first > 0, 'the app-server pid is in the log'); // a pid of 0 would signal this process group
    const waiting = b.call('GET', '/wait?owner=main&timeout=5');
    await sleep(100);
    process.kill(first, 'SIGKILL');
    const ended = await waiting;
    const error = { kind: 'app_server_exited', message: `app-server ${first} exited (SIGKILL)` };
    assert.deepEqual([ended.reason, ended.sessions[0].state, ended.sessions[0].error], ['completed', 'failed', error]);
    assert.equal((await b.call('GET', '/health')).running, 0);
    assert.deepEqual(await b.call('POST', '/sessions/cx-1/send', { caller: 'main', message: 'Carry on.' }), { status: 200, ok: true, delivered: 'new_turn', turnId: 'turn-1' });
    assert.deepEqual([pids().length, (await b.call('GET', '/status?owner=main')).sessions[0].state], [2, 'running']);
    assert.deepEqual(await b.call('POST', '/shutdown', { interrupt: true }), { status: 200, ok: true });
    assert.ok(await gone(b.pid), 'the bridge exited');
    const second = pids()[1];
    assert.ok(second !== undefined && second > 0 && await gone(second), 'the second app-server exited');
});
test('an approval returns /wait at once, takes one answer from its owner, and goes in /status and /snapshot', async (t) => {
    const b = launch(t);
    await b.call('POST', '/agents', { agents: [{ id: 'a-1', parentId: null }, { id: 'a-2', parentId: 'a-1' }, { id: 'a-3', parentId: null }] });
    await b.call('POST', '/sessions', { owner: 'a-2', task: 'ask:curl -I https://example.com', cwd: '/work/repo' });
    const asked = await b.call('GET', '/wait?owner=a-2&timeout=5');
    const [approval] = asked.approvals;
    assert.deepEqual([asked.reason, asked.sessions[0].state, asked.approvals.length], ['approval', 'running', 1]);
    assert.deepEqual([approval.approval_id, approval.kind, approval.command, approval.owner, approval.from_subagent], ['ap-1', 'command', 'curl -I https://example.com', 'a-2', null]);
    assert.deepEqual(approval.decisions, ['approve', 'deny', 'escalate']); // the fake, like Codex live, offers no acceptForSession
    assert.ok(approval.delivered_at !== null);
    assert.equal((await b.call('GET', '/wait?owner=a-2&timeout=0.3')).reason, 'timeout'); // handed out once only
    assert.deepEqual([(await b.call('GET', '/status?owner=a-2')).approvals.length, (await b.call('GET', '/snapshot')).approvals[0].approval_id], [1, 'ap-1']);
    const answer = { caller: 'a-3', decision: 'deny', reason: 'The plan keeps the network off.' };
    assert.equal((await b.call('POST', '/approvals/ap-1/answer', answer)).error, 'not_owner');
    assert.equal((await b.call('POST', '/approvals/ap-9/answer', answer)).status, 404);
    assert.equal((await b.call('POST', '/approvals/ap-1/answer', { ...answer, caller: 'a-1', decision: 'maybe' })).error, 'bad_input');
    const done = await b.call('POST', '/approvals/ap-1/answer', { ...answer, caller: 'a-1' });
    assert.deepEqual([done.approval_id, done.applied, done.by], ['ap-1', 'decline', 'owner']);
    const again = await b.call('POST', '/approvals/ap-1/answer', { ...answer, caller: 'main', decision: 'approve' });
    assert.deepEqual([again.status, again.error], [409, 'already_answered']);
    const ended = await b.call('GET', '/wait?owner=a-2&timeout=5');
    assert.deepEqual([ended.reason, ended.sessions[0].final_message, ended.approvals], ['completed', '{"decision":"decline"}', []]);
    const closed = b.file('cx-1', 'events.jsonl').split('\n').filter((text) => text.includes('"approval.closed"')).map((text) => JSON.parse(text).how);
    assert.deepEqual(closed, ['answered']);
    assert.deepEqual(await b.call('POST', '/shutdown', { interrupt: true }), { status: 200, ok: true });
    assert.ok(await gone(b.pid), 'the bridge exited');
});
test('with no /events poll, the orphan timer interrupts running turns and the bridge exits', async (t) => {
    const b = launch(t, { CODEX_SWARM_ORPHAN_MS: '600' });
    assert.equal((await b.call('POST', '/sessions', { owner: 'main', task: 'Keep going', cwd: '/work/repo' })).session.state, 'running');
    assert.ok(await gone(b.pid), 'the bridge exited');
    assert.match(b.file('bridge.log'), /shutting down: orphaned/);
    assert.match(b.file('cx-1', 'events.jsonl'), /"type":"turn.completed".*"status":"interrupted"/);
});
test('with nothing running and no poll, the idle timer ends the bridge', async (t) => {
    const b = launch(t, { CODEX_SWARM_IDLE_MS: '1000' });
    assert.ok(await gone(b.pid), 'the bridge exited');
    assert.match(b.file('bridge.log'), /shutting down: idle/);
});
test('the launcher exits 1 with the last log lines when the bridge cannot start', (t) => {
    const dir = folder(t);
    const args = [launcher, '--socket', join(dir, 'b.sock'), '--state-dir', join(dir, 'state')];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /did not start \(code 1\)[^]*usage: main\.js --socket S --session ID --state-dir D/);
});
// Polls GET /status until every session listed has the mark given, or 5 s pass.
async function marked(b, marks) {
    for (const end = Date.now() + 5000;; await sleep(50)) {
        const sessions = (await b.call('GET', '/status?all=true')).sessions;
        const fits = Object.entries(marks).every(([id, mark]) => (sessions.find((r) => r.session_id === id)?.mark ?? null) === mark);
        if (fits || Date.now() > end)
            return sessions;
    }
}
test('a new bridge on the same state folder restores its sessions, numbers new ones past every cx-N folder, and resumes a thread on send', async (t) => {
    const dir = folder(t);
    const a = launch(t, {}, dir);
    await a.call('POST', '/sessions', { owner: 'a-2', task: 'finish:All done.', cwd: '/work/repo', worktree: 'fix-a', serviceTier: 'fast' });
    assert.equal((await a.call('GET', '/wait?owner=a-2&ids=cx-1&timeout=5')).reason, 'completed');
    const summary = JSON.parse(a.file('cx-1', 'summary.json'));
    assert.deepEqual([summary.version, summary.thread_id, summary.state, summary.final_message, summary.worktree, summary.service_tier, summary.command_count], [1, 'thr-1', 'completed', 'All done.', 'fix-a', 'fast', 0]);
    assert.ok(summary.started_at <= summary.ended_at);
    await a.call('POST', '/shutdown', { interrupt: false }); // as the plugin replaces an older bridge
    assert.ok(await gone(a.pid), 'the first bridge exited');
    mkdirSync(join(a.stateDir, 'cx-3')); // a folder with no summary still holds its number
    const b = launch(t, { FAKE_THREAD_PREFIX: 'new-' }, dir);
    const [restored] = await marked(b, { 'cx-1': null });
    assert.deepEqual([restored?.session_id, restored?.thread_id, restored?.state, restored?.final_message, restored?.owner], ['cx-1', 'thr-1', 'completed', 'All done.', 'a-2']);
    assert.deepEqual([restored?.started_at, restored?.ended_at], [summary.started_at, summary.ended_at]); // the pane's Elapsed
    assert.equal((await b.call('POST', '/sessions', { owner: 'main', task: 'Keep going', cwd: '/work/repo' })).session.session_id, 'cx-4');
    assert.equal((await b.call('GET', '/wait?owner=main&ids=cx-1&timeout=0.3')).reason, 'nothing_running'); // its old end is not handed out again
    const found = [{ session_id: 'cx-1', thread_id: 'thr-1' }, { session_id: 'cx-1', thread_id: 'thr-old', owner: 'a-9', name: 'before the rename', state: 'running' }];
    assert.deepEqual((await b.call('POST', '/restore', { sessions: found })).restored, ['cx-5']);
    assert.deepEqual([JSON.parse(b.file('cx-5', 'summary.json')).state, JSON.parse(b.file('cx-5', 'summary.json')).owner], ['interrupted', 'a-9']);
    assert.equal((await b.call('GET', '/status?owner=a-9')).sessions[0].started_at, undefined); // a transcript's report gives no start
    // The owner carried over; the agent above it may send once the plugin posts the tree again.
    assert.equal((await b.call('POST', '/sessions/cx-1/send', { caller: 'a-1', message: 'Carry on.' })).error, 'not_owner');
    await b.call('POST', '/agents', { agents: [{ id: 'a-1', parentId: null }, { id: 'a-2', parentId: 'a-1' }] });
    assert.deepEqual(await b.call('POST', '/sessions/cx-1/send', { caller: 'a-1', message: 'Carry on.' }), { status: 200, ok: true, delivered: 'new_turn', turnId: 'turn-2' });
    assert.match(b.file('bridge.log'), /app-server \d+ started/);
    assert.equal((await b.call('GET', '/status?all=true')).sessions.find((r) => r.session_id === 'cx-1').state, 'running');
    assert.deepEqual(await b.call('POST', '/shutdown', { interrupt: true }), { status: 200, ok: true });
    assert.ok(await gone(b.pid), 'the second bridge exited');
});
test('at restore a thread Codex deleted or archived is marked and refused; with Codex missing the rest are marked unavailable', async (t) => {
    const dir = folder(t);
    const tokens = { input: 10, cached_input: 0, output: 5, reasoning: 0, total: 15, context_window: 1000 };
    for (const [n, thread] of [[1, 'thr-del'], [2, 'thr-arc'], [3, 'thr-ok']]) {
        mkdirSync(join(dir, 'state', `cx-${n}`), { recursive: true });
        const saved = { version: 1, session_id: `cx-${n}`, thread_id: thread, owner: 'main', state: 'completed', cwd: '/work/repo', final_message: `From ${thread}.`, tokens };
        writeFileSync(join(dir, 'state', `cx-${n}`, 'summary.json'), JSON.stringify(saved));
    }
    const b = launch(t, { FAKE_THREADS: JSON.stringify({ deleted: ['thr-del'], archived: ['thr-arc'] }) }, dir);
    const sessions = await marked(b, { 'cx-1': 'deleted', 'cx-2': 'archived', 'cx-3': null });
    assert.deepEqual(sessions.map((r) => [r.session_id, r.mark ?? null, r.tokens.total, r.final_message]), [['cx-1', 'deleted', 15, 'From thr-del.'], ['cx-2', 'archived', 15, 'From thr-arc.'], ['cx-3', null, 15, 'From thr-ok.']]);
    const deleted = await b.call('POST', '/sessions/cx-1/send', { caller: 'main', message: 'hi' });
    assert.deepEqual([deleted.status, deleted.error, deleted.message], [410, 'deleted', 'Session deleted']);
    assert.deepEqual([(await b.call('POST', '/sessions/cx-1/stop', { caller: 'main' })).message], ['Session deleted']);
    const archived = await b.call('POST', '/sessions/cx-2/send', { caller: 'main', message: 'hi' });
    assert.deepEqual([archived.status, archived.error], [409, 'archived']);
    assert.match(archived.message, /Run `codex unarchive thr-arc` to bring it back/);
    assert.match(b.file('cx-1', 'events.jsonl'), /"type":"session.marked".*"mark":"deleted"/);
    await b.call('POST', '/shutdown', { interrupt: true });
    assert.ok(await gone(b.pid), 'the bridge exited');
    const c = launch(t, { CODEX_SWARM_CODEX: JSON.stringify(['/nonexistent/codex', 'app-server']) }, dir);
    const kept = await marked(c, { 'cx-1': 'deleted', 'cx-2': 'archived', 'cx-3': 'unavailable' });
    assert.deepEqual(kept.map((r) => r.mark), ['deleted', 'archived', 'unavailable']);
    const refused = await c.call('POST', '/sessions/cx-3/send', { caller: 'main', message: 'hi' });
    assert.deepEqual([refused.status, refused.error], [503, 'unavailable']);
    assert.match(refused.message, /app-server did not start/);
    await c.call('POST', '/shutdown', { interrupt: true });
    assert.ok(await gone(c.pid), 'the third bridge exited');
});
test('/activity lists what Codex said and did, an earlier bridge\'s events first, the last N, with subagent lines marked', async (t) => {
    const dir = folder(t);
    // Shapes from a real run: the root's notes and commands, and a subagent's, kept by a bridge under an earlier session.
    const earlier = join(dir, 'earlier', 'cx-3');
    mkdirSync(earlier, { recursive: true });
    const at = (n) => `2026-12-02T00:08:${String(40 + n).padStart(2, '0')}.000Z`;
    const events = [
        { type: 'session.started', thread_id: 'thr-root', name: 'roman' },
        { type: 'activity', thread_id: 'thr-root', text: 'I\u2019ll read the repo\u2019s style examples, then write the implementation while one subagent writes the tests.' },
        { type: 'thread.started', thread_id: 'thr-sub', parent_thread_id: 'thr-root', nickname: 'roman_tests' },
        { type: 'activity', thread_id: 'thr-root', text: "running: /bin/bash -lc 'git status --short'" },
        { type: 'activity', thread_id: 'thr-sub', text: 'I\u2019ll use the contract and the existing test style to write the Roman numeral tests.' },
        { type: 'activity', thread_id: 'thr-sub', text: 'editing: /home/u/toy/test/roman.test.js' },
        { type: 'activity', thread_id: 'thr-root', text: 'subagents: wait' },
        { type: 'tokens', thread_id: 'thr-root', total: 100 },
    ].map((e, i) => JSON.stringify({ seq: i + 1, at: at(i), session_id: 'cx-3', ...e }));
    writeFileSync(join(earlier, 'events.jsonl'), `${events.join('\n')}\n`);
    writeFileSync(join(earlier, 'final-t1.md'), 'Roman numerals done.');
    const b = launch(t, {}, dir);
    const found = { session_id: 'cx-3', thread_id: 'thr-root', owner: 'a-1', name: 'roman', state: 'completed', log_path: join(earlier, 'final-t1.md') };
    assert.deepEqual((await b.call('POST', '/restore', { sessions: [found] })).restored, ['cx-1']);
    const all = await b.call('GET', '/sessions/cx-1/activity');
    assert.deepEqual(all.lines.map((l) => [l.from, l.text.slice(0, 12)]), [
        [null, 'I\u2019ll read th'], [null, 'running: /bi'], ['roman_tests', 'I\u2019ll use the'], ['roman_tests', 'editing: /ho'], [null, 'subagents: w'],
    ]);
    assert.deepEqual([all.lines[0].at, (await b.call('GET', '/sessions/cx-1/activity?last=2')).lines.map((l) => l.text)], [at(1), ['editing: /home/u/toy/test/roman.test.js', 'subagents: wait']]);
    assert.equal(JSON.parse(b.file('cx-1', 'summary.json')).history_dir, earlier);
    assert.equal((await b.call('GET', '/sessions/cx-9/activity')).error, 'not_found');
    await b.call('POST', '/shutdown', { interrupt: true });
    assert.ok(await gone(b.pid), 'the bridge exited');
});
