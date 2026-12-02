// The bridge: a detached helper, one per Claude session (plan 7.1). It serves
// the plugin over a Unix socket and holds one codex app-server, started on the
// first /health or /sessions request. It exits on /shutdown, SIGTERM, or when
// the plugin stops polling /events (plan 7.3).
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createApprovals } from './approvals.js';
import { createHttp, isLive } from './http.js';
import { createLog, line } from './log.js';
import { createClient, RpcError } from './rpc.js';
import { createSessions } from './sessions.js';
export const ARGS = { socket: { type: 'string' }, session: { type: 'string' }, 'state-dir': { type: 'string' } };
// The version is the one in package.json. The search walks up from this file,
// so it works from bridge/dist/src (compiled) and from bridge/src (run as .ts).
export function packageVersion() {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (;;) {
        const file = join(dir, 'package.json');
        if (existsSync(file)) {
            const { version } = JSON.parse(readFileSync(file, 'utf8'));
            return version;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            throw new Error('no package.json above the bridge');
        }
        dir = parent;
    }
}
export const accepts = (socket) => new Promise((resolve) => {
    const probe = connect(socket).once('error', () => resolve(false)).once('connect', () => {
        probe.destroy();
        resolve(true);
    });
});
const message = (error) => error instanceof Error ? error.message : String(error);
const BLANK = { state: 'starting', reason: null, resetsAt: null, plan: null, usedPercent: null, windowMins: null };
async function run() {
    const { values } = parseArgs({ options: { ...ARGS, version: { type: 'boolean' } } });
    const version = packageVersion();
    if (values.version === true)
        return void process.stdout.write(`${JSON.stringify({ name: 'claude-trafficctl-bridge', version })}\n`);
    const { socket, session, 'state-dir': stateDir } = values;
    if (!socket || !session || !stateDir)
        throw new Error('usage: main.js --socket S --session ID --state-dir D');
    for (const dir of [stateDir, dirname(socket)])
        mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (await accepts(socket))
        throw new Error(`a bridge already answers on ${socket}`);
    rmSync(socket, { force: true }); // left by a bridge that died
    const pidFile = join(stateDir, 'pid');
    writeFileSync(pidFile, `${process.pid}\n`);
    line(`bridge ${version} for Claude session ${session}, pid ${process.pid}`);
    const log = createLog(stateDir);
    const saved = log.saved();
    // CODEX_SWARM_CODEX, a JSON list, replaces the command; the tests point it at a fake.
    const argv = JSON.parse(process.env.CODEX_SWARM_CODEX ?? 'null') ?? ['codex', 'app-server', '--listen', 'stdio://'];
    let client;
    let starting;
    let codexVersion = null;
    let codex = BLANK;
    let stopping = false;
    const setCodex = (next) => {
        if (next.state !== codex.state || next.reason !== codex.reason)
            log.append({ type: 'codex.state', ...next });
        codex = next;
    };
    const down = (why) => (error) => setCodex({ ...BLANK, state: 'unavailable', reason: `${why}: ${message(error)}` });
    // Requests go to whichever app-server runs now, so a restarted one serves the same sessions.
    const sessions = createSessions({
        request: (method, params, ms) => client?.request(method, params, ms) ?? Promise.reject(new RpcError('exited', `app-server not running, ${method} not sent`)),
        respondError: (id, code, text) => client?.respondError(id, code, text),
    }, {
        emit: log.append, saveFinal: log.final, onServerRequest: (request, sessionId) => void approvals.open(request, sessionId),
        onStopped: (sessionId) => approvals.cancelSession(sessionId), saveSummary: log.summary, firstNumber: saved.highest + 1,
    });
    for (const summary of saved.summaries)
        sessions.restore(summary, true);
    // A denial's reason is steered into the session's running root turn, or a subagent's own turn
    // when the request came from one. Both write turn/steer before their first await, which approvals.answer counts on.
    const approvals = createApprovals({
        respond: (id, result) => client?.respond(id, result),
        respondError: (id, code, text) => client?.respondError(id, code, text),
        emit: log.append,
        session: (id) => sessions.report(id),
        steer: (id, text) => sessions.send(id, { message: text, mode: 'steer' }),
        steerThread: sessions.steerThread,
    });
    // Plan 13: Codex is unavailable when signed out or at a usage limit. A failed
    // limits read alone leaves it ready, with no usage figures.
    async function readAccount(c) {
        const [{ account }, usage] = await Promise.all([
            c.request('account/read', {}),
            c.request('account/rateLimits/read').catch((error) => void line(`no rate limits: ${message(error)}`)),
        ]);
        const limits = usage?.rateLimits;
        const [top] = [limits?.primary, limits?.secondary].filter((w) => w != null).sort((a, b) => b.usedPercent - a.usedPercent);
        const resetsAt = top?.resetsAt == null ? null : new Date(top.resetsAt * 1000).toISOString();
        const limited = usage?.ordinaryUsageAllowed === false || limits?.rateLimitReachedType != null || (top?.usedPercent ?? 0) >= 100;
        const reason = account === null ? 'not signed in: run codex login' : limited ? `usage limit reached, resets at ${resetsAt ?? 'an unknown time'}` : null;
        const plan = limits?.planType ?? (account?.type === 'chatgpt' ? account.planType : null);
        setCodex({ state: reason ? 'unavailable' : 'ready', reason, resetsAt, plan, usedPercent: top?.usedPercent ?? null, windowMins: top?.windowDurationMins ?? null });
    }
    async function spawnCodex() {
        const next = createClient({
            argv, log: line,
            onNotification: (n) => {
                approvals.onNotification(n);
                sessions.onNotification(n);
            },
            onServerRequest: (request) => sessions.onServerRequest(request),
            onExit: (info) => {
                const why = `app-server ${next.pid} exited (${info.error ?? info.signal ?? `code ${info.code}`})`;
                line(`${why} ${info.stderr.slice(-1000)}`);
                const serving = client === next; // one that failed its handshake never served a session
                if (serving)
                    client = undefined;
                if (stopping)
                    return;
                setCodex({ ...BLANK, state: 'unavailable', reason: 'app-server exited; the next /health or /sessions restarts it' });
                if (!serving)
                    return;
                sessions.lost(why);
                approvals.lostAll(why);
            },
        });
        line(`app-server ${next.pid} started: ${argv.join(' ')}`);
        const { userAgent } = await next.initialize(version).catch((error) => {
            void next.close(500);
            throw error;
        });
        const seen = /\/(\d+\.\d+\.\d+[\w.+-]*)/.exec(userAgent)?.[1] ?? userAgent;
        if (codexVersion !== null && seen !== codexVersion)
            line(`warning: Codex changed from ${codexVersion} to ${seen}`);
        codexVersion = seen;
        client = next;
        return next;
    }
    // Concurrent callers share one start.
    function ensure(refresh) {
        const read = (c) => readAccount(c).catch(down('could not read the Codex account'));
        if (client !== undefined)
            return refresh ? read(client) : Promise.resolve();
        starting ??= spawnCodex().then(read, down('codex app-server did not start')).finally(() => { starting = undefined; });
        return starting;
    }
    // GET /models: what the saved Codex default is checked against (plan 11.7), hidden models included.
    async function models() {
        await ensure(false);
        const found = [];
        let cursor = null;
        do {
            if (client === undefined)
                throw new RpcError('exited', `app-server not running, model/list not sent: ${codex.reason ?? 'no reason given'}`);
            const page = await client.request('model/list', { cursor, includeHidden: true });
            for (const m of page.data) {
                found.push({ id: m.id, model: m.model, hidden: m.hidden, efforts: m.supportedReasoningEfforts.map((o) => o.reasoningEffort), tiers: m.serviceTiers.map((t) => t.id) });
            }
            cursor = page.nextCursor;
        } while (cursor !== null && found.length < 1000);
        return found;
    }
    // Finding 18: restored sessions are checked against Codex, which starts the app-server; with
    // none restored nothing starts it for this. When it cannot start they are marked unavailable.
    async function checkRestored(ids) {
        if (ids.length === 0)
            return;
        await ensure(false);
        if (client === undefined)
            return sessions.unavailable(ids);
        await sessions.check(ids).catch((error) => {
            line(`checking the restored sessions failed: ${message(error)}`);
            sessions.unavailable(ids);
        });
    }
    // Plan 7.3: no /events poll for 30 minutes with turns running means Claude Code
    // is gone, so the turns are interrupted; 15 minutes with nothing running is idle.
    const [idleMs, orphanMs] = [Number(process.env.CODEX_SWARM_IDLE_MS ?? 900_000), Number(process.env.CODEX_SWARM_ORPHAN_MS ?? 1_800_000)];
    let polledAt = Date.now();
    const timer = setInterval(() => {
        const running = sessions.health().running > 0;
        if (Date.now() - polledAt > (running ? orphanMs : idleMs))
            shutdown(running, running ? 'orphaned, no /events poll' : 'idle');
    }, Math.max(50, Math.min(idleMs, orphanMs) / 10));
    // Interrupts running turns (5 s at most), closes the app-server, removes the socket and pid file, exits 0.
    function shutdown(interrupt, why) {
        if (stopping)
            return;
        stopping = true;
        clearInterval(timer);
        line(`shutting down: ${why}`);
        const stops = sessions.list().filter((r) => interrupt && isLive(r))
            .map((r) => sessions.stop(r.session_id).catch((error) => line(`could not interrupt ${r.session_id}: ${message(error)}`)));
        void Promise.race([Promise.all(stops), sleep(5000)]).then(() => client?.close(1000)).finally(() => {
            server.close();
            server.closeAllConnections();
            for (const file of [socket, pidFile])
                rmSync(file, { force: true });
            line('exited');
            process.exit(0);
        });
    }
    const server = createHttp({
        version, log, sessions, approvals, ensure, shutdown, models, checkRestored, codex: () => codex, codexVersion: () => codexVersion, polled: () => { polledAt = Date.now(); },
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(socket, () => resolve(undefined)));
    void checkRestored(sessions.restoredIds());
    for (const signal of ['SIGTERM', 'SIGINT'])
        process.on(signal, () => shutdown(true, signal));
}
// Runs only as the entry point, so launch.ts can import the helpers above.
if (realpathSync(process.argv[1] ?? '/') === fileURLToPath(import.meta.url)) {
    run().catch((error) => {
        process.stderr.write(`bridge: ${error instanceof Error ? error.stack : String(error)}\n`);
        process.exit(1);
    });
}
