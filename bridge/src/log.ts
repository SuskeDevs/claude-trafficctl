// The bridge's event log (plan 7.2). Each event gets a sequence number and a
// time. The last 2,000 stay in memory for /events and /wait, and each event of
// a session is appended to <state dir>/cx-N/events.jsonl, beside the session's
// summary.json and its final messages.
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export type BridgeEvent = { seq: number; at: string; type: string; session_id?: string; [field: string]: unknown }
export type Log = ReturnType<typeof createLog>

// The bridge's own lines go to stderr, which the launcher points at bridge.log.
export const line = (text: string): void => void process.stderr.write(`${new Date().toISOString()} ${text}\n`)

export function createLog(stateDir: string, keep = 2000) {
  const events: BridgeEvent[] = []
  let wake = Promise.withResolvers<void>()

  // Best effort: a full disk must not stop the bridge.
  function write(sessionId: string, name: string, text: string, append = true): string {
    const file = join(stateDir, sessionId, name)
    try {
      mkdirSync(join(stateDir, sessionId), { recursive: true, mode: 0o700 })
      if (append) appendFileSync(file, text)
      else {
        writeFileSync(`${file}.tmp`, text) // renamed into place, so a reader never sees half a file
        renameSync(`${file}.tmp`, file)
      }
    } catch (error) {
      line(`could not write ${file}: ${String(error)}`)
    }
    return file
  }

  return {
    append(fields: { type: string; session_id?: string; [field: string]: unknown }): void {
      const event: BridgeEvent = { seq: (events.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), ...fields }
      events.push(event)
      events.splice(0, events.length - keep)
      if (event.session_id === undefined) line(JSON.stringify(event))
      else write(event.session_id, 'events.jsonl', `${JSON.stringify(event)}\n`)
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
    // A turn's full final message. The report's log_path names the file.
    final: (sessionId: string, turnId: string, text: string): string => write(sessionId, `final-${turnId.replace(/[^\w.-]/g, '_')}.md`, text, false),
    folder: (sessionId: string): string => join(stateDir, sessionId),
    // A session folder's events.jsonl, read from its end: the last 512 KB at most, whole lines only.
    read(folder: string): BridgeEvent[] {
      try {
        const file = join(folder, 'events.jsonl')
        const size = statSync(file).size
        const tail = Buffer.alloc(Math.min(size, 512 * 1024))
        const fd = openSync(file, 'r')
        readSync(fd, tail, 0, tail.length, size - tail.length)
        closeSync(fd)
        return tail.toString('utf8').split('\n').slice(size > tail.length ? 1 : 0).flatMap((text) => {
          try {
            return [JSON.parse(text) as BridgeEvent]
          } catch {
            return []
          }
        })
      } catch {
        return []
      }
    },
    summary: (sessionId: string, summary: object): void => void write(sessionId, 'summary.json', `${JSON.stringify(summary)}\n`, false),
    // What an earlier bridge for this Claude session left: each readable summary.json, and the highest cx-N folder, summary or not.
    saved(): { summaries: unknown[]; highest: number } {
      const numbers = (() => {
        try {
          return readdirSync(stateDir).flatMap((name) => /^cx-(\d+)$/.exec(name)?.[1] ?? []).map(Number).sort((a, b) => a - b)
        } catch {
          return []
        }
      })()
      const summaries = numbers.flatMap((n) => {
        try {
          return [JSON.parse(readFileSync(join(stateDir, `cx-${n}`, 'summary.json'), 'utf8')) as unknown]
        } catch {
          return []
        }
      })
      return { summaries, highest: numbers.at(-1) ?? 0 }
    },
  }
}
