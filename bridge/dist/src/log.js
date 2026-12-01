// The bridge's event log (plan 7.2). Each event gets a sequence number and a
// time, and the last 2,000 stay in memory for /events and /wait.
import { setTimeout as sleep } from 'node:timers/promises';
// The bridge's own lines go to stderr.
export const line = (text) => void process.stderr.write(`${new Date().toISOString()} ${text}\n`);
export function createLog(keep = 2000) {
    const events = [];
    let wake = Promise.withResolvers();
    return {
        append(fields) {
            const event = { seq: (events.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), ...fields };
            events.push(event);
            events.splice(0, events.length - keep);
            line(JSON.stringify(event));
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
    };
}
