// Approvals: Codex's requests for permission or an answer, held until the session's owner, or the
// person through the plugin, answers (plan 8.5, section 9). A Codex subagent's request goes to its
// root session's owner. Nothing here answers on a timer; a stop the owner asked for cancels what is open.
import { line } from './log.js';
const fail = (code, message) => Object.assign(new Error(message), { code });
// Whether Codex offers a session-wide approval: it lists acceptForSession, or lists nothing.
// approve_for_session is acceptForSession only then, else a one-time accept. It never sends an
// execpolicy or network policy amendment: Codex saves those as permanent rules in its own config
// (plan 8.5). availableDecisions is sent live but missing from the 0.172 types (plan 4.5 row 9).
function sessionOffered(params) {
    const listed = params.availableDecisions;
    return !Array.isArray(listed) || listed.includes('acceptForSession');
}
const ONCE = 'Codex offered no session-wide approval, so this was approved once.';
// The permissions asked for, as a grant: Codex sends null for a part it does not ask about.
function grant({ network, fileSystem }) {
    return { ...(network === null ? {} : { network }), ...(fileSystem === null ? {} : { fileSystem }) };
}
// Codex's response for a decision (plan 8.5). Deny is always decline: Codex took it live although not listed.
// A permissions request lists no decisions; its scope session is the protocol's own session-wide grant.
function responseFor({ request }, { decision, answers }) {
    if (decision === 'escalate')
        throw fail('bad_input', 'escalate is handled by the plugin: it asks the person and answers with their choice');
    const session = decision === 'approve_for_session';
    switch (request.method) {
        case 'item/commandExecution/requestApproval':
        case 'item/fileChange/requestApproval': {
            const once = session && !sessionOffered(request.params);
            const pick = decision === 'deny' ? 'decline' : session && !once ? 'acceptForSession' : 'accept';
            return { result: { decision: pick }, applied: pick, ...(once ? { note: ONCE } : {}) };
        }
        case 'item/permissions/requestApproval': {
            const result = { permissions: decision === 'deny' ? {} : grant(request.params.permissions), scope: session ? 'session' : 'turn' };
            return { result, applied: decision === 'deny' ? 'decline' : session ? 'acceptForSession' : 'accept' };
        }
        case 'item/tool/requestUserInput': {
            if (decision === 'deny')
                throw fail('bad_input', 'a question cannot be denied: answer it, or escalate');
            const given = (answers ?? {});
            const ids = request.params.questions.map((q) => q.id);
            const listed = (id) => Array.isArray(given[id]) && given[id].every((text) => typeof text === 'string');
            if (!ids.every(listed))
                throw fail('bad_input', `answers must give each question id (${ids.join(', ')}) a list of strings`);
            const result = { answers: Object.fromEntries(ids.map((id) => [id, { answers: given[id] ?? [] }])) };
            return { result, applied: 'answered' };
        }
        default:
            throw fail('bad_input', `${request.method} takes no answer`);
    }
}
// What Codex is told when the session's stop makes a request moot: cancel, no permissions, no answers.
function cancelled(request) {
    if (request.method === 'item/permissions/requestApproval')
        return { permissions: {}, scope: 'turn' };
    if (request.method === 'item/tool/requestUserInput')
        return { answers: {} };
    return { decision: 'cancel' };
}
export function createApprovals(options) {
    const now = options.now ?? Date.now;
    const held = new Map();
    const closed = []; // approval ids in the order they closed; only the last 200 are kept
    let count = 0;
    const files = new Map(); // file change item id to its files, from item/started
    const view = ({ a, openedAt }) => ({ ...a, age_s: Math.round((now() - openedAt) / 1000) });
    const find = (id) => held.get(id) ?? (() => { throw fail('not_found', `no approval ${id}`); })();
    const pending = (owner) => [...held.values()].filter((h) => h.closed === undefined && (owner === undefined || h.a.owner === owner));
    function close(h, how, fields = {}) {
        h.closed = how;
        options.emit({ type: 'approval.closed', session_id: h.a.session_id, approval_id: h.a.approval_id, how, ...fields });
        closed.push(h.a.approval_id);
        for (const id of closed.splice(0, closed.length - 200))
            held.delete(id);
    }
    // A subagent's denial goes to its own turn: steering the root cancelled the root's open wait
    // on the subagent, which cost the root a model call (plan 4.5 row 12).
    function steer(h, text) {
        if (h.a.from_subagent === null)
            return options.steer(h.a.session_id, text);
        return options.steerThread(h.a.thread_id, h.request.params.turnId, text);
    }
    const clear = (requestId) => { for (const h of pending())
        if (h.request.id === requestId)
            close(h, 'resolved'); };
    // Refused or declined requests are logged as unknown_request, so the graph and the log show them.
    function refuse(request, why, sessionId) {
        if (request.method === 'mcpServer/elicitation/request') {
            options.respond(request.id, { action: 'decline', content: null, _meta: null });
        }
        else {
            options.respondError(request.id, -32601, `codex_swarm does not handle ${request.method}${sessionId ? '' : ' on this thread'}`);
        }
        const threadId = request.params?.threadId ?? null;
        options.emit({ type: 'unknown_request', session_id: sessionId, method: request.method, thread_id: threadId, why });
        line(`server request ${request.method} on thread ${String(threadId)} ${why}`);
    }
    return {
        // sessionId is the root session of the request's thread, undefined when the thread is not ours.
        open(request, sessionId) {
            if (request.method === 'mcpServer/elicitation/request')
                return refuse(request, 'declined: MCP elicitation is not supported', sessionId);
            const s = sessionId === undefined ? undefined : options.session(sessionId);
            if (s === undefined || sessionId === undefined)
                return refuse(request, 'refused: the thread is not one of ours');
            const base = { command: null, cwd: null, reason: null, network: null, files: [], permissions: null, questions: [] };
            const all = ['approve', 'approve_for_session', 'deny', 'escalate'];
            let a;
            if (request.method === 'item/commandExecution/requestApproval' || request.method === 'item/fileChange/requestApproval') {
                const decisions = sessionOffered(request.params) ? all : all.filter((d) => d !== 'approve_for_session');
                a = request.method === 'item/fileChange/requestApproval'
                    ? { ...base, kind: 'file_change', reason: request.params.reason ?? null, files: files.get(request.params.itemId) ?? [], decisions }
                    : {
                        ...base, kind: 'command', command: request.params.command ?? null, cwd: request.params.cwd ?? null, reason: request.params.reason ?? null,
                        network: request.params.networkApprovalContext ?? null, decisions,
                    };
            }
            else if (request.method === 'item/permissions/requestApproval') {
                a = { ...base, kind: 'permissions', cwd: request.params.cwd, reason: request.params.reason, permissions: request.params.permissions, decisions: all };
            }
            else if (request.method === 'item/tool/requestUserInput') {
                const questions = request.params.questions.map(({ id, header, question, options: o }) => ({ id, header, question, options: (o ?? []).map((x) => x.label) }));
                a = { ...base, kind: 'question', questions, decisions: ['approve', 'escalate'] };
            }
            else {
                return refuse(request, 'refused: not supported', sessionId);
            }
            const threadId = request.params.threadId;
            const sub = threadId === s.thread_id ? null : s.subagents.find((x) => x.thread_id === threadId);
            const approval = {
                approval_id: `ap-${(count += 1)}`, session_id: sessionId, thread_id: threadId, owner: s.owner,
                from_subagent: sub === null ? null : sub?.nickname ?? threadId, ...a, opened_at: new Date(now()).toISOString(), delivered_at: null,
            };
            const h = { a: approval, request, openedAt: now() };
            held.set(approval.approval_id, h);
            options.emit({ type: 'approval.opened', ...view(h) });
            return view(h);
        },
        get: (id) => view(find(id)),
        // The first answer wins; a later one gets already_answered, and one after Codex withdrew
        // the request or its app-server exited gets gone. Deny also steers the reason into the turn.
        async answer(id, input) {
            const h = find(id);
            if (h.closed === 'answered')
                throw fail('already_answered', `${id} was already answered`);
            if (h.closed !== undefined)
                throw fail('gone', `${id} is gone: ${h.closed === 'resolved' ? 'Codex withdrew it' : h.why ?? 'the app-server exited'}`);
            const { result, applied, note } = responseFor(h, input);
            close(h, 'answered', { decision: input.decision, applied, by: input.by, caller: input.caller, reason: input.reason });
            // The steer is written before the decline: while Codex waits on this request the turn is
            // surely active, so the reason cannot miss it or start a new turn. steer must write synchronously.
            const steered = input.decision !== 'deny' ? undefined
                : steer(h, `Denied: ${input.reason}`).catch((error) => line(`could not steer the denial of ${id}: ${String(error)}`));
            options.respond(h.request.id, result);
            await steered;
            return { approval_id: id, applied, ...(note === undefined ? {} : { note }), by: input.by };
        },
        // serverRequest/resolved: Codex no longer waits, after our answer or because it withdrew the request.
        clear,
        // Wired before sessions' onNotification: resolutions, and the files of a file change for its approval.
        onNotification(n) {
            if (n.method === 'serverRequest/resolved')
                clear(n.params.requestId);
            if (n.method !== 'item/started' || n.params.item.type !== 'fileChange')
                return;
            files.set(n.params.item.id, n.params.item.changes.map((change) => ({ path: change.path, kind: change.kind.type })));
            for (const key of [...files.keys()].slice(0, -100))
                files.delete(key);
        },
        forOwner: (owner) => pending(owner).map(view),
        all: () => pending().map(view),
        // For /wait: the owner's open approvals not yet handed to it, now marked delivered.
        deliver(owner) {
            const fresh = pending(owner).filter((h) => h.a.delivered_at === null);
            for (const h of fresh) {
                h.a.delivered_at = new Date(now()).toISOString();
                options.emit({ type: 'approval.delivered', session_id: h.a.session_id, approval_id: h.a.approval_id, owner });
            }
            return fresh.map(view);
        },
        // Open approvals follow their session to the new owner, which has not seen them yet.
        transfer(from, to) {
            const moved = pending(from);
            for (const h of moved)
                Object.assign(h.a, { owner: to, delivered_at: null });
            return moved.map((h) => h.a.approval_id);
        },
        // The app-server exited, and its requests with it.
        lostAll: (reason) => { for (const h of pending())
            close(h, 'gone', { reason }); },
        // The owner stopped the session (interrupt or close): each request still open on it is
        // answered as cancelled, so the app-server is not left waiting, and closes as gone.
        cancelSession(sessionId) {
            const open = pending().filter((h) => h.a.session_id === sessionId);
            for (const h of open) {
                options.respond(h.request.id, cancelled(h.request));
                h.why = 'its session was stopped';
                close(h, 'gone', { reason: h.why });
            }
            return open.map((h) => h.a.approval_id);
        },
    };
}
