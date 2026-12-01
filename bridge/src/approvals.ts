// Approvals: Codex's requests for permission or an answer, held until the session's owner, or the
// person through the plugin, answers (plan 8.5, section 9). A Codex subagent's request goes to its
// root session's owner. Nothing here answers on a timer; a stop the owner asked for cancels what is open.
import { line } from './log.ts'
import type { RequestId } from './protocol/RequestId.d.ts'
import type { ServerNotificationEnvelope } from './protocol/ServerNotificationEnvelope.d.ts'
import type { ServerRequest } from './protocol/ServerRequest.d.ts'
import type {
  CommandExecutionRequestApprovalResponse, FileChangeApprovalDecision, FileChangeRequestApprovalResponse, GrantedPermissionProfile,
  McpServerElicitationRequestResponse, PermissionsRequestApprovalResponse, RequestPermissionProfile, ToolRequestUserInputResponse,
} from './protocol/v2/index.d.ts'

export type Decision = 'approve' | 'approve_for_session' | 'deny' | 'escalate'
export type Approval = {
  approval_id: string; session_id: string; thread_id: string; from_subagent: string | null; owner: string
  kind: 'command' | 'file_change' | 'permissions' | 'question'; command: string | null; cwd: string | null; reason: string | null
  network: { host: string; protocol: string } | null; files: { path: string; kind: string }[]; permissions: RequestPermissionProfile | null
  questions: { id: string; header: string; question: string; options: string[] }[]; decisions: Decision[]
  opened_at: string; delivered_at: string | null; age_s: number
}
export type AnswerInput = { decision: Decision; reason: string; answers?: unknown; by: 'owner' | 'person'; caller: string }
export type Approvals = ReturnType<typeof createApprovals>
// What the approvals need to know about a session; a SessionReport fits.
type SessionView = { owner: string; thread_id: string; subagents: { thread_id: string; nickname: string | null }[] }
type Held = { a: Omit<Approval, 'age_s'>; request: ServerRequest; openedAt: number; closed?: 'answered' | 'resolved' | 'gone'; why?: string }

const fail = (code: string, message: string) => Object.assign(new Error(message), { code })

// Whether Codex offers a session-wide approval: it lists acceptForSession, or lists nothing.
// approve_for_session is acceptForSession only then, else a one-time accept. It never sends an
// execpolicy or network policy amendment: Codex saves those as permanent rules in its own config
// (plan 8.5). availableDecisions is sent live but missing from the 0.172 types (plan 4.5 row 9).
function sessionOffered(params: object): boolean {
  const listed = (params as { availableDecisions?: unknown[] | null }).availableDecisions
  return !Array.isArray(listed) || listed.includes('acceptForSession')
}
const ONCE = 'Codex offered no session-wide approval, so this was approved once.'

// The permissions asked for, as a grant: Codex sends null for a part it does not ask about.
function grant({ network, fileSystem }: RequestPermissionProfile): GrantedPermissionProfile {
  return { ...(network === null ? {} : { network }), ...(fileSystem === null ? {} : { fileSystem }) }
}

// Codex's response for a decision (plan 8.5). Deny is always decline: Codex took it live although not listed.
// A permissions request lists no decisions; its scope session is the protocol's own session-wide grant.
function responseFor({ request }: Held, { decision, answers }: AnswerInput): { result: unknown; applied: string; note?: string } {
  if (decision === 'escalate') throw fail('bad_input', 'escalate is handled by the plugin: it asks the person and answers with their choice')
  const session = decision === 'approve_for_session'
  switch (request.method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval': {
      const once = session && !sessionOffered(request.params)
      const pick: FileChangeApprovalDecision = decision === 'deny' ? 'decline' : session && !once ? 'acceptForSession' : 'accept'
      return { result: { decision: pick }, applied: pick, ...(once ? { note: ONCE } : {}) }
    }
    case 'item/permissions/requestApproval': {
      const result: PermissionsRequestApprovalResponse = { permissions: decision === 'deny' ? {} : grant(request.params.permissions), scope: session ? 'session' : 'turn' }
      return { result, applied: decision === 'deny' ? 'decline' : session ? 'acceptForSession' : 'accept' }
    }
    case 'item/tool/requestUserInput': {
      if (decision === 'deny') throw fail('bad_input', 'a question cannot be denied: answer it, or escalate')
      const given = (answers ?? {}) as Record<string, string[]>
      const ids = request.params.questions.map((q) => q.id)
      const listed = (id: string) => Array.isArray(given[id]) && given[id].every((text) => typeof text === 'string')
      if (!ids.every(listed)) throw fail('bad_input', `answers must give each question id (${ids.join(', ')}) a list of strings`)
      const result: ToolRequestUserInputResponse = { answers: Object.fromEntries(ids.map((id) => [id, { answers: given[id] ?? [] }])) }
      return { result, applied: 'answered' }
    }
    default:
      throw fail('bad_input', `${request.method} takes no answer`)
  }
}

// What Codex is told when the session's stop makes a request moot: cancel, no permissions, no answers.
function cancelled(request: ServerRequest): unknown {
  if (request.method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' } satisfies PermissionsRequestApprovalResponse
  if (request.method === 'item/tool/requestUserInput') return { answers: {} } satisfies ToolRequestUserInputResponse
  return { decision: 'cancel' } satisfies CommandExecutionRequestApprovalResponse & FileChangeRequestApprovalResponse
}

export function createApprovals(options: {
  respond: (id: RequestId, result: unknown) => void
  respondError: (id: RequestId, code: number, message: string) => void
  emit: (event: { type: string; session_id?: string; [field: string]: unknown }) => void
  session: (sessionId: string) => SessionView | undefined
  steer: (sessionId: string, text: string) => Promise<unknown> // the session's root turn
  steerThread: (threadId: string, turnId: string, text: string) => Promise<unknown> // one thread's turn, never a new one
  now?: () => number
}) {
  const now = options.now ?? Date.now
  const held = new Map<string, Held>()
  const closed: string[] = [] // approval ids in the order they closed; only the last 200 are kept
  let count = 0
  const files = new Map<string, { path: string; kind: string }[]>() // file change item id to its files, from item/started
  const view = ({ a, openedAt }: Held): Approval => ({ ...a, age_s: Math.round((now() - openedAt) / 1000) })
  const find = (id: string): Held => held.get(id) ?? (() => { throw fail('not_found', `no approval ${id}`) })()
  const pending = (owner?: string) => [...held.values()].filter((h) => h.closed === undefined && (owner === undefined || h.a.owner === owner))

  function close(h: Held, how: NonNullable<Held['closed']>, fields: object = {}): void {
    h.closed = how
    options.emit({ type: 'approval.closed', session_id: h.a.session_id, approval_id: h.a.approval_id, how, ...fields })
    closed.push(h.a.approval_id)
    for (const id of closed.splice(0, closed.length - 200)) held.delete(id)
  }

  // A subagent's denial goes to its own turn: steering the root cancelled the root's open wait
  // on the subagent, which cost the root a model call (plan 4.5 row 12).
  function steer(h: Held, text: string): Promise<unknown> {
    if (h.a.from_subagent === null) return options.steer(h.a.session_id, text)
    return options.steerThread(h.a.thread_id, (h.request.params as { turnId: string }).turnId, text)
  }

  const clear = (requestId: RequestId): void => { for (const h of pending()) if (h.request.id === requestId) close(h, 'resolved') }

  // Refused or declined requests are logged as unknown_request, so the graph and the log show them.
  function refuse(request: ServerRequest, why: string, sessionId?: string): undefined {
    if (request.method === 'mcpServer/elicitation/request') {
      options.respond(request.id, { action: 'decline', content: null, _meta: null } satisfies McpServerElicitationRequestResponse)
    } else {
      options.respondError(request.id, -32601, `codex_swarm does not handle ${request.method}${sessionId ? '' : ' on this thread'}`)
    }
    const threadId = (request.params as { threadId?: unknown } | undefined)?.threadId ?? null
    options.emit({ type: 'unknown_request', session_id: sessionId, method: request.method, thread_id: threadId, why })
    line(`server request ${request.method} on thread ${String(threadId)} ${why}`)
  }

  return {
    // sessionId is the root session of the request's thread, undefined when the thread is not ours.
    open(request: ServerRequest, sessionId: string | undefined): Approval | undefined {
      if (request.method === 'mcpServer/elicitation/request') return refuse(request, 'declined: MCP elicitation is not supported', sessionId)
      const s = sessionId === undefined ? undefined : options.session(sessionId)
      if (s === undefined || sessionId === undefined) return refuse(request, 'refused: the thread is not one of ours')
      const base = { command: null, cwd: null, reason: null, network: null, files: [], permissions: null, questions: [] }
      const all: Decision[] = ['approve', 'approve_for_session', 'deny', 'escalate']
      let a: Pick<Approval, 'kind' | 'command' | 'cwd' | 'reason' | 'network' | 'files' | 'permissions' | 'questions' | 'decisions'>
      if (request.method === 'item/commandExecution/requestApproval' || request.method === 'item/fileChange/requestApproval') {
        const decisions = sessionOffered(request.params) ? all : all.filter((d) => d !== 'approve_for_session')
        a = request.method === 'item/fileChange/requestApproval'
          ? { ...base, kind: 'file_change', reason: request.params.reason ?? null, files: files.get(request.params.itemId) ?? [], decisions }
          : {
            ...base, kind: 'command', command: request.params.command ?? null, cwd: request.params.cwd ?? null, reason: request.params.reason ?? null,
            network: request.params.networkApprovalContext ?? null, decisions,
          }
      } else if (request.method === 'item/permissions/requestApproval') {
        a = { ...base, kind: 'permissions', cwd: request.params.cwd, reason: request.params.reason, permissions: request.params.permissions, decisions: all }
      } else if (request.method === 'item/tool/requestUserInput') {
        const questions = request.params.questions.map(({ id, header, question, options: o }) => ({ id, header, question, options: (o ?? []).map((x) => x.label) }))
        a = { ...base, kind: 'question', questions, decisions: ['approve', 'escalate'] }
      } else {
        return refuse(request, 'refused: not supported', sessionId)
      }
      const threadId = (request.params as { threadId: string }).threadId
      const sub = threadId === s.thread_id ? null : s.subagents.find((x) => x.thread_id === threadId)
      const approval = {
        approval_id: `ap-${(count += 1)}`, session_id: sessionId, thread_id: threadId, owner: s.owner,
        from_subagent: sub === null ? null : sub?.nickname ?? threadId, ...a, opened_at: new Date(now()).toISOString(), delivered_at: null,
      }
      const h: Held = { a: approval, request, openedAt: now() }
      held.set(approval.approval_id, h)
      options.emit({ type: 'approval.opened', ...view(h) })
      return view(h)
    },

    get: (id: string): Approval => view(find(id)),

    // The first answer wins; a later one gets already_answered, and one after Codex withdrew
    // the request or its app-server exited gets gone. Deny also steers the reason into the turn.
    async answer(id: string, input: AnswerInput): Promise<{ approval_id: string; applied: string; note?: string; by: string }> {
      const h = find(id)
      if (h.closed === 'answered') throw fail('already_answered', `${id} was already answered`)
      if (h.closed !== undefined) throw fail('gone', `${id} is gone: ${h.closed === 'resolved' ? 'Codex withdrew it' : h.why ?? 'the app-server exited'}`)
      const { result, applied, note } = responseFor(h, input)
      close(h, 'answered', { decision: input.decision, applied, by: input.by, caller: input.caller, reason: input.reason })
      // The steer is written before the decline: while Codex waits on this request the turn is
      // surely active, so the reason cannot miss it or start a new turn. steer must write synchronously.
      const steered = input.decision !== 'deny' ? undefined
        : steer(h, `Denied: ${input.reason}`).catch((error: unknown) => line(`could not steer the denial of ${id}: ${String(error)}`))
      options.respond(h.request.id, result)
      await steered
      return { approval_id: id, applied, ...(note === undefined ? {} : { note }), by: input.by }
    },

    // serverRequest/resolved: Codex no longer waits, after our answer or because it withdrew the request.
    clear,

    // Wired before sessions' onNotification: resolutions, and the files of a file change for its approval.
    onNotification(n: ServerNotificationEnvelope): void {
      if (n.method === 'serverRequest/resolved') clear(n.params.requestId)
      if (n.method !== 'item/started' || n.params.item.type !== 'fileChange') return
      files.set(n.params.item.id, n.params.item.changes.map((change) => ({ path: change.path, kind: change.kind.type })))
      for (const key of [...files.keys()].slice(0, -100)) files.delete(key)
    },

    forOwner: (owner: string): Approval[] => pending(owner).map(view),
    all: (): Approval[] => pending().map(view),

    // For /wait: the owner's open approvals not yet handed to it, now marked delivered.
    deliver(owner: string): Approval[] {
      const fresh = pending(owner).filter((h) => h.a.delivered_at === null)
      for (const h of fresh) {
        h.a.delivered_at = new Date(now()).toISOString()
        options.emit({ type: 'approval.delivered', session_id: h.a.session_id, approval_id: h.a.approval_id, owner })
      }
      return fresh.map(view)
    },

    // Open approvals follow their session to the new owner, which has not seen them yet.
    transfer(from: string, to: string): string[] {
      const moved = pending(from)
      for (const h of moved) Object.assign(h.a, { owner: to, delivered_at: null })
      return moved.map((h) => h.a.approval_id)
    },

    // The app-server exited, and its requests with it.
    lostAll: (reason: string): void => { for (const h of pending()) close(h, 'gone', { reason }) },

    // The owner stopped the session (interrupt or close): each request still open on it is
    // answered as cancelled, so the app-server is not left waiting, and closes as gone.
    cancelSession(sessionId: string): string[] {
      const open = pending().filter((h) => h.a.session_id === sessionId)
      for (const h of open) {
        options.respond(h.request.id, cancelled(h.request))
        h.why = 'its session was stopped'
        close(h, 'gone', { reason: h.why })
      }
      return open.map((h) => h.a.approval_id)
    },
  }
}
