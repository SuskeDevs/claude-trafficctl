// The plugin's side of the bridge (plan 7.1 to 7.3). ensureBridge finds this
// Claude session's bridge or launches it, call sends it one request over its
// Unix socket, startEventLoop follows its /events log in the background, and
// shutdown stops it when the session ends. A bridge of another version than the
// plugin's is replaced while Codex is idle: the new one restores the sessions
// from the same state folder. Everything goes through `$`.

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
/** How long an old bridge has to exit after /shutdown before it is kept after all, and how often that is checked. */
const GONE_MS = 10_000
const GONE_POLL_MS = 200
/** Events after which a bridge waiting to be replaced may have gone idle; an /events poll that timed out with none counts too. */
const SETTLING = new Set(['turn.completed', 'approval.closed', 'session.closed'])
export const VERSION_TOAST = 'The trafficctl plugin was updated while Codex is working. Its bridge moves to the new version once no Codex turn runs and no approval waits.'

const UNKNOWN: Availability = { state: 'unknown', reason: null, retryAfter: null }
const generation = atom({ plugin: 'trafficctl', key: 'generation' } as const, 0)
const bridge = atom({ plugin: 'trafficctl', key: 'bridge' } as const, null, { shape: 'bridge-1' })
const cursor = atom({ plugin: 'trafficctl', key: 'events' } as const, { pid: 0, seq: 0 }, { shape: 'events-1' })
const availability = atom({ plugin: 'trafficctl', key: 'availability' } as const, UNKNOWN, { shape: 'availability-1' })
const WARNED = { plugin: 'trafficctl', key: 'versionWarnedPid' } as const
const launchedBy = atom({ plugin: 'trafficctl', key: 'launchedBy' } as const, '')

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

let pluginVersion: string | undefined
async function ownVersion($: EngineInterface): Promise<string> {
  pluginVersion ??= (JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version: string }).version
  return pluginVersion
}

/** Runs the launcher, which exits once the bridge's socket accepts (plan 7.1), and notes the bridge as this plugin version's own. */
async function launch($: EngineInterface, at: Place): Promise<BridgeFailed | undefined> {
  const argv = ['node', `${$.plugin.root}/bridge/dist/src/launch.js`, '--socket', at.socketPath, '--session', at.sessionId, '--state-dir', at.stateDir]
  try {
    const out = await $.process.run(argv, { timeoutMs: LAUNCH_TIMEOUT_MS })
    if (out.exitCode !== 0) return failed(out.stderr.trim() || `the bridge launcher exited with code ${out.exitCode}`)
    const printed: unknown = JSON.parse(out.stdout.trim().split('\n').at(-1) ?? '')
    const pid = (printed as { pid?: unknown } | null)?.pid
    if (typeof pid !== 'number') return failed(`the bridge launcher printed no pid: ${out.stdout.trim()}`)
    const version = await ownVersion($).catch(() => undefined)
    if (version !== undefined) await update($, launchedBy, () => `${pid} ${version}`)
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

/** Takes a bridge that answered /health as this session's own. */
async function adopt($: EngineInterface, at: Pick<Place, 'sessionId' | 'socketPath'>, alive: Reply): Promise<void> {
  const record: BridgeRecord = { sessionId: at.sessionId, socketPath: at.socketPath, pid: Number(alive.pid), version: String(alive.version) }
  await update($, bridge, () => record)
  await setAvailability($, alive.codex)
}

/** The pid of a bridge kept, though of another version, because Codex was busy: the /events loop replaces it at the first idle moment. */
let outdatedPid: number | undefined

/** Another version than plugin.json's, and not launched by this plugin version (whose own bridge cannot be newer than it is). */
async function isOutdated($: EngineInterface, alive: Reply): Promise<boolean> {
  try {
    const version = await ownVersion($)
    return String(alive.version) !== version && (await read($, launchedBy)) !== `${String(alive.pid)} ${version}`
  } catch (err) {
    $.ui.log(`the bridge version check failed: ${text(err)}`, { to: 'debug' })
    return false
  }
}

/** No Codex turn running, a subagent's included, and no approval open: what a relaunch waits for. */
async function isIdle($: EngineInterface, socketPath: string): Promise<boolean> {
  const status = await request($, socketPath, 'GET', '/status?all=true').catch(() => undefined)
  const busy = (state: unknown): boolean => state === 'running' || String(state).startsWith('needs_')
  const sessions = (status?.sessions ?? []) as { state?: unknown; subagents?: { state?: unknown }[] }[]
  return status?.ok === true && ((status.approvals ?? []) as unknown[]).length === 0 &&
    !sessions.some((r) => busy(r.state) || (r.subagents ?? []).some((sub) => busy(sub.state)))
}

/**
 * An outdated bridge (plan 7.3): while Codex is busy it is kept, with one toast per
 * bridge pid. Idle, it is asked to exit, without interrupting anything, and this
 * plugin's bridge is launched on the same state folder, which restores its sessions
 * and their owners from summary.json. Returns the /health of the bridge to adopt.
 */
async function replace($: EngineInterface, at: Place, old: Reply): Promise<Reply | BridgeFailed> {
  const pid = Number(old.pid)
  if (!(await isIdle($, at.socketPath))) {
    outdatedPid = pid
    const warned = await $.state.get(WARNED)
    if (warned.value !== pid && (await $.state.set(WARNED, pid, { ifVersion: warned.version })).isSet) $.ui.toast(VERSION_TOAST)
    return old
  }
  $.ui.log(`replacing bridge ${pid} (version ${String(old.version)}) with this plugin's`, { to: 'debug' })
  await update($, bridge, () => null) // calls meanwhile wait on this ensureBridge
  await request($, at.socketPath, 'POST', '/shutdown', { interrupt: false }).catch(() => undefined)
  // /snapshot, not /health, asks whether it is still there: /health would start its app-server again.
  for (let waited = 0; await request($, at.socketPath, 'GET', '/snapshot').then(() => true, () => false); waited += GONE_POLL_MS) {
    if (waited >= GONE_MS) {
      $.ui.log(`bridge ${pid} did not exit after /shutdown; it is kept`, { to: 'debug' })
      return old
    }
    await $.clock.sleep(GONE_POLL_MS)
  }
  outdatedPid = undefined
  const launchFailed = await launch($, at)
  return (await health($, at.socketPath)) ?? launchFailed ?? failed(`the bridge started but nothing answers on ${at.socketPath}`)
}

async function ensureOnce($: EngineInterface, answered?: Reply): Promise<Ensured> {
  try {
    const at = await place($)
    let alive = answered ?? await health($, at.socketPath)
    if (alive === undefined) {
      const launchFailed = await launch($, at)
      // Asked again even after a failed launch: another copy of the module may have won the race.
      alive = await health($, at.socketPath)
      if (alive === undefined) return launchFailed ?? failed(`the bridge started but nothing answers on ${at.socketPath}`)
    }
    if (alive.ok && (await isOutdated($, alive))) {
      const fresh = await replace($, at, alive)
      if (!fresh.ok) return failed(`replacing the bridge of version ${String(alive.version)} failed: ${fresh.message ?? fresh.error ?? 'no reason given'}`)
      alive = fresh
    }
    if (!alive.ok) return failed(`the bridge's /health failed: ${alive.message ?? alive.error ?? 'no reason given'}`)
    await adopt($, at, alive)
    return { ok: true, socketPath: at.socketPath }
  } catch (err) {
    return failed(`the bridge could not be reached: ${text(err)}`)
  }
}

let pending: Promise<Ensured> | undefined

/** This session's bridge: the one answering on its socket (`answered`, when its /health is in hand), else one launch. Callers at once share it. */
export function ensureBridge($: EngineInterface, answered?: Reply): Promise<Ensured> {
  pending ??= ensureOnce($, answered).finally(() => (pending = undefined))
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
    // A bridge kept because Codex was busy is replaced at the first idle moment; the next poll then reads the new one's /snapshot.
    if (outdatedPid === known.pid && (events.length === 0 || events.some((e) => SETTLING.has(e.type)))) await ensureBridge($)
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

/**
 * Plugin reload (plan 7.3): a bridge already answering for this session is taken up,
 * or replaced when the reload brought a new version, and followed again. True when one answered.
 */
export async function resume($: EngineInterface, onEvents: OnEvents, onSnapshot?: (snapshot: Reply) => unknown): Promise<boolean> {
  const alive = await health($, (await place($)).socketPath)
  if (alive?.ok !== true) return false
  const ensured = await ensureBridge($, alive)
  if (!ensured.ok) {
    $.ui.log(`taking up the bridge failed: ${ensured.message}`, { to: 'debug' })
    return false
  }
  await startEventLoop($, onEvents, onSnapshot)
  return true
}

/** This Claude session's state folder and the folder its socket goes in, for /trafficctl doctor and clear. */
export async function bridgeFolders($: EngineInterface): Promise<{ stateDir: string; socketDir: string }> {
  const { stateDir, socketPath } = await place($)
  return { stateDir, socketDir: socketPath.slice(0, socketPath.lastIndexOf('/')) }
}

/** For /trafficctl doctor: this session's bridge as it stands, never launched; whether it is of another version, and whether its replacement waits for Codex to go idle. */
export async function bridgeNow($: EngineInterface): Promise<{ pid: number; version: string; outdated: boolean; pending: boolean; codex: unknown } | undefined> {
  // /snapshot, as it starts no app-server, unlike /health.
  const reply = await request($, (await place($)).socketPath, 'GET', '/snapshot').catch(() => undefined)
  if (reply?.ok !== true) return undefined
  const pid = Number(reply.pid)
  return { pid, version: String(reply.version), outdated: await isOutdated($, reply), pending: outdatedPid === pid, codex: reply.codex }
}

export { ownVersion }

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
