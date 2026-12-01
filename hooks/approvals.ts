// The dialog that puts a Codex approval to the person (plan 8.5): answer's
// escalate asks through it, and the approval timer of plan 9 will too. The
// person's pick is the answer, sent by 'person'; a dismissed dialog leaves the
// approval open.

import type { EngineInterface } from 'claude-code'
import type { Reply } from './bridge-client'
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

/** What Codex asks for, in one sentence for the dialog. */
function describe(a: Approval): string {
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
  const outcome = choose($, a, why).then(
    (picked) => call($, 'POST', `/approvals/${encodeURIComponent(a.approval_id)}/answer`, { caller: 'main', ...picked, by: 'person' }),
    (): Reply => ({ ok: false, error: 'no_answer', message: `The person gave no answer (dismissed, or no one to ask), so ${a.approval_id} stays open.` }),
  ).finally(() => asking.delete(a.approval_id))
  asking.set(a.approval_id, outcome)
  return outcome
}
