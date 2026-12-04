// The agent tree and the hand-over of decision 10. The bridge lets a session's
// owner and the agents above it act on the session (decision 9), checked
// against the tree posted to POST /agents. When an agent's run ends, its open
// Codex sessions move to its parent, or to main, and its report says so.
// Nothing here launches the bridge: until it has answered, the tree is only kept.

import type { EngineInterface, On } from 'claude-code'
import { call } from './bridge-client'
import { graphReport, graphSpawn } from './graph'

const parents = new Map<string, string | null>() // agent id to the agent that spawned it; null for main
const ended = new Set<string>()
let changes = 0
let posted = 0
let bridgeUp = false

function debug($: EngineInterface, text: string): void {
  $.ui.log(text, { to: 'debug' })
}

/** The bridge has answered: the tree is posted, now and on each change, and hand-overs go to it. */
export async function noteBridgeUp($: EngineInterface): Promise<void> {
  bridgeUp = true
  await postTree($)
}

/** The session ended and its bridge with it: a later bridge starts with no tree. */
export function forgetBridge(): void {
  bridgeUp = false
  posted = -1
}

/**
 * After a reload this module starts with no tree, so the next post would drop
 * the older agents from the bridge's ancestor check. The bridge's /snapshot
 * holds the tree last posted (`agents`): what is not known here comes back
 * from it. True when the tree then matches the bridge's, so nothing is posted.
 */
export function restoreAgentTree(agents: unknown): boolean {
  if (!Array.isArray(agents)) return false
  const listed = agents.filter((a): a is { id: string; parentId?: string | null } =>
    typeof a?.id === 'string' && (a.parentId == null || typeof a.parentId === 'string'))
  for (const { id, parentId } of listed) if (!parents.has(id)) addAgent(id, parentId ?? undefined)
  const same = parents.size === listed.length && listed.every(({ id, parentId }) => parents.get(id) === (parentId ?? null))
  posted = same ? changes : -1 // a bridge that replaced an older one starts with no tree, so it is posted again
  return same
}

/** The tree as POST /agents sends it. */
export function agentTree(): { id: string; parentId: string | null }[] {
  return [...parents].map(([id, parentId]) => ({ id, parentId }))
}

function addAgent(id: string, parentId: string | undefined): void {
  if (parents.get(id) === (parentId ?? null)) return
  parents.set(id, parentId ?? null)
  changes += 1
}

async function postTree($: EngineInterface): Promise<void> {
  if (!bridgeUp || posted === changes || parents.size === 0) return
  const at = changes
  const reply = await call($, 'POST', '/agents', { agents: agentTree() })
  if (reply.ok) posted = at
  else debug($, `posting the agent tree failed: ${reply.message ?? reply.error}`)
}

/** The nearest agent above this one whose run has not ended, else main. */
function heir(id: string): string {
  let up = parents.get(id) ?? null
  while (up !== null && ended.has(up)) up = parents.get(up) ?? null
  return up ?? 'main'
}

/** Moves the ended agent's open sessions up; the line its report gets, when any moved. */
async function handOver($: EngineInterface, agentId: string): Promise<string | undefined> {
  ended.add(agentId)
  if (!bridgeUp) return undefined
  const reply = await call($, 'POST', '/owners/transfer', { from: agentId, to: heir(agentId) })
  if (!reply.ok) return void debug($, `handing over the Codex sessions of ${agentId} failed: ${reply.message ?? reply.error}`)
  const moved = (reply.moved ?? []) as string[]
  const approvals = (reply.approvals ?? []) as string[]
  if (moved.length === 0) return undefined
  return `Codex sessions now yours, because this agent ended with them open: ${moved.join(', ')}` +
    `${approvals.length > 0 ? ` (open approvals: ${approvals.join(', ')})` : ''}. Check them with the status tool.`
}

export function addAgentHooks(on: On): void {
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (spawned.agentId !== undefined) {
      if (e.parentAgentId !== undefined) ended.delete(e.parentAgentId) // a parent that spawns is running again
      addAgent(spawned.agentId, e.parentAgentId)
      await graphSpawn($, e, spawned.agentId, spawned.model)
      await postTree($).catch((err: unknown) => debug($, `posting the agent tree failed: ${String(err)}`))
    }
    return spawned
  })
  // Every end status hands over: a failed or stopped agent cannot answer either.
  on('agent.report', async ($, e, next) => {
    addAgent(e.agentId, e.parentAgentId)
    await graphReport($, e)
    const line = await postTree($).then(() => handOver($, e.agentId)).catch((err: unknown) => void debug($, `hand-over failed: ${String(err)}`))
    const report = await next(e)
    return line === undefined || report.text === undefined ? report : { ...report, text: `${report.text}\n\n${line}` }
  })
}
