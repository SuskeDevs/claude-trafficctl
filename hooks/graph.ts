// The swarm graph of plan 10: the main session, its Claude and workflow agents,
// and the Codex sessions and their subagents, as one Shaped $.state value. The
// reducers are pure. The wiring feeds them from the agent and turn hooks, a poll
// of $.agent.list() while a Claude agent runs, and the bridge's events and
// snapshots. An agent's report has the last word on its end until the agent
// starts a new turn, since the list still shows a finished background agent.
// While the pane or the band is shown, the poll runs every 500 ms and the graph
// is written at most every 200 ms; otherwise every 2 s and 500 ms. A change that
// leaves the graph as it was writes nothing. Finished nodes stay until the
// session ends.

import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentReportInput, AgentSpawnInput, EngineInterface, On, TurnCompleteInput } from 'claude-code'
import type { Graph, GraphNode, NodeStatus } from '../types'
import { addHandoffs, handoffsOf } from './flows'
import type { FoundAgent } from './restore'

/** A bridge event as /events gives it (plan 7.2). */
export type GraphEvent = { seq?: number; at?: string; type: string; [field: string]: unknown }
type Sub = { thread_id: string; nickname: string | null; role: string | null; state: string; model: string | null; effort: string | null }
type Report = {
  session_id: string; thread_id: string; name: string | null; owner: string; state: string; model: string | null; effort: string | null
  cwd: string; last_activity: string | null; tokens?: { total: number; context_window: number }; subagents?: Sub[]; mark?: string
  started_at?: string; ended_at?: string | null // a restored session's, when its saved summary gave them
}

const MAIN: GraphNode = { id: 'main', kind: 'main', label: 'main', status: 'idle', startedAt: 0, approvals: 0 }
export const EMPTY_GRAPH: Graph = { nodes: [MAIN], codex: 'unused', seq: 0, approvals: [] }
const graph = atom({ plugin: 'trafficctl', key: 'graph' } as const, EMPTY_GRAPH, { shape: 'graph-1' })
const WRITE_MS = { shown: 200, hidden: 500 }
const POLL_MS = { shown: 500, hidden: 2000 }
/** The Swarm pane's id: pane.tsx opens it, and the poll asks whether it is shown. */
export const PANE = 'swarm'

// The status mapping of plan 10.
const CLAUDE: Record<string, NodeStatus> = {
  pending: 'queued', running: 'working', waiting: 'waiting', idle: 'idle', completed: 'done', failed: 'failed', killed: 'stopped',
}
const TURN: Record<string, NodeStatus> = { completed: 'done', inProgress: 'done', failed: 'failed', interrupted: 'stopped' }
// A session report's state, and a Codex subagent's, as the snapshot gives them.
const SESSION: Record<string, NodeStatus> = {
  running: 'working', needs_approval: 'needs-approval', needs_answer: 'needs-answer', completed: 'done', failed: 'failed', interrupted: 'stopped', closed: 'stopped',
}

export const isFinished = (status: NodeStatus): boolean => status === 'done' || status === 'failed' || status === 'stopped'
/** Running in some way: not finished, and not idle between turns. */
export const isLive = (status: NodeStatus): boolean => !isFinished(status) && status !== 'idle'
const isCodex = (n: GraphNode): boolean => n.kind === 'codex' || n.kind === 'codex-sub'
const agentNode = (id: string): string => `a:${id}`
const codexNode = (threadId: unknown): string => `c:${String(threadId)}`
const has = (g: Graph, id: string): boolean => g.nodes.some((n) => n.id === id)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const parentOf = (g: Graph, agentId: string | undefined): string => (agentId !== undefined && has(g, agentNode(agentId)) ? agentNode(agentId) : 'main')
const level = (effort: string | number | undefined): string | undefined => (effort === undefined ? undefined : String(effort))

/**
 * The graph with one node changed, or added when `kind` comes with the fields.
 * Undefined fields leave what is there; the same graph comes back when nothing changed.
 * A node gets endedAt when it finishes and loses it when it runs again.
 */
function put(g: Graph, id: string, fields: Partial<GraphNode>, now: number): Graph {
  const at = g.nodes.findIndex((n) => n.id === id)
  const before = g.nodes[at]
  if (before === undefined && fields.kind === undefined) return g
  const node: GraphNode = { ...(before ?? { id, label: id, status: 'working', startedAt: now, approvals: 0 }) } as GraphNode
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) Object.assign(node, { [key]: value })
  if (before !== undefined) node.kind = before.kind
  if (!isFinished(node.status)) delete node.endedAt
  else if (before === undefined || !isFinished(before.status)) node.endedAt = now
  const keys = new Set([...Object.keys(node), ...Object.keys(before ?? {})]) as Set<keyof GraphNode>
  if (before !== undefined && [...keys].every((key) => node[key] === before[key])) return g
  return { ...g, nodes: before === undefined ? [...g.nodes, node] : g.nodes.map((n) => (n === before ? node : n)) }
}

/** A Codex root's mark set, or cleared when `mark` is none of the three. */
function marked(g: Graph, id: string, mark: unknown): Graph {
  const before = g.nodes.find((n) => n.id === id)
  const next = mark === 'deleted' || mark === 'archived' || mark === 'unavailable' ? mark : undefined
  if (before === undefined || before.mark === next) return g
  const node: GraphNode = { ...before }
  if (next === undefined) delete node.mark
  else node.mark = next
  return { ...g, nodes: g.nodes.map((n) => (n === before ? node : n)) }
}

/** Claude agents the session's history names, finished; one already drawn is left. Their end holds as a report's does. */
export function reduceRestoredAgents(g: Graph, agents: readonly FoundAgent[], now: number): Graph {
  let next = g
  for (const a of agents.filter((a) => !has(g, agentNode(a.id)))) {
    next = put(next, agentNode(a.id), {
      kind: 'claude', parentId: parentOf(next, a.parentId), label: a.label, task: a.task, role: a.role, status: a.status, model: a.model, effort: a.effort,
      cwd: a.cwd, startedAt: 0, reportedAt: now,
    }, now)
  }
  return settle(next)
}

/** Codex roots hang under their owner's node, or main until it is there; each node counts its open approvals. */
function settle(g: Graph): Graph {
  const ids = new Set(g.nodes.map((n) => n.id))
  const nodes = g.nodes.map((n) => {
    const owner = n.owner === undefined ? undefined : agentNode(n.owner)
    const parentId = n.kind === 'codex' ? (owner !== undefined && ids.has(owner) ? owner : 'main') : n.parentId
    const approvals = g.approvals.filter((a) => a.nodeId === n.id).length
    return parentId === n.parentId && approvals === n.approvals ? n : { ...n, parentId, approvals }
  })
  return nodes.every((n, i) => n === g.nodes[i]) ? g : { ...g, nodes }
}

function withCodex(g: Graph, codex: unknown): Graph {
  const { state, usedPercent } = (codex ?? {}) as { state?: unknown; usedPercent?: unknown }
  const next: Graph = { ...g, codex: state === 'ready' || state === 'unavailable' ? state : g.codex }
  if (typeof usedPercent === 'number') next.usedPercent = usedPercent
  else delete next.usedPercent
  return next
}

export function reduceAgentSpawn(
  g: Graph, e: Pick<AgentSpawnInput, 'parentAgentId' | 'description' | 'subagentType' | 'name' | 'workflow' | 'cwd'> & { agentId: string; model?: string }, now: number,
): Graph {
  const kind = e.workflow === undefined ? 'claude' : 'workflow'
  const fields: Partial<GraphNode> = {
    kind, parentId: parentOf(g, e.parentAgentId), label: e.name ?? e.description, task: e.description, role: e.subagentType, status: 'working',
  }
  return settle(put(g, agentNode(e.agentId), { ...fields, model: e.model, cwd: e.cwd }, now))
}

/**
 * A reported agent's node opened again, as the agent starts a new turn: working,
 * and its status the agent list's again. Any other node is left as it is.
 */
function reopen(g: Graph, id: string): Graph {
  const before = g.nodes.find((n) => n.id === id)
  if (before?.reportedAt === undefined) return g
  const node: GraphNode = { ...before, status: 'working' }
  delete node.reportedAt
  delete node.endedAt
  return { ...g, nodes: g.nodes.map((n) => (n === before ? node : n)) }
}

/**
 * Status, tokens, model and effort of each listed agent; an agent on the session's
 * effort has none set, so the effort its last request carried. A workflow's agents
 * are never listed. The same graph comes back when the list changes nothing.
 * After an agent's report the list keeps its other fields but not the status,
 * unless it shows the agent running again with a start after the report.
 */
export function reduceAgentList(g: Graph, list: readonly AgentInfo[], now: number): Graph {
  let next = g
  for (const a of list) {
    const id = agentNode(a.id)
    const reportedAt = next.nodes.find((n) => n.id === id)?.reportedAt
    if (reportedAt !== undefined && a.status === 'running' && a.startTime > reportedAt) next = reopen(next, id)
    const held = next.nodes.find((n) => n.id === id)?.reportedAt !== undefined
    next = put(next, id, {
      kind: 'claude', parentId: parentOf(next, a.parentId), label: a.name ?? a.description, task: a.description, role: a.type,
      status: held ? undefined : CLAUDE[a.status] ?? 'working', model: a.model, effort: level(a.effort ?? a.lastRequest?.effort), tokens: a.tokenCount, contextWindow: a.contextWindowSize,
      cwd: a.cwd, activity: a.label === a.description ? undefined : a.label.split('\n')[0], startedAt: has(next, id) ? undefined : a.startTime,
    }, now)
  }
  return settle(next)
}

/** The main loop's turn ending, or a workflow agent's run; a Claude agent's end comes from the list and its report. */
export function reduceTurnComplete(g: Graph, e: Pick<TurnCompleteInput, 'agentId' | 'reason'>, now: number): Graph {
  if (e.agentId === undefined) return put(g, 'main', { status: 'idle' }, now)
  const node = g.nodes.find((n) => n.id === agentNode(e.agentId as string))
  if (node?.kind !== 'workflow') return g
  return put(g, node.id, { status: e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'stopped' : 'failed' }, now)
}

/** An agent's report: its end status, which holds until the agent starts a new turn. */
export function reduceAgentReport(g: Graph, e: Pick<AgentReportInput, 'agentId' | 'parentAgentId' | 'subagentType' | 'status'>, now: number): Graph {
  const status: NodeStatus = e.status === 'completed' ? 'done' : e.status
  const id = agentNode(e.agentId)
  const fields: Partial<GraphNode> = has(g, id) ? { status } : { kind: 'claude', parentId: parentOf(g, e.parentAgentId), label: e.subagentType, status }
  return settle(put(g, id, { ...fields, reportedAt: now }, now))
}

/** A turn starting in an agent's loop: a reported agent runs again. */
export const reduceAgentTurnStart = (g: Graph, agentId: string): Graph => reopen(g, agentNode(agentId))

function reduceEvent(g: Graph, e: GraphEvent, now: number): Graph {
  const id = codexNode(e.thread_id)
  const root = g.nodes.find((n) => n.sessionId !== undefined && n.sessionId === e.session_id)
  switch (e.type) {
    case 'session.started':
      return put(g, id, {
        kind: 'codex', owner: text(e.owner) ?? 'main', label: text(e.name) ?? String(e.session_id), sessionId: String(e.session_id), status: 'queued',
        model: text(e.model), effort: text(e.effort), cwd: text(e.cwd),
      }, now)
    case 'thread.started': // only under a thread of ours: no other thread ever appears
      if (!has(g, codexNode(e.parent_thread_id))) return g
      return put(g, id, {
        kind: 'codex-sub', parentId: codexNode(e.parent_thread_id), label: text(e.nickname) ?? String(e.thread_id), role: text(e.role), status: 'queued',
        model: text(e.model), effort: text(e.effort),
      }, now)
    case 'thread.status': {
      const flags = Array.isArray(e.flags) ? e.flags : []
      const status: NodeStatus | undefined = e.status === 'systemError' ? 'failed' : e.status !== 'active' ? undefined
        : flags.includes('waitingOnApproval') ? 'needs-approval' : flags.includes('waitingOnUserInput') ? 'needs-answer' : 'working'
      return status === undefined ? g : put(g, id, { status }, now)
    }
    case 'turn.started':
      return put(g, id, { status: 'working' }, now)
    case 'turn.completed':
      return put(g, id, { status: TURN[String(e.status)] ?? 'failed' }, now)
    case 'tokens':
      return put(g, id, { tokens: count(e.total), contextWindow: count(e.context_window) }, now)
    case 'activity':
      return put(g, id, { activity: text(e.text)?.split('\n')[0]!.slice(0, 120) }, now) // the event holds Codex's whole note
    case 'session.owner':
      return root === undefined ? g : put(g, root.id, { owner: text(e.to) }, now)
    case 'session.closed': // what still runs in it is stopped; what finished keeps its end
      return g.nodes.filter((n) => root !== undefined && isCodex(n) && !isFinished(n.status) && within(g, n, root.id))
        .reduce((next, n) => put(next, n.id, { status: 'stopped' }, now), g)
    case 'approval.opened': {
      const nodeId = has(g, id) ? id : root?.id
      if (nodeId === undefined) return g
      return { ...g, approvals: [...g.approvals.filter((a) => a.id !== e.approval_id), { id: String(e.approval_id), nodeId }] }
    }
    case 'approval.closed':
      return { ...g, approvals: g.approvals.filter((a) => a.id !== e.approval_id) }
    case 'codex.state':
      return withCodex(g, e)
    case 'session.marked':
      return marked(g, id, e.mark)
    default:
      return g
  }
}

function within(g: Graph, n: GraphNode, rootId: string): boolean {
  let at: GraphNode | undefined = n
  while (at !== undefined && at.id !== rootId) {
    const parentId: string | undefined = at.parentId
    at = g.nodes.find((p) => p.id === parentId)
  }
  return at !== undefined
}

/** Bridge events in order; one already folded in (by seq) is skipped. */
export function reduceBridgeEvents(g: Graph, events: readonly GraphEvent[], now: number): Graph {
  let next = g
  for (const e of events) {
    if (typeof e.seq === 'number' && e.seq <= next.seq) continue
    next = reduceEvent(typeof e.seq === 'number' ? { ...next, seq: e.seq } : next, e, Date.parse(e.at ?? '') || now)
  }
  return settle(next)
}

/**
 * The Codex part of the graph again from the bridge's GET /snapshot. A Codex
 * node the bridge does not list ran on a bridge that is gone, so it stops.
 */
export function reduceSnapshot(g: Graph, snapshot: { seq?: unknown; codex?: unknown; sessions?: unknown; approvals?: unknown }, now: number): Graph {
  let next = withCodex({ ...g, seq: count(snapshot.seq) ?? 0 }, snapshot.codex)
  const listed = new Set<string>()
  for (const r of (Array.isArray(snapshot.sessions) ? snapshot.sessions : []) as Report[]) {
    const id = codexNode(r.thread_id)
    const before = next.nodes.find((n) => n.id === id)
    const ended = r.state === 'closed' && before !== undefined && isFinished(before.status)
    // New to this graph, as a restored session is: its start and end are the bridge's, and with no start known it shows no Elapsed.
    const isOld = before === undefined && isFinished(SESSION[r.state] ?? 'working')
    const [started, endedAt] = [Date.parse(r.started_at ?? ''), Date.parse(r.ended_at ?? '')]
    const since = before !== undefined ? {} : started ? { startedAt: started } : isOld ? { startedAt: 0 } : {}
    listed.add(id)
    next = put(next, id, {
      kind: 'codex', owner: r.owner, label: r.name ?? r.session_id, sessionId: r.session_id, status: ended ? before.status : SESSION[r.state] ?? 'working',
      model: r.model ?? undefined, effort: r.effort ?? undefined, cwd: r.cwd, activity: r.last_activity ?? undefined,
      tokens: before?.tokens ?? r.tokens?.total, contextWindow: r.tokens?.context_window || undefined, ...since,
    }, isOld && endedAt ? endedAt : now)
    next = marked(next, id, r.mark)
    for (const s of r.subagents ?? []) {
      listed.add(codexNode(s.thread_id))
      next = put(next, codexNode(s.thread_id), {
        kind: 'codex-sub', parentId: id, label: s.nickname ?? s.thread_id, role: s.role ?? undefined, status: SESSION[s.state] ?? 'working',
        model: s.model ?? undefined, effort: s.effort ?? undefined,
      }, now)
    }
  }
  for (const n of next.nodes) if (isCodex(n) && !listed.has(n.id) && !isFinished(n.status)) next = put(next, n.id, { status: 'stopped' }, now)
  const open = (Array.isArray(snapshot.approvals) ? snapshot.approvals : []) as { approval_id: string; session_id: string; thread_id: string }[]
  const approvals = open.flatMap(({ approval_id: approvalId, session_id: sessionId, thread_id: threadId }) => {
    const nodeId = has(next, codexNode(threadId)) ? codexNode(threadId) : next.nodes.find((n) => n.sessionId === sessionId)?.id
    return nodeId === undefined ? [] : [{ id: approvalId, nodeId }]
  })
  return settle({ ...next, approvals })
}

// The working copy: changes land here at once and reach $.state at most every WRITE_MS.
let current: Graph | undefined
let loading: Promise<void> | undefined
let writeAt = 0 // the earliest time the next write may go
let writing = false // a write is scheduled
let polling = false
let epoch = 0 // raised by each reset: an agent-list poll scheduled before it does nothing
let bandShown = false

const claudeRunning = (g: Graph | undefined): boolean => g?.nodes.some((n) => n.kind === 'claude' && !isFinished(n.status)) === true

/** From the band's hook: whether its last drawing showed the swarm. */
export function noteBand(isShown: boolean): void {
  bandShown = isShown
}

/** Whether the person can see the graph now: the band shows it, or the pane is drawn and in front. */
async function isSeen($: EngineInterface): Promise<boolean> {
  if (bandShown) return true
  const panes = await $.ui.panes().catch(() => [])
  return panes.some((p) => p.id === PANE && p.isShown && p.isPlaced)
}

/** Applies one reducer to the working copy, schedules the write, and starts the agent-list poll when a Claude agent runs. */
async function change($: EngineInterface, reduce: (g: Graph, now: number) => Graph): Promise<void> {
  try {
    loading ??= read($, graph).then((g) => void (current ??= g))
    await loading
    const now = await $.clock.now()
    const next = reduce(current ?? EMPTY_GRAPH, now)
    if (!polling && claudeRunning(next)) {
      polling = true
      await schedulePoll($)
    }
    if (next === current) return
    current = next
    if (writing) return
    writing = true
    $.clock.after(Math.max(0, writeAt - now), () => void flush($))
  } catch (err) {
    $.ui.log(`updating the swarm graph failed: ${String(err)}`, { to: 'debug' })
  }
}

async function flush($: EngineInterface): Promise<void> {
  writeAt = (await $.clock.now()) + ((await isSeen($)) ? WRITE_MS.shown : WRITE_MS.hidden)
  writing = false
  const g = current
  if (g !== undefined) await update($, graph, () => g).catch((err: unknown) => $.ui.log(`writing the swarm graph failed: ${String(err)}`, { to: 'debug' }))
}

async function schedulePoll($: EngineInterface): Promise<void> {
  const mine = epoch
  const ms = (await isSeen($)) ? POLL_MS.shown : POLL_MS.hidden
  $.clock.after(ms, () => void poll($, mine))
}

/** One read of the agent list; dropped, and not scheduled again, once a reset came after it was scheduled. */
async function poll($: EngineInterface, mine: number): Promise<void> {
  if (mine !== epoch) return
  try {
    const list = await $.agent.list()
    // Checked again as the change applies, since a reset can land while it waits.
    await change($, (g, now) => (mine === epoch ? reduceAgentList(g, list, now) : g))
  } catch (err) {
    $.ui.log(`reading the agent list failed: ${String(err)}`, { to: 'debug' })
  }
  if (mine !== epoch) return
  polling = claudeRunning(current)
  if (polling) await schedulePoll($)
}

/** The graph as last written, for the band and the pane. */
export async function readGraph($: EngineInterface): Promise<Graph> {
  return await read($, graph)
}

/** The working copy, which may be one write ahead of $.state: for reading right after events are reduced. */
export async function latestGraph($: EngineInterface): Promise<Graph> {
  loading ??= read($, graph).then((g) => void (current ??= g))
  await loading
  return current ?? EMPTY_GRAPH
}

export async function graphEvents($: EngineInterface, events: readonly GraphEvent[]): Promise<void> {
  await change($, (g, now) => reduceBridgeEvents(g, events, now))
  await addHandoffs($, handoffsOf(events))
}

export async function graphSnapshot($: EngineInterface, snapshot: object): Promise<void> {
  await change($, (g, now) => reduceSnapshot(g, snapshot, now))
}

/** At session.start, a reload's too: the poll goes on if a Claude agent was running. */
export async function resumeGraph($: EngineInterface): Promise<void> {
  await change($, (g) => g)
}

/** At session.end: a new session starts with main alone, and a poll already scheduled adds nothing back. */
export async function resetGraph($: EngineInterface): Promise<void> {
  epoch += 1
  polling = false
  current = EMPTY_GRAPH
  loading = Promise.resolve()
  await update($, graph, () => EMPTY_GRAPH)
}

/** After a restart (restore.ts): the agents the history names, then one read of the agent list for what it still holds of them. */
export async function graphRestore($: EngineInterface, agents: readonly FoundAgent[]): Promise<void> {
  if (agents.length === 0) return
  await change($, (g, now) => reduceRestoredAgents(g, agents, now))
  const listed = await $.agent.list().catch(() => [])
  if (listed.length > 0) await change($, (g, now) => reduceAgentList(g, listed, now))
}

/** After a reload (restore.ts): stopped Claude agents judged again from their own transcripts. Their end holds as a report's does. */
export async function graphJudged($: EngineInterface, ends: readonly { id: string; status: NodeStatus }[]): Promise<void> {
  if (ends.length > 0) await change($, (g, now) => ends.reduce((next, e) => put(next, e.id, { status: e.status, reportedAt: now }, now), g))
}

/** From agents.ts's agent.spawn hook, since a plugin hooks an event once. */
export async function graphSpawn($: EngineInterface, e: AgentSpawnInput, agentId: string, model: string): Promise<void> {
  await change($, (g, now) => reduceAgentSpawn(g, { ...e, agentId, model }, now))
  await addHandoffs($, [{ id: `a:${agentId}`, up: false, tone: 'claude' }])
}

/** From agents.ts's agent.report hook. */
export async function graphReport($: EngineInterface, e: AgentReportInput): Promise<void> {
  await change($, (g, now) => reduceAgentReport(g, e, now))
  await addHandoffs($, e.status === 'completed' ? [{ id: `a:${e.agentId}`, up: true, tone: 'ok' }] : [])
}

export function addGraphHooks(on: On): void {
  on('turn.start', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId === undefined) await change($, (g, now) => put(g, 'main', { status: 'working', startedAt: g.nodes[0]?.startedAt || now }, now))
    else await change($, (g) => reduceAgentTurnStart(g, agentId))
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    await change($, (g, now) => reduceTurnComplete(g, e, now))
    return next(e)
  })
  // Main's own model and effort, as each of its model requests carries them.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) await change($, (g, now) => put(g, 'main', { model: e.model, effort: level(e.effort) }, now))
    return yield* next(e)
  })
}
