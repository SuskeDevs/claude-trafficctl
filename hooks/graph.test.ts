import type { AgentInfo, AgentSpawnInput } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { Graph } from '../types'
import { bootBridge, CORE } from './fake-bridge'
import { EMPTY_GRAPH, reduceAgentList, reduceAgentReport, reduceAgentSpawn, reduceAgentTurnStart, reduceBridgeEvents, reduceSnapshot, reduceTurnComplete } from './graph'

const T = 1_000
const spawned = (agentId: string, parentAgentId?: string, extra: Partial<AgentSpawnInput> = {}) =>
  ({ agentId, parentAgentId, description: `task ${agentId}`, subagentType: 'general-purpose', model: 'claude-x', ...extra })
const info = (id: string, status: string, extra: object = {}) => ({
  id, status, description: 'd', type: 'Explore', label: 'd', startTime: T, cwd: '/work/repo', tokenCount: 0, kind: 'local_agent', ...extra,
}) as unknown as AgentInfo
const events = (g: Graph, list: object[], now = T) => reduceBridgeEvents(g, list.map((e, i) => ({ seq: g.seq + i + 1, session_id: 'cx-1', ...e, type: String((e as { type: string }).type) })), now)
const node = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)
const tree = (g: Graph) => g.nodes.map((n) => `${n.id}<${n.parentId ?? ''} ${n.kind} ${n.status}`)
const started = (thread: string, owner: string, session = 'cx-1') =>
  ({ type: 'session.started', session_id: session, thread_id: thread, owner, name: null, model: 'gpt-x', effort: 'low', cwd: '/work/repo' })
const sub = (thread: string, parent: string, nickname = 'helper') =>
  ({ type: 'thread.started', thread_id: thread, parent_thread_id: parent, nickname, role: null, model: 'gpt-x', effort: 'low' })

test('a Codex session a subagent started hangs under that subagent, and its Codex subagent under the session', () => {
  let g = reduceAgentSpawn(EMPTY_GRAPH, spawned('a1'), T)
  g = events(g, [started('t-root', 'a1'), sub('t-sub', 't-root')])
  expect(tree(g)).toEqual(['main< main idle', 'a:a1<main claude working', 'c:t-root<a:a1 codex queued', 'c:t-sub<c:t-root codex-sub queued'])
  expect(node(g, 'c:t-root')).toMatchObject({ sessionId: 'cx-1', owner: 'a1', label: 'cx-1', model: 'gpt-x', effort: 'low', cwd: '/work/repo' })
})

test('a hand-over moves the session under its new owner, and to main', () => {
  let g = reduceAgentSpawn(reduceAgentSpawn(EMPTY_GRAPH, spawned('a1'), T), spawned('a2', 'a1'), T)
  g = events(g, [started('t-root', 'a2')])
  expect(node(g, 'c:t-root')?.parentId).toBe('a:a2')
  g = events(g, [{ type: 'session.owner', from: 'a2', to: 'a1' }])
  expect(node(g, 'c:t-root')).toMatchObject({ parentId: 'a:a1', owner: 'a1' })
  g = events(g, [{ type: 'session.owner', from: 'a1', to: 'main' }])
  expect(node(g, 'c:t-root')?.parentId).toBe('main')
})

test('a workflow agent is kind workflow, untouched by the agent list, and ends with its turn', () => {
  let g = reduceAgentSpawn(EMPTY_GRAPH, spawned('w1', undefined, { workflow: { runId: 'wf_1', agentIndex: 1 } }), T)
  g = reduceAgentSpawn(g, spawned('w2', undefined, { workflow: { runId: 'wf_1', agentIndex: 2 } }), T)
  expect(node(g, 'a:w1')).toMatchObject({ kind: 'workflow', parentId: 'main', status: 'working', label: 'task w1' })
  expect(reduceAgentList(g, [], T)).toBe(g)
  g = reduceTurnComplete(reduceTurnComplete(g, { agentId: 'w1', reason: 'answer' }, T + 5), { agentId: 'w2', reason: 'aborted' }, T + 5)
  expect([node(g, 'a:w1'), node(g, 'a:w2')].map((n) => [n?.status, n?.endedAt])).toEqual([['done', T + 5], ['stopped', T + 5]])
})

test('a thread outside the sessions never appears', () => {
  const g = events(EMPTY_GRAPH, [
    sub('t-other', 't-unknown'), { type: 'thread.status', thread_id: 't-other', status: 'active', flags: [] },
    { type: 'tokens', thread_id: 't-other', total: 5 }, { type: 'turn.started', thread_id: 't-x' },
  ])
  expect([g.nodes, g.seq]).toEqual([EMPTY_GRAPH.nodes, 4])
})

test('the status mapping of plan 10, for Claude agents and Codex threads', () => {
  const claude = ['pending', 'running', 'waiting', 'idle', 'completed', 'failed', 'killed']
  const listed = reduceAgentList(EMPTY_GRAPH, claude.map((status, i) => info(`a${i}`, status)), T)
  expect(listed.nodes.slice(1).map((n) => n.status)).toEqual(['queued', 'working', 'waiting', 'idle', 'done', 'failed', 'stopped'])
  const reported = (['completed', 'failed', 'stopped'] as const).map((status) => reduceAgentReport(listed, { agentId: 'a1', subagentType: 'Explore', status }, T))
  expect(reported.map((g) => node(g, 'a:a1')?.status)).toEqual(['done', 'failed', 'stopped'])

  const status = (flags: string[], kind = 'active') => ({ type: 'thread.status', thread_id: 't-root', status: kind, flags })
  const turn = (end: string) => ({ type: 'turn.completed', thread_id: 't-root', status: end })
  const cases: [object[], string][] = [
    [[status([])], 'working'], [[status(['waitingOnApproval'])], 'needs-approval'], [[status(['waitingOnUserInput'])], 'needs-answer'],
    [[status([], 'idle')], 'working'], [[turn('completed')], 'done'], [[turn('failed')], 'failed'], [[status([], 'systemError')], 'failed'],
    [[turn('interrupted')], 'stopped'], [[{ type: 'session.closed' }], 'stopped'], [[turn('completed'), { type: 'session.closed' }], 'done'],
  ]
  const root = (list: object[]) => node(events(EMPTY_GRAPH, [started('t-root', 'main'), { type: 'turn.started', thread_id: 't-root' }, ...list]), 'c:t-root')?.status
  expect(cases.map(([list]) => root(list))).toEqual(cases.map(([, mapped]) => mapped))
})

test('a report\'s end status holds while the list still shows the agent running or idle; a new turn, or a later start, opens it again', () => {
  let g = reduceAgentList(reduceAgentSpawn(EMPTY_GRAPH, spawned('a1'), T), [info('a1', 'running')], T)
  g = reduceAgentReport(g, { agentId: 'a1', subagentType: 'general-purpose', status: 'completed' }, T + 10)
  expect(node(g, 'a:a1')).toMatchObject({ status: 'done', reportedAt: T + 10, endedAt: T + 10 })
  // A finished background agent stays listed: running a moment more, then idle. Its other fields still update.
  for (const status of ['running', 'idle', 'waiting', 'pending']) {
    g = reduceAgentList(g, [info('a1', status, { tokenCount: 900 })], T + 20)
    expect(node(g, 'a:a1')).toMatchObject({ status: 'done', endedAt: T + 10, tokens: 900 })
  }
  // A turn in its loop opens it again: working, and the list's status counts once more.
  const reopened = reduceAgentTurnStart(g, 'a1')
  expect([node(reopened, 'a:a1')?.status, node(reopened, 'a:a1')?.reportedAt, node(reopened, 'a:a1')?.endedAt]).toEqual(['working', undefined, undefined])
  expect(node(reduceAgentList(reopened, [info('a1', 'idle')], T + 30), 'a:a1')?.status).toBe('idle')
  // A turn start for an agent never reported, or for one not on the graph, changes nothing.
  expect([reduceAgentTurnStart(reopened, 'a1'), reduceAgentTurnStart(g, 'a9')]).toEqual([reopened, g])
  // The list showing it running with a start after the report opens it too; one with the old start does not.
  expect(node(reduceAgentList(g, [info('a1', 'running', { startTime: T + 5 })], T + 40), 'a:a1')?.status).toBe('done')
  const later = node(reduceAgentList(g, [info('a1', 'running', { startTime: T + 50 })], T + 60), 'a:a1')
  expect([later?.status, later?.reportedAt]).toEqual(['working', undefined])
  // A failed or stopped report holds the same way.
  const failed = reduceAgentReport(reopened, { agentId: 'a1', subagentType: 'general-purpose', status: 'failed' }, T + 70)
  expect(node(reduceAgentList(failed, [info('a1', 'running')], T + 80), 'a:a1')?.status).toBe('failed')
})

// The bridge's events for live run d (plan 4.5, fixture live-d-subagent.jsonl), as its
// sessions module emits them for that fixture, with made-up ids and texts shortened.
const RUN_D = [
  started('t-root', 'main'), { type: 'turn.started', thread_id: 't-root', turn_id: 'u-1' },
  { type: 'thread.status', thread_id: 't-root', status: 'active', flags: [] },
  { type: 'activity', thread_id: 't-root', text: 'I will ask one subagent to list the files.' }, sub('t-sub', 't-root', 'list_files'),
  { type: 'thread.status', thread_id: 't-sub', status: 'idle', flags: [] }, { type: 'thread.status', thread_id: 't-sub', status: 'active', flags: [] },
  { type: 'turn.started', thread_id: 't-sub', turn_id: 'u-2' }, { type: 'activity', thread_id: 't-root', text: 'subagents: wait' },
  { type: 'activity', thread_id: 't-sub', text: 'I will list the top-level files.' }, { type: 'activity', thread_id: 't-sub', text: 'running: find . -type f' },
  { type: 'tokens', thread_id: 't-sub', total: 38_886, context_window: 475_000 }, { type: 'thread.status', thread_id: 't-sub', status: 'idle', flags: [] },
  { type: 'turn.completed', thread_id: 't-sub', turn_id: 'u-2', status: 'completed', inferred: false, error: null },
  { type: 'tokens', thread_id: 't-root', total: 53_726, context_window: 475_000 }, { type: 'thread.status', thread_id: 't-root', status: 'idle', flags: [] },
  { type: 'turn.completed', thread_id: 't-root', turn_id: 'u-1', status: 'completed', inferred: false, error: null },
]

test('a replay of live run d gives main, the Codex session and its subagent', () => {
  const midway = events(EMPTY_GRAPH, RUN_D.slice(0, 11))
  expect(tree(midway)).toEqual(['main< main idle', 'c:t-root<main codex working', 'c:t-sub<c:t-root codex-sub working'])
  expect(node(midway, 'c:t-sub')?.activity).toBe('running: find . -type f')
  const g = events(EMPTY_GRAPH, RUN_D, T + 9)
  expect(tree(g)).toEqual(['main< main idle', 'c:t-root<main codex done', 'c:t-sub<c:t-root codex-sub done'])
  expect([node(g, 'c:t-root')?.tokens, node(g, 'c:t-sub')?.tokens, node(g, 'c:t-sub')?.label, g.seq]).toEqual([53_726, 38_886, 'list_files', 17])
  expect(events(g, [])).toBe(g)
  expect(reduceBridgeEvents(g, [{ seq: 3, type: 'session.closed', session_id: 'cx-1' }], T)).toBe(g) // already folded in
})

test('a snapshot rebuilds the Codex part; a session the bridge no longer lists stops', () => {
  const before = events(EMPTY_GRAPH, [started('t-gone', 'main', 'cx-9'), { type: 'turn.started', thread_id: 't-gone' }])
  const session = {
    session_id: 'cx-1', thread_id: 't-root', name: 'auth', owner: 'a7', state: 'needs_approval', model: 'gpt-x', effort: 'high', cwd: '/work/repo',
    last_activity: 'running: npm test', tokens: { total: 900, context_window: 1000 },
    subagents: [{ thread_id: 't-sub', nickname: 'checker', role: null, state: 'running', model: 'gpt-x', effort: 'low' }],
  }
  const approvals = [{ approval_id: 'ap-1', session_id: 'cx-1', thread_id: 't-sub' }]
  let g = reduceSnapshot(before, { seq: 42, codex: { state: 'ready', usedPercent: 12 }, sessions: [session], approvals }, T)
  expect(tree(g)).toEqual(['main< main idle', 'c:t-gone<main codex stopped', 'c:t-root<main codex needs-approval', 'c:t-sub<c:t-root codex-sub working'])
  expect(g).toMatchObject({ seq: 42, codex: 'ready', usedPercent: 12, approvals: [{ id: 'ap-1', nodeId: 'c:t-sub' }] })
  expect([node(g, 'c:t-sub')?.approvals, node(g, 'c:t-root')?.label, node(g, 'c:t-root')?.tokens]).toEqual([1, 'auth', 900])
  // The owner's node comes with the agent list, and the session moves under it.
  g = reduceAgentList(g, [info('a7', 'running')], T)
  expect(node(g, 'c:t-root')?.parentId).toBe('a:a7')
  g = events(g, [{ type: 'approval.closed', approval_id: 'ap-1' }])
  expect([g.approvals, node(g, 'c:t-sub')?.approvals]).toEqual([[], 0])
})

const spawn = ($: Engine) => $.agent.spawn({
  tool_use_id: 't', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
})

function watch(on: Parameters<typeof bootBridge>[1]) {
  const writes: Graph[] = []
  on('state.set', (_, e, next) => {
    if (e.key === 'graph') writes.push((e.value as { value: Graph }).value)
    return next(e)
  })
  return writes
}

test('the graph is written at most twice a second, and the later write holds every change', async ($, on) => {
  const writes = watch(on)
  const b = await bootBridge($, on)
  await b.clock.advance(1000)
  writes.length = 0
  b.emit([started('t-root', 'main')])
  await b.clock.settle()
  for (let i = 1; i <= 5; i++) {
    b.emit([{ type: 'tokens', session_id: 'cx-1', thread_id: 't-root', total: i * 100 }])
    await b.clock.advance(50)
  }
  expect(writes.map((g) => node(g, 'c:t-root')?.tokens ?? 'none')).toEqual(['none'])
  await b.clock.advance(250)
  expect(writes.map((g) => node(g, 'c:t-root')?.tokens ?? 'none')).toEqual(['none', 500])
})

test('the agent list is read every 2 s while a Claude agent runs, and no more once none does', async ($, on) => {
  let list = [info('a1', 'running', { tokenCount: 1200, model: 'claude-x', effort: 'high', contextWindowSize: 200_000 })]
  let reads = 0
  on('agent.list', () => ((reads += 1), { value: list }))
  const writes = watch(on)
  const b = await bootBridge($, on)
  await spawn($)
  await b.clock.advance(1999)
  expect(reads).toBe(0)
  await b.clock.advance(501)
  expect([reads, node(writes.at(-1)!, 'a:a1')]).toMatchObject([1, { status: 'working', tokens: 1200, model: 'claude-x', effort: 'high', contextWindow: 200_000 }])
  list = [info('a1', 'completed', { tokenCount: 1500 })]
  await b.clock.advance(1500)
  await b.clock.advance(10_000)
  expect([reads, node(writes.at(-1)!, 'a:a1')?.status]).toEqual([2, 'done'])
})

test('live: after an agent\'s report the poll cannot flip its node back; its next turn starts it again', async ($, on) => {
  const list = [info('a1', 'running')]
  on('agent.list', () => ({ value: list }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const writes = watch(on)
  const b = await bootBridge($, on)
  await spawn($)
  await b.clock.advance(2500)
  expect(node(writes.at(-1)!, 'a:a1')?.status).toBe('working')
  await $.agent.report({ agentId: 'a1', subagentType: 'general-purpose', provider: CORE, status: 'completed', text: 'report' })
  await b.clock.advance(10_000)
  expect(node(writes.at(-1)!, 'a:a1')?.status).toBe('done')
  // Resumed: a turn starts in its loop, and the poll runs again.
  await $.turn.start({ text: 'more', turnId: 'u-9', agentId: 'a1' })
  list[0] = info('a1', 'running', { tokenCount: 4000 })
  await b.clock.advance(2500)
  expect(node(writes.at(-1)!, 'a:a1')).toMatchObject({ status: 'working', tokens: 4000 })
})

test('after /clear, an agent-list poll scheduled before it adds nothing back to the reset graph', async ($, on) => {
  let reads = 0
  let list = [info('a1', 'running')]
  on('agent.list', () => ((reads += 1), { value: list }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  const writes = watch(on)
  const b = await bootBridge($, on)
  await spawn($)
  await b.clock.advance(1000)
  await $.session.end({ reason: 'clear', sessionId: 'feedc0ffee00-wait', resume: { id: 'feedc0ffee00-wait' } })
  await b.clock.advance(10_000)
  expect([reads, writes.at(-1)?.nodes.map((n) => n.id)]).toEqual([0, ['main']])
  // A spawn in the new conversation starts the poll again.
  list = [info('a2', 'running')]
  await spawn($)
  await b.clock.advance(2500)
  expect([reads, writes.at(-1)?.nodes.map((n) => n.id)]).toEqual([1, ['main', 'a:a2']])
})

test('a Claude agent is labelled by its name, else its task, which stays whole; on the session effort it shows its last request\'s', () => {
  let g = reduceAgentSpawn(EMPTY_GRAPH, spawned('a1', undefined, { name: 'planner', description: 'Plan two Codex workstreams' }), T)
  g = reduceAgentSpawn(g, spawned('a2', undefined, { description: 'Workstream A: rate limiter' }), T)
  expect([node(g, 'a:a1'), node(g, 'a:a2')].map((n) => [n?.label, n?.task])).toEqual([['planner', 'Plan two Codex workstreams'], ['Workstream A: rate limiter', 'Workstream A: rate limiter']])
  const listed = [info('a2', 'running', { description: 'Workstream A: rate limiter', model: 'claude-opus-5-5', lastRequest: { at: T, model: 'claude-opus-5-5', effort: 'high' } })]
  g = reduceAgentList(g, listed, T)
  expect(node(g, 'a:a2')).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', label: 'Workstream A: rate limiter' })
  expect(reduceAgentList(g, listed, T + 500)).toBe(g)
})

test('main takes the model and effort of its own model requests; an agent\'s request and an unchanged one write nothing', async ($, on) => {
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  const writes = watch(on)
  const b = await bootBridge($, on)
  const step = async (extra: object) => {
    for await (const chunk of $.turn.step({ turnId: 'u-1', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 1, ...extra })) void chunk
  }
  await step({ agentId: 'a1', model: 'claude-haiku-5-5', effort: 'low' })
  await b.clock.advance(1000)
  const before = writes.length
  await step({})
  await b.clock.advance(1000)
  expect([writes.length - before, node(writes.at(-1)!, 'main')]).toMatchObject([1, { model: 'claude-opus-5-5', effort: 'high' }])
  await step({ index: 1 })
  await b.clock.advance(1000)
  expect(writes.length - before).toBe(1)
})

test('while the pane is shown the graph is written at most every 200 ms and the agent list read every 500 ms; hidden, every 2 s', async ($, on) => {
  let shown = true
  let reads = 0
  on('ui.panes', () => ({ value: [{ id: 'swarm', title: 'Swarm', isShown: shown, isFocused: false, isPlaced: true }] }))
  on('agent.list', () => ((reads += 1), { value: [info('a1', 'running')] }))
  const writes = watch(on)
  const b = await bootBridge($, on)
  await b.clock.advance(1000)
  b.emit([started('t-root', 'main')])
  await b.clock.settle()
  writes.length = 0
  for (let i = 1; i <= 3; i++) {
    b.emit([{ type: 'tokens', session_id: 'cx-1', thread_id: 't-root', total: i * 100 }])
    await b.clock.advance(50)
  }
  expect(writes.map((g) => node(g, 'c:t-root')?.tokens ?? 'none')).toEqual([])
  await b.clock.advance(50)
  expect(writes.map((g) => node(g, 'c:t-root')?.tokens ?? 'none')).toEqual([300])

  await spawn($)
  await b.clock.advance(499)
  expect(reads).toBe(0)
  await b.clock.advance(1)
  const written = writes.length // the first read changes the agent's role and folder
  await b.clock.advance(500)
  expect([reads, writes.length]).toEqual([2, written]) // the same list again writes nothing
  shown = false
  await b.clock.advance(500) // the read scheduled while shown
  await b.clock.advance(1999)
  expect(reads).toBe(3)
  await b.clock.advance(1)
  expect([reads, writes.length]).toEqual([4, written])
})
