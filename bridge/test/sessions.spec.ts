import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createClient } from '../src/rpc.ts'
import { createSessions } from '../src/sessions.ts'
import type { SessionEvent, Sessions, SessionSummary, StartInput } from '../src/sessions.ts'
import type { ServerNotificationEnvelope } from '../src/protocol/ServerNotificationEnvelope.d.ts'

const fake = fileURLToPath(new URL('./fake-app-server.js', import.meta.url))
const task: StartInput = { owner: 'main', name: 'demo', task: 'Create hello.txt', cwd: '/work/repo', effort: 'low' }
const onRoot = (item: object, turnId = 'turn-1') => ({ threadId: 'thr-1', turnId, item })
const message = (text: string, phase = 'final_answer') => ({ type: 'agentMessage', id: `m-${text.length}`, text, phase })
const ended = (id: string, status = 'completed', error: object | null = null) => ({ id, status, error, items: [] })
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected

// A session manager on a fresh fake app-server, where ids start at thr-1 and turn-1.
function setup(t: TestContext, more: Partial<Parameters<typeof createSessions>[1]> = {}) {
  const events: SessionEvent[] = []
  const asked: (string | undefined)[] = []
  const clock = { now: 1_000 }
  let sessions: Sessions | undefined
  const client = createClient({
    argv: [process.execPath, fake],
    onNotification: (n) => sessions?.onNotification(n),
    onServerRequest: (request) => sessions?.onServerRequest(request),
  })
  sessions = createSessions(client, {
    emit: (event) => events.push(event),
    now: () => clock.now,
    onServerRequest: (request, sessionId) => {
      asked.push(sessionId)
      client.respond(request.id, { decision: 'decline' })
    },
    ...more,
  })
  t.after(() => client.close(200))
  const note = (method: string, params: object) => client.request('fake/notify', { method, params })
  const sent = async (method: string) => {
    const { messages } = await client.request<{ messages: { method?: string; params?: Record<string, unknown> }[] }>('fake/received')
    return messages.filter((m) => m.method === method).map((m) => m.params ?? {})
  }
  // A Codex subagent as 0.172 shows it: an item on the root, then its own turn/started.
  const subagent = async (threadId: string) => {
    const item = { type: 'subAgentActivity', id: `k-${threadId}`, kind: 'started', agentThreadId: threadId, agentPath: `/root/${threadId}`, model: 'm', reasoningEffort: 'low' }
    await note('item/started', onRoot(item))
    await note('turn/started', { threadId, turn: { id: `t-${threadId}`, status: 'inProgress', items: [], error: null } })
  }
  return { client, sessions, events, asked, clock, note, sent, subagent }
}

test('start opens a thread with the CLAUDE.md fallback and working rules, then a turn with the sandbox policy', async (t) => {
  const { sessions, events, sent } = setup(t)
  const first = await sessions.start(task)
  assert.deepEqual([first.session_id, first.thread_id, first.turn_id, first.state, first.model, first.effort], ['cx-1', 'thr-1', 'turn-1', 'running', 'gpt-fake', 'low'])
  const [thread] = await sent('thread/start')
  assert.deepEqual(thread?.config, { project_doc_fallback_filenames: ['CLAUDE.md'] })
  assert.deepEqual([thread?.approvalPolicy, thread?.sandbox, thread?.serviceName, thread?.cwd], ['on-request', 'workspace-write', 'codex_swarm', '/work/repo'])
  assert.match(String(thread?.developerInstructions), /Do not commit, push or change git settings[^]*5\. Any decision you need from the reviewer/)
  assert.match(String(thread?.developerInstructions), /\n- Write and edit files with apply_patch, not shell commands, so your reviewer sees each change\.\n/)
  const [turn] = await sent('turn/start')
  assert.deepEqual([turn?.input, turn?.effort], [[{ type: 'text', text: 'Create hello.txt', text_elements: [] }], 'low'])
  const write = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  assert.deepEqual(turn?.sandboxPolicy, write)
  assert.equal((await sessions.start({ ...task, owner: 'a-1', sandbox: 'read-only', network: true })).session_id, 'cx-2')
  assert.deepEqual((await sent('turn/start'))[1]?.sandboxPolicy, { type: 'readOnly', networkAccess: true })
  await assert.rejects(sessions.start({ ...task, sandbox: 'danger-full-access' as 'read-only' }), code('bad_input'))
  assert.deepEqual(sessions.health(), { sessions: 2, running: 2 })
  assert.deepEqual(sessions.transfer('a-1', 'main'), ['cx-2'])
  assert.deepEqual(sessions.list('main').map((report) => report.session_id), ['cx-1', 'cx-2'])
  assert.deepEqual(events.map((event) => event.type), ['session.started', 'turn.started', 'session.started', 'turn.started', 'session.owner'])
})

test('a plain turn reduces into a completed report', async (t) => {
  const { sessions, events, clock, note } = setup(t)
  await sessions.start(task)
  await note('thread/status/changed', { threadId: 'thr-1', status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
  assert.equal(sessions.report('cx-1')?.state, 'needs_approval')
  await note('thread/status/changed', { threadId: 'thr-1', status: { type: 'active', activeFlags: [] } })
  await note('item/started', onRoot({ type: 'commandExecution', id: 'c1', command: 'npm test', status: 'inProgress' }))
  await note('item/completed', onRoot({ type: 'commandExecution', id: 'c1', command: 'npm test', status: 'completed', exitCode: 0 }))
  const changes = [
    { path: '/work/repo/src/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1,2 @@\n-old\n+new\n+more\n' },
    { path: '/work/repo/b.txt', kind: { type: 'add' }, diff: 'one\ntwo\n' },
  ]
  await note('item/completed', onRoot({ type: 'fileChange', id: 'f1', status: 'completed', changes }))
  await note('item/completed', onRoot(message(`Looking around\nin src ${'y'.repeat(600)}`, 'commentary')))
  const used = { totalTokens: 120, inputTokens: 100, cachedInputTokens: 40, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 5 }
  await note('thread/tokenUsage/updated', { threadId: 'thr-1', turnId: 'turn-1', tokenUsage: { total: used, last: used, modelContextWindow: 400_000 } })
  await note('item/completed', onRoot(message('x'.repeat(12_500))))
  clock.now += 42_000
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-1') })
  const report = sessions.report('cx-1')
  assert.deepEqual([report?.state, report?.final_message?.length, report?.final_message_truncated], ['completed', 12_000, true])
  assert.deepEqual(report?.files_changed, [{ path: 'src/a.ts', kind: 'update', added: 2, removed: 1 }, { path: 'b.txt', kind: 'add', added: 2, removed: 0 }])
  assert.deepEqual(report?.commands, [{ command: 'npm test', exit_code: 0 }])
  assert.deepEqual(report?.tokens, { input: 100, cached_input: 40, output: 20, reasoning: 5, total: 120, context_window: 400_000 })
  assert.deepEqual([report?.duration_s, report?.last_activity, report?.error], [42, 'Looking around', null])
  const types = ['session.started', 'turn.started', 'thread.status', 'thread.status', 'activity', 'activity', 'tokens', 'turn.completed']
  assert.deepEqual(events.map((event) => event.type), types)
  // The event keeps Codex's note whole, up to 500 characters; the report its first line.
  assert.deepEqual(events.filter((e) => e.type === 'activity').map((e) => String(e.text)), ['running: npm test', `Looking around\nin src ${'y'.repeat(478)}`])
})

test('two subagents join the root session, their approvals name it, and they hold off the inferred end', async (t) => {
  const { client, sessions, events, asked, note } = setup(t)
  await sessions.start(task)
  const spawn = (id: string, parent: string, nickname: string) => {
    const thread_spawn = { parent_thread_id: parent, depth: 1, agent_path: null, agent_nickname: nickname, agent_role: 'worker' }
    return note('thread/started', { thread: { id, parentThreadId: parent, agentNickname: nickname, agentRole: 'worker', source: { subAgent: { thread_spawn } } } })
  }
  const collab = { type: 'collabAgentToolCall', id: 'k1', tool: 'spawnAgent', status: 'inProgress', senderThreadId: 'thr-1', receiverThreadIds: [] }
  await note('item/started', onRoot(collab))
  await spawn('sub-a', 'thr-1', 'Ada')
  await spawn('sub-b', 'thr-1', 'Bo')
  await spawn('sub-c', 'sub-a', 'Cy') // a subagent's subagent joins cx-1 too
  await note('item/completed', onRoot({ ...collab, status: 'completed' }))
  await note('item/completed', { threadId: 'sub-b', turnId: 'tb', item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'failed', exitCode: 2 } })
  await client.request('fake/serverRequest', { method: 'item/commandExecution/requestApproval', params: { threadId: 'sub-c', turnId: 'tc', itemId: 'i1' } })
  assert.deepEqual(asked, ['cx-1'])
  await note('item/completed', onRoot(message('All three done.')))
  await sleep(400)
  assert.equal(sessions.report('cx-1')?.state, 'running')
  for (const [threadId, status] of [['sub-a', 'completed'], ['sub-b', 'failed'], ['sub-c', 'completed'], ['thr-1', 'completed']]) {
    await note('turn/completed', { threadId, turn: ended(threadId === 'thr-1' ? 'turn-1' : `t-${threadId}`, status) })
  }
  const report = sessions.report('cx-1')
  const subagents = [['sub-a', 'Ada', 'worker', 'completed'], ['sub-b', 'Bo', 'worker', 'failed'], ['sub-c', 'Cy', 'worker', 'completed']]
  assert.deepEqual(report?.subagents.map((sub) => [sub.thread_id, sub.nickname, sub.role, sub.state]), subagents)
  assert.deepEqual([report?.state, report?.final_message, report?.commands], ['completed', 'All three done.', [{ command: 'ls', exit_code: 2 }]])
  const ends = events.filter((event) => event.type === 'turn.completed').map((event) => [event.thread_id, event.inferred])
  assert.deepEqual(ends, [['sub-a', false], ['sub-b', false], ['sub-c', false], ['thr-1', false]])
  assert.equal(events.filter((event) => event.type === 'thread.started').length, 3)
})

test('a failed turn carries its codexErrorInfo as the error kind', async (t) => {
  const { sessions, events, note } = setup(t)
  await sessions.start(task)
  const error = { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null }
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-1', 'failed', error) })
  const kind = { kind: 'usageLimitExceeded', message: 'You have hit your usage limit.' }
  assert.deepEqual([sessions.report('cx-1')?.state, sessions.report('cx-1')?.error], ['failed', kind])
  const last = { type: 'turn.completed', session_id: 'cx-1', thread_id: 'thr-1', turn_id: 'turn-1', status: 'failed', inferred: false, error: kind }
  assert.deepEqual(events.at(-1), last)
})

test('send steers a running turn and refuses what only a new turn takes', async (t) => {
  const { sessions, sent } = setup(t)
  await sessions.start(task)
  assert.deepEqual(await sessions.send('cx-1', { message: 'Add a test.' }), { delivered: 'steered', turn_id: 'turn-1' })
  const steer = { threadId: 'thr-1', input: [{ type: 'text', text: 'Add a test.', text_elements: [] }], expectedTurnId: 'turn-1' }
  assert.deepEqual(await sent('turn/steer'), [steer])
  await assert.rejects(sessions.send('cx-1', { message: 'Go on.', mode: 'new_turn' }), code('bad_input'))
  await assert.rejects(sessions.send('cx-1', { message: 'Go on.', effort: 'high' }), code('bad_input'))
  await assert.rejects(sessions.send('cx-9', { message: 'Go on.' }), code('not_found'))
  assert.equal((await sent('turn/start')).length, 1)
})

test('a steer that finds the turn ended falls back to a new turn', async (t) => {
  const { client, sessions, sent, note } = setup(t)
  await sessions.start(task)
  await client.request('fake/endTurn', { threadId: 'thr-1' }) // ended in Codex, turn/completed not yet here
  assert.deepEqual(await sessions.send('cx-1', { message: 'Fix the test.' }), { delivered: 'new_turn', turn_id: 'turn-2' })
  const starts = await sent('turn/start')
  assert.deepEqual([(await sent('turn/steer')).length, starts[1]?.sandboxPolicy], [1, starts[0]?.sandboxPolicy])
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-1') }) // the late one is not taken for turn-2's
  assert.equal(sessions.report('cx-1')?.state, 'running')
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-2') })
  await assert.rejects(sessions.send('cx-1', { message: 'More.', mode: 'steer' }), code('bad_input'))
  assert.deepEqual(await sessions.send('cx-1', { message: 'More.', model: 'gpt-other', effort: 'high' }), { delivered: 'new_turn', turn_id: 'turn-3' })
  const third = (await sent('turn/start'))[2]
  assert.deepEqual([third?.model, third?.effort, sessions.report('cx-1')?.model, sessions.report('cx-1')?.effort], ['gpt-other', 'high', 'gpt-other', 'high'])
  assert.equal((await sent('turn/steer')).length, 1)
})

test('stop interrupt ends the turn once and keeps the thread', async (t) => {
  const { sessions, events, sent } = setup(t)
  await sessions.start(task)
  assert.equal(await sessions.stop('cx-1', 'interrupt'), 'interrupted')
  assert.deepEqual(await sent('turn/interrupt'), [{ threadId: 'thr-1', turnId: 'turn-1' }])
  await sleep(100) // the fake's own turn/completed arrives and is not counted again
  assert.deepEqual(events.filter((event) => event.type === 'turn.completed').map((event) => event.status), ['interrupted'])
  assert.equal((await sessions.send('cx-1', { message: 'Carry on.' })).delivered, 'new_turn')
})

test('stop close interrupts, unsubscribes and drops later notifications', async (t) => {
  const { sessions, events, sent, note } = setup(t)
  await sessions.start(task)
  assert.equal(await sessions.stop('cx-1', 'close'), 'closed')
  assert.deepEqual([(await sent('turn/interrupt')).length, await sent('thread/unsubscribe')], [1, [{ threadId: 'thr-1' }]])
  assert.equal(events.at(-1)?.type, 'session.closed')
  const seen = events.length
  await note('item/completed', onRoot(message('Too late.')))
  assert.deepEqual([events.length, sessions.report('cx-1')?.final_message, sessions.report('cx-1')?.state], [seen, null, 'closed'])
  await assert.rejects(sessions.send('cx-1', { message: 'Hello?' }), code('bad_input'))
})

test('stop interrupt also interrupts each running subagent, ends each once, and skips finished ones', async (t) => {
  const { client, sessions, events, sent, note, subagent } = setup(t)
  await sessions.start(task)
  for (const sub of ['sub-a', 'sub-b', 'sub-c']) await subagent(sub)
  await note('turn/completed', { threadId: 'sub-c', turn: ended('t-sub-c') })
  await client.request('fake/endTurn', { threadId: 'sub-b' }) // ended in Codex, turn/completed not yet here: its server error is ignored
  assert.equal(await sessions.stop('cx-1', 'interrupt'), 'interrupted')
  const interrupts = [['thr-1', 'turn-1'], ['sub-a', 't-sub-a'], ['sub-b', 't-sub-b']]
  assert.deepEqual((await sent('turn/interrupt')).map((p) => [p.threadId, p.turnId]), interrupts)
  await sleep(100) // the fake's own turn/completed for thr-1 and sub-a arrive and are not counted again
  const ends = events.filter((event) => event.type === 'turn.completed').map((event) => [event.thread_id, event.status])
  assert.deepEqual(ends, [['sub-c', 'completed'], ['thr-1', 'interrupted'], ['sub-a', 'interrupted']])
  assert.deepEqual(sessions.report('cx-1')?.subagents.map((sub) => sub.state), ['interrupted', 'running', 'completed'])
})

test('stop close also unsubscribes every subagent thread', async (t) => {
  const { sessions, sent, note, subagent } = setup(t)
  await sessions.start(task)
  for (const sub of ['sub-a', 'sub-c']) await subagent(sub)
  await note('turn/completed', { threadId: 'sub-c', turn: ended('t-sub-c') })
  assert.equal(await sessions.stop('cx-1', 'close'), 'closed')
  assert.deepEqual((await sent('turn/interrupt')).map((p) => p.threadId), ['thr-1', 'sub-a'])
  assert.deepEqual((await sent('thread/unsubscribe')).map((p) => p.threadId), ['thr-1', 'sub-a', 'sub-c'])
  assert.deepEqual(sessions.report('cx-1')?.subagents.map((sub) => sub.state), ['interrupted', 'completed'])
})

test('steerThread steers the turn it names and never starts a new one', async (t) => {
  const { sessions, sent, subagent } = setup(t)
  await sessions.start(task)
  await subagent('sub-a')
  await sessions.steerThread('sub-a', 't-sub-a', 'Stay offline.')
  assert.deepEqual(await sent('turn/steer'), [{ threadId: 'sub-a', input: [{ type: 'text', text: 'Stay offline.', text_elements: [] }], expectedTurnId: 't-sub-a' }])
  await assert.rejects(sessions.steerThread('sub-a', 't-old', 'Again.'), (error: unknown) => (error as { kind?: string }).kind === 'server')
  await assert.rejects(sessions.steerThread('elsewhere', 't-x', 'Not ours.'), code('not_found'))
  assert.deepEqual([(await sent('turn/steer')).length, (await sent('turn/start')).length], [2, 1])
})

test('threads outside the allow-list are ignored', async (t) => {
  const { sessions, events, note } = setup(t)
  await sessions.start(task)
  const seen = events.length
  await note('thread/started', { thread: { id: 'title-1', parentThreadId: null, source: 'appServer' } })
  await note('thread/started', { thread: { id: 'review-1', parentThreadId: 'thr-1', source: { subAgent: 'review' } } })
  for (const threadId of ['title-1', 'review-1', 'elsewhere']) {
    await note('item/completed', { threadId, turnId: 'x', item: message('Not ours.') })
    await note('turn/completed', { threadId, turn: ended('x') })
  }
  const report = sessions.report('cx-1')
  assert.deepEqual([events.length, report?.state, report?.final_message, report?.subagents], [seen, 'running', null, []])
})

test('a final answer that came before turn/start answered ends the turn 250 ms on with no turn/completed', async (t) => {
  const { client, sessions, events } = setup(t)
  await client.request('fake/before', { method: 'turn/start', notifications: [{ method: 'item/completed', params: onRoot(message('Done.')) }] })
  await sessions.start(task)
  assert.deepEqual([sessions.report('cx-1')?.final_message, sessions.report('cx-1')?.state], ['Done.', 'running'])
  await sleep(100)
  assert.equal(sessions.report('cx-1')?.state, 'running')
  await sleep(300)
  assert.deepEqual([sessions.report('cx-1')?.state, events.at(-1)?.type, events.at(-1)?.inferred], ['completed', 'turn.completed', true])
})

test('a replay of live run d shows its Codex subagent, finished, with its tokens in the total', async () => {
  type Line = { kind: string; method?: string; params?: unknown; result?: unknown }
  // Compiled, this file is bridge/dist/test/sessions.spec.js; the fixtures stay in bridge/test.
  const fixture = readFileSync(new URL('../../test/fixtures/live-d-subagent.jsonl', import.meta.url), 'utf8')
  const lines = fixture.trim().split('\n').map((text) => JSON.parse(text) as Line)
  const reply = (method: string) => lines.find((line) => line.kind === 'reply' && line.method === method)?.result
  const events: SessionEvent[] = []
  const sessions = createSessions({ request: async <T>(method: string) => reply(method) as T, respondError: () => {} }, { emit: (event) => events.push(event) })
  await sessions.start({ ...task, task: 'Use one subagent to list the files' })
  for (const { kind, method, params } of lines) if (kind === 'notification') sessions.onNotification({ method, params } as ServerNotificationEnvelope)
  const report = sessions.report('cx-1')
  const sub = { thread_id: '01a2334d-3a28-7a01-8ba5-a3bd7f6f0a2f', nickname: 'list_files', role: null, state: 'completed', model: 'gpt-6.2-sol', effort: 'low' }
  assert.deepEqual([report?.state, report?.subagents, report?.tokens.total], ['completed', [sub], 38_886 + 53_726])
  const started = events.filter((event) => event.type === 'thread.started').map((event) => [event.thread_id, event.parent_thread_id, event.model])
  assert.deepEqual(started, [[sub.thread_id, report?.thread_id, 'gpt-6.2-sol']])
  assert.deepEqual(events.filter((event) => event.type === 'turn.completed').map((event) => event.thread_id), [sub.thread_id, report?.thread_id])
})

test('an app-server exit fails the running session, and a later send resumes its thread on the next app-server', async (t) => {
  const events: SessionEvent[] = []
  const open = () => {
    const next = createClient({ argv: [process.execPath, fake], onNotification: (n) => sessions.onNotification(n) })
    t.after(() => next.close(200))
    return next
  }
  let client = open()
  const sessions = createSessions({
    request: <T>(method: string, params?: unknown, ms?: number) => client.request<T>(method, params, ms), respondError: () => {},
  }, { emit: (event) => events.push(event) })
  await sessions.start(task)
  const spawned = { type: 'subAgentActivity', id: 'k1', kind: 'started', agentThreadId: 'sub-1', agentPath: '/root/check', model: 'gpt-fake', reasoningEffort: 'low' }
  await client.request('fake/notify', { method: 'item/started', params: onRoot(spawned) })
  await assert.rejects(client.request('fake/exit', { code: 1 })) // the request dies with the process
  sessions.lost('app-server 7 exited (code 1)')
  const error = { kind: 'app_server_exited', message: 'app-server 7 exited (code 1)' }
  const report = sessions.report('cx-1')
  assert.deepEqual([report?.state, report?.error, report?.subagents[0]?.state, sessions.health().running], ['failed', error, 'failed', 0])
  const ends = events.filter((event) => event.type === 'turn.completed').map((event) => [event.thread_id, event.status, event.error])
  assert.deepEqual(ends, [['sub-1', 'failed', error], ['thr-1', 'failed', error]])
  client = open()
  assert.deepEqual(await sessions.send('cx-1', { message: 'Carry on.' }), { delivered: 'new_turn', turn_id: 'turn-1' })
  assert.equal((await sessions.send('cx-1', { message: 'And test it.' })).delivered, 'steered')
  const { messages } = await client.request<{ messages: { method: string; params: unknown }[] }>('fake/received')
  assert.deepEqual(messages.map((m) => m.method).filter((method) => !method.startsWith('fake/')), ['thread/resume', 'turn/start', 'turn/steer'])
  const settings = { cwd: '/work/repo', model: 'gpt-fake', approvalPolicy: 'on-request', sandbox: 'workspace-write', config: { project_doc_fallback_filenames: ['CLAUDE.md'] } }
  assert.deepEqual(messages[0]?.params, { threadId: 'thr-1', excludeTurns: true, ...settings })
  assert.deepEqual([sessions.report('cx-1')?.state, sessions.report('cx-1')?.error], ['running', null])
})

test('restored sessions keep their cx-N or take the next, take marks from Codex at a check, live or on send, and resume their thread', async (t) => {
  const saved = new Map<string, SessionSummary>()
  const { sessions, events, sent, note, client } = setup(t, { firstNumber: 4, saveSummary: (id, summary) => void saved.set(id, summary) })
  const tokens = { input: 100, cached_input: 40, output: 20, reasoning: 5, total: 120, context_window: 400_000 }
  const old = { session_id: 'cx-2', thread_id: 'thr-old', name: 'old', owner: 'a-1', state: 'running' as const, final_message: 'Earlier.', tokens, duration_s: 30 }
  assert.deepEqual([sessions.restore(old, true), sessions.restore({ ...old, session_id: 'cx-9' }, true)], ['cx-2', undefined]) // a known thread is left
  assert.deepEqual([sessions.restore({ thread_id: 'thr-gone', session_id: 'cx-2' }, true), sessions.restore({ thread_id: 'thr-arch' }, false)], ['cx-4', 'cx-5'])
  const report = sessions.report('cx-2')
  assert.deepEqual([report?.state, report?.owner, report?.final_message, report?.tokens, report?.duration_s], ['interrupted', 'a-1', 'Earlier.', tokens, 30])
  assert.equal((await sessions.start(task)).session_id, 'cx-6')

  await client.request('fake/threads', { deleted: ['thr-gone'], archived: ['thr-arch'] })
  await sessions.check(['cx-2', 'cx-4', 'cx-5'])
  assert.deepEqual(['cx-2', 'cx-4', 'cx-5'].map((id) => sessions.report(id)?.mark), [undefined, 'deleted', 'archived'])
  await assert.rejects(sessions.send('cx-4', { message: 'hi' }), (error: Error & { code?: string }) => error.code === 'deleted' && error.message === 'Session deleted')
  await assert.rejects(sessions.stop('cx-4'), code('deleted'))
  await assert.rejects(sessions.send('cx-5', { message: 'hi' }), (error: Error) => code('archived')(error) && /`codex unarchive thr-arch`/.test(error.message))

  // A live thread/unarchived clears the mark, and the next send resumes the thread before its turn.
  await client.request('fake/threads', { deleted: ['thr-gone'] })
  await note('thread/unarchived', { threadId: 'thr-arch' })
  await sleep(50)
  assert.equal(sessions.report('cx-5')?.mark, undefined)
  assert.deepEqual(await sessions.send('cx-5', { message: 'Again.' }), { delivered: 'new_turn', turn_id: 'turn-2' })
  assert.deepEqual([(await sent('thread/resume')).map((p) => p.threadId), sessions.report('cx-5')?.state], [['thr-arch'], 'running'])
  // Archived since the check: the resume says so. A live thread/deleted ends a running turn.
  await client.request('fake/threads', { archived: ['thr-old'] })
  await assert.rejects(sessions.send('cx-2', { message: 'x' }), code('archived'))
  await note('thread/archived', { threadId: 'thr-arch' })
  await note('thread/deleted', { threadId: 'thr-1' })
  await sleep(50)
  assert.deepEqual(['cx-2', 'cx-5', 'cx-6'].map((id) => sessions.report(id)?.mark), ['archived', 'archived', 'deleted'])
  assert.equal(sessions.report('cx-6')?.state, 'interrupted')
  assert.deepEqual(events.filter((e) => e.type === 'session.marked').map((e) => [e.session_id, e.mark]),
    [['cx-4', 'deleted'], ['cx-5', 'archived'], ['cx-5', null], ['cx-2', 'archived'], ['cx-5', 'archived'], ['cx-6', 'deleted']])
  const summary = saved.get('cx-6')
  assert.deepEqual([summary?.version, summary?.thread_id, summary?.mark, summary?.state, summary?.command_count, summary?.ended_at !== null], [1, 'thr-1', 'deleted', 'interrupted', 0, true])
  assert.equal(saved.get('cx-4')?.mark, 'deleted')
})

const GOAL = { objective: 'Finish the migration and keep tests green', token_budget: 40_000 }
const goalOf = (status: string, extra: object = {}) => ({ objective: GOAL.objective, status, token_budget: 40_000, tokens_used: 0, time_used_s: 0, ...extra })

test('a goal on start is set paused before the first turn and active once it runs, both with origin user', async (t) => {
  const { sessions, client } = setup(t)
  assert.deepEqual((await sessions.start({ ...task, goal: GOAL })).goal, goalOf('active'))
  const { messages } = await client.request<{ messages: { method?: string; params?: Record<string, unknown> }[] }>('fake/received')
  const calls = messages.filter((m) => m.method?.startsWith('thread/') || m.method === 'turn/start').map((m) => [m.method, m.params?.status])
  assert.deepEqual(calls, [['thread/start', undefined], ['thread/goal/set', 'paused'], ['turn/start', undefined], ['thread/goal/set', 'active']])
  const [paused, active] = messages.filter((m) => m.method === 'thread/goal/set').map((m) => m.params)
  assert.deepEqual(paused, { threadId: 'thr-1', origin: 'user', objective: GOAL.objective, status: 'paused', tokenBudget: 40_000 })
  assert.deepEqual(active, { threadId: 'thr-1', origin: 'user', status: 'active' })
})

test('send sets a goal around its new turn, steers with one, and null clears it', async (t) => {
  const { sessions, note, sent } = setup(t)
  assert.equal((await sessions.start(task)).goal, null)
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-1') })
  await sessions.send('cx-1', { message: 'Next part.', goal: { objective: 'Ship it' } })
  assert.deepEqual((await sent('thread/goal/set')).map((p) => [p.objective, p.status, p.tokenBudget]), [['Ship it', 'paused', null], [undefined, 'active', undefined]])
  assert.equal(sessions.report('cx-1')?.goal?.status, 'active')
  assert.equal((await sessions.send('cx-1', { message: 'Stop at the docs.', goal: null })).delivered, 'steered')
  assert.deepEqual([await sent('thread/goal/clear'), sessions.report('cx-1')?.goal], [[{ threadId: 'thr-1', origin: 'user' }], null])
})

test('with the goal active a completed turn is a step: the session runs on, follows Codex\'s own turns, and ends when the goal stops or none comes', async (t) => {
  const saved = new Map<string, SessionSummary>()
  const { sessions, events, note, sent } = setup(t, { goalGraceMs: 100, saveSummary: (id, summary) => void saved.set(id, summary) })
  await sessions.start({ ...task, goal: GOAL })
  const progress = { threadId: 'thr-1', objective: GOAL.objective, status: 'active', tokenBudget: 40_000, tokensUsed: 1200, timeUsedSeconds: 30, createdAt: 1, updatedAt: 2 }
  await note('thread/goal/updated', { threadId: 'thr-1', turnId: 'turn-1', goal: progress })
  assert.deepEqual(sessions.report('cx-1')?.goal, goalOf('active', { tokens_used: 1200, time_used_s: 30 }))
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-1') })
  assert.deepEqual([sessions.report('cx-1')?.state, sessions.health().running], ['running', 1])
  await note('turn/started', { threadId: 'thr-1', turn: { id: 'turn-7', status: 'inProgress', items: [], error: null } })
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-7') })
  await note('thread/goal/updated', { threadId: 'thr-1', turnId: 'turn-7', goal: { ...progress, status: 'complete' } })
  assert.deepEqual([sessions.report('cx-1')?.state, sessions.report('cx-1')?.turn_id], ['completed', 'turn-7'])
  assert.deepEqual(events.filter((e) => e.type.startsWith('turn.')).map((e) => [e.type, e.turn_id]), [['turn.started', 'turn-1'], ['turn.started', 'turn-7'], ['turn.completed', 'turn-7']])
  assert.equal(saved.get('cx-1')?.goal?.status, 'complete')

  // Active again and no next turn: the session ends after the grace. stop pauses an active goal first.
  await sessions.send('cx-1', { message: 'One more.', goal: GOAL })
  await note('turn/completed', { threadId: 'thr-1', turn: ended('turn-2') })
  await sleep(150)
  assert.equal(sessions.report('cx-1')?.state, 'completed')
  await sessions.send('cx-1', { message: 'And again.', goal: GOAL })
  await sessions.stop('cx-1')
  assert.deepEqual([(await sent('thread/goal/set')).at(-1)?.status, sessions.report('cx-1')?.goal?.status], ['paused', 'paused'])
})

test('summary.json and a restore keep the goal', async (t) => {
  const saved = new Map<string, SessionSummary>()
  const { sessions } = setup(t, { saveSummary: (id, summary) => void saved.set(id, summary) })
  await sessions.start({ ...task, goal: GOAL })
  const summary = saved.get('cx-1')!
  assert.deepEqual(summary.goal, goalOf('active'))
  const later = setup(t).sessions
  assert.equal(later.restore(summary, true), 'cx-1')
  assert.deepEqual(later.report('cx-1')?.goal, goalOf('active'))
})
