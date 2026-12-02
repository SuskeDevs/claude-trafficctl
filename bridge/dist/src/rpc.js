// The JSON-RPC client for `codex app-server` over stdio. The framing is the
// real app-server's (checked against Codex 0.172.0): one JSON object per line,
// JSON-RPC 2.0 shapes without the "jsonrpc" field. Notifications also carry an
// `emittedAtMs` time beside `method` and `params`.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
// Why a request failed: the server answered with an error, no answer came in
// time, or the app-server is gone.
export class RpcError extends Error {
    kind;
    code;
    data;
    constructor(kind, message, code, data) {
        super(message);
        this.kind = kind;
        this.code = code;
        this.data = data;
    }
}
// Streaming deltas the bridge never reads. It works from whole items
// (item/started, item/completed), so opting out keeps the pipe quiet.
const OPT_OUT_METHODS = [
    'item/agentMessage/delta', 'item/plan/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/summaryPartAdded',
    'item/reasoning/textDelta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta',
];
export function createClient(options) {
    const [command = '', ...args] = options.argv;
    const log = options.log ?? ((line) => void process.stderr.write(`${line}\n`));
    // detached gives the app-server its own process group, so a signal sent to
    // the group by its PID also reaches the native binary the codex script starts.
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: 'pipe', detached: true });
    const pending = new Map();
    const exited = Promise.withResolvers();
    let exit;
    let nextId = 1;
    let stderr = '';
    let buffer = '';
    // Runs a caller's callback so that a throw is logged and routing goes on.
    function guarded(what, call) {
        try {
            call();
            return true;
        }
        catch (error) {
            log(`rpc: the ${what} handler threw: ${String(error)}`);
            return false;
        }
    }
    function send(message) {
        if (exit !== undefined || child.stdin.writableEnded) {
            log(`rpc: app-server not running, dropped ${JSON.stringify(message).slice(0, 200)}`);
            return false;
        }
        // JSON.stringify leaves out a params field that is undefined.
        child.stdin.write(`${JSON.stringify(message)}\n`);
        return true;
    }
    function respondError(id, code, message) {
        send({ id, error: { code, message } });
    }
    function handleLine(line) {
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            message = undefined;
        }
        if (typeof message !== 'object' || message === null || Array.isArray(message)) {
            log(`rpc: skipped an unparsable line from app-server: ${line.slice(0, 200)}`);
            return;
        }
        const { id, method, result, error } = message;
        const hasId = id !== undefined && id !== null;
        if (typeof method === 'string' && hasId) {
            const handler = options.onServerRequest;
            if (handler === undefined) {
                log(`rpc: no handler for server request ${method}, refused`);
                respondError(id, -32601, `codex_swarm does not handle ${method}`);
            }
            else if (!guarded(`server request ${method}`, () => handler(message))) {
                respondError(id, -32603, `codex_swarm failed while handling ${method}`);
            }
            return;
        }
        if (typeof method === 'string') {
            const handler = options.onNotification;
            guarded(`notification ${method}`, () => handler?.(message));
            return;
        }
        const waiting = hasId ? pending.get(id) : undefined;
        if (!hasId || waiting === undefined) {
            log(`rpc: skipped a reply that matches no open request: ${line.slice(0, 200)}`);
            return;
        }
        pending.delete(id);
        clearTimeout(waiting.timer);
        if (error === undefined) {
            waiting.resolve(result);
        }
        else {
            waiting.reject(new RpcError('server', `${waiting.method}: ${error.message}`, error.code, error.data));
        }
    }
    function finish(code, signal, error) {
        if (exit !== undefined) {
            return;
        }
        const info = error === undefined ? { code, signal, stderr } : { code, signal, stderr, error };
        exit = info;
        const how = error ?? (signal ?? `code ${String(code)}`);
        for (const waiting of pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(new RpcError('exited', `app-server exited (${how}) before answering ${waiting.method}`));
        }
        pending.clear();
        guarded('exit', () => options.onExit?.(info));
        exited.resolve(info);
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
            const line = buffer.slice(0, end).replace(/\r$/, '');
            buffer = buffer.slice(end + 1);
            if (line.trim() !== '') {
                handleLine(line);
            }
        }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
    });
    // A write after the app-server died fails with EPIPE; the exit path reports it.
    child.stdin.on('error', (error) => log(`rpc: app-server stdin: ${error.message}`));
    child.on('error', (error) => {
        log(`rpc: app-server: ${error.message}`);
        if (child.pid === undefined) {
            finish(null, null, error.message);
        }
    });
    // close, not exit: it fires once stdout has been read to the end.
    child.on('close', (code, signal) => finish(code, signal));
    function request(method, params, timeoutMs = 60_000) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
            if (!send({ id, method, params })) {
                reject(new RpcError('exited', `app-server not running, ${method} not sent`));
                return;
            }
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new RpcError('timeout', `${method} got no answer in ${timeoutMs} ms`));
            }, timeoutMs);
            pending.set(id, { method, timer, resolve: resolve, reject });
        });
    }
    return {
        pid: child.pid,
        request,
        notify: (method, params) => void send({ method, params }),
        respond: (id, result) => void send({ id, result }),
        respondError,
        // The handshake: initialize, then the initialized notification.
        async initialize(version) {
            const params = {
                clientInfo: { name: 'codex_swarm', title: 'claude-trafficctl', version },
                capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: OPT_OUT_METHODS },
            };
            const response = await request('initialize', params, 20_000);
            send({ method: 'initialized' });
            return response;
        },
        // Closes stdin, as the real app-server exits on that. If it is still
        // running after graceMs, SIGTERM goes to its process group by PID, then
        // SIGKILL after another graceMs.
        async close(graceMs = 3000) {
            child.stdin.end();
            for (const signal of ['SIGTERM', 'SIGKILL']) {
                // The timer is unref'd so it does not hold the bridge open once the child is gone.
                const gone = await Promise.race([exited.promise.then(() => true), sleep(graceMs, false, { ref: false })]);
                if (gone || child.pid === undefined) {
                    break;
                }
                log(`rpc: app-server ${child.pid} still running, sending ${signal} to its process group`);
                try {
                    process.kill(-child.pid, signal);
                }
                catch {
                    child.kill(signal);
                }
            }
            return exited.promise;
        },
    };
}
