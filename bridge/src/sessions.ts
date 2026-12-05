// Codex sessions: one root thread opened by start, the threads Codex spawns
// under it, and their turns. Notifications are reduced into a SessionReport
// (plan 8.1) and the events of plan 7.2. Server requests go to a hook (slice 5).
// Each session's summary is saved as it runs, so a later bridge for the same
// Claude session restores it (finding 18): finished, its thread resumed on the
// next send, and marked when Codex has deleted or archived the thread.
// A goal (Codex's goals feature) is set only when the owner asks for one. While it
// is active Codex starts the next turn by itself when one ends, so such an end is a
// step: the session runs on and follows Codex's turns until the goal stops.
import { basename, dirname, isAbsolute } from 'node:path'
import { RpcError } from './rpc.ts'
import type { Client } from './rpc.ts'
import type { ServerNotificationEnvelope } from './protocol/ServerNotificationEnvelope.d.ts'
import type { ServerRequest } from './protocol/ServerRequest.d.ts'
import type {
  FileUpdateChange, SandboxPolicy, Thread, ThreadGoal, ThreadGoalSetParams, ThreadGoalSetResponse, ThreadItem, ThreadListParams, ThreadListResponse, ThreadReadParams, ThreadResumeParams, ThreadStartParams,
  ThreadStartResponse, TokenUsageBreakdown, ThreadUnsubscribeParams, TurnError, TurnInterruptParams, TurnStartParams, TurnStartResponse, TurnStatus, TurnSteerParams, UserInput,
} from './protocol/v2/index.d.ts'

/** A bridge's own session folder (an absolute path ending in cx-N), else nothing: the restore never reads events from anywhere else. */
const sessionFolder = (dir: string | null | undefined): string | undefined =>
  typeof dir === 'string' && isAbsolute(dir) && /^cx-\d+$/.test(basename(dir)) ? dir : undefined

export type SessionState = 'running' | 'needs_approval' | 'needs_answer' | 'completed' | 'failed' | 'interrupted' | 'closed'
export type Sandbox = 'workspace-write' | 'read-only'
export type FileChanged = { path: string; kind: 'add' | 'update' | 'delete'; added: number; removed: number }
export type Subagent = {
  thread_id: string; nickname: string | null; role: string | null; state: 'running' | 'completed' | 'failed' | 'interrupted'
  model: string | null; effort: string | null
}
export type ErrorInfo = { kind: string; message: string }
export type Tokens = { input: number; cached_input: number; output: number; reasoning: number; total: number; context_window: number }
/** A restored session whose thread Codex deleted or archived, or that could not be checked because Codex would not start. */
export type Mark = 'deleted' | 'archived' | 'unavailable'
/** A thread goal as the report gives it: status is Codex's (active, paused, blocked, usageLimited, budgetLimited, complete). */
export type Goal = { objective: string; status: string; token_budget: number | null; tokens_used: number; time_used_s: number }
export type GoalInput = { objective: string; token_budget?: number }
// log_path is the file holding the turn's full final message, when the bridge saves one.
export type SessionReport = {
  session_id: string; thread_id: string; name: string | null; owner: string; state: SessionState; model: string | null
  effort: string | null; cwd: string; sandbox: Sandbox; network: boolean; turn_id: string | null; final_message: string | null
  final_message_truncated: boolean; log_path: string | null; files_changed: FileChanged[]; error: ErrorInfo | null
  commands: { command: string; exit_code: number | null }[]; tokens: Tokens; duration_s: number; subagents: Subagent[]; last_activity: string | null
  goal: Goal | null
  mark?: Mark
  /** A session restored from a summary that gave its start: when it started and last ended, for the pane's Elapsed. */
  started_at?: string; ended_at?: string | null
}
/** summary.json beside a session's events.jsonl: its report, and what a restore needs that the report leaves out. */
export type SessionSummary = SessionReport & {
  version: 1; service_tier: string | null; worktree: string | null; command_count: number; started_at: string; ended_at: string | null
  history_dir: string | null // an earlier bridge's folder for this session, whose events.jsonl holds its first turns
}
export type StartInput = {
  owner: string; task: string; cwd: string; name?: string; model?: string; effort?: string; sandbox?: Sandbox; network?: boolean; serviceTier?: string; worktree?: string
  goal?: GoalInput
}
/** goal: an object sets or replaces the goal, null clears it. */
export type SendInput = { message: string; mode?: 'auto' | 'steer' | 'new_turn'; model?: string; effort?: string; goal?: GoalInput | null }
export type SessionEvent = { type: string; session_id: string; [field: string]: unknown }
export type SessionError = Error & { code: 'bad_input' | 'not_found' | 'deleted' | 'archived' }
export type Sessions = ReturnType<typeof createSessions>

const fail = (code: SessionError['code'], message: string): SessionError => Object.assign(new Error(message), { code })
const FALLBACK = { project_doc_fallback_filenames: ['CLAUDE.md'] }
const textInput = (text: string): UserInput[] => [{ type: 'text', text, text_elements: [] }]
export const DELETED = 'Session deleted'
const archivedNote = (threadId: string): string => `Session archived in Codex. Run \`codex unarchive ${threadId}\` to bring it back, then send again.`
const iso = (ms: number | undefined): string | null => (ms === undefined ? null : new Date(ms).toISOString())
const toGoal = (g: ThreadGoal): Goal => ({ objective: g.objective, status: g.status, token_budget: g.tokenBudget, tokens_used: g.tokensUsed, time_used_s: g.timeUsedSeconds })

// developerInstructions on every thread (decision 27 b). The report is the
// five-part report the codex-brief skill asks for (skills/codex-brief).
export const WORKING_RULES = `You are working for a Claude Code agent, your reviewer, through the trafficctl plugin.
- Make changes only inside this folder. Reading a file elsewhere that your brief points to, such as a skill or a note, is fine. Do not commit, push or change git settings; your reviewer handles commits.
- Write and edit files with apply_patch, not shell commands, so your reviewer sees each change.
- The network is off unless your brief says it is allowed.
- An action that needs approval pauses you until your reviewer answers. Prefer a route that needs none, and say what you left out because of it.
- Finish with this report, written for someone who has not seen your progress notes:
  1. What changed, file by file.
  2. Each check you ran: the command and its result.
  3. Assumptions you made.
  4. Anything not done or not verified, and why.
  5. Any decision you need from the reviewer.`

type Session = {
  r: Omit<SessionReport, 'final_message' | 'final_message_truncated' | 'files_changed' | 'tokens' | 'duration_s' | 'subagents'>
  ended: boolean // the current turn has ended, or none has started
  buffer?: ServerNotificationEnvelope[] // held while turn/start is in flight
  timer?: NodeJS.Timeout // the inferred end
  turnStartedAt: number
  endedAt?: number
  finalAnswer: string | null
  lastMessage: string | null
  files: Map<string, FileChanged>
  subs: Map<string, Subagent>
  flags: Map<string, string[]> // thread id to its active flags
  usage: Map<string, TokenUsageBreakdown> // thread id to its running total
  window: number | null
  collabs: Set<string> // collab tool calls on the root still open
  resume?: true // the app-server holding the thread exited, so the next send resumes it first
  createdAt: number
  tier: string | null
  worktree: string | null
  commandCount: number
  restored?: true // made from a saved summary or a transcript's result, not by start
  quiet?: true // restored, and no turn since: /wait does not hand its old end out again
  mark?: Mark
  history?: string // the folder an earlier bridge kept this session's events in
  startKnown?: true // restored from a summary that gave its start
  continuing?: true // a turn completed with the goal active: the next one Codex starts by itself is awaited
}

function toError(error: TurnError | null | undefined): ErrorInfo {
  const info = error?.codexErrorInfo
  return { kind: typeof info === 'string' ? info : (info && Object.keys(info)[0]) || 'other', message: error?.message ?? 'the turn failed' }
}

// An add's diff is the whole new file, with no hunk header and no + signs (seen
// live, plan 4.5 row 6), so every line counts. A delete is taken to carry the
// whole old file the same way; that is not seen live yet.
function lineCounts({ kind, diff }: FileUpdateChange): { added: number; removed: number } {
  const lines = diff.replace(/\n$/, '').split('\n')
  const whole = diff === '' ? 0 : lines.length
  if (kind.type === 'add' && !diff.includes('@@')) return { added: whole, removed: 0 }
  if (kind.type === 'delete' && !diff.includes('@@')) return { added: 0, removed: whole }
  const count = (sign: string) => lines.filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length
  return { added: count('+'), removed: count('-') }
}

// The item now running, or Codex's latest progress note in full: the report keeps its first line, the event up to 500 characters.
function activityOf(item: ThreadItem, done: boolean): string | undefined {
  if (item.type === 'agentMessage') return done && item.phase === 'commentary' ? item.text : undefined
  if (done) return undefined
  if (item.type === 'commandExecution') return `running: ${item.command}`
  if (item.type === 'fileChange') return `editing: ${item.changes.map((change) => change.path).join(', ')}`
  return item.type === 'collabAgentToolCall' ? `subagents: ${item.tool}` : undefined
}

// The parent of a thread Codex spawned as a subagent; undefined for any other
// thread (title, review, compaction, memory, another client's).
function spawnedFrom(thread: Thread): string | undefined {
  const source: unknown = thread.source
  if (typeof source !== 'object' || source === null || !('subAgent' in source)) return undefined
  const sub: unknown = source.subAgent
  if (typeof sub !== 'object' || sub === null || !('thread_spawn' in sub)) return undefined
  return thread.parentThreadId ?? (sub.thread_spawn as { parent_thread_id?: string }).parent_thread_id
}

export function createSessions(
  client: Pick<Client, 'request' | 'respondError'>,
  options: {
    emit: (event: SessionEvent) => void
    now?: () => number
    // Approvals and questions; sessionId is undefined for a thread not ours. With no hook they are refused.
    onServerRequest?: (request: ServerRequest, sessionId: string | undefined) => void
    // Saves a turn's full final message and returns the file, which becomes log_path.
    saveFinal?: (sessionId: string, turnId: string, text: string) => string
    // A stop went through: what still waits on the session is answered (approvals' cancelSession).
    onStopped?: (sessionId: string) => void
    // Writes the session's summary.json; called on each change worth keeping.
    saveSummary?: (sessionId: string, summary: SessionSummary) => void
    // The number of the first cx-N to hand out: past every folder already in the state dir.
    firstNumber?: number
    // How long a goal step waits for Codex's next turn before the session ends after all (15 s).
    goalGraceMs?: number
  },
) {
  const now = options.now ?? Date.now
  const sessions = new Map<string, Session>()
  let next = options.firstNumber ?? 1
  // The allow-list (decision 20): roots opened by start and the threads spawned from them.
  const byThread = new Map<string, Session>()
  const subTurns = new Map<string, string>() // a subagent's thread id to its latest turn id, so stop can interrupt it
  const stopped = new Set<string>() // subagent turns stop ended; their own turn/completed is not counted again
  const emit = (s: Session, type: string, fields: object = {}): void => options.emit({ type, session_id: s.r.session_id, ...fields })
  const isServerError = (error: unknown) => error instanceof RpcError && error.kind === 'server'

  function get(id: string): Session {
    const s = sessions.get(id)
    if (s === undefined) throw fail('not_found', `no Codex session ${id}`)
    return s
  }

  function snapshot(s: Session): SessionReport {
    const message = s.finalAnswer ?? s.lastMessage
    const tokens: Tokens = { input: 0, cached_input: 0, output: 0, reasoning: 0, total: 0, context_window: s.window ?? 0 }
    for (const used of s.usage.values()) {
      tokens.input += used.inputTokens
      tokens.cached_input += used.cachedInputTokens
      tokens.output += used.outputTokens
      tokens.reasoning += used.reasoningOutputTokens
      tokens.total += used.totalTokens
    }
    return {
      ...s.r, tokens, files_changed: [...s.files.values()], subagents: [...s.subs.values()].map((sub) => ({ ...sub })),
      final_message: message?.slice(0, 12_000) ?? null, final_message_truncated: (message?.length ?? 0) > 12_000,
      duration_s: Math.round(((s.endedAt ?? now()) - s.turnStartedAt) / 1000), ...(s.mark === undefined ? {} : { mark: s.mark }),
      ...(s.startKnown ? { started_at: iso(s.createdAt) as string, ended_at: s.ended ? iso(s.endedAt ?? s.createdAt) : null } : {}),
    }
  }

  function persist(s: Session): void {
    const summary: SessionSummary = {
      version: 1, ...snapshot(s), service_tier: s.tier, worktree: s.worktree, command_count: s.commandCount, history_dir: s.history ?? null,
      started_at: iso(s.createdAt) as string, ended_at: s.ended ? iso(s.endedAt ?? s.createdAt) : null,
    }
    options.saveSummary?.(s.r.session_id, summary)
  }

  function setMark(s: Session, mark: Mark | undefined): void {
    if (s.mark === mark) return
    s.mark = mark
    emit(s, 'session.marked', { thread_id: s.r.thread_id, mark: mark ?? null })
    persist(s)
  }

  function applyGoal(s: Session, goal: Goal | null): void {
    s.r.goal = goal
    persist(s)
    if (s.continuing && goal?.status !== 'active') end(s, 'completed', null, true) // the goal stopped, so Codex goes no further
  }

  // origin user: the owning agent is Codex's user here, as its turn input is; automatic is Codex's own lifecycle.
  async function setGoal(s: Session, params: Omit<ThreadGoalSetParams, 'threadId' | 'origin'>): Promise<void> {
    applyGoal(s, toGoal((await client.request<ThreadGoalSetResponse>('thread/goal/set', { threadId: s.r.thread_id, origin: 'user', ...params })).goal))
  }

  /** A goal from start or send: null clears it; an object goes in with `status`, paused while no turn runs, since an active goal on an idle thread starts a turn. */
  async function putGoal(s: Session, goal: GoalInput | null | undefined, status: 'active' | 'paused'): Promise<void> {
    if (goal === null) {
      await client.request('thread/goal/clear', { threadId: s.r.thread_id, origin: 'user' })
      applyGoal(s, null)
    } else if (goal !== undefined) await setGoal(s, { objective: goal.objective, status, tokenBudget: goal.token_budget ?? null })
  }

  // On every turn: a thread-level sandbox alone left the network on in 0.171 (plan 4.4).
  const policy = ({ r }: Session): SandboxPolicy => r.sandbox === 'read-only'
    ? { type: 'readOnly', networkAccess: r.network }
    : { type: 'workspaceWrite', writableRoots: [], networkAccess: r.network, excludeTmpdirEnvVar: false, excludeSlashTmp: false }

  // turn/completed can be late, so a final answer on the root with no subagent running
  // and no collab call open ends the turn 250 ms later if turn/completed has not come.
  function scheduleInference(s: Session): void {
    clearTimeout(s.timer)
    const busy = s.collabs.size > 0 || [...s.subs.values()].some((sub) => sub.state === 'running')
    if (s.ended || s.finalAnswer === null || busy) return
    s.timer = setTimeout(() => end(s, 'completed', null, true), 250).unref()
  }

  function end(s: Session, status: TurnStatus, error: ErrorInfo | null, inferred = false): void {
    if (s.ended && !s.continuing) return
    clearTimeout(s.timer)
    const text = s.finalAnswer ?? s.lastMessage
    if (text !== null && s.r.turn_id !== null) s.r.log_path = options.saveFinal?.(s.r.session_id, s.r.turn_id, text) ?? null
    if ((status === 'completed' || status === 'inProgress') && s.r.goal?.status === 'active' && s.r.state !== 'closed' && !s.continuing) {
      // A step of the goal: the session stays running, and ends if Codex starts no next turn within the grace.
      Object.assign(s, { ended: true, endedAt: now(), continuing: true })
      s.timer = setTimeout(() => end(s, 'completed', null, true), options.goalGraceMs ?? 15_000).unref()
      return persist(s)
    }
    Object.assign(s, { ended: true, endedAt: s.continuing ? s.endedAt : now(), continuing: undefined })
    s.r.error = status === 'failed' ? (error ?? toError(null)) : null
    if (s.r.state !== 'closed') s.r.state = status === 'inProgress' ? 'completed' : status
    emit(s, 'turn.completed', { thread_id: s.r.thread_id, turn_id: s.r.turn_id, status, inferred, error: s.r.error })
    persist(s)
  }

  // A subagent's turn that stop interrupted ends once, as the root's does.
  function endSub(s: Session, threadId: string, turnId: string): void {
    const sub = s.subs.get(threadId)
    if (sub?.state !== 'running' || subTurns.get(threadId) !== turnId) return // its turn/completed came first
    sub.state = 'interrupted'
    stopped.add(turnId)
    emit(s, 'turn.completed', { thread_id: threadId, turn_id: turnId, status: 'interrupted', inferred: false, error: null })
    scheduleInference(s)
  }

  // A subagent joins its root's session, and its notifications route by its own thread id from then on.
  function join(s: Session, parent: string, sub: Subagent): void {
    if (byThread.has(sub.thread_id)) return
    byThread.set(sub.thread_id, s)
    s.subs.set(sub.thread_id, sub)
    const { thread_id, nickname, role, model, effort } = sub
    emit(s, 'thread.started', { thread_id, parent_thread_id: parent, nickname, role, model, effort })
    scheduleInference(s)
  }

  function attach(thread: Thread): void {
    const parent = spawnedFrom(thread)
    const s = parent === undefined ? undefined : byThread.get(parent)
    if (s === undefined || parent === undefined) return
    join(s, parent, { thread_id: thread.id, nickname: thread.agentNickname ?? null, role: thread.agentRole ?? null, state: 'running', model: null, effort: null })
  }

  // Codex 0.172 sends no thread/started for a subagent: it shows as a subAgentActivity
  // item on its parent's thread, on item/started and again on item/completed (plan 4.5 row 10).
  function adopt(s: Session, { threadId, item }: { threadId: string; item: ThreadItem }): void {
    if (item.type !== 'subAgentActivity' || item.kind !== 'started') return
    const nickname = item.agentPath.split('/').filter(Boolean).at(-1) ?? null
    join(s, threadId, { thread_id: item.agentThreadId, nickname, role: null, state: 'running', model: item.model, effort: item.reasoningEffort })
  }

  function addFile(s: Session, change: FileUpdateChange): void {
    const path = change.path.startsWith(`${s.r.cwd}/`) ? change.path.slice(s.r.cwd.length + 1) : change.path
    const { added, removed } = lineCounts(change)
    const seen = s.files.get(path)
    const kind = seen?.kind === 'add' && change.kind.type === 'update' ? 'add' : change.kind.type
    s.files.set(path, { path, kind, added: added + (seen?.added ?? 0), removed: removed + (seen?.removed ?? 0) })
  }

  function onItem(s: Session, { threadId, turnId, item }: { threadId: string; turnId: string; item: ThreadItem }, done: boolean): void {
    const root = threadId === s.r.thread_id
    if (root && turnId !== s.r.turn_id) return // left over from an earlier turn
    const activity = activityOf(item, done)
    if (activity !== undefined) {
      s.r.last_activity = activity.split('\n')[0]!.slice(0, 120)
      emit(s, 'activity', { thread_id: threadId, text: activity.slice(0, 500) })
    }
    if (item.type === 'collabAgentToolCall' && root) {
      s.collabs[done ? 'delete' : 'add'](item.id)
      scheduleInference(s)
    }
    if (item.type === 'subAgentActivity' && item.kind === 'completed') {
      const sub = s.subs.get(item.agentThreadId)
      if (sub?.state === 'running') sub.state = 'completed' // unless its own turn/completed came first
      scheduleInference(s)
    }
    if (done && item.type === 'agentMessage' && root) {
      s.lastMessage = item.text
      s.finalAnswer = item.phase === 'final_answer' ? item.text : s.finalAnswer
      scheduleInference(s)
    } else if (done && item.type === 'fileChange' && item.status === 'completed') {
      for (const change of item.changes) addFile(s, change)
    } else if (done && item.type === 'commandExecution' && item.status !== 'declined') {
      s.r.commands = [...s.r.commands, { command: item.command, exit_code: item.exitCode }].slice(-20)
      s.commandCount += 1
    }
  }

  // A turn on the root that no send started, as Codex starts for an active goal: the session runs it.
  function follow(s: Session, turnId: string): void {
    clearTimeout(s.timer)
    Object.assign(s.r, { turn_id: turnId, state: 'running', error: null })
    Object.assign(s, { ended: false, continuing: undefined, finalAnswer: null, lastMessage: null, endedAt: undefined, quiet: undefined })
    emit(s, 'turn.started', { thread_id: s.r.thread_id, turn_id: turnId })
    persist(s)
  }

  function reduce(s: Session, n: ServerNotificationEnvelope): void {
    if (n.method === 'thread/status/changed') {
      const { threadId, status } = n.params
      const flags = status.type === 'active' ? status.activeFlags : []
      s.flags.set(threadId, flags)
      emit(s, 'thread.status', { thread_id: threadId, status: status.type, flags })
      const all = [...s.flags.values()].flat()
      if (status.type === 'systemError' && threadId === s.r.thread_id) {
        end(s, 'failed', { kind: 'systemError', message: 'Codex reported a system error on this thread' })
      } else if (!s.ended) {
        s.r.state = all.includes('waitingOnApproval') ? 'needs_approval' : all.includes('waitingOnUserInput') ? 'needs_answer' : 'running'
      }
    } else if (n.method === 'turn/started' || n.method === 'turn/completed') {
      const { threadId, turn } = n.params
      const sub = s.subs.get(threadId)
      // The root's turn.started goes out when turn/start answers; only its current turn can end it.
      if (sub === undefined && n.method === 'turn/completed' && turn.id === s.r.turn_id) end(s, turn.status, toError(turn.error))
      if (sub === undefined && n.method === 'turn/started' && turn.id !== s.r.turn_id && s.r.state !== 'closed') follow(s, turn.id)
      if (sub === undefined) return
      if (n.method === 'turn/started') subTurns.set(threadId, turn.id)
      else if (stopped.delete(turn.id)) return
      sub.state = turn.status === 'inProgress' ? 'running' : turn.status
      const error = turn.status === 'failed' ? toError(turn.error) : null
      const ended = n.method === 'turn/completed' ? { status: turn.status, inferred: false, error } : {}
      emit(s, n.method === 'turn/started' ? 'turn.started' : 'turn.completed', { thread_id: threadId, turn_id: turn.id, ...ended })
      scheduleInference(s)
    } else if (n.method === 'item/started' || n.method === 'item/completed') {
      onItem(s, n.params, n.method === 'item/completed')
    } else if (n.method === 'thread/tokenUsage/updated') {
      const { threadId, tokenUsage } = n.params
      s.usage.set(threadId, tokenUsage.total)
      if (threadId === s.r.thread_id) s.window = tokenUsage.modelContextWindow ?? s.window
      emit(s, 'tokens', { thread_id: threadId, total: tokenUsage.total.totalTokens, context_window: tokenUsage.modelContextWindow })
      persist(s)
    } else if ((n.method === 'thread/goal/updated' || n.method === 'thread/goal/cleared') && n.params.threadId === s.r.thread_id) {
      applyGoal(s, n.method === 'thread/goal/updated' ? toGoal(n.params.goal) : null)
    } else if (n.method === 'thread/archived' || n.method === 'thread/unarchived' || n.method === 'thread/deleted') {
      if (n.params.threadId !== s.r.thread_id) return
      if (n.method === 'thread/deleted' && !s.ended) end(s, 'interrupted', null)
      if (n.method !== 'thread/unarchived') setMark(s, n.method === 'thread/deleted' ? 'deleted' : 'archived')
      else if (s.mark === 'archived') setMark(s, undefined)
    }
  }

  // The session's notifications are held until turn/start answers with the new
  // turn id, so none is matched against the previous turn's id.
  async function startTurn(s: Session, message: string, model?: string, effort?: string): Promise<void> {
    const params: TurnStartParams = { threadId: s.r.thread_id, input: textInput(message), sandboxPolicy: policy(s), model, effort }
    clearTimeout(s.timer) // a goal step's grace: this turn takes its place
    s.buffer = []
    try {
      const { turn } = await client.request<TurnStartResponse>('turn/start', params)
      Object.assign(s.r, { turn_id: turn.id, state: 'running', error: null, commands: [], log_path: null, model: model ?? s.r.model, effort: effort ?? s.r.effort })
      Object.assign(s, { ended: false, continuing: undefined, finalAnswer: null, lastMessage: null, turnStartedAt: now(), endedAt: undefined, quiet: undefined })
      s.files.clear()
      s.collabs.clear()
      emit(s, 'turn.started', { thread_id: s.r.thread_id, turn_id: turn.id })
      persist(s)
      if (turn.status !== 'inProgress') end(s, turn.status, toError(turn.error))
    } finally {
      const held = s.buffer ?? []
      s.buffer = undefined
      for (const n of held) reduce(s, n)
    }
  }

  async function start(input: StartInput): Promise<SessionReport> {
    const sandbox = input.sandbox ?? 'workspace-write'
    if (sandbox !== 'workspace-write' && sandbox !== 'read-only') throw fail('bad_input', `sandbox ${String(sandbox)} is not offered`)
    if (input.task.trim() === '' || !isAbsolute(input.cwd)) throw fail('bad_input', 'start needs a task and an absolute cwd')
    const params: ThreadStartParams = {
      cwd: input.cwd, model: input.model, serviceTier: input.serviceTier, approvalPolicy: 'on-request', sandbox, serviceName: 'codex_swarm',
      config: FALLBACK, developerInstructions: WORKING_RULES,
    }
    const response = await client.request<ThreadStartResponse>('thread/start', params)
    // Paused until the first turn runs, so a goal Codex refuses fails the start before any work.
    const goal = input.goal === undefined ? null : toGoal((await client.request<ThreadGoalSetResponse>('thread/goal/set', {
      threadId: response.thread.id, origin: 'user', objective: input.goal.objective, status: 'paused', tokenBudget: input.goal.token_budget ?? null,
    } satisfies ThreadGoalSetParams)).goal)
    const r: Session['r'] = {
      session_id: `cx-${next++}`, thread_id: response.thread.id, name: input.name ?? null, owner: input.owner, state: 'running',
      model: response.model, effort: input.effort ?? response.reasoningEffort, cwd: input.cwd, sandbox, network: input.network ?? false,
      turn_id: null, log_path: null, commands: [], error: null, last_activity: null, goal,
    }
    const s: Session = {
      r, ended: true, turnStartedAt: now(), finalAnswer: null, lastMessage: null, window: null,
      files: new Map(), subs: new Map(), flags: new Map(), usage: new Map(), collabs: new Set(),
      createdAt: now(), tier: input.serviceTier ?? null, worktree: input.worktree ?? null, commandCount: 0,
    }
    sessions.set(r.session_id, s)
    byThread.set(r.thread_id, s)
    const { thread_id, owner, name, model, effort, cwd, network } = r
    emit(s, 'session.started', { thread_id, owner, name, model, effort, cwd, sandbox, network })
    persist(s)
    await startTurn(s, input.task, undefined, input.effort).catch((error: unknown) => {
      Object.assign(r, { state: 'failed', error: { kind: 'turn_start_failed', message: String(error) } })
      throw error
    })
    // Active while the turn runs, never after it ended (a failed turn would restart); otherwise the report shows it paused.
    if (goal !== null && !s.ended) await setGoal(s, { status: 'active' }).catch(() => undefined)
    return snapshot(s)
  }

  // auto and steer steer a running turn; a server error on the steer means the
  // turn ended meanwhile, so a new turn starts instead.
  // Deleted refuses send and stop; archived refuses send, until Codex unarchives the thread.
  function guard(id: string, sending: boolean): void {
    const s = get(id)
    if (s.mark === 'deleted') throw fail('deleted', DELETED)
    if (sending && s.mark === 'archived') throw fail('archived', archivedNote(s.r.thread_id))
  }

  async function send(id: string, input: SendInput): Promise<{ delivered: 'steered' | 'new_turn'; turn_id: string | null }> {
    guard(id, true)
    const s = get(id)
    const running = !s.ended
    if (s.r.state === 'closed') throw fail('bad_input', `${id} is closed`)
    if (running && input.mode === 'new_turn') throw fail('bad_input', `${id} has a running turn; steer it or stop it first`)
    if (!running && input.mode === 'steer') throw fail('bad_input', `${id} has no running turn to steer`)
    if (running && (input.model ?? input.effort) !== undefined) throw fail('bad_input', 'model and effort apply only to a new turn')
    if (running && s.r.turn_id !== null) {
      const params: TurnSteerParams = { threadId: s.r.thread_id, input: textInput(input.message), expectedTurnId: s.r.turn_id }
      const steered = await client.request('turn/steer', params).then(() => true, (error: unknown) => {
        if (!isServerError(error)) throw error
        return false
      })
      if (steered) {
        clearTimeout(s.timer) // the turn goes on past its earlier final answer
        s.finalAnswer = null
        await putGoal(s, input.goal, 'active')
        return { delivered: 'steered', turn_id: s.r.turn_id }
      }
    }
    if (s.resume) {
      // The new app-server loads the thread from disk. The thread's settings go again, since
      // a resume takes the rest from Codex's own config.
      const { thread_id: threadId, cwd, model, sandbox } = s.r
      const params: ThreadResumeParams = { threadId, excludeTurns: true, cwd: cwd || undefined, model, approvalPolicy: 'on-request', sandbox, config: FALLBACK }
      await client.request('thread/resume', params).catch((error: unknown) => {
        const said = isServerError(error) ? (error as Error).message : ''
        if (/archived/i.test(said)) setMark(s, 'archived')
        else if (/no rollout found/i.test(said)) setMark(s, 'deleted')
        if (s.mark === 'archived' || s.mark === 'deleted') guard(id, true)
        throw error
      })
      s.resume = undefined
      setMark(s, undefined) // a thread Codex could not be asked about at restore is back
    }
    await putGoal(s, input.goal, 'paused')
    await startTurn(s, input.message, input.model, input.effort)
    if (input.goal && !s.ended) await setGoal(s, { status: 'active' }).catch(() => undefined)
    return { delivered: 'new_turn', turn_id: s.r.turn_id }
  }

  // Steers one thread's turn, for a denial on a subagent's own turn (plan 4.5 row 12). Unlike
  // send it never starts a new turn: a server error means that turn has ended.
  async function steerThread(threadId: string, turnId: string, text: string): Promise<void> {
    if (!byThread.has(threadId)) throw fail('not_found', `thread ${threadId} is not one of ours`)
    const params: TurnSteerParams = { threadId, input: textInput(text), expectedTurnId: turnId }
    await client.request('turn/steer', params)
  }

  // interrupt ends the running turns, the root's and each running subagent's, and keeps the
  // threads for send. close also unsubscribes every thread of the session and takes them off
  // the allow-list. Codex does not pass the root's interrupt or unsubscribe on to its subagents (plan 4.5 row 15).
  async function stop(id: string, mode: 'interrupt' | 'close' = 'interrupt'): Promise<SessionState> {
    guard(id, false)
    const s = get(id)
    // A server error means nothing was left to stop. A close goes ahead whatever fails.
    const settle = (error: unknown): void => {
      if (mode !== 'close' && !isServerError(error)) throw error
    }
    const interrupt = (params: TurnInterruptParams, ended: () => void) => client.request('turn/interrupt', params).then(ended, settle)
    // An active goal is paused first, or Codex would start its next turn by itself; send with goal resumes it.
    if (s.r.state !== 'closed' && s.r.goal?.status === 'active') await setGoal(s, { status: 'paused' }).catch(settle)
    if (s.continuing) end(s, 'interrupted', null)
    if (s.r.state !== 'closed') {
      const subs = [...subTurns].filter(([threadId]) => s.subs.get(threadId)?.state === 'running')
      await Promise.all([
        ...(s.ended || s.r.turn_id === null ? [] : [interrupt({ threadId: s.r.thread_id, turnId: s.r.turn_id }, () => end(s, 'interrupted', null))]),
        ...subs.map(([threadId, turnId]) => interrupt({ threadId, turnId }, () => endSub(s, threadId, turnId))),
      ])
    }
    if (mode === 'close' && s.r.state !== 'closed') {
      const threads = [s.r.thread_id, ...s.subs.keys()]
      await Promise.all(threads.map((threadId) => client.request('thread/unsubscribe', { threadId } satisfies ThreadUnsubscribeParams).catch(settle)))
      s.r.state = 'closed'
      for (const [threadId, owner] of byThread) if (owner === s) byThread.delete(threadId)
      emit(s, 'session.closed')
      persist(s)
    }
    options.onStopped?.(id)
    return s.r.state
  }

  /**
   * A session saved by an earlier bridge (its summary.json, keeping its cx-N) or
   * found in the transcript (a start, status or wait result, under a new cx-N):
   * finished, since its turn went with the old app-server, and resumed on its
   * next send. A thread already known is left as it is. Returns the new id.
   */
  function restore(saved: Partial<SessionSummary>, keepId: boolean): string | undefined {
    const threadId = saved.thread_id
    if (typeof threadId !== 'string' || threadId === '' || byThread.has(threadId)) return undefined
    const number = /^cx-(\d+)$/.exec(String(saved.session_id))?.[1]
    const id = keepId && number !== undefined && !sessions.has(`cx-${number}`) ? `cx-${number}` : `cx-${next}`
    next = Math.max(next, Number(id.slice(3)) + 1)
    const cut = (state: string | undefined): boolean => state === 'running' || state?.startsWith('needs_') === true
    const r: Session['r'] = {
      session_id: id, thread_id: threadId, name: saved.name ?? null, owner: saved.owner ?? 'main', state: cut(saved.state) ? 'interrupted' : saved.state ?? 'completed',
      model: saved.model ?? null, effort: saved.effort ?? null, cwd: saved.cwd ?? '', sandbox: saved.sandbox ?? 'workspace-write', network: saved.network ?? false,
      turn_id: saved.turn_id ?? null, log_path: saved.log_path ?? null, error: saved.error ?? null, commands: saved.commands ?? [], last_activity: null,
      goal: saved.goal ?? null,
    }
    const endedAt = Date.parse(saved.ended_at ?? '') || now()
    const t = saved.tokens
    const used = t && { totalTokens: t.total, inputTokens: t.input, cachedInputTokens: t.cached_input, cacheWriteInputTokens: 0, outputTokens: t.output, reasoningOutputTokens: t.reasoning }
    const subs = (saved.subagents ?? []).map((sub): [string, Subagent] => [sub.thread_id, { ...sub, state: cut(sub.state) ? 'interrupted' : sub.state }])
    const s: Session = {
      r, ended: true, resume: true, restored: true, quiet: true, endedAt, turnStartedAt: endedAt - (saved.duration_s ?? 0) * 1000, createdAt: Date.parse(saved.started_at ?? '') || endedAt,
      finalAnswer: saved.final_message ?? null, lastMessage: null, window: t?.context_window || null, files: new Map((saved.files_changed ?? []).map((f) => [f.path, f])),
      subs: new Map(subs), flags: new Map(), usage: new Map(used ? [[threadId, used]] : []), collabs: new Set(),
      tier: saved.service_tier ?? null, worktree: saved.worktree ?? null, commandCount: saved.command_count ?? r.commands.length, mark: saved.mark,
      history: sessionFolder(saved.history_dir ?? (r.log_path === null ? undefined : dirname(r.log_path))),
      ...(Date.parse(saved.started_at ?? '') ? { startKnown: true as const } : {}),
    }
    sessions.set(id, s)
    for (const thread of [threadId, ...s.subs.keys()]) byThread.set(thread, s)
    persist(s)
    return id
  }

  /** Restored sessions asked of Codex: a thread it no longer has (thread/read fails) is deleted, one it lists as archived is archived. */
  async function check(ids: string[]): Promise<void> {
    const todo = ids.map((id) => sessions.get(id)).filter((s): s is Session => s?.restored === true && s.mark !== 'deleted')
    for (const s of todo) {
      const params: ThreadReadParams = { threadId: s.r.thread_id, includeTurns: false }
      const found = await client.request('thread/read', params).then(() => true, (error: unknown) => {
        if (!isServerError(error)) throw error
        return false
      })
      if (!found) setMark(s, 'deleted')
    }
    const left = todo.filter((s) => s.mark !== 'deleted')
    const archived = new Set<string>()
    for (let i = 0; i < left.length; i += 100) {
      const params: ThreadListParams = { includedThreadIds: left.slice(i, i + 100).map((s) => s.r.thread_id), archived: true, limit: 100 }
      for (const thread of (await client.request<ThreadListResponse>('thread/list', params)).data) archived.add(thread.id)
    }
    for (const s of left) setMark(s, archived.has(s.r.thread_id) ? 'archived' : undefined)
  }

  return {
    start,
    send,
    guard,
    restore,
    check,
    /** Codex would not start: restored sessions not known to be deleted or archived are marked unavailable. */
    unavailable(ids: string[]): void {
      for (const s of ids.map((id) => sessions.get(id))) if (s?.restored === true && (s.mark === undefined || s.mark === 'unavailable')) setMark(s, 'unavailable')
    },
    quiet: (id: string): boolean => sessions.get(id)?.quiet === true,
    history: (id: string): string | undefined => sessions.get(id)?.history,
    restoredIds: (): string[] => [...sessions.values()].filter((s) => s.restored === true).map((s) => s.r.session_id),
    steerThread,
    stop,
    report: (id: string): SessionReport | undefined => {
      const s = sessions.get(id)
      return s && snapshot(s)
    },
    list: (owner?: string): SessionReport[] => [...sessions.values()].filter((s) => owner === undefined || s.r.owner === owner).map(snapshot),
    // Decision 10: when an owner's run ends, its open sessions move to its parent.
    transfer(from: string, to: string): string[] {
      const moved = [...sessions.values()].filter((s) => s.r.owner === from && s.r.state !== 'closed')
      for (const s of moved) {
        s.r.owner = to
        emit(s, 'session.owner', { from, to })
        persist(s)
      }
      return moved.map((s) => s.r.session_id)
    },
    health: () => ({ sessions: sessions.size, running: [...sessions.values()].filter((s) => (!s.ended || s.continuing) && s.r.state !== 'closed').length }),
    // Plan 7.3: the app-server exited and its turns with it. Running turns end as failed, so
    // /wait returns and the orphan timer stops counting them; each open session resumes on its next send.
    lost(reason: string): void {
      const error: ErrorInfo = { kind: 'app_server_exited', message: reason }
      for (const s of sessions.values()) {
        if (s.r.state === 'closed') continue
        s.resume = true
        s.flags.clear()
        for (const sub of [...s.subs.values()].filter((sub) => sub.state === 'running')) {
          sub.state = 'failed'
          emit(s, 'turn.completed', { thread_id: sub.thread_id, turn_id: null, status: 'failed', inferred: true, error })
        }
        end(s, 'failed', error, true)
      }
    },

    // Wired to createClient's onNotification and onServerRequest.
    onNotification(n: ServerNotificationEnvelope): void {
      // thread/started is never held: the thread it adds must be routable at once.
      if (n.method === 'thread/started') return attach(n.params.thread)
      const threadId = (n.params as { threadId?: unknown } | undefined)?.threadId
      const s = typeof threadId === 'string' ? byThread.get(threadId) : undefined
      // A subagent's start is not held either, for the same reason.
      if (s !== undefined && (n.method === 'item/started' || n.method === 'item/completed')) adopt(s, n.params)
      if (s?.buffer !== undefined) s.buffer.push(n)
      else if (s !== undefined) reduce(s, n)
    },
    onServerRequest(request: ServerRequest): void {
      const threadId = (request.params as { threadId?: unknown } | undefined)?.threadId
      const sessionId = typeof threadId === 'string' ? byThread.get(threadId)?.r.session_id : undefined
      if (options.onServerRequest !== undefined) return options.onServerRequest(request, sessionId)
      client.respondError(request.id, -32601, `codex_swarm does not handle ${request.method} yet`)
    },
  }
}
