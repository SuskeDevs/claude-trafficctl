// The plugin's side of the bridge (plan 7.1 to 7.3). ensureBridge finds this
// Claude session's bridge or launches it, call sends it one request over its
// Unix socket, startEventLoop follows its /events log in the background, and
// shutdown stops it when the session ends. Everything goes through `$`.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, HttpInit } from 'claude-code'
import type { Availability, BridgeRecord } from '../types'

export type BridgeFailed = { ok: false; error: 'bridge_failed'; message: string }
export type Ensured = { ok: true; socketPath: string } | BridgeFailed
/** What the bridge answers: `ok`, and `error` and `message` when it is false (plan 7.2). */
export type Reply = { ok: boolean; error?: string; message?: string; [field: string]: unknown }
export type BridgeEvent = { seq: number; at: string; type: string; [field: string]: unknown }
export type OnEvents = (events: BridgeEvent[]) => unknown

const LAUNCH_TIMEOUT_MS = 10_000
const POLL_SECONDS = 25
const MAX_BACKOFF_MS = 30_000
export const VERSION_TOAST = "The trafficctl plugin was updated while its bridge runs: this session's bridge stays on the old version, and a new Claude Code session picks up the new one."

const UNKNOWN: Availability = { state: 'unknown', reason: null, retryAfter: null }
const generation = atom({ plugin: 'trafficctl', key: 'generation' } as const, 0)
const bridge = atom({ plugin: 'trafficctl', key: 'bridge' } as const, null, { shape: 'bridge-1' })
const cursor = atom({ plugin: 'trafficctl', key: 'events' } as const, { pid: 0, seq: 0 }, { shape: 'events-1' })
const availability = atom({ plugin: 'trafficctl', key: 'availability' } as const, UNKNOWN, { shape: 'availability-1' })
const WARNED = { plugin: 'trafficctl', key: 'versionWarnedPid' } as const

const failed = (message: string): BridgeFailed => ({ ok: false, error: 'bridge_failed', message })
const text = (err: unknown): string => (err instanceof Error ? err.message : String(err))

type Place = { sessionId: string; socketPath: string; stateDir: string }

/** The socket and state folder of plan 7.1, both named after this Claude session. */
async function place($: EngineInterface): Promise<Place> {
  const sessionId = await $.session.id()
  const home = await $.env.get('HOME')
  const stateHome = (await $.env.get('XDG_STATE_HOME')) || (home ? `${home}/.local/state` : undefined)
  if (stateHome === undefined) throw new Error('neither XDG_STATE_HOME nor HOME is set, so the bridge has no state folder')
  const runtime = await $.env.get('XDG_RUNTIME_DIR')
  const temp = (await $.env.get('TMPDIR')) || '/tmp'
  const dir = runtime ? `${runtime}/claude-trafficctl` : `${temp}/claude-trafficctl-${(await $.process.run(['id', '-u'])).stdout.trim()}`
  return { sessionId, socketPath: `${dir}/${sessionId.slice(0, 12)}.sock`, stateDir: `${stateHome}/claude-trafficctl/${sessionId}` }
}

/** One request over the socket. Rejects when nothing, or something other than a bridge, answers there. */
async function request($: EngineInterface, socketPath: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const init: HttpInit = body === undefined
    ? { method, socketPath }
    : { method, socketPath, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const res = await $.http.fetch(`http://bridge${path}`, init)
  const reply: unknown = (() => { try { return JSON.parse(res.text) } catch { return undefined } })()
  if (typeof reply === 'object' && reply !== null && typeof (reply as Reply).ok === 'boolean') return reply as Reply
  // Not the bridge's answer: taken as no bridge there.
  throw new Error(`${method} ${path} got HTTP ${res.status} with no bridge reply`)
}

/** The bridge's /health reply, or undefined when nothing answers on the socket. */
async function health($: EngineInterface, socketPath: string): Promise<Reply | undefined> {
  return await request($, socketPath, 'GET', '/health').catch(() => undefined)
}

/** Runs the launcher, which exits once the bridge's socket accepts (plan 7.1). */
async function launch($: EngineInterface, at: Place): Promise<BridgeFailed | undefined> {
  const argv = ['node', `${$.plugin.root}/bridge/dist/src/launch.js`, '--socket', at.socketPath, '--session', at.sessionId, '--state-dir', at.stateDir]
  try {
    const out = await $.process.run(argv, { timeoutMs: LAUNCH_TIMEOUT_MS })
    if (out.exitCode !== 0) return failed(out.stderr.trim() || `the bridge launcher exited with code ${out.exitCode}`)
    const printed: unknown = JSON.parse(out.stdout.trim().split('\n').at(-1) ?? '')
    if (typeof (printed as { pid?: unknown } | null)?.pid !== 'number') return failed(`the bridge launcher printed no pid: ${out.stdout.trim()}`)
    return undefined
  } catch (err) {
    return failed(`the bridge launcher failed: ${text(err)}`)
  }
}

export function availabilityOf(codex: unknown): Availability {
  const { state, reason, resetsAt } = (codex ?? {}) as { state?: unknown; reason?: unknown; resetsAt?: unknown }
  const why = typeof reason === 'string' ? reason : null
  if (state === 'ready') return { state: 'ready', reason: null, retryAfter: null }
  if (state === 'unavailable') return { state: 'unavailable', reason: why ?? 'Codex is unavailable', retryAfter: typeof resetsAt === 'string' ? resetsAt : null }
  return { ...UNKNOWN, reason: why } // "starting", or no codex field at all
}

/** Whether Codex can take work, as this session last heard from its bridge (plan 13). */
export async function availabilityNow($: EngineInterface): Promise<Availability> {
  return await read($, availability)
}

async function setAvailability($: EngineInterface, codex: unknown): Promise<void> {
  const next = availabilityOf(codex)
  const now = await read($, availability)
  if (now.state !== next.state || now.reason !== next.reason || now.retryAfter !== next.retryAfter) await update($, availability, () => next)
}

let pluginVersion: string | undefined

/** A bridge older or newer than plugin.json gets one toast per bridge pid; no relaunch (plan 7.3). */
async function checkVersion($: EngineInterface, record: BridgeRecord): Promise<void> {
  try {
    pluginVersion ??= (JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version: string }).version
    if (record.version === pluginVersion) return
    const warned = await $.state.get(WARNED)
    if (warned.value === record.pid) return
    const { isSet } = await $.state.set(WARNED, record.pid, { ifVersion: warned.version })
    if (isSet) $.ui.toast(VERSION_TOAST)
  } catch (err) {
    $.ui.log(`the bridge version check failed: ${text(err)}`, { to: 'debug' })
  }
}

/** Takes a bridge that answered /health as this session's own. */
async function adopt($: EngineInterface, at: Pick<Place, 'sessionId' | 'socketPath'>, alive: Reply): Promise<void> {
  const record: BridgeRecord = { sessionId: at.sessionId, socketPath: at.socketPath, pid: Number(alive.pid), version: String(alive.version) }
  await update($, bridge, () => record)
  await setAvailability($, alive.codex)
  await checkVersion($, record)
}

async function ensureOnce($: EngineInterface): Promise<Ensured> {
  try {
    const at = await place($)
    let alive = await health($, at.socketPath)
    if (alive === undefined) {
      const launchFailed = await launch($, at)
      // Asked again even after a failed launch: another copy of the module may have won the race.
      alive = await health($, at.socketPath)
      if (alive === undefined) return launchFailed ?? failed(`the bridge started but nothing answers on ${at.socketPath}`)
    }
    if (!alive.ok) return failed(`the bridge's /health failed: ${alive.message ?? alive.error ?? 'no reason given'}`)
    await adopt($, at, alive)
    return { ok: true, socketPath: at.socketPath }
  } catch (err) {
    return failed(`the bridge could not be reached: ${text(err)}`)
  }
}

let pending: Promise<Ensured> | undefined

/** This session's bridge: the one answering on its socket, else one launch. Callers at once share it. */
export function ensureBridge($: EngineInterface): Promise<Ensured> {
  pending ??= ensureOnce($).finally(() => (pending = undefined))
  return pending
}

/** One request to the bridge; when nothing answers, one relaunch and one retry (plan 7.3). */
export async function call($: EngineInterface, method: string, path: string, body?: unknown): Promise<Reply> {
  const known = await read($, bridge)
  let socketPath = known !== null && known.sessionId === (await $.session.id()) ? known.socketPath : undefined
  for (let attempt = 0; ; attempt++) {
    if (socketPath === undefined) {
      const ensured = await ensureBridge($)
      if (!ensured.ok) return ensured
      socketPath = ensured.socketPath
    }
    try {
      return await request($, socketPath, method, path, body)
    } catch (err) {
      if (attempt === 1) return failed(`the bridge did not answer ${method} ${path}: ${text(err)}`)
      socketPath = undefined
    }
  }
}

/** One request to this session's bridge only when it is already known to be up: never a launch, and undefined when none answers. */
export async function callIfUp($: EngineInterface, method: string, path: string): Promise<Reply | undefined> {
  const known = await read($, bridge)
  if (known === null || known.sessionId !== (await $.session.id())) return undefined
  return await request($, known.socketPath, method, path).catch(() => undefined)
}

let loopGeneration: number | undefined

/**
 * Follows the bridge's /events in a loop of `$.clock.after` timers, which run
 * on after the hook that started it returns. It reads /snapshot first (and
 * again for a new bridge pid), keeps its place in state, backs off on errors,
 * and stops once a newer generation is in state: a reload or the session's end.
 */
export async function startEventLoop($: EngineInterface, onEvents: OnEvents, onSnapshot?: (snapshot: Reply) => unknown): Promise<void> {
  const mine = await read($, generation)
  if (loopGeneration === mine) return
  loopGeneration = mine
  let needsSnapshot = true
  let failures = 0
  const stale = async (): Promise<boolean> => (await read($, generation)) !== mine

  // One poll. False once the loop is stale and should stop.
  const poll = async (): Promise<boolean> => {
    if (await stale()) return false
    const known = await read($, bridge)
    if (known === null) throw new Error('no bridge is known yet')
    const at = await read($, cursor)
    if (needsSnapshot || at.pid !== known.pid) {
      const snapshot = await request($, known.socketPath, 'GET', '/snapshot')
      if (!snapshot.ok) throw new Error(snapshot.message ?? 'GET /snapshot failed')
      if (await stale()) return false
      await update($, cursor, () => ({ pid: known.pid, seq: Number(snapshot.seq) }))
      await setAvailability($, snapshot.codex)
      await onSnapshot?.(snapshot)
      needsSnapshot = false
      return true
    }
    const reply = await request($, known.socketPath, 'GET', `/events?after=${at.seq}&timeout=${POLL_SECONDS}`)
    if (!reply.ok) throw new Error(reply.message ?? 'GET /events failed')
    if (await stale()) return false
    const events = (reply.events ?? []) as BridgeEvent[]
    const codexState = events.findLast((event) => event.type === 'codex.state')
    if (codexState !== undefined) await setAvailability($, codexState)
    if (events.length > 0) await onEvents(events)
    await update($, cursor, () => ({ pid: known.pid, seq: Number(reply.next) }))
    return true
  }

  const tick = async (): Promise<void> => {
    try {
      if (!(await poll())) return
      failures = 0
    } catch (err) {
      failures += 1
      $.ui.log(`bridge events poll failed (${failures}): ${text(err)}`, { to: 'debug' })
    }
    $.clock.after(failures === 0 ? 0 : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (failures - 1)), () => void tick())
  }
  $.clock.after(0, () => void tick())
}

/** Plugin reload (plan 7.3): a bridge already answering for this session is taken up and followed again. True when one answered. */
export async function resume($: EngineInterface, onEvents: OnEvents, onSnapshot?: (snapshot: Reply) => unknown): Promise<boolean> {
  const at = await place($)
  const alive = await health($, at.socketPath)
  if (alive?.ok !== true) return false
  await adopt($, at, alive)
  await startEventLoop($, onEvents, onSnapshot)
  return true
}

/** Whether an earlier bridge left Codex sessions in this Claude session's state folder (finding 18). */
export async function hasSavedSessions($: EngineInterface): Promise<boolean> {
  try {
    return (await $.fs.list((await place($)).stateDir)).some((entry) => /^cx-\d+$/.test(entry.name))
  } catch {
    return false // no folder: nothing was saved
  }
}

/** Called at every session.start, a reload's too: an /events loop of an older generation stops. */
export async function newGeneration($: EngineInterface): Promise<number> {
  return await update($, generation, (n) => n + 1)
}

/** Session end or /clear: stops the loop, forgets the bridge and asks it to exit. */
export async function shutdown($: EngineInterface): Promise<void> {
  await newGeneration($)
  const known = await read($, bridge)
  if (known === null) return
  await update($, bridge, () => null)
  await request($, known.socketPath, 'POST', '/shutdown', { interrupt: true }).catch(() => undefined) // already gone
}
