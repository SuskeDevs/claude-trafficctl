// The tools every Claude agent drives Codex with (plan 8), listed as
// mcp__codex-swarm__<name>. The caller is the agent whose loop made the call
// (`main` for the main conversation); the bridge checks it owns the session.
// Every result is JSON text with `ok`, and a failure is { ok: false, error,
// message } with the codes of plan 8. Slice 9 adds wait and answer to TOOLS
// and SCHEMAS; slice 9a fills in model and effort.

import type { EngineInterface, On, PluginOptions } from 'claude-code'
import type { OnEvents, Reply } from './bridge-client'
import { availabilityNow, call, startEventLoop } from './bridge-client'
import { ensureWorktree, validateStartPlace } from './worktree'

type Failure = { ok: false; error: string; message: string; [field: string]: unknown }
type Result = { ok: true; [field: string]: unknown } | Failure
type Input = Record<string, unknown>
type Prop = { type: 'string' | 'boolean'; minLength?: number; pattern?: string; enum?: string[]; default?: unknown; description?: string }
type Schema = { type: 'object'; required?: string[]; additionalProperties: false; properties: Record<string, Prop> }
type Report = { session_id: string; state: string; cwd: string; sandbox: string }
/** The settings start reads, from userConfig. */
type Ctx = { maxRunningSessions: number; minFreeGb: number }

const TOOLS = ['start', 'send', 'status', 'stop'] as const
type ToolName = (typeof TOOLS)[number]

const EFFORT: Prop = { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }
const TEXT: Prop = { type: 'string', minLength: 1 }
const NAME = '^[a-z0-9][a-z0-9-]{0,31}$'
const object = (properties: Record<string, Prop>, required?: string[]): Schema =>
  ({ type: 'object', ...(required ? { required } : {}), additionalProperties: false, properties })

// The input schemas of plan 8.2, 8.3, 8.6 and 8.7.
const SCHEMAS: Record<ToolName, Schema> = {
  start: object({
    task: { ...TEXT, description: 'The brief. Write it with the codex-swarm:codex-brief skill.' },
    name: { type: 'string', pattern: NAME, description: 'Label on the graph.' },
    model: { type: 'string', description: 'Codex model id. Omit for the Codex config default.' },
    effort: EFFORT,
    cwd: { type: 'string', description: 'Absolute folder. Omit to use your own folder.' },
    worktree: { type: 'string', pattern: NAME, description: 'Create or reuse a git worktree of this name and run there. Do not pass cwd with it.' },
    sandbox: { type: 'string', enum: ['workspace-write', 'read-only'], default: 'workspace-write' },
    network: { type: 'boolean', default: false },
  }, ['task']),
  send: object({
    session_id: TEXT, message: TEXT, mode: { type: 'string', enum: ['auto', 'steer', 'new_turn'], default: 'auto' }, model: { type: 'string' }, effort: EFFORT,
  }, ['session_id', 'message']),
  status: object({ session_id: TEXT, all: { type: 'boolean', default: false, description: 'Every Codex session in this Claude session, not only yours.' } }),
  stop: object({
    session_id: TEXT, all_mine: { type: 'boolean', description: 'Stop every Codex session you own. Give this or session_id.' },
    mode: { type: 'string', enum: ['interrupt', 'close'], default: 'interrupt' },
  }),
}

const DESCRIPTIONS: Record<ToolName, string> = {
  start: 'Start a Codex session on a task; returns once its first turn runs. Write the task with the codex-swarm:codex-brief skill. ' +
    'Codex works in your own folder unless you give cwd, or worktree for a git worktree of that name. You own the session: check it with status, message it with send, end it with stop.',
  send: 'Send a message to a Codex session you own. It steers the running turn, or starts a new turn when none runs. ' +
    'Write follow-ups as the codex-swarm:codex-brief skill says. model and effort apply only to a new turn.',
  status: 'Show your Codex sessions: state, final message, files changed, commands, tokens and open approvals. Never waits. ' +
    'Give session_id for one session, or all for every Codex session in this Claude session.',
  stop: 'Stop a Codex session you own, or all of yours. interrupt ends the running turn and keeps the session for send; close also ends the session.',
}

const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])
const failure = (error: string, message: string, extra: object = {}): Failure => ({ ok: false, error, message, ...extra })
const isLive = (r: Report): boolean => r.state === 'running' || r.state.startsWith('needs_')
const sessionsOf = (reply: Reply): Report[] => (Array.isArray(reply.sessions) ? (reply.sessions as Report[]) : [])
const caller = (e: Input): string => (typeof e.agentId === 'string' ? e.agentId : 'main')
const id = (value: unknown): string => encodeURIComponent(String(value))

/** A failed bridge reply as a tool result: its code, message and retry_after pass through. */
function fromReply(reply: Reply): Failure {
  return failure(reply.error ?? 'bridge_failed', reply.message ?? 'the bridge gave no reason', typeof reply.retry_after === 'string' ? { retry_after: reply.retry_after } : {})
}

/** The call's own fields checked against the tool's schema: the few JSON Schema rules the schemas use. */
function checked(schema: Schema, e: Input): Input | Failure {
  const input: Input = {}
  for (const [key, value] of Object.entries(e)) {
    if (RESERVED.has(key) || value === undefined) continue
    const prop = schema.properties[key]
    if (prop === undefined) return failure('bad_input', `${key} is not a field of this tool`)
    const fits = prop.type === 'boolean'
      ? typeof value === 'boolean'
      : typeof value === 'string' && value.length >= (prop.minLength ?? 0) &&
        (prop.pattern === undefined || new RegExp(prop.pattern).test(value)) && (prop.enum === undefined || prop.enum.includes(value))
    if (!fits) {
      const want = prop.type === 'boolean' ? 'true or false' : prop.enum ? `one of ${prop.enum.join(', ')}`
        : prop.pattern ? '1 to 32 lowercase letters, digits or hyphens, not starting with a hyphen' : 'a non-empty string'
      return failure('bad_input', `${key} must be ${want}`)
    }
    input[key] = value
  }
  const missing = (schema.required ?? []).find((key) => input[key] === undefined)
  return missing === undefined ? input : failure('bad_input', `${missing} is required`)
}

/** The caller's own folder: a subagent's from the agent list (its worktree, if it has one), else the session's. */
async function callerFolder($: EngineInterface, agentId: string | undefined): Promise<string> {
  const row = agentId === undefined ? undefined : (await $.agent.list()).find((agent) => agent.id === agentId)
  return row?.cwd ?? (await $.session.cwd())
}

// Slice 10 reduces these into the graph; until then they go to the debug log.
export function onBridgeEvents($: EngineInterface): OnEvents {
  return (events) => $.ui.log(`bridge events ${events.map((e) => `${e.seq} ${e.type}`).join(', ')}`, { to: 'debug' })
}

/**
 * One bridge request. Once the bridge has answered, its /events loop is kept
 * going: the loop runs on $.clock.after timers, the first scheduled here, so
 * it carries on after the tool's hook returns; startEventLoop does nothing
 * while one already runs.
 */
async function ask($: EngineInterface, method: string, path: string, body?: unknown): Promise<Reply> {
  const reply = await call($, method, path, body)
  if (reply.ok || reply.error !== 'bridge_failed') await startEventLoop($, onBridgeEvents($))
  return reply
}

async function start($: EngineInterface, ctx: Ctx, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.start, e)
  if (input.ok === false) return input as Failure
  const placed = validateStartPlace({ cwd: input.cwd as string | undefined, worktree: input.worktree as string | undefined })
  if (!placed.ok) return placed
  if (typeof input.cwd === 'string' && !input.cwd.startsWith('/')) return failure('bad_input', 'cwd must be an absolute folder')

  const listed = await ask($, 'GET', '/status?all=true')
  if (!listed.ok) return fromReply(listed)
  // Usage that resets later stays out until then, before any worktree is made.
  const codex = (listed.codex ?? {}) as { state?: string; reason?: string; resetsAt?: string }
  if (codex.state === 'unavailable' && typeof codex.resetsAt === 'string' && Date.parse(codex.resetsAt) > (await $.clock.now()))
    return failure('unavailable', codex.reason ?? 'Codex is unavailable', { retry_after: codex.resetsAt })
  const live = sessionsOf(listed).filter(isLive)
  if (live.length >= ctx.maxRunningSessions) {
    return failure('limit', `${live.length} Codex sessions are running in this Claude session, the most the maxRunningSessions setting allows. ` +
      'Wait for one to end or stop one, then start again.')
  }

  let cwd = (input.cwd as string | undefined) ?? (await callerFolder($, e.agentId as string | undefined))
  let worktree: { path: string; branch: string; created: boolean } | null = null
  const warnings: string[] = []
  if (typeof input.worktree === 'string') {
    const made = await ensureWorktree($, { from: cwd, name: input.worktree, minFreeGb: ctx.minFreeGb })
    if (!made.ok) return made
    worktree = { path: made.path, branch: made.branch, created: made.created }
    cwd = made.path
    if (made.note !== undefined) warnings.push(made.note)
  }
  const sandbox = (input.sandbox as string | undefined) ?? 'workspace-write'
  if (sandbox === 'workspace-write') {
    for (const other of live.filter((r) => r.cwd === cwd && r.sandbox === 'workspace-write'))
      warnings.push(`another running Codex session, ${other.session_id}, writes in this folder`)
  }
  // Slice 9a fills model, effort and serviceTier from the saved defaults here.
  const { task, name = input.worktree, model, effort, network } = input
  const reply = await ask($, 'POST', '/sessions', { owner: caller(e), task, name, model, effort, cwd, sandbox, network })
  if (!reply.ok) return fromReply(reply)
  return { ok: true, session: reply.session, worktree, warnings }
}

async function send($: EngineInterface, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.send, e)
  if (input.ok === false) return input as Failure
  // Slice 9a fills model and effort for a new turn here.
  const { session_id, message, mode, model, effort } = input
  const reply = await ask($, 'POST', `/sessions/${id(session_id)}/send`, { caller: caller(e), message, mode, model, effort })
  if (!reply.ok) return fromReply(reply)
  return { ok: true, session_id, delivered: reply.delivered, turn_id: reply.turnId }
}

async function status($: EngineInterface, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.status, e)
  if (input.ok === false) return input as Failure
  const one = input.session_id as string | undefined
  // One session is read whoever owns it: status changes nothing.
  const query = one !== undefined || input.all === true ? 'all=true' : `owner=${id(caller(e))}`
  const reply = await ask($, 'GET', `/status?${query}`)
  if (!reply.ok) return fromReply(reply)
  let sessions = sessionsOf(reply)
  let approvals = (Array.isArray(reply.approvals) ? reply.approvals : []) as { session_id?: string }[]
  if (one !== undefined) {
    sessions = sessions.filter((r) => r.session_id === one)
    if (sessions.length === 0) return failure('not_found', `no Codex session ${one}`)
    approvals = approvals.filter((a) => a.session_id === one)
  }
  const c = (reply.codex ?? {}) as Record<string, unknown>
  // Slice 9a adds the saved defaults to this result.
  const codex = { state: c.state, reason: c.reason ?? null, used_percent: c.usedPercent ?? null, resets_at: c.resetsAt ?? null, plan: c.plan ?? null }
  return { ok: true, codex, sessions, approvals }
}

async function stop($: EngineInterface, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.stop, e)
  if (input.ok === false) return input as Failure
  const mine = input.all_mine === true
  if ((input.session_id !== undefined) === mine) return failure('bad_input', 'give session_id or all_mine: true, one of the two')
  const mode = (input.mode as string | undefined) ?? 'interrupt'
  let ids = [input.session_id as string]
  if (mine) {
    const listed = await ask($, 'GET', `/status?owner=${id(caller(e))}`)
    if (!listed.ok) return fromReply(listed)
    ids = sessionsOf(listed).filter((r) => (mode === 'close' ? r.state !== 'closed' : isLive(r))).map((r) => r.session_id)
  }
  const stopped: { session_id: string; state: unknown }[] = []
  for (const one of ids) {
    const reply = await ask($, 'POST', `/sessions/${id(one)}/stop`, { caller: caller(e), mode })
    if (!reply.ok) return { ...fromReply(reply), stopped }
    stopped.push({ session_id: one, state: reply.state })
  }
  return { ok: true, stopped }
}

/**
 * At session.start: lists the tools when `codex --version` runs, and leaves
 * them out otherwise (plan 13). Awaited there, so they are listed by turn one.
 */
export async function registerTools($: EngineInterface): Promise<boolean> {
  const ran = await $.process.run(['codex', '--version'], { timeoutMs: 10_000 }).catch((err: unknown) => ({ exitCode: -1, stderr: String(err) }))
  if (ran.exitCode !== 0) {
    $.ui.log(`codex --version failed, so the Codex tools are not listed: ${ran.stderr.trim() || `exit code ${ran.exitCode}`}`, { to: 'debug' })
    return false
  }
  for (const name of TOOLS) await $.tool.register({ name, description: DESCRIPTIONS[name], inputSchema: SCHEMAS[name], isDeferred: false })
  return true
}

/** The hooks that serve the tools: those that change things at tool.run (decision 15), status at tool.call. */
export function addToolHooks(on: On, options: PluginOptions): void {
  const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
  const ctx: Ctx = { maxRunningSessions: number(options.maxRunningSessions, 4), minFreeGb: number(options.minFreeGb, 5) }
  const answer = (result: Result) => ({ result: JSON.stringify(result) })
  const crashed = (err: unknown): Failure => failure('bridge_failed', `the tool failed: ${err instanceof Error ? err.message : String(err)}`)
  on('tool.run', { tool: 'mcp__codex-swarm__start' }, async ($, e) => answer(await start($, ctx, e).catch(crashed)))
  on('tool.run', { tool: 'mcp__codex-swarm__send' }, async ($, e) => answer(await send($, e).catch(crashed)))
  on('tool.run', { tool: 'mcp__codex-swarm__stop' }, async ($, e) => answer(await stop($, e).catch(crashed)))
  on('tool.call', { tool: 'mcp__codex-swarm__status' }, async ($, e) => answer(await status($, e).catch(crashed)))
  // A loop that starts while Codex is unavailable is not shown the tools. A
  // loop shown them earlier keeps them, and its calls get `unavailable`.
  on('tool.offer', {
    tool: ['mcp__codex-swarm__start', 'mcp__codex-swarm__send', 'mcp__codex-swarm__status', 'mcp__codex-swarm__stop'], for: 'list',
  }, async ($, e, next) =>
    ((await availabilityNow($)).state === 'unavailable' ? { isOffered: false } : next(e)))
}
