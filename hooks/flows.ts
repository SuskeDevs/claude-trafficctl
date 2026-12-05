// The hand-offs the drawings show as a dot along an edge (plan 11.3),
// each for FLOW_MS: a start or spawn goes down, an approval goes up and its
// answer comes back down, a finished turn or an agent's report goes up. Held
// here in module state by node, and drawn against the parent the graph shows
// when the pane draws, so a node not yet written to the graph still gets its dot.

import type { EngineInterface } from 'claude-code'
import type { GraphNode } from '../types'
import type { Flow } from './draw-svg'
import type { GraphEvent } from './graph'

/** How long a hand-off shows: the drawing's dot fades out over the same time. */
export const FLOW_MS = 4200

/** A hand-off between a node and its parent; `session` finds the Codex root when the node itself is not on the graph. */
export type Handoff = { id: string; session?: string; up: boolean; tone: Flow['tone'] }

let held: (Handoff & { until: number })[] = []
const asked = new Map<string, Handoff>() // an open approval's id to its way up, so its answer comes back down the same edge

/** The hand-offs in bridge events: a Codex start, an approval opened or answered, a turn that completed. */
export function handoffsOf(events: readonly GraphEvent[]): Handoff[] {
  const found: Handoff[] = []
  for (const e of events) {
    const id = `c:${String(e.thread_id)}`
    if (e.type === 'session.started' || e.type === 'thread.started') found.push({ id, up: false, tone: 'codex' })
    else if (e.type === 'turn.completed' && e.status === 'completed') found.push({ id, up: true, tone: 'ok' })
    else if (e.type === 'approval.opened') {
      // As the graph does, an approval from a thread it does not show waits on the session's root.
      const at = { id, session: typeof e.session_id === 'string' ? e.session_id : undefined }
      asked.set(String(e.approval_id), { ...at, up: false, tone: 'ok' })
      found.push({ ...at, up: true, tone: 'amber' })
    } else if (e.type === 'approval.closed') {
      const back = asked.get(String(e.approval_id))
      asked.delete(String(e.approval_id))
      if (back !== undefined && e.how === 'answered') found.push(back)
    }
  }
  return found
}

/** Shows the hand-offs from now, redraws, and redraws again as they end. */
export async function addHandoffs($: EngineInterface, handoffs: readonly Handoff[]): Promise<void> {
  if (handoffs.length === 0) return
  const now = await $.clock.now()
  held = [...held.filter((h) => h.until > now), ...handoffs.map((h) => ({ ...h, until: now + FLOW_MS }))]
  const redraw = (): void => {
    try {
      $.ui.invalidate('ui.render')
    } catch (err) {
      $.ui.log(`redrawing the Swarm pane failed: ${String(err)}`, { to: 'debug' })
    }
  }
  redraw()
  $.clock.after(FLOW_MS, redraw)
}

/** A Flow and when its hand-off began, which names its dot on the desktop cards. */
export type TimedFlow = Flow & { start: number }

/** The hand-offs still showing at `now`, each as a Flow between a node in `nodes` and its parent. */
export function recentFlows(nodes: readonly GraphNode[], now: number): TimedFlow[] {
  return held.filter((h) => h.until > now).flatMap((h) => {
    const n = nodes.find((m) => m.id === h.id) ?? nodes.find((m) => h.session !== undefined && m.sessionId === h.session)
    if (n?.parentId === undefined) return []
    const start = h.until - FLOW_MS
    return [h.up ? { from: n.id, to: n.parentId, tone: h.tone, start } : { from: n.parentId, to: n.id, tone: h.tone, start }]
  })
}
