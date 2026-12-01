import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createApprovals } from '../src/approvals.ts'
import type { AnswerInput, Approvals, Decision } from '../src/approvals.ts'
import { createClient } from '../src/rpc.ts'
import { createSessions } from '../src/sessions.ts'
import type { ServerNotificationEnvelope as Note } from '../src/protocol/ServerNotificationEnvelope.d.ts'
import type { ServerRequest } from '../src/protocol/ServerRequest.d.ts'

const fake = fileURLToPath(new URL('./fake-app-server.js', import.meta.url))
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected
const as = (decision: Decision, reason = 'The plan covers it.', answers?: unknown): AnswerInput => ({ decision, reason, answers, by: 'owner', caller: 'a-1' })
const ask = (method: string, params: object, id: number | string = 1) => ({ id, method, params: { threadId: 'thr-1', turnId: 't', itemId: 'i', ...params } }) as ServerRequest
const command = 'item/commandExecution/requestApproval'
type Event = { type: string; [field: string]: unknown }
type Line = { kind: string; method?: string; params?: unknown; result?: unknown; id?: number }
// Compiled, this file is bridge/dist/test/approvals.spec.js; the fixtures stay in bridge/test.
const fixture = (run: string): Line[] =>
  readFileSync(new URL(`../../test/fixtures/live-${run}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((text) => JSON.parse(text) as Line)

// Approvals on their own, with what they send to Codex and steer recorded.
function bare() {
  const [sent, events, steers]: [unknown[][], Event[], string[][]] = [[], [], []]
  const session = { owner: 'a-1', thread_id: 'thr-1', subagents: [] }
  const approvals = createApprovals({
    respond: (id, result) => void sent.push([id, result]), respondError: (id, n, text) => void sent.push([id, `${n} ${text}`]),
    emit: (event) => void events.push(event), session: (id) => id === 'cx-1' ? session : undefined,
    steer: async (id, text) => void steers.push([id, text]), steerThread: async (...args) => void steers.push(args), now: () => 5_000,
  })
  return { approvals, sent, events, steers }
}

test('each kind of request becomes an Approval, and each decision the response Codex expects', async () => {
  const { approvals, sent, events, steers } = bare()
  const offered = ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['curl'] } }, 'cancel']
  const network = { host: 'example.com', protocol: 'https' }
  const a1 = approvals.open(ask(command, { kind: 'command', command: 'curl x', cwd: '/r', reason: 'net', networkApprovalContext: network, availableDecisions: offered }), 'cx-1')
  assert.deepEqual([a1?.approval_id, a1?.kind, a1?.command, a1?.cwd, a1?.reason, a1?.network, a1?.owner, a1?.from_subagent], ['ap-1', 'command', 'curl x', '/r', 'net', network, 'a-1', null])
  assert.deepEqual([a1?.decisions, a1?.opened_at, a1?.delivered_at, a1?.age_s], [['approve', 'deny', 'escalate'], new Date(5_000).toISOString(), null, 0])
  const item = { type: 'fileChange', id: 'f1', changes: [{ path: '/r/a.ts', kind: { type: 'update', move_path: null }, diff: '' }], status: 'inProgress' }
  approvals.onNotification({ method: 'item/started', params: { threadId: 'thr-1', turnId: 't', item } } as Note)
  const a2 = approvals.open(ask('item/fileChange/requestApproval', { itemId: 'f1', reason: 'write' }, 2), 'cx-1')
  assert.deepEqual([a2?.kind, a2?.files, a2?.reason], ['file_change', [{ path: '/r/a.ts', kind: 'update' }], 'write'])
  const permissions = ask('item/permissions/requestApproval', { cwd: '/r', reason: 'net', permissions: { network: { enabled: true }, fileSystem: null } }, 3)
  for (const id of [3, 4, 5]) assert.equal(approvals.open({ ...permissions, id }, 'cx-1')?.kind, 'permissions')
  const questions = [{ id: 'q1', header: 'Pick', question: 'Which?', isOther: false, isSecret: false, options: [{ label: 'A', description: '' }] }]
  const a6 = approvals.open(ask('item/tool/requestUserInput', { questions, isBlocking: true }, 6), 'cx-1')
  assert.deepEqual([a6?.questions, a6?.decisions], [[{ id: 'q1', header: 'Pick', question: 'Which?', options: ['A'] }], ['approve', 'escalate']])
  assert.deepEqual(approvals.open(ask(command, { kind: 'command', availableDecisions: ['accept', 'acceptForSession', 'decline'] }, 7), 'cx-1')?.decisions, ['approve', 'approve_for_session', 'deny', 'escalate'])
  assert.equal(events.filter((event) => event.type === 'approval.opened').length, 7)

  for (const [id, wrong] of [['ap-1', as('escalate')], ['ap-6', as('deny')], ['ap-6', as('approve', 'x', { q2: ['A'] })]] as const) {
    await assert.rejects(approvals.answer(id, wrong), code('bad_input'))
  }
  const answers = [as('approve_for_session'), as('approve_for_session'), as('approve'), as('approve_for_session'), as('deny', 'Stay offline.'), as('approve', 'x', { q1: ['A'] }), as('approve_for_session')]
  const applied = []
  for (const [i, input] of answers.entries()) applied.push((await approvals.answer(`ap-${i + 1}`, input)).applied)
  assert.deepEqual(applied, ['accept', 'acceptForSession', 'accept', 'acceptForSession', 'decline', 'answered', 'acceptForSession'])
  const granted = { network: { enabled: true } }
  assert.deepEqual(sent, [
    [1, { decision: 'accept' }], [2, { decision: 'acceptForSession' }], [3, { permissions: granted, scope: 'turn' }], [4, { permissions: granted, scope: 'session' }],
    [5, { permissions: {}, scope: 'turn' }], [6, { answers: { q1: { answers: ['A'] } } }], [7, { decision: 'acceptForSession' }],
  ])
  assert.deepEqual([steers, approvals.all()], [[['cx-1', 'Denied: Stay offline.']], []])
})

// An execpolicy amendment made Codex save permanent rules in its own config (plan 18, slice 15 finding 4).
test('approve_for_session is acceptForSession only when Codex offers it, else a one-time accept with a note, and never an amendment', async () => {
  const { approvals, sent } = bare()
  const once = 'Codex offered no session-wide approval, so this was approved once.'
  const amend = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'view', 'ms', 'version'] } }
  const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'registry.example', action: 'allow' } } }
  // The live requests of runs c and e listed accept, an execpolicy amendment and cancel (plan 4.5 row 9).
  const live = ['c-network-declined', 'e-subagent-approval'].map((run) => fixture(run).find((line) => line.kind === 'server_request')?.params as object)
  const fileChange = 'item/fileChange/requestApproval'
  const cases: [string, object, boolean][] = [
    [command, live[0] ?? {}, false], [command, live[1] ?? {}, false], [command, { availableDecisions: ['accept', network, 'cancel'] }, false],
    [fileChange, { availableDecisions: ['accept', 'decline'] }, false], [command, { availableDecisions: ['accept', 'acceptForSession', amend, 'cancel'] }, true],
    [command, { availableDecisions: null }, true], [fileChange, {}, true],
  ]
  for (const [i, [method, params, offered]] of cases.entries()) {
    const approval = approvals.open(ask(method, { ...params, threadId: 'thr-1' }, i), 'cx-1')
    assert.equal(approval?.decisions.includes('approve_for_session'), offered, `case ${i}`)
    const done = await approvals.answer(approval?.approval_id ?? '', as('approve_for_session'))
    const pick = offered ? 'acceptForSession' : 'accept'
    assert.deepEqual([done.applied, done.note, sent.at(-1)], [pick, offered ? undefined : once, [i, { decision: pick }]], `case ${i}`)
  }
  assert.ok(!JSON.stringify(sent).includes('Amendment'), 'no response carries an amendment')
})

test('only the last 200 closed approvals are kept, and an id is never given twice', () => {
  const { approvals } = bare()
  for (let id = 1; id <= 205; id++) approvals.open(ask(command, { kind: 'command' }, id), 'cx-1')
  approvals.lostAll('app-server 7 exited (code 1)')
  assert.throws(() => approvals.get('ap-5'), code('not_found'))
  assert.equal(approvals.get('ap-6').approval_id, 'ap-6')
  assert.equal(approvals.open(ask(command, { kind: 'command' }, 206), 'cx-1')?.approval_id, 'ap-206')
  assert.deepEqual(approvals.all().map((a) => a.approval_id), ['ap-206'])
})

test('a request not ours is refused, MCP elicitation is declined, and both are logged as unknown_request', () => {
  const { approvals, sent, events } = bare()
  assert.equal(approvals.open(ask(command, { threadId: 'elsewhere' }), undefined), undefined)
  approvals.open(ask('item/tool/call', {}, 2), 'cx-1')
  approvals.open(ask('mcpServer/elicitation/request', { mode: 'url' }, 3), 'cx-1')
  assert.deepEqual(sent, [
    [1, `-32601 codex_swarm does not handle ${command} on this thread`], [2, '-32601 codex_swarm does not handle item/tool/call'],
    [3, { action: 'decline', content: null, _meta: null }],
  ])
  assert.deepEqual(events.map((event) => [event.type, event.method, event.thread_id]), [
    ['unknown_request', command, 'elsewhere'], ['unknown_request', 'item/tool/call', 'thr-1'], ['unknown_request', 'mcpServer/elicitation/request', 'thr-1'],
  ])
})

// Sessions and approvals on a fresh fake app-server, wired as main.ts wires them.
function wired(t: TestContext) {
  const events: Event[] = []
  const client = createClient({
    argv: [process.execPath, fake],
    onNotification: (n) => [approvals.onNotification(n), sessions.onNotification(n)],
    onServerRequest: (request) => sessions.onServerRequest(request),
  })
  const sessions = createSessions(client, {
    emit: (event) => void events.push(event), onServerRequest: (request, id) => void approvals.open(request, id), onStopped: (id) => approvals.cancelSession(id),
  })
  const approvals: Approvals = createApprovals({
    respond: client.respond, respondError: client.respondError, emit: (event) => void events.push(event),
    session: sessions.report, steer: (id, text) => sessions.send(id, { message: text, mode: 'steer' }), steerThread: sessions.steerThread,
  })
  t.after(() => client.close(200))
  // Codex's request; it settles with our answer once one is sent.
  const request = (threadId: string, turnId: string, method = command, params: object = { kind: 'command' }) =>
    client.request<{ answer: { result?: unknown } }>('fake/serverRequest', { method, params: { ...params, threadId, turnId } })
  const opened = async (count: number) => { for (let i = 0; i < 50 && approvals.all().length < count; i++) await sleep(10) }
  return { client, sessions, approvals, events, request, opened, note: (method: string, params: object) => client.request('fake/notify', { method, params }) }
}

test('a subagent\'s request goes to the root\'s owner; deny steers the subagent\'s turn, a root deny the root\'s, and a second answer is already_answered', async (t) => {
  const { client, sessions, approvals, events, note, request, opened } = wired(t)
  await sessions.start({ owner: 'a-2', task: 'Use a subagent', cwd: '/work/repo' })
  const spawned = { type: 'subAgentActivity', id: 'k1', kind: 'started', agentThreadId: 'sub-1', agentPath: '/root/fetcher', model: 'm', reasoningEffort: 'low' }
  await note('item/started', { threadId: 'thr-1', turnId: 'turn-1', item: spawned })
  await note('turn/started', { threadId: 'sub-1', turn: { id: 't-sub-1', status: 'inProgress', items: [], error: null } })
  const answered = request('sub-1', 't-sub-1')
  await opened(1)
  const [open] = approvals.forOwner('a-2')
  assert.deepEqual([open?.session_id, open?.thread_id, open?.from_subagent, open?.owner], ['cx-1', 'sub-1', 'fetcher', 'a-2'])
  assert.deepEqual([approvals.transfer('a-2', 'a-1'), approvals.forOwner('a-2'), approvals.deliver('a-1').map((a) => a.approval_id)], [['ap-1'], [], ['ap-1']])
  assert.deepEqual(approvals.deliver('a-1'), []) // delivered once
  assert.equal((await approvals.answer('ap-1', as('deny', 'The plan keeps the network off.'))).applied, 'decline')
  assert.deepEqual((await answered).answer.result, { decision: 'decline' })
  await assert.rejects(approvals.answer('ap-1', as('approve')), code('already_answered'))
  const fromRoot = request('thr-1', 'turn-1')
  await opened(1)
  await approvals.answer('ap-2', as('deny', 'Not on the root either.'))
  await fromRoot
  type Steer = { method?: string; params?: { threadId: string; expectedTurnId: string; input: { text: string }[] } }
  const { messages } = await client.request<{ messages: Steer[] }>('fake/received')
  const steers = messages.filter((m) => m.method === 'turn/steer').map((m) => [m.params?.threadId, m.params?.expectedTurnId, m.params?.input[0]?.text])
  assert.deepEqual(steers, [['sub-1', 't-sub-1', 'Denied: The plan keeps the network off.'], ['thr-1', 'turn-1', 'Denied: Not on the root either.']])

  // Codex withdrawing a request, or its app-server exiting, makes a later answer gone.
  for (const _ of [1, 2]) request('thr-1', 'turn-1').catch(() => {}) // never answered: they end with the fake
  await opened(2)
  await note('serverRequest/resolved', { threadId: 'thr-1', requestId: 'srv-3' })
  approvals.lostAll('app-server 7 exited (code 1)')
  for (const id of ['ap-3', 'ap-4']) await assert.rejects(approvals.answer(id, as('deny')), code('gone'))
  const closed = events.filter((event) => event.type === 'approval.closed').map((event) => [event.approval_id, event.how])
  assert.deepEqual(closed, [['ap-1', 'answered'], ['ap-2', 'answered'], ['ap-3', 'resolved'], ['ap-4', 'gone']])
})

// Run c's approval came from the root thread; run e's from a Codex subagent's own thread (plan 4.5 row 12).
test('replays of live runs c and e build their Approvals, and deny gives the decline Codex took', async () => {
  for (const [run, from, end] of [['c-network-declined', null, 'completed'], ['e-subagent-approval', 'head_request', 'interrupted']] as const) {
    const lines = fixture(run)
    const reply = (method: string) => lines.find((line) => line.kind === 'reply' && line.method === method)?.result
    const [sent, steers]: [unknown[][], string[][]] = [[], []]
    const sessions = createSessions({ request: async <T>(method: string) => reply(method) as T, respondError: () => {} }, {
      emit: () => {}, onServerRequest: (request, id) => void approvals.open(request, id),
    })
    const approvals = createApprovals({
      respond: (id, result) => void sent.push([id, result]), respondError: () => {}, emit: () => {},
      session: sessions.report, steer: async (_id, text) => void steers.push(['root', text]),
      steerThread: async (threadId, turnId, text) => void steers.push([`${threadId} ${turnId}`, text]),
    })
    await sessions.start({ owner: 'main', task: 'Run curl', cwd: '/work/repo' })
    for (const { kind, method, params, id } of lines) {
      if (kind === 'notification') [approvals, sessions].map((to) => to.onNotification({ method, params } as Note))
      if (kind !== 'server_request') continue
      sessions.onServerRequest({ id, method, params } as ServerRequest)
      const [approval] = approvals.forOwner('main')
      const report = sessions.report('cx-1')
      const thread = from === null ? report?.thread_id : report?.subagents[0]?.thread_id
      assert.deepEqual([approval?.kind, approval?.from_subagent, approval?.thread_id === thread, approval?.command], ['command', from, true, "/bin/bash -lc 'curl -I https://example.com'"])
      assert.deepEqual(approval?.decisions, ['approve', 'deny', 'escalate']) // Codex offered no acceptForSession
      await approvals.answer('ap-1', as('deny', 'Network stays off.'))
    }
    const expected = lines.find((line) => line.kind === 'response')
    // Run e's denial now goes to the subagent's own turn, the one its request names.
    const asked = lines.find((line) => line.kind === 'server_request')?.params as { threadId: string; turnId: string }
    const target = from === null ? 'root' : `${asked.threadId} ${asked.turnId}`
    assert.deepEqual([sent, steers], [[[expected?.id, expected?.result]], [[target, 'Denied: Network stays off.']]])
    assert.deepEqual([approvals.all(), sessions.report('cx-1')?.state], [[], end])
  }
})

test('a stop answers what is still open on that session as cancelled and closes it as gone; another session keeps its request', async (t) => {
  const { sessions, approvals, events, request, opened } = wired(t)
  for (const task of ['One', 'Two']) await sessions.start({ owner: 'a-1', task, cwd: '/work/repo' })
  const questions = [{ id: 'q1', header: 'Pick', question: 'Which?', isOther: false, isSecret: false, options: null }]
  const asked = [
    request('thr-1', 'turn-1'), request('thr-1', 'turn-1', 'item/fileChange/requestApproval', { itemId: 'f1' }),
    request('thr-1', 'turn-1', 'item/permissions/requestApproval', { cwd: '/r', reason: 'net', permissions: { network: { enabled: true }, fileSystem: null } }),
    request('thr-1', 'turn-1', 'item/tool/requestUserInput', { questions, isBlocking: true }),
  ]
  const other = request('thr-2', 'turn-2')
  await opened(5)
  assert.equal(await sessions.stop('cx-1', 'interrupt'), 'interrupted')
  const results = (await Promise.all(asked)).map(({ answer }) => answer.result)
  assert.deepEqual(results, [{ decision: 'cancel' }, { decision: 'cancel' }, { permissions: {}, scope: 'turn' }, { answers: {} }])
  const closed = events.filter((event) => event.type === 'approval.closed').map((event) => [event.approval_id, event.how, event.reason])
  assert.deepEqual(closed, ['ap-1', 'ap-2', 'ap-3', 'ap-4'].map((id) => [id, 'gone', 'its session was stopped']))
  await assert.rejects(approvals.answer('ap-1', as('approve')), (error: Error) => code('gone')(error) && error.message === 'ap-1 is gone: its session was stopped')
  assert.deepEqual(approvals.all().map((a) => [a.approval_id, a.session_id]), [['ap-5', 'cx-2']])
  assert.equal((await approvals.answer('ap-5', as('approve'))).applied, 'accept')
  assert.deepEqual((await other).answer.result, { decision: 'accept' })
})
