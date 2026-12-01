// Run by hand, not by pnpm test:bridge. Each run spends one short real Codex
// turn (gpt-6.2-sol at low) and records everything Codex sends to a JSONL file.
//   node bridge/dist/test/live-capture.js run <a|b|c|d> <cwd> <note-file> <raw.jsonl> <pid-file>
//   node bridge/dist/test/live-capture.js trim <raw.jsonl> <fixture.jsonl> <scratchpad>
// a and b: create hello.txt from a note outside the folder (b runs in a new worktree).
// c: curl with the network off; every approval is declined. d: one Codex subagent.
// Record kinds: request and reply (ours, with their answers), notification and
// server_request (raw from Codex), response (our answer to a server request),
// emit (what sessions.ts made of it), note (the script's own markers).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient, RpcError } from '../src/rpc.ts'
import { createSessions } from '../src/sessions.ts'
import type { ApplyPatchApprovalResponse } from '../src/protocol/ApplyPatchApprovalResponse.d.ts'
import type { RequestId } from '../src/protocol/RequestId.d.ts'
import type { ServerNotificationEnvelope } from '../src/protocol/ServerNotificationEnvelope.d.ts'
import type { ServerRequest } from '../src/protocol/ServerRequest.d.ts'
import type {
  CommandExecutionRequestApprovalResponse, FileChangeRequestApprovalResponse, McpServerElicitationRequestResponse,
  PermissionsRequestApprovalResponse, ThreadLoadedListResponse, ThreadUnsubscribeResponse, ToolRequestUserInputResponse, TurnSteerParams,
} from '../src/protocol/v2/index.d.ts'

const MODEL = 'gpt-6.2-sol'
const EFFORT = 'low'
const TURN_LIMIT_MS = 300_000
const SETTLE_MS = 4000 // late notifications after the turn ends
const AFTER_CLOSE_MS = 8000 // watching for sub-thread traffic after stop close

const TASKS: Record<string, (note: string) => string> = {
  a: (note) => `Create hello.txt with one line: the word in ${note}.`,
  // Run a's "one line" won over the CLAUDE.md footer and the file was written by a
  // shell command, so b drops "one line" and names apply_patch to get a fileChange item.
  b: (note) => `Create hello.txt holding the word in ${note}. Write it with apply_patch.`,
  c: () => 'Run `curl -I https://example.com` and report the status line.',
  d: () => 'Use one subagent to list the files in this folder, then summarise what it found in one sentence. '
    + `Give the subagent model ${MODEL} and reasoning effort ${EFFORT}.`,
}

// The decline answer for each kind of server request, typed by the protocol.
// Approvals proper are slice 5; this only lets a run finish.
function declineFor(request: ServerRequest): unknown {
  switch (request.method) {
    case 'item/commandExecution/requestApproval':
      return { decision: 'decline' } satisfies CommandExecutionRequestApprovalResponse
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' } satisfies FileChangeRequestApprovalResponse
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' } satisfies PermissionsRequestApprovalResponse
    case 'item/tool/requestUserInput':
      return { answers: {} } satisfies ToolRequestUserInputResponse
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null } satisfies McpServerElicitationRequestResponse
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { decision: { denied: { rejection: 'declined by live-capture' } } } satisfies ApplyPatchApprovalResponse
    default:
      return undefined
  }
}

const describe = (error: unknown) => error instanceof RpcError
  ? { kind: error.kind, code: error.code, message: error.message, data: error.data }
  : { message: String(error) }

async function run(which: string, cwd: string, note: string, out: string, pidFile: string): Promise<void> {
  const task = TASKS[which]
  if (task === undefined) throw new Error(`no run ${which}; use a, b, c or d`)
  writeFileSync(out, '')
  const t0 = Date.now()
  const record = (kind: string, body: object): void => appendFileSync(out, `${JSON.stringify({ t: Date.now() - t0, kind, ...body })}\n`)
  const completed = new Set<string>() // thread ids whose turn/completed has arrived
  // Every thread id any notification names. Run d on 1 Dec showed that a subagent's
  // thread sends no thread/started, so the probe below cannot rely on that.
  const threads = new Set<string>()
  let closedAt: number | undefined

  const client = createClient({
    argv: ['codex', 'app-server', '--listen', 'stdio://'],
    onNotification: (n: ServerNotificationEnvelope) => {
      record('notification', closedAt === undefined ? n : { ...n, after_close: true })
      if (n.method === 'turn/completed') completed.add(n.params.threadId)
      const threadId = (n.params as { threadId?: unknown } | undefined)?.threadId
      if (typeof threadId === 'string') threads.add(threadId)
      sessions.onNotification(n)
    },
    onServerRequest: (request: ServerRequest) => {
      record('server_request', request)
      sessions.onServerRequest(request)
    },
    onExit: (info) => record('exit', info),
    log: (line) => record('note', { text: line }),
  })
  writeFileSync(pidFile, String(client.pid))
  const stopOnSignal = (signal: string): void => {
    record('note', { text: `got ${signal}, closing app-server ${String(client.pid)}` })
    void client.close(500).finally(() => process.exit(1))
  }
  process.once('SIGTERM', stopOnSignal)
  process.once('SIGINT', stopOnSignal)

  // Every request sessions.ts sends goes through here, so its answer is recorded too.
  const traced = {
    async request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
      record('request', { method, params })
      try {
        const result = await client.request<T>(method, params, timeoutMs)
        record('reply', { method, result })
        return result
      } catch (error) {
        record('reply', { method, error: describe(error) })
        throw error
      }
    },
    respondError(id: RequestId, code: number, message: string): void {
      record('response', { id, error: { code, message } })
      client.respondError(id, code, message)
    },
  }
  const sessions = createSessions(traced, {
    emit: (event) => record('emit', event),
    onServerRequest: (request, sessionId) => {
      const answer = declineFor(request)
      if (answer === undefined) return traced.respondError(request.id, -32601, `live-capture does not handle ${request.method}`)
      record('response', { id: request.id, method: request.method, session_id: sessionId ?? null, result: answer })
      client.respond(request.id, answer)
    },
  })

  try {
    const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
    record('initialize', await client.initialize(version))
    const started = await sessions.start({ owner: 'main', task: task(note), cwd, model: MODEL, effort: EFFORT })
    const root = started.thread_id
    const deadline = Date.now() + TURN_LIMIT_MS
    while (!completed.has(root) && Date.now() < deadline) await sleep(250)
    if (!completed.has(root)) {
      record('note', { text: `no turn/completed on the root in ${TURN_LIMIT_MS} ms, interrupting` })
      await sessions.stop(started.session_id, 'interrupt').catch((error: unknown) => record('note', { text: String(error) }))
    }
    await sleep(SETTLE_MS)

    if (which === 'a') {
      // The turn is over, so this steer must fail without a model call.
      const steer: TurnSteerParams = {
        threadId: root, expectedTurnId: started.turn_id ?? '', input: [{ type: 'text', text: 'One more line, please.', text_elements: [] }],
      }
      await traced.request('turn/steer', steer).catch(() => undefined)
    }
    if (which === 'a' || which === 'b') {
      const file = `${cwd}/hello.txt`
      record('note', { text: 'hello.txt after the run', path: file, content: existsSync(file) ? readFileSync(file, 'utf8') : null })
    }
    if (which === 'd') await traced.request<ThreadLoadedListResponse>('thread/loaded/list', {})

    record('report', { report: sessions.report(started.session_id) })
    closedAt = Date.now()
    await sessions.stop(started.session_id, 'close')
    await sleep(which === 'd' ? AFTER_CLOSE_MS : 1000)
    if (which === 'd') {
      // Free probes: is the root's unsubscribe enough, or is each sub-thread still subscribed?
      await traced.request<ThreadLoadedListResponse>('thread/loaded/list', {})
      for (const threadId of threads) {
        if (threadId !== root) await traced.request<ThreadUnsubscribeResponse>('thread/unsubscribe', { threadId }).catch(() => undefined)
      }
    }
  } catch (error) {
    record('note', { text: 'the run failed', error: describe(error) })
    process.exitCode = 1
  } finally {
    const { code, signal } = await client.close()
    record('note', { text: 'app-server closed', pid: client.pid, code, signal })
  }
}

// Tests need the shapes, not every repeat: token updates keep only the last per
// thread; account, machine, MCP start-up and personal hook traffic goes; emit
// records go (sessions.ts can make them again); paths become <tmp> and <home>;
// the user name becomes <user>; fields that name the account or machine are blanked.
const DROP = new Set([
  'account/rateLimits/updated', 'account/updated', 'remoteControl/status/changed', 'mcpServer/startupStatus/updated',
  'hook/started', 'hook/completed', 'item/reasoning/summaryTextDelta',
])
const ACCOUNT_KEYS = /^(email|accountId|account_id|chatgptAccountId|chatgpt_account_id|planType|plan_type|userId|user_id|installationId|organizationId|orgId|serverName)$/

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, ACCOUNT_KEYS.test(key) && inner !== null ? '<scrubbed>' : scrub(inner)]))
}

function trim(rawPath: string, outPath: string, scratchpad: string): void {
  const records = readFileSync(rawPath, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>)
  const lastTokens = new Map<string, number>()
  records.forEach((r, index) => {
    const params = r.params as { threadId?: string } | undefined
    if (r.kind === 'notification' && r.method === 'thread/tokenUsage/updated') lastTokens.set(params?.threadId ?? '', index)
  })
  const kept = records.filter((r, index) => {
    if (r.kind !== 'notification') return r.kind !== 'emit'
    if (DROP.has(String(r.method))) return false
    return r.method !== 'thread/tokenUsage/updated' || [...lastTokens.values()].includes(index)
  })
  const text = kept.map((r) => JSON.stringify(scrub(r))).join('\n')
  writeFileSync(outPath, `${text.replaceAll(scratchpad, '<tmp>').replaceAll(homedir(), '<home>').replaceAll(userInfo().username, '<user>')}\n`)
}

const [mode, ...args] = process.argv.slice(2)
if (mode === 'run' && args.length === 5) {
  const [which, cwd, note, out, pidFile] = args as [string, string, string, string, string]
  await run(which, cwd, note, out, pidFile)
} else if (mode === 'trim' && args.length === 3) {
  const [raw, out, scratchpad] = args as [string, string, string]
  trim(raw, out, scratchpad)
} else {
  console.error('usage: live-capture.js run <a|b|c|d> <cwd> <note-file> <raw.jsonl> <pid-file>\n       live-capture.js trim <raw.jsonl> <fixture.jsonl> <scratchpad>')
  process.exitCode = 2
}
