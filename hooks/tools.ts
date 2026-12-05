// The tools every Claude agent drives Codex with (plan 8), listed as
// mcp__trafficctl__<name>. The caller is the agent whose loop made the call
// (`main` for the main conversation); the bridge checks it owns the session.
// Every result is JSON text with `ok`, and a failure is { ok: false, error,
// message } with the codes of plan 8. The saved Codex default fills in what
// start and a new turn leave out (plan 11.7).

import type { EngineInterface, On, PluginOptions } from 'claude-code'
import { noteBridgeUp, restoreAgentTree } from './agents'
import type { Approval } from './approvals'
import { decideByPerson, setApprovalSeconds, watchApprovals } from './approvals'
import type { OnEvents, Reply } from './bridge-client'
import { availabilityNow, call, startEventLoop } from './bridge-client'
import { codexSettings, getDefaults } from './defaults'
import { graphEvents, graphSnapshot } from './graph'
import { handedOut, nudgeEvents, setNudges, trackWait } from './nudge'
import { ensureWorktree, validateStartPlace } from './worktree'

type Failure = { ok: false; error: string; message: string; [field: string]: unknown }
type Result = { ok: true; [field: string]: unknown } | Failure
type Input = Record<string, unknown>
type Strings = { type: 'array'; items: { type: 'string' } }
type Prop = {
  type: 'string' | 'boolean' | 'integer' | 'array' | 'object'; minLength?: number; maxLength?: number; pattern?: string; enum?: string[]; default?: unknown; description?: string
  minimum?: number; maximum?: number; items?: { type: 'string' }; additionalProperties?: Strings | false
} | { type: 'object' | ['object', 'null']; required: string[]; additionalProperties: false; properties: Record<string, Prop>; description: string }
type Schema = { type: 'object'; required?: string[]; additionalProperties: false; properties: Record<string, Prop> }
type Report = { session_id: string; owner?: string; state: string; cwd: string; sandbox: string; turn_id?: string | null }
/** The settings start reads, from userConfig. */
type Ctx = { maxRunningSessions: number; minFreeGb: number }

const TOOLS = ['start', 'send', 'wait', 'answer', 'status', 'stop'] as const
type ToolName = (typeof TOOLS)[number]

const EFFORT: Prop = { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }
const TEXT: Prop = { type: 'string', minLength: 1 }
const NAME = '^[a-z0-9][a-z0-9-]{0,31}$'
const STRINGS: Strings = { type: 'array', items: { type: 'string' } }
// A Codex goal, as the bridge and Codex take it: an objective of 1 to 4,000 characters and an optional token budget.
const goal = (nullable: boolean, also: string): Prop => ({
  type: nullable ? ['object', 'null'] : 'object', required: ['objective'], additionalProperties: false,
  properties: { objective: { type: 'string', minLength: 1, maxLength: 4000 }, token_budget: { type: 'integer', minimum: 1 } },
  description: `Optional, the owner's choice: a Codex goal. While it is active Codex starts turn after turn by itself until the objective is met, ` +
    `it is blocked or the token budget runs out; stop pauses it.${also}`,
})
const isGoal = (value: unknown): boolean => {
  const { objective, token_budget: budget, ...rest } = (typeof value === 'object' && value !== null ? value : { rest: 1 }) as Input
  return Object.keys(rest).length === 0 && typeof objective === 'string' && objective.length >= 1 && objective.length <= 4000 &&
    (budget === undefined || (Number.isInteger(budget) && (budget as number) >= 1))
}
const object = (properties: Record<string, Prop>, required?: string[]): Schema =>
  ({ type: 'object', ...(required ? { required } : {}), additionalProperties: false, properties })

// The input schemas of plan 8.2 to 8.7.
const SCHEMAS: Record<ToolName, Schema> = {
  start: object({
    task: { ...TEXT, description: 'The brief. Write it with the trafficctl:codex-brief skill.' },
    name: { type: 'string', pattern: NAME, description: 'Label on the graph.' },
    model: { type: 'string', description: 'Codex model id. Omit for the saved default, then the Codex config.' },
    effort: EFFORT,
    cwd: { type: 'string', description: 'Absolute folder. Omit to use your own folder.' },
    worktree: { type: 'string', pattern: NAME, description: 'Create or reuse a git worktree of this name and run there. Do not pass cwd with it.' },
    sandbox: { type: 'string', enum: ['workspace-write', 'read-only'], default: 'workspace-write' },
    network: { type: 'boolean', default: false },
    goal: goal(false, ' See the trafficctl:codex skill for when one helps.'),
  }, ['task']),
  send: object({
    session_id: TEXT, message: TEXT, mode: { type: 'string', enum: ['auto', 'steer', 'new_turn'], default: 'auto' }, model: { type: 'string' }, effort: EFFORT,
    goal: goal(true, ' null clears it.'),
  }, ['session_id', 'message']),
  wait: object({
    session_ids: { ...STRINGS, description: 'Omit for all sessions you own.' },
    until: { type: 'string', enum: ['any', 'all'], default: 'any' },
    timeout_s: { type: 'integer', minimum: 5, maximum: 3300, default: 270 },
  }),
  answer: object({
    approval_id: TEXT, decision: { type: 'string', enum: ['approve', 'approve_for_session', 'deny', 'escalate'] },
    reason: { ...TEXT, description: 'One line. For approve: which part of the plan covers it. For escalate: what is unclear.' },
    answers: { type: 'object', additionalProperties: STRINGS, description: 'For kind question: question id to chosen answers.' },
  }, ['approval_id', 'decision', 'reason']),
  status: object({ session_id: TEXT, all: { type: 'boolean', default: false, description: 'Every Codex session in this Claude session, not only yours.' } }),
  stop: object({
    session_id: TEXT, all_mine: { type: 'boolean', description: 'Stop every Codex session you own. Give this or session_id.' },
    mode: { type: 'string', enum: ['interrupt', 'close'], default: 'interrupt' },
  }),
}

const DESCRIPTIONS: Record<ToolName, string> = {
  start: 'trafficctl (swarm): start a Codex session on a task; returns once its first turn runs. Write the task with the trafficctl:codex-brief skill. ' +
    'Codex works in your own folder, or cwd, or a git worktree named by worktree. You own the session: check it with status, message it with send, end it with stop. ' +
    'goal is optional, your choice.',
  send: 'Send a message to a Codex session you own. It steers the running turn, or starts a new turn when none runs. ' +
    'Write follow-ups as the trafficctl:codex-brief skill says. model and effort apply only to a new turn. ' +
    'goal is optional and your choice: an object sets or replaces the session\'s goal, null clears it.',
  wait: 'Wait for your Codex sessions. Returns when one finishes (or all, with until all), at once when one needs your approval or answer, ' +
    'or after timeout_s (default 270): then call it again. The result holds every watched session and your open approvals.',
  answer: 'Answer a Codex approval or question. approve what your plan covers, naming that part in reason; ' +
    'approve_for_session also covers repeats this session, but only when the approval\'s decisions list it, else it approves once and says so; ' +
    'deny what it rules out; escalate anything unclear, which asks the person. A question takes approve with answers.',
  status: 'Show your Codex sessions: state, final message, files changed, commands, tokens and open approvals, and the defaults saved with /trafficctl default. Never waits. ' +
    'Give session_id for one session, or all for every Codex session in this Claude session.',
  stop: 'Stop a Codex session you own, or all of yours. interrupt ends the running turn and keeps the session for send; close also ends the session.',
}

/** Which of model and effort each session took from the saved default at start, by session id. */
const fromDefault = new Map<string, ('model' | 'effort')[]>()
const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])
const failure = (error: string, message: string, extra: object = {}): Failure => ({ ok: false, error, message, ...extra })
const isLive = (r: Report): boolean => r.state === 'running' || r.state.startsWith('needs_')
const sessionsOf = (reply: Reply): Report[] => (Array.isArray(reply.sessions) ? (reply.sessions as Report[]) : [])
const caller = (e: Input): string => (typeof e.agentId === 'string' ? e.agentId : 'main')
const id = (value: unknown): string => encodeURIComponent(String(value))
const strings = (value: unknown): boolean => Array.isArray(value) && value.every((s) => typeof s === 'string')

/**
 * What a wait or status result handed its caller, told to the nudges: the ended turn of each of
 * the caller's own sessions in it, and the caller's approvals in it. A session still running or
 * waiting on an approval or an answer has not ended its turn, so its end is still to come.
 */
function handOut(owner: string, result: Result): void {
  if (!result.ok) return
  const sessions = (Array.isArray(result.sessions) ? result.sessions : []) as Report[]
  const approvals = (Array.isArray(result.approvals) ? result.approvals : []) as Partial<Approval>[]
  handedOut(
    sessions.flatMap((r) => (r.owner === owner && !isLive(r) && typeof r.turn_id === 'string' ? [{ sessionId: r.session_id, turnId: r.turn_id }] : [])),
    approvals.flatMap((a) => (a.owner === owner && typeof a.approval_id === 'string' ? [a.approval_id] : [])),
  )
}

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
    const fits = 'required' in prop ? (value === null && Array.isArray(prop.type)) || isGoal(value)
      : prop.type === 'boolean' ? typeof value === 'boolean'
      : prop.type === 'integer' ? Number.isInteger(value) && (value as number) >= (prop.minimum ?? 0) && (value as number) <= (prop.maximum ?? Infinity)
      : prop.type === 'array' ? strings(value)
      : prop.type === 'object' ? typeof value === 'object' && value !== null && Object.values(value).every(strings)
      : typeof value === 'string' && value.length >= (prop.minLength ?? 0) &&
        (prop.pattern === undefined || new RegExp(prop.pattern).test(value)) && (prop.enum === undefined || prop.enum.includes(value))
    if (!fits) {
      const want = 'required' in prop ? `{ objective: 1 to 4000 characters, token_budget?: a whole number above 0 }${Array.isArray(prop.type) ? ', or null to clear it' : ''}`
        : prop.type === 'boolean' ? 'true or false' : prop.type === 'integer' ? `a whole number from ${prop.minimum} to ${prop.maximum}`
        : prop.type === 'array' ? 'a list of strings' : prop.type === 'object' ? 'an object of question id to a list of answers'
        : prop.enum ? `one of ${prop.enum.join(', ')}`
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

// Approvals start their timer here, and the agent tree is posted once the bridge is seen.
// Slice 10 reduces the events into the graph; until then they go to the debug log.
export function onBridgeEvents($: EngineInterface): OnEvents {
  return async (events) => {
    $.ui.log(`bridge events ${events.map((e) => `${e.seq} ${e.type}`).join(', ')}`, { to: 'debug' })
    watchApprovals($, events)
    await graphEvents($, events)
    await nudgeEvents($, events).catch((err: unknown) => $.ui.log(`nudging failed: ${String(err)}`, { to: 'debug' }))
    await noteBridgeUp($)
  }
}

/**
 * The bridge's /snapshot, read when the events loop starts (after a reload too):
 * approvals already open get their timers by age, the graph is rebuilt, the
 * agent tree the bridge holds fills in what this module lost in a reload, and
 * the tree is posted without waiting for a tool call.
 */
export function onBridgeSnapshot($: EngineInterface): (snapshot: Reply) => Promise<void> {
  return async (snapshot) => {
    const open = (Array.isArray(snapshot.approvals) ? snapshot.approvals : []) as object[]
    watchApprovals($, open.map((approval) => ({ seq: 0, at: '', ...approval, type: 'approval.opened' })))
    await graphSnapshot($, snapshot)
    restoreAgentTree(snapshot.agents)
    await noteBridgeUp($)
  }
}

/**
 * One bridge request. Once the bridge has answered, its /events loop is kept
 * going: the loop runs on $.clock.after timers, the first scheduled here, so
 * it carries on after the tool's hook returns; startEventLoop does nothing
 * while one already runs.
 */
async function ask($: EngineInterface, method: string, path: string, body?: unknown): Promise<Reply> {
  const reply = await call($, method, path, body)
  if (reply.ok || reply.error !== 'bridge_failed') {
    await startEventLoop($, onBridgeEvents($), onBridgeSnapshot($))
    await noteBridgeUp($)
  }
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
  const settings = await codexSettings($, { model: input.model as string | undefined, effort: input.effort as string | undefined })
  if (settings.warning !== undefined) warnings.push(settings.warning)
  const { task, name = input.worktree, network } = input
  const { model, effort, serviceTier } = settings
  const reply = await ask($, 'POST', '/sessions', { owner: caller(e), task, name, model, effort, serviceTier, cwd, sandbox, network, worktree: input.worktree, goal: input.goal })
  if (!reply.ok) return fromReply(reply)
  const started = (reply.session as Report | undefined)?.session_id
  if (typeof started === 'string') fromDefault.set(started, settings.filled)
  return { ok: true, session: reply.session, worktree, warnings }
}

async function send($: EngineInterface, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.send, e)
  if (input.ok === false) return input as Failure
  const { session_id, message, mode } = input
  const fill = await newTurnDefaults($, String(session_id), mode, input)
  const [model, effort] = [input.model ?? fill.model, input.effort ?? fill.effort]
  const reply = await ask($, 'POST', `/sessions/${id(session_id)}/send`, { caller: caller(e), message, mode, model, effort, goal: input.goal })
  if (!reply.ok) return fromReply(reply)
  return { ok: true, session_id, delivered: reply.delivered, turn_id: reply.turnId }
}

/**
 * A new turn takes the saved Codex default for what its session took from it
 * at start, so a model or effort the starting call named stays. In auto mode
 * the session is read first: a running turn is steered, and a steer takes neither.
 */
async function newTurnDefaults($: EngineInterface, sessionId: string, mode: unknown, given: Input): Promise<{ model?: string; effort?: string }> {
  const took = mode === 'steer' ? [] : (fromDefault.get(sessionId) ?? []).filter((key) => given[key] === undefined)
  const saved = took.length === 0 ? null : (await getDefaults($)).codex
  const fill = { model: took.includes('model') ? saved?.model : undefined, effort: took.includes('effort') ? saved?.effort ?? undefined : undefined }
  if (fill.model === undefined && fill.effort === undefined) return {}
  if (mode === 'new_turn') return fill
  const listed = await ask($, 'GET', '/status?all=true')
  return listed.ok && sessionsOf(listed).some((r) => r.session_id === sessionId && !isLive(r)) ? fill : {}
}

/**
 * Plan 8.4: long-polls GET /wait in slices of at most 20 s, each raced against
 * the call's abort. A turn that ends under until all is swallowed while a
 * watched session still runs; an approval or question returns at once.
 */
async function wait($: EngineInterface, e: Input, signal: AbortSignal): Promise<Result> {
  const input = checked(SCHEMAS.wait, e)
  if (input.ok === false) return input as Failure
  const owner = caller(e)
  const ids = input.session_ids as string[] | undefined
  const deadline = (await $.clock.now()) + ((input.timeout_s as number | undefined) ?? 270) * 1000
  const query = `/wait?owner=${id(owner)}${ids?.length ? `&ids=${ids.map(id).join(',')}` : ''}`
  const aborted = new Promise<undefined>((resolve) => (signal.aborted ? resolve(undefined) : signal.addEventListener('abort', () => resolve(undefined), { once: true })))
  let completed = false
  for (let left = deadline - (await $.clock.now()); left > 0; left = deadline - (await $.clock.now())) {
    // The bridge may still hand this slice's result to nobody once the call is aborted.
    const reply = await Promise.race([ask($, 'GET', `${query}&timeout=${Math.min(20, Math.ceil(left / 1000))}`), aborted])
    if (reply === undefined) return { ok: true, reason: 'aborted', sessions: [], approvals: [] }
    if (!reply.ok) return fromReply(reply)
    if (reply.reason === 'timeout') continue
    const sessions = sessionsOf(reply)
    if (reply.reason === 'completed' && input.until === 'all' && sessions.some(isLive)) {
      completed = true
      continue
    }
    return { ok: true, reason: completed && reply.reason === 'nothing_running' ? 'completed' : reply.reason, sessions, approvals: reply.approvals ?? [] }
  }
  // Timed out: the result is a status read of the watched sessions.
  const listed = await ask($, 'GET', '/status?all=true')
  if (!listed.ok) return fromReply(listed)
  const sessions = sessionsOf(listed).filter((r) => (ids?.length ? ids.includes(r.session_id) : r.owner === owner))
  const approvals = ((listed.approvals ?? []) as Approval[]).filter((a) => a.owner === owner)
  return { ok: true, reason: completed ? 'completed' : 'timeout', sessions, approvals }
}

/**
 * Plan 8.5. approve, approve_for_session and deny go to the bridge as the
 * owner's. escalate goes too: the bridge checks the caller and the approval,
 * then refuses escalate itself (bad_input). Past that refusal the person is
 * asked, and their choice is the answer.
 */
async function answerApproval($: EngineInterface, e: Input): Promise<Result> {
  const input = checked(SCHEMAS.answer, e)
  if (input.ok === false) return input as Failure
  const { approval_id, decision, reason, answers } = input
  let reply = await ask($, 'POST', `/approvals/${id(approval_id)}/answer`, { caller: caller(e), decision, reason, answers, by: 'owner' })
  if (decision === 'escalate') {
    if (reply.ok || reply.error !== 'bad_input') return fromReply(reply)
    const listed = await ask($, 'GET', '/status?all=true')
    const open = ((listed.approvals ?? []) as Approval[]).find((a) => a.approval_id === approval_id)
    if (open === undefined) return listed.ok ? failure('gone', `${String(approval_id)} is no longer open`) : fromReply(listed)
    reply = await decideByPerson($, open, `The agent that owns it asks you because: ${String(reason).replace(/[.\s]+$/, '')}.`)
  }
  if (!reply.ok) return fromReply(reply)
  const note = reply.note === undefined ? {} : { note: reply.note } // approve_for_session given once (plan 8.5)
  return { ok: true, approval_id, applied: reply.applied, ...note, by: reply.by, session_state: reply.session_state ?? null }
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
  const codex = { state: c.state, reason: c.reason ?? null, used_percent: c.usedPercent ?? null, resets_at: c.resetsAt ?? null, plan: c.plan ?? null }
  return { ok: true, codex, sessions, approvals, defaults: await getDefaults($) }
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

/** The hooks that serve the tools: those that change things at tool.run (decision 15), wait and status at tool.call. */
export function addToolHooks(on: On, options: PluginOptions): void {
  const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
  const ctx: Ctx = { maxRunningSessions: number(options.maxRunningSessions, 4), minFreeGb: number(options.minFreeGb, 5) }
  setApprovalSeconds(number(options.approvalSeconds, 120))
  setNudges(options.nudgeManagers !== false)
  const answer = (result: Result) => ({ result: JSON.stringify(result) })
  const crashed = (err: unknown): Failure => failure('bridge_failed', `the tool failed: ${err instanceof Error ? err.message : String(err)}`)
  on('tool.run', { tool: 'mcp__trafficctl__start' }, async ($, e) => answer(await start($, ctx, e).catch(crashed)))
  on('tool.run', { tool: 'mcp__trafficctl__send' }, async ($, e) => answer(await send($, e).catch(crashed)))
  on('tool.run', { tool: 'mcp__trafficctl__stop' }, async ($, e) => answer(await stop($, e).catch(crashed)))
  on('tool.run', { tool: 'mcp__trafficctl__answer' }, async ($, e) => answer(await answerApproval($, e).catch(crashed)))
  on('tool.call', { tool: 'mcp__trafficctl__status' }, async ($, e) => {
    const result = await status($, e).catch(crashed)
    handOut(caller(e), result)
    return answer(result)
  })
  on('tool.call', { tool: 'mcp__trafficctl__wait' }, async ($, e, next) => {
    // While it is in flight, no nudge goes to its caller for what it returns on by itself; nor,
    // once it has returned, for what it handed out, which is marked before it stops counting.
    const done = trackWait(caller(e), Array.isArray(e.session_ids) ? e.session_ids.map(String) : undefined)
    try {
      const result = await wait($, e, next.signal).catch(crashed)
      handOut(caller(e), result)
      return answer(result)
    } finally {
      done()
    }
  })
  // A loop that starts while Codex is unavailable is not shown the tools. A
  // loop shown them earlier keeps them, and its calls get `unavailable`.
  on('tool.offer', { tool: TOOLS.map((name) => `mcp__trafficctl__${name}` as const), for: 'list' }, async ($, e, next) =>
    ((await availabilityNow($)).state === 'unavailable' ? { isOffered: false } : next(e)))
}
