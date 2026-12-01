// The bridge's event log (plan 7.2). Each event gets a sequence number and a
// time. The last 2,000 stay in memory for /events and /wait, and each event of
// a session is appended to <state dir>/cx-N/events.jsonl.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
// The bridge's own lines go to stderr, which the launcher points at bridge.log.
export const line = (text) => void process.stderr.write(`${new Date().toISOString()} ${text}\n`);
export function createLog(stateDir, keep = 2000) {
    const events = [];
    let wake = Promise.withResolvers();
    // Best effort: a full disk must not stop the bridge.
    function write(sessionId, name, text, append = true) {
        const file = join(stateDir, sessionId, name);
        try {
            mkdirSync(join(stateDir, sessionId), { recursive: true, mode: 0o700 });
            if (append)
                appendFileSync(file, text);
            else
                writeFileSync(file, text);
        }
        catch (error) {
            line(`could not write ${file}: ${String(error)}`);
        }
        return file;
    }
    return {
        append(fields) {
            const event = { seq: (events.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), ...fields };
            events.push(event);
            events.splice(0, events.length - keep);
            if (event.session_id === undefined)
                line(JSON.stringify(event));
            else
                write(event.session_id, 'events.jsonl', `${JSON.stringify(event)}\n`);
            wake.resolve();
            wake = Promise.withResolvers();
        },
        after: (seq) => events.filter((event) => event.seq > seq),
        seq: () => events.at(-1)?.seq ?? 0,
        // Resolves on the next event, after ms, or when signal aborts.
        async next(ms, signal) {
            const done = new AbortController();
            await Promise.race([wake.promise, sleep(ms, undefined, { signal: AbortSignal.any([signal, done.signal]) }).catch(() => { })]);
            done.abort();
        },
        // A turn's full final message. The report's log_path names the file.
        final: (sessionId, turnId, text) => write(sessionId, `final-${turnId.replace(/[^\w.-]/g, '_')}.md`, text, false),
    };
}
