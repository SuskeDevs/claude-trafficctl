// The plugin's way in: HTTP on a Unix socket (plan 7.2). Bodies are JSON, every
// response has ok, and errors are { ok: false, error, message } with the codes
// of plan 8.
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Approvals, Decision } from './approvals.ts'
import { line } from './log.ts'
import type { Log } from './log.ts'
import { RpcError } from './rpc.ts'
import type { GoalInput, Sandbox, SendInput, SessionReport, Sessions, SessionSummary } from './sessions.ts'

export type Codex = {
  state: 'ready' | 'starting' | 'unavailable'; reason: string | null; resetsAt: string | null
  plan: string | null; usedPercent: number | null; windowMins: number | null
}
/** One model of Codex's model/list: the ids start takes, and the efforts and service tiers it offers. */
export type ModelInfo = { id: string; model: string; hidden: boolean; efforts: string[]; tiers: string[] }
export type Bridge = {
  version: string; log: Log; sessions: Sessions; approvals: Approvals; codex: () => Codex; codexVersion: () => string | null
  models: () => Promise<ModelInfo[]> // every page of the app-server's model/list
  ensure: (refresh: boolean) => Promise<void> // starts the app-server if needed; refresh reads the account and limits again
  polled: () => void // an /events poll came in, for the idle and orphan timers
  shutdown: (interrupt: boolean, why: string) => void
  checkRestored: (ids: string[]) => Promise<void> // asks Codex about restored sessions' threads (finding 18)
}
type Input = Record<string, unknown>
type Route = (body: Input, query: Input, signal: AbortSignal, id: string) => Promise<object>

const STATUS: Record<string, number> = {
  bad_input: 400, not_owner: 403, not_found: 404, already_answered: 409, archived: 409, gone: 410, deleted: 410, unavailable: 503, bridge_failed: 500,
}
const fail = (code: string, message: string, extra: object = {}) => Object.assign(new Error(message), { code, extra })
export const isLive = (r: SessionReport): boolean => r.state === 'running' || r.state.startsWith('needs_')

// A string field, checked against allowed when that is given.
function field(input: Input, key: string, required = false, allowed?: string[]): string | undefined {
  const value = input[key]
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || value === '' || (allowed && !allowed.includes(value))) {
    throw fail('bad_input', `${key} must be ${allowed ? `one of ${allowed.join(', ')}` : 'a non-empty string'}`)
  }
  return value
}

// An optional goal: an objective of 1 to 4,000 characters (Codex's limit) and a token budget above 0; null too when it may be cleared.
function goalField(input: Input, nullable: boolean): GoalInput | null | undefined {
  const goal = input.goal
  if (goal === undefined || (goal === null && nullable)) return goal as null | undefined
  const { objective, token_budget: budget, ...rest } = (typeof goal === 'object' && goal !== null ? goal : { rest: true }) as Record<string, unknown>
  const fits = typeof objective === 'string' && objective.trim() !== '' && objective.length <= 4000 && Object.keys(rest).length === 0 &&
    (budget === undefined || (Number.isInteger(budget) && (budget as number) > 0))
  if (!fits) throw fail('bad_input', `goal must be { objective: 1 to 4000 characters, token_budget?: a whole number above 0 }${nullable ? ', or null to clear it' : ''}`)
  return { objective: objective as string, ...(budget === undefined ? {} : { token_budget: budget as number }) }
}

// A long-poll's length in ms, at most 25 s.
function timeout(query: Input, fallback: number): number {
  const value = Number(query.timeout ?? fallback)
  if (!Number.isFinite(value) || value < 0) throw fail('bad_input', 'timeout must be a number of seconds')
  return Math.min(value, 25) * 1000
}

// A body that is not JSON throws a SyntaxError, which handle() answers as bad_input.
async function readBody(req: IncomingMessage): Promise<Input> {
  let text = ''
  for await (const chunk of req.setEncoding('utf8')) text += String(chunk)
  const body: unknown = JSON.parse(text.trim() === '' ? '{}' : text)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw fail('bad_input', 'the body must be a JSON object')
  return body as Input
}

export function createHttp(bridge: Bridge) {
  const { log, sessions, approvals } = bridge
  const agents = new Map<string, string | undefined>() // agent id to parent id, from POST /agents
  const delivered = new Set<string>() // "owner session turn" for each turn end /wait has handed out

  function report(id: string): SessionReport {
    const found = sessions.report(id)
    if (found === undefined) throw fail('not_found', `no Codex session ${id}`)
    return found
  }

  // Decision 9: the owner and the agents above it may act on a session or its approvals, and main always may.
  function owned(body: Input, id: string, owner = report(id).owner): string {
    const caller = field(body, 'caller', true) as string
    let agent: string | undefined = owner
    for (let hops = 0; agent !== undefined && agent !== caller && hops < 100; hops++) agent = agents.get(agent)
    if (agent !== caller && caller !== 'main') throw fail('not_owner', `${id} is not owned by ${caller} or an agent below it`)
    return caller
  }

  async function ready(): Promise<void> {
    await bridge.ensure(bridge.codex().state !== 'ready')
    const { state, reason, resetsAt } = bridge.codex()
    if (state !== 'ready') throw fail('unavailable', reason ?? 'Codex is unavailable', resetsAt ? { retry_after: resetsAt } : {})
  }

  const routes: Record<string, Route> = {
    'GET /health': async () => {
      await bridge.ensure(true)
      return { version: bridge.version, pid: process.pid, codexVersion: bridge.codexVersion(), codex: bridge.codex(), running: sessions.health().running }
    },
    'GET /models': async () => ({ models: await bridge.models() }),
    'POST /sessions': async (body) => {
      const [owner, task, cwd] = ['owner', 'task', 'cwd'].map((key) => field(body, key, true)) as [string, string, string]
      const [name, model, effort, serviceTier, worktree] = ['name', 'model', 'effort', 'serviceTier', 'worktree'].map((key) => field(body, key))
      const sandbox = field(body, 'sandbox', false, ['workspace-write', 'read-only']) as Sandbox | undefined
      const network = body.network as boolean | undefined
      if (!['boolean', 'undefined'].includes(typeof network)) throw fail('bad_input', 'network must be true or false')
      const goal = goalField(body, false) ?? undefined
      await ready()
      return { session: await sessions.start({ owner, task, cwd, name, model, effort, sandbox, network, serviceTier, worktree, goal }) }
    },
    'POST /sessions/:id/send': async (body, _query, _signal, id) => {
      owned(body, id)
      const mode = field(body, 'mode', false, ['auto', 'steer', 'new_turn']) as SendInput['mode']
      const input = { message: field(body, 'message', true) as string, mode, model: field(body, 'model'), effort: field(body, 'effort'), goal: goalField(body, true) }
      sessions.guard(id, true) // deleted and archived say so even when Codex is unavailable
      await ready()
      const { delivered: how, turn_id } = await sessions.send(id, input)
      return { delivered: how, turnId: turn_id }
    },
    'POST /sessions/:id/stop': async (body, _query, _signal, id) => {
      owned(body, id)
      return { state: await sessions.stop(id, field(body, 'mode', false, ['interrupt', 'close']) as 'interrupt' | 'close' | undefined) }
    },
    // Returns once a watched turn has ended, or the owner has an approval, that has not yet gone to this owner; then it has.
    'GET /wait': async (_body, query, signal) => {
      const owner = field(query, 'owner', true) as string
      const ids = field(query, 'ids')?.split(',')
      const deadline = Date.now() + timeout(query, 20)
      for (;;) {
        const watched = ids?.map(report) ?? sessions.list(owner)
        const ended = watched.filter((r) => !isLive(r) && r.state !== 'closed' && !sessions.quiet(r.session_id) && !delivered.has(`${owner} ${r.session_id} ${r.turn_id}`))
        if (signal.aborted) return {} // the caller hung up, so nothing is handed out
        const fresh = approvals.deliver(owner) // any of the owner's, watched or not (plan 8.4)
        if (fresh.length > 0) {
          return { reason: fresh.every((a) => a.kind === 'question') ? 'question' : 'approval', sessions: watched, approvals: approvals.forOwner(owner) }
        }
        for (const r of ended) delivered.add(`${owner} ${r.session_id} ${r.turn_id}`)
        if (ended.length > 0) return { reason: 'completed', sessions: watched, approvals: approvals.forOwner(owner) }
        if (!watched.some(isLive)) return { reason: 'nothing_running', sessions: watched, approvals: approvals.forOwner(owner) }
        if (Date.now() >= deadline) return { reason: 'timeout' }
        await log.next(deadline - Date.now(), signal)
      }
    },
    'GET /status': async (_body, query) => {
      const owner = query.all === 'true' ? undefined : field(query, 'owner', true)
      return { codex: bridge.codex(), sessions: sessions.list(owner), approvals: owner === undefined ? approvals.all() : approvals.forOwner(owner) }
    },
    'POST /approvals/:id/answer': async (body, _query, _signal, id) => {
      const approval = approvals.get(id)
      const caller = owned(body, id, approval.owner)
      const decision = field(body, 'decision', true, ['approve', 'approve_for_session', 'deny', 'escalate']) as Decision
      const by = (field(body, 'by', false, ['owner', 'person']) ?? 'owner') as 'owner' | 'person'
      const done = await approvals.answer(id, { decision, reason: field(body, 'reason', true) as string, answers: body.answers, by, caller })
      return { ...done, session_state: sessions.report(approval.session_id)?.state ?? null }
    },
    // Finding 18: sessions the plugin found in the transcript, from start, status and wait results. Each
    // thread not yet known is restored under a new cx-N and checked against Codex in the background.
    'POST /restore': async ({ sessions: list }) => {
      if (!Array.isArray(list)) throw fail('bad_input', 'sessions must be a list of session reports')
      const restored = list.flatMap((saved: unknown) => (typeof saved === 'object' && saved !== null ? sessions.restore(saved as Partial<SessionSummary>, false) ?? [] : []))
      void bridge.checkRestored(restored)
      return { restored }
    },
    'POST /owners/transfer': async (body) => {
      const [from, to] = [field(body, 'from', true) as string, field(body, 'to', true) as string]
      return { moved: sessions.transfer(from, to), approvals: approvals.transfer(from, to) }
    },
    'POST /agents': async ({ agents: list }) => {
      const valid = (a: { id?: unknown; parentId?: unknown } | null) => typeof a?.id === 'string' && (a.parentId == null || typeof a.parentId === 'string')
      if (!Array.isArray(list) || !list.every(valid)) throw fail('bad_input', 'agents must be a list of { id, parentId }')
      agents.clear()
      for (const { id, parentId } of list as { id: string; parentId?: string | null }[]) agents.set(id, parentId ?? undefined)
      return {}
    },
    'GET /events': async (_body, query, signal) => {
      const after = Number(query.after ?? 0)
      if (!Number.isInteger(after)) throw fail('bad_input', 'after must be a sequence number')
      const deadline = Date.now() + timeout(query, 25)
      bridge.polled()
      while (log.after(after).length === 0 && Date.now() < deadline && !signal.aborted) await log.next(deadline - Date.now(), signal)
      bridge.polled()
      const events = log.after(after)
      return { events, next: events.at(-1)?.seq ?? log.seq() }
    },
    // What Codex said and did, for the pane: the session's activity events in order, those an earlier
    // bridge kept first, the last `last` of them, each marked with the Codex subagent it came from.
    'GET /sessions/:id/activity': async (_body, query, _signal, id) => {
      const r = report(id)
      const last = Math.min(Math.max(Math.trunc(Number(query.last ?? 50)) || 50, 1), 500)
      const [own, earlier] = [log.folder(id), sessions.history(id)]
      const events = [...(earlier === undefined || earlier === own ? [] : log.read(earlier)), ...log.read(own)]
      const names = new Map<string, string | null>(r.subagents.map((sub) => [sub.thread_id, sub.nickname]))
      for (const e of events) if (e.type === 'thread.started') names.set(String(e.thread_id), typeof e.nickname === 'string' ? e.nickname : null)
      const lines = events.filter((e) => e.type === 'activity' && typeof e.text === 'string').slice(-last)
        .map((e) => ({ at: e.at, text: e.text, from: e.thread_id === r.thread_id ? null : names.get(String(e.thread_id)) ?? 'subagent' }))
      return { lines }
    },
    // What a reloaded plugin needs to redraw the graph; its /events loop goes on after seq.
    'GET /snapshot': async () => ({
      version: bridge.version, pid: process.pid, codex: bridge.codex(), seq: log.seq(), sessions: sessions.list(),
      agents: [...agents].map(([id, parentId]) => ({ id, parentId: parentId ?? null })), approvals: approvals.all(),
    }),
    'POST /shutdown': async (body) => {
      setImmediate(() => bridge.shutdown(body.interrupt !== false, 'asked by /shutdown'))
      return {}
    },
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://bridge')
    const match = /^\/(sessions|approvals)\/([^/]+)\/(send|stop|answer|activity)$/.exec(url.pathname)
    const key = `${req.method ?? 'GET'} ${match ? `/${match[1]}/:id/${match[3]}` : url.pathname}`
    const hungUp = new AbortController()
    res.on('close', () => hungUp.abort())
    let reply: { ok: boolean; error?: string; [field: string]: unknown }
    try {
      const route = routes[key]
      if (route === undefined) throw fail('not_found', `no route ${key}`)
      reply = { ok: true, ...(await route(await readBody(req), Object.fromEntries(url.searchParams), hungUp.signal, match?.[2] ?? '')) }
    } catch (error) {
      const { code, extra, message } = (error ?? {}) as { code?: unknown; extra?: object; message?: string }
      const known = typeof code === 'string' && Object.hasOwn(STATUS, code) ? code : undefined
      const kind = known ?? (error instanceof SyntaxError || (error instanceof RpcError && error.kind === 'server') ? 'bad_input' : 'bridge_failed')
      if (kind === 'bridge_failed') line(`${key} failed: ${error instanceof Error ? error.stack : String(error)}`)
      reply = { ok: false, error: kind, message: message ?? String(error), ...extra }
    }
    res.writeHead(STATUS[reply.error ?? ''] ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
  }

  return createServer((req, res) => void handle(req, res))
}
