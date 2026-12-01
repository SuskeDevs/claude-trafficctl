// The bridge's event log (plan 7.2). Each event gets a sequence number and a
// time, and the last 2,000 stay in memory for /events and /wait.
import { setTimeout as sleep } from 'node:timers/promises'

export type BridgeEvent = { seq: number; at: string; type: string; session_id?: string; [field: string]: unknown }
export type Log = ReturnType<typeof createLog>

// The bridge's own lines go to stderr.
export const line = (text: string): void => void process.stderr.write(`${new Date().toISOString()} ${text}\n`)

export function createLog(keep = 2000) {
  const events: BridgeEvent[] = []
  let wake = Promise.withResolvers<void>()

  return {
    append(fields: { type: string; session_id?: string; [field: string]: unknown }): void {
      const event: BridgeEvent = { seq: (events.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), ...fields }
      events.push(event)
      events.splice(0, events.length - keep)
      line(JSON.stringify(event))
      wake.resolve()
      wake = Promise.withResolvers()
    },
    after: (seq: number): BridgeEvent[] => events.filter((event) => event.seq > seq),
    seq: (): number => events.at(-1)?.seq ?? 0,
    // Resolves on the next event, after ms, or when signal aborts.
    async next(ms: number, signal: AbortSignal): Promise<void> {
      const done = new AbortController()
      await Promise.race([wake.promise, sleep(ms, undefined, { signal: AbortSignal.any([signal, done.signal]) }).catch(() => {})])
      done.abort()
    },
  }
}
