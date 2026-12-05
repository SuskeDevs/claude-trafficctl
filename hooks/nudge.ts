// Nudges: the agent that owns a Codex session learns of an approval, a question
// or a finished turn there at its next trafficctl call, and wait returns on each
// by itself. A manager busy with other tools makes no such call, so Codex sits
// idle. A nudge is one plain message to that agent through $.session.send. It
// goes only to a subagent or teammate the agent list shows running a turn now,
// since a send to a finished one resumes it from its transcript, a whole turn,
// and never to main. Nothing goes while a wait of the owner's that covers the
// event is in flight, nor for a turn end or an approval that a wait or status
// result already handed to the owner, whether its event came before the result
// or after it. Each event is nudged once, and an owner gets at most one message
// per 30 s: what comes in between goes into the next. A nudge answers nothing:
// the approvalSeconds escalation to the person stays as it is.

import type { EngineInterface } from 'claude-code'
import type { Graph } from '../types'
import type { BridgeEvent } from './bridge-client'
import { latestGraph } from './graph'

const GAP_MS = 30_000
/** One line waiting to go to an owner, under its event's key; approvalId is absent for a turn's end. */
type Item = { key: string; sessionId: string; approvalId?: string; line: string }

let enabled = true
const seen = new Set<string>() // the events nudged, passed over or handed out in a tool result, by approval id or session and turn
const pending = new Map<string, Item[]>() // by owner
const timers = new Map<string, { cancel: () => void }>()
const lastSent = new Map<string, number>()
const waits = new Map<string, { ids: readonly string[] | undefined }[]>() // the waits in flight, by caller, with the sessions each watches

export function setNudges(on: boolean): void {
  enabled = on
}

/** From the wait tool's hook: a wait of `owner` on `ids` (all its sessions when absent) is in flight until the returned call. */
export function trackWait(owner: string, ids: readonly string[] | undefined): () => void {
  const entry = { ids }
  waits.set(owner, [...(waits.get(owner) ?? []), entry])
  return () => waits.set(owner, (waits.get(owner) ?? []).filter((w) => w !== entry))
}

/** Whether a wait in flight returns on this by itself: any wait on an approval, one watching the session on a turn's end. */
const covered = (owner: string, i: Item): boolean =>
  (waits.get(owner) ?? []).some((w) => i.approvalId !== undefined || w.ids === undefined || w.ids.includes(i.sessionId))

/** A turn end's key: its session and turn, from its event or from a tool result. */
const turnKey = (sessionId: string, turnId: unknown): string => `${sessionId} ${String(turnId)}`

/**
 * From the wait and status tools' hooks, before a wait stops counting as in flight: the turn ends and
 * approvals a result handed to their owner. Each is marked seen, so its event, when the /events loop
 * brings it after the result, is not nudged, and a line for it still waiting to go is dropped.
 */
export function handedOut(turns: readonly { sessionId: string; turnId: string }[], approvalIds: readonly string[]): void {
  const keys = new Set([...turns.map((t) => turnKey(t.sessionId, t.turnId)), ...approvalIds])
  for (const key of keys) seen.add(key)
  drop((i) => keys.has(i.key))
}

const clip = (text: string): string => {
  const line = text.split('\n')[0]!.trim()
  return line.length > 120 ? `${line.slice(0, 117)}...` : line
}

/** A session as its owner knows it: cx-N, and its name when it has one. */
function nameOf(g: Graph, sessionId: string): string {
  const label = g.nodes.find((n) => n.kind === 'codex' && n.sessionId === sessionId)?.label
  return label === undefined || label === sessionId ? sessionId : `${sessionId} (${label})`
}

/** The owner and the line for an event worth a nudge, or undefined. */
function itemOf(g: Graph, e: BridgeEvent): { owner: string; item: Item } | undefined {
  const sessionId = String(e.session_id)
  const name = nameOf(g, sessionId)
  if (e.type === 'approval.opened') {
    const approvalId = String(e.approval_id)
    const who = typeof e.from_subagent === 'string' ? `${name}, through its subagent ${e.from_subagent},` : name
    const questions = Array.isArray(e.questions) ? (e.questions as { question?: string }[]) : []
    const files = Array.isArray(e.files) ? (e.files as { path?: string }[]).map((f) => f.path).join(', ') : ''
    const what = e.kind === 'command' ? `run ${clip(String(e.command ?? 'a command'))}` : e.kind === 'file_change' ? `change ${clip(files || 'files')}` : 'have wider permissions'
    const line = e.kind === 'question'
      ? `trafficctl: ${who} asks question ${approvalId}: ${clip(questions[0]?.question ?? 'see status')} Answer it with the answer tool, or escalate.`
      : `trafficctl: ${who} waits on approval ${approvalId}: ${what}. Answer it with the answer tool from your plan, or escalate.`
    return { owner: String(e.owner), item: { key: approvalId, sessionId, approvalId, line } }
  }
  const root = g.nodes.find((n) => n.kind === 'codex' && n.sessionId === sessionId)
  if (e.type !== 'turn.completed' || root?.id !== `c:${String(e.thread_id)}` || root.owner === undefined) return undefined
  const end = e.status === 'failed' ? 'failed its turn. Read the error with status.'
    : e.status === 'interrupted' ? 'was interrupted. Read where it stopped with status.' : 'finished its turn. Read the result with status or wait.'
  return { owner: root.owner, item: { key: turnKey(sessionId, e.turn_id ?? e.seq), sessionId, line: `trafficctl: ${name} ${end}` } }
}

/** Drops the lines a later event made stale. */
function drop(test: (i: Item) => boolean): void {
  for (const [owner, items] of pending) pending.set(owner, items.filter((i) => !test(i)))
}

/** From the /events loop, after the graph took the events in. */
export async function nudgeEvents($: EngineInterface, events: readonly BridgeEvent[]): Promise<void> {
  if (!enabled) return
  const g = await latestGraph($)
  const owners = new Set<string>()
  for (const e of events) {
    // An approval answered, withdrawn or handed out by a wait needs no nudge; nor a turn's end once a new turn started.
    if (e.type === 'approval.closed' || e.type === 'approval.delivered') drop((i) => i.approvalId === e.approval_id)
    if (e.type === 'turn.started' && g.nodes.some((n) => n.id === `c:${String(e.thread_id)}` && n.kind === 'codex')) {
      drop((i) => i.approvalId === undefined && i.sessionId === e.session_id)
    }
    const found = itemOf(g, e)
    if (found === undefined || seen.has(found.item.key)) continue
    seen.add(found.item.key)
    if (found.owner === 'main' || covered(found.owner, found.item)) continue
    pending.set(found.owner, [...(pending.get(found.owner) ?? []), found.item])
    owners.add(found.owner)
  }
  for (const owner of owners) await schedule($, owner)
}

/** Sends now when the owner's last nudge is 30 s old, else once it is. */
async function schedule($: EngineInterface, owner: string): Promise<void> {
  if (timers.has(owner)) return
  const last = lastSent.get(owner)
  const due = last === undefined ? 0 : last + GAP_MS - (await $.clock.now())
  if (due <= 0) return await flush($, owner)
  timers.set(owner, $.clock.after(due, () => void flush($, owner).catch((err: unknown) => $.ui.log(`nudging ${owner} failed: ${String(err)}`, { to: 'debug' }))))
}

async function flush($: EngineInterface, owner: string): Promise<void> {
  timers.delete(owner)
  const due = (): Item[] => (pending.get(owner) ?? []).filter((i) => !covered(owner, i))
  if (due().length === 0) return void pending.delete(owner)
  const row = (await $.agent.list()).find((agent) => agent.id === owner)
  // Taken after the list is read: a wait may have handed out a line's event meanwhile, which dropped the line.
  const items = due()
  pending.delete(owner)
  if (items.length === 0) return
  if (row?.status !== 'running') return $.ui.log(`no nudge for ${owner}: it is ${row?.status ?? 'not listed'}`, { to: 'debug' })
  lastSent.set(owner, await $.clock.now())
  const sent = await $.session.send({ to: { agentId: owner }, text: items.map((i) => i.line).join('\n') })
    .catch((err: unknown) => ({ isDelivered: false as const, reason: String(err) }))
  if (!sent.isDelivered) $.ui.log(`the nudge to ${owner} was not delivered: ${sent.reason}`, { to: 'debug' })
}

/** At session.end: the next session starts with no nudge owed. */
export function resetNudges(): void {
  for (const timer of timers.values()) timer.cancel()
  for (const map of [seen, pending, timers, lastSent]) map.clear()
}
