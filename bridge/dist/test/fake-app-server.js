// A scripted stand-in for `codex app-server`, for the bridge tests.
// It speaks the same framing: one JSON object per line, no "jsonrpc" field.
// It answers initialize, and takes its cues as requests named fake/...
// Like the real one it exits with code 0 when stdin closes, unless started
// with --ignore-eof. With --ignore-sigterm it also ignores SIGTERM.
const flags = new Set(process.argv.slice(2));
const received = [];
// Open server requests: their id, and the cue request waiting for the answer.
const asked = new Map();
const askedInTurn = new Map(); // server requests sent by an ask: turn
let asks = 0;
let buffer = '';
// Threads and turns, for the session tests. Ids count up from 1 in each fake process.
const before = new Map(); // method to notifications sent just before its next reply
const running = new Map(); // thread id to its running turn id
let threads = 0;
let turns = 0;
const goals = new Map(); // thread id to its goal, as thread/goal/set leaves it
// For the restore tests: the thread id prefix, and the threads Codex has deleted or archived
// (FAKE_THREADS, { deleted, archived }), as the live app-server answers about them (finding 18).
const prefix = process.env.FAKE_THREAD_PREFIX ?? 'thr-';
let gone = JSON.parse(process.env.FAKE_THREADS ?? '{}');
const fail = (id, message) => write({ id, error: { code: -32600, message } });
function write(message) {
    process.stdout.write(`${JSON.stringify(message)}\n`);
}
function notify(method, params) {
    write({ method, params, emittedAtMs: Date.now() });
}
// A split answer goes out in two writes 20 ms apart, so the reader sees half a line first.
function answer(id, result, delayMs = 0, split = false) {
    const line = `${JSON.stringify({ id, result })}\n`;
    const cut = split ? 10 : line.length;
    setTimeout(() => process.stdout.write(line.slice(0, cut)), delayMs);
    setTimeout(() => process.stdout.write(line.slice(cut)), delayMs + 20);
}
function handle(message) {
    const { id, method, params = {} } = message;
    if (method === undefined) {
        // An answer to one of our server requests: hand it to the cue that asked.
        const inTurn = askedInTurn.get(String(id));
        if (inTurn !== undefined) {
            // Codex resolves the request, then the turn ends with the answer it got as its final message.
            const { threadId, turn } = inTurn;
            notify('serverRequest/resolved', { threadId, requestId: id });
            running.delete(String(threadId));
            notify('item/completed', { threadId, turnId: turn.id, item: { type: 'agentMessage', id: 'final', text: JSON.stringify(message.result ?? message), phase: 'final_answer' } });
            return notify('turn/completed', { threadId, turn: { ...turn, status: 'completed' } });
        }
        const cueId = asked.get(String(id));
        asked.delete(String(id));
        answer(cueId, { answer: message });
        return;
    }
    if (id === undefined) {
        return;
    }
    switch (method) {
        case 'initialize':
            return answer(id, { userAgent: 'fake/0.0.0', codexHome: '/fake/codex-home', platformFamily: 'unix', platformOs: 'linux' });
        case 'fake/received':
            return answer(id, { messages: received });
        case 'fake/echo':
            return answer(id, { value: params.value }, Number(params.delayMs ?? 0), params.split === true);
        case 'fake/notify': {
            // A turn started or ended by a cue counts for turn/steer and turn/interrupt, as on a subagent's thread.
            const { threadId, turn } = params.params;
            if (params.method === 'turn/started') {
                running.set(String(threadId), turn?.id);
            }
            if (params.method === 'turn/completed') {
                running.delete(String(threadId));
            }
            notify(params.method, params.params);
            return answer(id, {});
        }
        case 'fake/serverRequest': {
            asks += 1;
            asked.set(`srv-${asks}`, id);
            return write({ id: `srv-${asks}`, method: params.method, params: params.params });
        }
        case 'fake/garbage':
            process.stdout.write('this is not json\n');
            return answer(id, {});
        case 'fake/exit':
            return process.exit(Number(params.code ?? 0));
        case 'fake/before':
            before.set(String(params.method), params.notifications);
            return answer(id, {});
        case 'fake/threads':
            gone = params;
            return answer(id, {});
        case 'fake/endTurn':
            // The turn ends here without a turn/completed, as when one is still on its way.
            running.delete(String(params.threadId));
            return answer(id, {});
        case 'thread/start':
            threads += 1;
            return answer(id, { thread: { id: `${prefix}${threads}`, parentThreadId: null, source: 'appServer' }, model: params.model ?? 'gpt-fake', reasoningEffort: 'medium' });
        case 'turn/start': {
            turns += 1;
            const turn = { id: `turn-${turns}`, status: 'inProgress', items: [], error: null };
            const { threadId } = params;
            running.set(String(threadId), turn.id);
            for (const note of before.get(method) ?? [])
                notify(note.method, note.params);
            before.delete(method);
            // A task that starts with "finish:" ends 50 ms later with the rest as its final answer.
            const text = String(params.input?.[0]?.text ?? '');
            if (text.startsWith('finish:')) {
                setTimeout(() => {
                    running.delete(String(threadId));
                    notify('item/completed', { threadId, turnId: turn.id, item: { type: 'agentMessage', id: 'final', text: text.slice(7), phase: 'final_answer' } });
                    notify('turn/completed', { threadId, turn: { ...turn, status: 'completed' } });
                }, 50);
            }
            // A task that starts with "ask:" asks to run the rest as a command, as Codex does (plan 4.5 row 9).
            if (text.startsWith('ask:')) {
                asks += 1;
                askedInTurn.set(`srv-${asks}`, { threadId, turn });
                const availableDecisions = ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: text.slice(4).split(' ') } }, 'cancel'];
                const ask = { kind: 'command', threadId, turnId: turn.id, itemId: 'exec-1', reason: 'needs the network', command: text.slice(4), cwd: '/work/repo', availableDecisions };
                setTimeout(() => write({ id: `srv-${asks}`, method: 'item/commandExecution/requestApproval', params: ask }), 50);
            }
            return answer(id, { turn });
        }
        case 'account/read':
            return answer(id, { account: { type: 'chatgpt', email: null, planType: 'pro', workspaceName: null }, userId: null });
        case 'account/rateLimits/read': {
            const primary = { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1_800_000_000 };
            return answer(id, { ordinaryUsageAllowed: true, rateLimits: { primary, secondary: null, planType: 'pro', rateLimitReachedType: null } });
        }
        case 'turn/steer':
            if (running.get(String(params.threadId)) === params.expectedTurnId) {
                return answer(id, { turnId: params.expectedTurnId });
            }
            return write({ id, error: { code: -32600, message: 'no active turn to steer' } });
        case 'turn/interrupt': {
            // Taken to fail like turn/steer when the turn has ended; not seen live.
            if (running.get(String(params.threadId)) !== params.turnId) {
                return write({ id, error: { code: -32600, message: 'no active turn to interrupt' } });
            }
            running.delete(String(params.threadId));
            const turn = { id: params.turnId, status: 'interrupted', items: [], error: null };
            setTimeout(() => notify('turn/completed', { threadId: params.threadId, turn }), 40);
            return answer(id, {});
        }
        case 'model/list': {
            // Two pages, so the bridge must follow nextCursor.
            const model = (id, efforts, tiers, hidden = false) => ({
                id, model: id, hidden, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' })),
                serviceTiers: tiers.map((tier) => ({ id: tier, name: tier, description: '' })),
            });
            if (params.cursor == null)
                return answer(id, { data: [model('model-a', ['low', 'high'], ['fast'])], nextCursor: 'page-2' });
            return answer(id, { data: [model('model-b', ['medium'], [], true)], nextCursor: null });
        }
        case 'thread/goal/set': {
            // As the live 0.172 answers (a no-turn probe): the goal back, and thread/goal/updated with no turn id.
            const threadId = String(params.threadId);
            const old = goals.get(threadId) ?? {};
            const keep = (key, fallback) => (params[key] !== undefined ? params[key] : old[key] ?? fallback);
            const goal = { threadId, objective: keep('objective', ''), status: keep('status', 'active'), tokenBudget: keep('tokenBudget', null), tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 };
            goals.set(threadId, goal);
            answer(id, { goal });
            return notify('thread/goal/updated', { threadId, turnId: null, goal });
        }
        case 'thread/goal/clear':
            goals.delete(String(params.threadId));
            answer(id, { cleared: true });
            return notify('thread/goal/cleared', { threadId: params.threadId });
        case 'thread/unsubscribe':
            return answer(id, { status: 'unsubscribed' });
        case 'thread/read':
            if (gone.deleted?.includes(String(params.threadId)))
                return fail(id, `thread/read: thread not loaded: ${String(params.threadId)}`);
            return answer(id, { thread: { id: params.threadId, status: { type: 'notLoaded' } } });
        case 'thread/list': {
            const ids = (params.includedThreadIds ?? []).filter((thread) => !gone.deleted?.includes(thread));
            return answer(id, { data: ids.filter((thread) => gone.archived?.includes(thread) === (params.archived === true)).map((thread) => ({ id: thread })), nextCursor: null });
        }
        case 'thread/resume':
            if (gone.deleted?.includes(String(params.threadId)))
                return fail(id, `thread/resume: no rollout found for thread id ${String(params.threadId)}`);
            if (gone.archived?.includes(String(params.threadId))) {
                return fail(id, `thread/resume: session ${String(params.threadId)} is archived. Run \`codex unarchive ${String(params.threadId)}\` to unarchive it first.`);
            }
            return answer(id, { thread: { id: params.threadId, parentThreadId: null, source: 'appServer' }, model: params.model ?? 'gpt-fake', reasoningEffort: 'medium' });
        default:
            write({ error: { code: -32600, message: `Invalid request: unknown variant \`${method}\`` }, id });
    }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const message = JSON.parse(line);
        received.push(message);
        handle(message);
    }
});
process.stdin.on('end', () => {
    if (!flags.has('--ignore-eof')) {
        process.exit(0);
    }
    // Stay up as a stuck server would, but never past 20 s, so no test leaves it behind.
    setTimeout(() => process.exit(4), 20_000);
});
if (flags.has('--ignore-sigterm')) {
    process.on('SIGTERM', () => { });
}
export {};
