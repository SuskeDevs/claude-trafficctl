// The plugin's way in: HTTP on a Unix socket (plan 7.2). Bodies are JSON, every
// response has ok, and errors are { ok: false, error, message } with the codes
// of plan 8. Approvals come in slice 5; until then approvals lists are empty.
import { createServer } from 'node:http';
import { line } from './log.js';
import { RpcError } from './rpc.js';
const STATUS = { bad_input: 400, not_owner: 403, not_found: 404, unavailable: 503, bridge_failed: 500 };
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, extra });
export const isLive = (r) => r.state === 'running' || r.state.startsWith('needs_');
// A string field, checked against allowed when that is given.
function field(input, key, required = false, allowed) {
    const value = input[key];
    if (value === undefined && !required)
        return undefined;
    if (typeof value !== 'string' || value === '' || (allowed && !allowed.includes(value))) {
        throw fail('bad_input', `${key} must be ${allowed ? `one of ${allowed.join(', ')}` : 'a non-empty string'}`);
    }
    return value;
}
// A long-poll's length in ms, at most 25 s.
function timeout(query, fallback) {
    const value = Number(query.timeout ?? fallback);
    if (!Number.isFinite(value) || value < 0)
        throw fail('bad_input', 'timeout must be a number of seconds');
    return Math.min(value, 25) * 1000;
}
// A body that is not JSON throws a SyntaxError, which handle() answers as bad_input.
async function readBody(req) {
    let text = '';
    for await (const chunk of req.setEncoding('utf8'))
        text += String(chunk);
    const body = JSON.parse(text.trim() === '' ? '{}' : text);
    if (typeof body !== 'object' || body === null || Array.isArray(body))
        throw fail('bad_input', 'the body must be a JSON object');
    return body;
}
export function createHttp(bridge) {
    const { log, sessions } = bridge;
    const agents = new Map(); // agent id to parent id, from POST /agents
    const delivered = new Set(); // "owner session turn" for each turn end /wait has handed out
    function report(id) {
        const found = sessions.report(id);
        if (found === undefined)
            throw fail('not_found', `no Codex session ${id}`);
        return found;
    }
    // Decision 9: the owner and the agents above it may act on a session, and main always may.
    function owned(body, id) {
        const caller = field(body, 'caller', true);
        let agent = report(id).owner;
        for (let hops = 0; agent !== undefined && agent !== caller && hops < 100; hops++)
            agent = agents.get(agent);
        if (agent !== caller && caller !== 'main')
            throw fail('not_owner', `${id} is not owned by ${caller} or an agent below it`);
    }
    async function ready() {
        await bridge.ensure(bridge.codex().state !== 'ready');
        const { state, reason, resetsAt } = bridge.codex();
        if (state !== 'ready')
            throw fail('unavailable', reason ?? 'Codex is unavailable', resetsAt ? { retry_after: resetsAt } : {});
    }
    const routes = {
        'GET /health': async () => {
            await bridge.ensure(true);
            return { version: bridge.version, pid: process.pid, codexVersion: bridge.codexVersion(), codex: bridge.codex(), running: sessions.health().running };
        },
        'POST /sessions': async (body) => {
            const [owner, task, cwd] = ['owner', 'task', 'cwd'].map((key) => field(body, key, true));
            const [name, model, effort, serviceTier] = ['name', 'model', 'effort', 'serviceTier'].map((key) => field(body, key));
            const sandbox = field(body, 'sandbox', false, ['workspace-write', 'read-only']);
            const network = body.network;
            if (!['boolean', 'undefined'].includes(typeof network))
                throw fail('bad_input', 'network must be true or false');
            await ready();
            return { session: await sessions.start({ owner, task, cwd, name, model, effort, sandbox, network, serviceTier }) };
        },
        'POST /sessions/:id/send': async (body, _query, _signal, id) => {
            owned(body, id);
            const mode = field(body, 'mode', false, ['auto', 'steer', 'new_turn']);
            const input = { message: field(body, 'message', true), mode, model: field(body, 'model'), effort: field(body, 'effort') };
            await ready();
            const { delivered: how, turn_id } = await sessions.send(id, input);
            return { delivered: how, turnId: turn_id };
        },
        'POST /sessions/:id/stop': async (body, _query, _signal, id) => {
            owned(body, id);
            return { state: await sessions.stop(id, field(body, 'mode', false, ['interrupt', 'close'])) };
        },
        // Returns once a watched turn has ended and that end has not yet gone to this owner; then it has.
        'GET /wait': async (_body, query, signal) => {
            const owner = field(query, 'owner', true);
            const ids = field(query, 'ids')?.split(',');
            const deadline = Date.now() + timeout(query, 20);
            for (;;) {
                const watched = ids?.map(report) ?? sessions.list(owner);
                const ended = watched.filter((r) => !isLive(r) && r.state !== 'closed' && !delivered.has(`${owner} ${r.session_id} ${r.turn_id}`));
                if (signal.aborted)
                    return {}; // the caller hung up, so nothing is handed out
                for (const r of ended)
                    delivered.add(`${owner} ${r.session_id} ${r.turn_id}`);
                if (ended.length > 0)
                    return { reason: 'completed', sessions: watched, approvals: [] };
                if (!watched.some(isLive))
                    return { reason: 'nothing_running', sessions: watched, approvals: [] };
                if (Date.now() >= deadline)
                    return { reason: 'timeout' };
                await log.next(deadline - Date.now(), signal);
            }
        },
        'GET /status': async (_body, query) => ({
            codex: bridge.codex(), sessions: sessions.list(query.all === 'true' ? undefined : field(query, 'owner', true)), approvals: [],
        }),
        'POST /owners/transfer': async (body) => ({ moved: sessions.transfer(field(body, 'from', true), field(body, 'to', true)) }),
        'POST /agents': async ({ agents: list }) => {
            const valid = (a) => typeof a?.id === 'string' && (a.parentId == null || typeof a.parentId === 'string');
            if (!Array.isArray(list) || !list.every(valid))
                throw fail('bad_input', 'agents must be a list of { id, parentId }');
            agents.clear();
            for (const { id, parentId } of list)
                agents.set(id, parentId ?? undefined);
            return {};
        },
        'GET /events': async (_body, query, signal) => {
            const after = Number(query.after ?? 0);
            if (!Number.isInteger(after))
                throw fail('bad_input', 'after must be a sequence number');
            const deadline = Date.now() + timeout(query, 25);
            bridge.polled();
            while (log.after(after).length === 0 && Date.now() < deadline && !signal.aborted)
                await log.next(deadline - Date.now(), signal);
            bridge.polled();
            const events = log.after(after);
            return { events, next: events.at(-1)?.seq ?? log.seq() };
        },
        // What a reloaded plugin needs to redraw the graph; its /events loop goes on after seq.
        'GET /snapshot': async () => ({
            version: bridge.version, pid: process.pid, codex: bridge.codex(), seq: log.seq(), sessions: sessions.list(),
            agents: [...agents].map(([id, parentId]) => ({ id, parentId: parentId ?? null })), approvals: [],
        }),
        'POST /shutdown': async (body) => {
            setImmediate(() => bridge.shutdown(body.interrupt !== false, 'asked by /shutdown'));
            return {};
        },
    };
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://bridge');
        const match = /^\/sessions\/([^/]+)\/(send|stop)$/.exec(url.pathname);
        const key = `${req.method ?? 'GET'} ${match ? `/sessions/:id/${match[2]}` : url.pathname}`;
        const hungUp = new AbortController();
        res.on('close', () => hungUp.abort());
        let reply;
        try {
            const route = routes[key];
            if (route === undefined)
                throw fail('not_found', `no route ${key}`);
            reply = { ok: true, ...(await route(await readBody(req), Object.fromEntries(url.searchParams), hungUp.signal, match?.[1] ?? '')) };
        }
        catch (error) {
            const { code, extra, message } = (error ?? {});
            const known = typeof code === 'string' && Object.hasOwn(STATUS, code) ? code : undefined;
            const kind = known ?? (error instanceof SyntaxError || (error instanceof RpcError && error.kind === 'server') ? 'bad_input' : 'bridge_failed');
            if (kind === 'bridge_failed')
                line(`${key} failed: ${error instanceof Error ? error.stack : String(error)}`);
            reply = { ok: false, error: kind, message: message ?? String(error), ...extra };
        }
        res.writeHead(STATUS[reply.error ?? ''] ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    }
    return createServer((req, res) => void handle(req, res));
}
