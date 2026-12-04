// The view rebuilt after Claude Code restarts or resumes a session (finding 18).
// A new process starts with main alone in the graph and no bridge. Claude agents
// come back from the session's history: each Agent call in the main transcript,
// then in each agent's own, as finished nodes with how they ended. Codex sessions
// come back through a bridge launched for them, which restores what an earlier
// bridge saved for this session id; the plugin also hands it the sessions that
// start, status and wait results in those transcripts name, for a resume under
// a new session id and for sessions from before the rename. With neither, no
// bridge is launched.

import type { EngineInterface, SessionMessage } from 'claude-code'
import type { NodeStatus } from '../types'
import type { OnEvents, Reply } from './bridge-client'
import { call, ensureBridge, hasSavedSessions, startEventLoop } from './bridge-client'
import { graphJudged, graphRestore, readGraph } from './graph'

/** A Claude agent the history names, finished. `open`: its end is judged from its own transcript, since its parent's says nothing. */
export type FoundAgent = {
  id: string; parentId?: string; label: string; task: string; role?: string; model?: string; effort?: string; status: NodeStatus; cwd?: string; open?: true
}
/** A Codex session report as a tool result gave it. */
export type FoundReport = { thread_id: string; [field: string]: unknown }
export type History = { agents: FoundAgent[]; reports: FoundReport[] }

const CODEX_TOOL = /^mcp__(?:trafficctl|swarm|codex-swarm)__(?:start|status|wait)$/
const MOST_AGENTS = 50
const ENDED: Record<string, NodeStatus> = { completed: 'done', failed: 'failed', killed: 'stopped' }
const word = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined)

function parsed(text: unknown): Record<string, unknown> | undefined {
  try {
    const value: unknown = typeof text === 'string' ? JSON.parse(text) : undefined
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** One transcript's Agent calls, and the session reports its Codex start, status and wait results hold, oldest first. */
export function readTranscript(messages: readonly SessionMessage[], parentId?: string): History {
  const agents: FoundAgent[] = []
  const reports: FoundReport[] = []
  const ended = new Map<string, NodeStatus>()
  for (const m of messages) {
    // A background agent's end reaches the transcript as a task notification.
    for (const [note] of m.role === 'user' ? m.text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g) : []) {
      const [id, status] = [/<task-id>\s*([^<\s]+)/.exec(note)?.[1], /<status>\s*([^<\s]+)/.exec(note)?.[1]]
      if (id !== undefined && status !== undefined) ended.set(id, ENDED[status] ?? 'done')
    }
    for (const use of m.toolUses) {
      if (use.tool === 'Agent' && use.agentId !== undefined) {
        const result = (typeof use.result === 'object' && use.result !== null ? use.result : {}) as Record<string, unknown>
        const { name, description, subagent_type: role, model, effort } = use.input
        // A foreground agent that answered is done. One launched in the background, or cut by the restart, is judged from its own
        // transcript unless a notification here says how it ended; a notification that came mid-turn is stored where this read cannot see it.
        const open = use.isError !== true && result.status !== 'completed'
        agents.push({
          id: use.agentId, parentId, label: word(name) ?? word(description) ?? 'agent', task: word(description) ?? '', role: word(role),
          model: word(result.resolvedModel) ?? word(model), effort: word(effort), status: use.isError === true ? 'failed' : open ? 'stopped' : 'done',
          cwd: word(result.worktreePath), ...(open ? { open: true as const } : {}),
        })
      } else if (CODEX_TOOL.test(use.tool)) {
        const answer = parsed(use.text) ?? parsed(use.result)
        if (answer?.ok !== true) continue
        for (const report of [answer.session, ...(Array.isArray(answer.sessions) ? answer.sessions : [])]) {
          if (typeof (report as FoundReport | undefined)?.thread_id === 'string') reports.push(report as FoundReport)
        }
      }
    }
  }
  return { agents: agents.map(({ open, ...a }) => (ended.has(a.id) ? { ...a, status: ended.get(a.id)! } : { ...a, ...(open ? { open } : {}) })), reports }
}

/** How an agent ended, from its own transcript: done on its hand-back or on a reply with no call after it; stopped when cut off mid-call. */
export function endOf(messages: readonly SessionMessage[]): NodeStatus {
  const last = messages.findLast((m) => m.role === 'assistant')
  return last !== undefined && (last.toolUses.length === 0 || last.toolUses.some((use) => use.tool === 'SubagentHandback')) ? 'done' : 'stopped'
}

/** The session's history: the main transcript, then each agent's own, breadth first, for at most MOST_AGENTS agents. */
export async function readHistory($: EngineInterface): Promise<History> {
  const found: History = { agents: [], reports: [] }
  const queue: (string | undefined)[] = [undefined]
  for (let reads = 0; queue.length > 0 && reads <= MOST_AGENTS; reads++) {
    const agentId = queue.shift()
    const read = await (agentId === undefined ? $.session.messages() : $.session.messages({ agentId })).catch((err: unknown) => {
      $.ui.log(`reading the history of ${agentId ?? 'main'} failed: ${String(err)}`, { to: 'debug' })
      return []
    })
    if (Array.isArray(read)) {
      const mine = found.agents.find((a) => a.id === agentId)
      if (mine?.open === true) {
        mine.status = endOf(read)
        delete mine.open
      }
      const one = readTranscript(read, agentId)
      for (const a of one.agents.filter((a) => !found.agents.some((f) => f.id === a.id))) {
        found.agents.push(a)
        queue.push(a.id)
      }
      found.reports.push(...one.reports)
    }
  }
  return found
}

/** One report per thread, a later one's fields over an earlier one's. */
const latest = (reports: readonly FoundReport[]): FoundReport[] =>
  [...reports.reduce((by, r) => by.set(r.thread_id, { ...by.get(r.thread_id), ...r }), new Map<string, FoundReport>()).values()]

/**
 * At session.start of a new process: puts back the Claude agents the history
 * names and, when no bridge answered and Codex sessions were saved or named,
 * launches one and hands it the named sessions. Its snapshot draws them.
 */
export async function restoreSession($: EngineInterface, bridgeUp: boolean, onEvents: OnEvents, onSnapshot: (snapshot: Reply) => unknown): Promise<void> {
  const history = await readHistory($)
  await graphRestore($, history.agents)
  if (bridgeUp || (history.reports.length === 0 && !(await hasSavedSessions($)))) return
  const ensured = await ensureBridge($)
  if (!ensured.ok) return $.ui.log(`restoring the Codex sessions failed: ${ensured.message}`, { to: 'debug' })
  if (history.reports.length > 0) {
    const reply = await call($, 'POST', '/restore', { sessions: latest(history.reports) })
    if (!reply.ok) $.ui.log(`handing the bridge the sessions from the history failed: ${reply.message ?? reply.error}`, { to: 'debug' })
  }
  await startEventLoop($, onEvents, onSnapshot)
}

/**
 * A plugin reload keeps the graph, so ends an older version judged stay. Each
 * Claude agent shown stopped that the agent list does not show running or
 * killed is judged again from its own transcript; only those are read.
 */
export async function recheckStopped($: EngineInterface): Promise<void> {
  const listed = new Map((await $.agent.list().catch(() => [])).map((a) => [`a:${a.id}`, a.status]))
  const stopped = (await readGraph($)).nodes.filter((n) => n.kind === 'claude' && n.status === 'stopped' &&
    !['pending', 'running', 'waiting', 'killed'].includes(listed.get(n.id) ?? ''))
  const ends: { id: string; status: NodeStatus }[] = []
  for (const n of stopped) {
    const read = await $.session.messages({ agentId: n.id.slice(2) }).catch(() => [])
    const status = Array.isArray(read) && read.length > 0 ? endOf(read) : 'stopped'
    if (status !== 'stopped') ends.push({ id: n.id, status })
  }
  await graphJudged($, ends)
}
