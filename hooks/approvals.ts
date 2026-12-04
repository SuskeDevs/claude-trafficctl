// The dialog that puts a Codex approval to the person (plan 8.5), and the one
// approval timer of plan 9. answer's escalate asks through the dialog, and so
// does the timer: approvalSeconds after Codex asks, an approval still open is
// put to the person, and $.ui.notify says so. That happens once per approval:
// a dismissed dialog leaves it open, and no timer ever approves or denies.

import type { EngineInterface } from 'claude-code'
import type { BridgeEvent, Reply } from './bridge-client'
import { call } from './bridge-client'

/** The fields of the bridge's Approval (plan 8.1) the dialog and the tools read. */
export type Approval = {
  approval_id: string; session_id: string; owner: string; from_subagent: string | null
  kind: 'command' | 'file_change' | 'permissions' | 'question'; command: string | null; cwd: string | null; reason: string | null
  files: { path: string }[]; questions: { id: string; question: string; options: string[] }[]; decisions: string[]; age_s: number
}

const PICKS: Record<string, string> = { Approve: 'approve', 'Approve for session': 'approve_for_session', Deny: 'deny' }
const REASONS: Record<string, string> = {
  approve: 'the person approved it', approve_for_session: 'the person approved it for this session', deny: 'the person declined it',
}
const asking = new Map<string, Promise<Reply>>()
const asked = new Set<string>() // put to the person once already, by the timer or by escalate
const timers = new Map<string, { cancel: () => void }>()
let seconds = 120

/** What Codex asks for, in one sentence for the dialog. */
export function describe(a: Approval): string {
  const what = a.kind === 'command' ? `run \`${a.command ?? 'a command'}\`${a.cwd ? ` in ${a.cwd}` : ''}`
    : a.kind === 'file_change' ? `change ${a.files.length > 0 ? a.files.map((f) => f.path).join(', ') : 'files'}`
    : 'have wider permissions'
  const why = a.reason ? ` Codex's reason: ${a.reason.replace(/[.\s]+$/, '')}.` : ''
  return `Codex session ${a.session_id}${a.from_subagent ? ` (its subagent ${a.from_subagent})` : ''} asks to ${what}.${why}`
}

/** The person's choice as an answer: a typed reply to an approval is a deny with their words as the reason. */
async function choose($: EngineInterface, a: Approval, why: string): Promise<{ decision: string; reason: string; answers?: object }> {
  if (a.kind === 'question') {
    const answers: Record<string, string[]> = {}
    for (const q of a.questions) {
      answers[q.id] = [await $.ui.ask(`Codex session ${a.session_id} asks: ${q.question}`, { options: q.options.slice(0, 4), header: 'Codex' })]
    }
    return { decision: 'approve', reason: 'the person answered', answers }
  }
  const options = Object.keys(PICKS).filter((label) => a.decisions.includes(PICKS[label]!))
  const pick = await $.ui.ask(`${describe(a)} ${why} Allow it?`, { options, header: 'Codex' })
  const decision = PICKS[pick]
  return decision === undefined ? { decision: 'deny', reason: pick } : { decision, reason: REASONS[decision]! }
}

/**
 * Asks the person about one approval and answers the bridge with their
 * choice, by 'person'. One dialog per approval at a time: a second caller
 * shares the first one's outcome. Dismissed gives no_answer, and it stays open.
 */
export function decideByPerson($: EngineInterface, a: Approval, why: string): Promise<Reply> {
  const running = asking.get(a.approval_id)
  if (running !== undefined) return running
  asked.add(a.approval_id)
  const outcome = choose($, a, why).then(
    (picked) => call($, 'POST', `/approvals/${encodeURIComponent(a.approval_id)}/answer`, { caller: 'main', ...picked, by: 'person' }),
    (): Reply => ({ ok: false, error: 'no_answer', message: `The person gave no answer (dismissed, or no one to ask), so ${a.approval_id} stays open.` }),
  ).finally(() => asking.delete(a.approval_id))
  asking.set(a.approval_id, outcome)
  return outcome
}

/**
 * An answer the person gave in the Swarm pane, by 'person' as an escalation's is: only a
 * decision Codex offers, so approve_for_session only when it offers that; the bridge
 * never sends a policy amendment. The outcome in words, for a toast.
 */
export async function answerAsPerson($: EngineInterface, a: Approval, decision: 'approve' | 'approve_for_session' | 'deny'): Promise<string> {
  if (!a.decisions.includes(decision)) return `Codex does not offer that answer for ${a.approval_id}.`
  const reply = await call($, 'POST', `/approvals/${encodeURIComponent(a.approval_id)}/answer`, { caller: 'main', decision, reason: REASONS[decision], by: 'person' })
  return reply.ok ? `Answered ${a.approval_id} of ${a.session_id}: ${String(reply.applied)}.` : `${a.approval_id} was not answered: ${reply.message ?? reply.error}`
}

export function setApprovalSeconds(value: number): void {
  seconds = value
}

/** Starts a timer for each approval that opens, and drops it when the approval closes first. */
export function watchApprovals($: EngineInterface, events: readonly BridgeEvent[]): void {
  for (const event of events) {
    const id = String(event.approval_id)
    if (event.type === 'approval.opened' && !timers.has(id) && !asked.has(id)) {
      const age = typeof event.age_s === 'number' ? event.age_s : 0
      const fire = () => void timeUp($, id).catch((err: unknown) => $.ui.log(`the approval timer of ${id} failed: ${String(err)}`, { to: 'debug' }))
      timers.set(id, $.clock.after(Math.max(0, seconds - age) * 1000, fire))
    } else if (event.type === 'approval.closed') {
      timers.get(id)?.cancel()
      timers.delete(id)
    }
  }
}

async function timeUp($: EngineInterface, id: string): Promise<void> {
  timers.delete(id)
  if (asked.has(id)) return
  // The bridge says whether it is still open: a closing event may not have arrived yet.
  const listed = await call($, 'GET', '/status?all=true')
  const open = ((listed.approvals ?? []) as Approval[]).find((a) => a.approval_id === id)
  if (open === undefined) return
  void $.ui.notify(`Codex session ${open.session_id} is waiting for your decision.`).catch(() => undefined)
  const reply = await decideByPerson($, open, `Its agent has not answered in ${seconds} s.`)
  $.ui.log(`${id} after ${seconds} s: ${reply.ok ? `answered by the person, ${String(reply.applied)}` : reply.message}`, { to: 'debug' })
}
