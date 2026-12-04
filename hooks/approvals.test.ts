import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { agentTree, restoreAgentTree } from './agents'
import { bootBridge, CORE, posts, use } from './fake-bridge'

const AP = {
  approval_id: 'ap-1', session_id: 'cx-1', owner: 'a1', from_subagent: 'worker', kind: 'file_change', command: null, cwd: null,
  reason: null, files: [{ path: 'src/a.ts', kind: 'update' }], questions: [], decisions: ['approve', 'deny', 'escalate'], age_s: 0,
}
const opened = (a: object) => ({ type: 'approval.opened', ...a })
const spawn = ($: Engine, parentAgentId?: string) => $.agent.spawn({
  tool_use_id: 't', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
  ...(parentAgentId === undefined ? {} : { parentAgentId }),
})
const report = async ($: Engine, agentId: string, parentAgentId: string | undefined, status: 'completed' | 'failed' | 'stopped') =>
  (await $.agent.report({ agentId, ...(parentAgentId ? { parentAgentId } : {}), subagentType: 'general-purpose', provider: CORE, status, text: 'report' })).text

test('an approval left unanswered approvalSeconds is put to the person once, with a notification', { options: { approvalSeconds: 30 } }, async ($, on) => {
  const b = await bootBridge($, on)
  let open = [AP]
  b.routes['GET /status'] = () => ({ sessions: [], approvals: open })
  b.routes['POST /approvals/ap-1/answer'] = () => (open = [], { approval_id: 'ap-1', applied: 'accept', by: 'person' })

  b.emit([opened(AP)])
  await b.clock.settle()
  await b.clock.advance(29_000)
  expect(b.asked).toEqual([])
  b.person.push('Approve')
  await b.clock.advance(1000)
  expect(b.asked).toEqual(['Codex session cx-1 (its subagent worker) asks to change src/a.ts. Its agent has not answered in 30 s. Allow it?'])
  expect(b.notified).toEqual(['Codex session cx-1 is waiting for your decision.'])
  expect(posts(b, '/approvals/ap-1/answer')).toEqual([{ caller: 'main', decision: 'approve', reason: 'the person approved it', by: 'person' }])
  await b.clock.advance(600_000)
  expect(b.asked).toHaveLength(1)
})

test('no dialog for an approval answered first; a dismissed one stays open and is not asked again', async ($, on) => {
  const b = await bootBridge($, on)
  const second = { ...AP, approval_id: 'ap-2', age_s: 100 }
  b.routes['GET /status'] = () => ({ sessions: [], approvals: [second] })

  b.emit([opened(AP)])
  await b.clock.advance(60_000)
  b.emit([{ type: 'approval.closed', approval_id: 'ap-1', how: 'answered' }, opened(second)])
  await b.clock.settle()
  b.person.push(null)
  // ap-2 was 100 s old when it arrived, so its 120 s are up 20 s later.
  await b.clock.advance(20_000)
  expect(b.asked).toEqual([expect.stringContaining('Codex session cx-1')])
  expect(b.logs).toContainEqual(expect.stringContaining('ap-2 stays open'))
  await b.clock.advance(600_000)
  expect(b.asked).toHaveLength(1)
  expect(posts(b, '/approvals/ap-1/answer')).toEqual([])
  expect(posts(b, '/approvals/ap-2/answer')).toEqual([])
})

test('after a reload snapshot, an approval already open 100 s is put to the person 20 s later', async ($, on) => {
  const b = await bootBridge($, on, { approvals: [{ ...AP, age_s: 100 }] })
  b.routes['GET /status'] = () => ({ sessions: [], approvals: [AP] })
  b.routes['POST /approvals/ap-1/answer'] = () => ({ approval_id: 'ap-1', applied: 'decline', by: 'person' })

  await b.clock.advance(19_000)
  expect(b.asked).toEqual([])
  b.person.push('Deny')
  await b.clock.advance(1000)
  expect(b.asked).toEqual([expect.stringContaining('Its agent has not answered in 120 s.')])
  expect(posts(b, '/approvals/ap-1/answer')).toEqual([{ caller: 'main', decision: 'deny', reason: 'the person declined it', by: 'person' }])
})

test('once the snapshot shows the bridge up, the agent tree is posted on each spawn with no tool call first', async ($, on) => {
  const b = await bootBridge($, on)

  await spawn($)
  expect(posts(b, '/agents')).toEqual([{ agents: [{ id: 'a1', parentId: null }] }])
  await use($, 'status')
  await spawn($, 'a1')
  expect(posts(b, '/agents')).toEqual([
    { agents: [{ id: 'a1', parentId: null }] },
    { agents: [{ id: 'a1', parentId: null }, { id: 'a2', parentId: 'a1' }] },
  ])
})

test('an agent that ends hands its open sessions to its parent, or main, and its report says so', async ($, on) => {
  const b = await bootBridge($, on)
  const owned: Record<string, string[]> = { a1: ['cx-1'], a2: ['cx-1'], a3: ['cx-2'] }
  b.routes['POST /owners/transfer'] = (body) => ({ moved: owned[String(body.from)] ?? [], approvals: body.from === 'a2' ? ['ap-1'] : [] })
  await use($, 'status')
  for (const parent of [undefined, 'a1', 'a1', 'a1']) await spawn($, parent)

  expect(await report($, 'a2', 'a1', 'failed')).toBe('report\n\nCodex sessions now yours, because this agent ended with them open: cx-1 ' +
    '(open approvals: ap-1). Check them with the status tool.')
  expect(await report($, 'a1', undefined, 'completed')).toBe('report\n\nCodex sessions now yours, because this agent ended with them open: cx-1. ' +
    'Check them with the status tool.')
  // a1 has ended, so what its children own goes up to main; a4 owned nothing, so its report is unchanged.
  expect(await report($, 'a3', 'a1', 'stopped')).toContain('report\n\nCodex sessions now yours, because this agent ended with them open: cx-2.')
  expect(await report($, 'a4', 'a1', 'completed')).toBe('report')
  expect(posts(b, '/owners/transfer')).toEqual([{ from: 'a2', to: 'a1' }, { from: 'a1', to: 'main' }, { from: 'a3', to: 'main' }, { from: 'a4', to: 'main' }])
})

test('after a reload the snapshot\'s tree is restored before the bridge is noted up, so a spawn posts the old agents with the new', async ($, on) => {
  const b = await bootBridge($, on, { agents: [{ id: 'old1', parentId: null }] })
  expect(posts(b, '/agents')).toEqual([])
  await spawn($, 'old1')
  expect(posts(b, '/agents')).toEqual([{ agents: [{ id: 'old1', parentId: null }, { id: 'a1', parentId: 'old1' }] }])
})

// A test file holds its own copy of agents.ts, one with no tree yet, as the module after a reload is.
test('after a reload the tree comes back from the snapshot, and agents known here keep their place', () => {
  const tree = [{ id: 'old1', parentId: null }, { id: 'old2', parentId: 'old1' }]
  expect(restoreAgentTree(undefined)).toBe(false)
  expect(restoreAgentTree([...tree, { id: 7 }, 'junk', null])).toBe(true) // the bridge's own tree: nothing to post
  expect(agentTree()).toEqual(tree)
  expect(restoreAgentTree([{ id: 'old2', parentId: null }, { id: 'old3', parentId: 'old2' }])).toBe(false)
  expect(agentTree()).toEqual([...tree, { id: 'old3', parentId: 'old2' }])
})

test('open approvals head the pane and its buttons answer as the person; /trafficctl approvals lists them, or says none is open', async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  const b = await bootBridge($, on)
  const offered = { ...AP, approval_id: 'ap-2', session_id: 'cx-2', owner: 'main', from_subagent: null, kind: 'command', command: 'npm test', cwd: '/home/u/repo', files: [],
    reason: 'Run the tests.', decisions: ['approve', 'approve_for_session', 'deny', 'escalate'], age_s: 125 }
  let open: object[] = [AP, offered]
  b.routes['GET /status'] = () => ({ sessions: [], approvals: open })
  for (const id of ['ap-1', 'ap-2']) b.routes[`POST /approvals/${id}/answer`] = (body) => ({ approval_id: id, applied: body.decision === 'deny' ? 'decline' : 'accept' })
  b.emit(['cx-1', 'cx-2'].flatMap((session, i) => [
    { type: 'session.started', session_id: session, thread_id: `t${i + 1}`, owner: 'main', name: session },
    { type: 'approval.opened', session_id: session, thread_id: `t${i + 1}`, approval_id: `ap-${i + 1}` },
  ]))
  await b.clock.advance(500)
  const ui = await $.ui.mount({ plugin: 'trafficctl', surface: 'terminal', component: 'Pane', requestId: 'swarm',
    props: { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} } })
  const texts = (await ui.findAll({ type: 'Text' })).map((t) => t.text)
  expect(texts.slice(texts.indexOf('Approvals (2)'), texts.indexOf('Approvals (2)') + 5)).toEqual([
    'Approvals (2)', 'Codex session cx-1 (its subagent worker) asks to change src/a.ts.', 'Owned by a1 · waiting under 1m',
    'Codex session cx-2 asks to run `npm test` in /home/u/repo. Codex\'s reason: Run the tests.', 'Owned by main · waiting 2m',
  ])
  // Approve for session only where Codex offers it.
  expect((await ui.findAll({ type: 'Button' })).map((x) => x.key).filter((key) => key?.includes(':ap-'))).toEqual(['approve:ap-1', 'deny:ap-1', 'approve:ap-2', 'session:ap-2', 'deny:ap-2'])
  for (const key of ['approve:ap-1', 'session:ap-2', 'deny:ap-2']) await ui.press({ key })
  const by = (decision: string, reason: string) => ({ caller: 'main', decision, reason, by: 'person' })
  expect([posts(b, '/approvals/ap-1/answer'), posts(b, '/approvals/ap-2/answer')]).toEqual([
    [by('approve', 'the person approved it')], [by('approve_for_session', 'the person approved it for this session'), by('deny', 'the person declined it')],
  ])
  expect(toasts).toEqual(['Answered ap-1 of cx-1: accept.', 'Answered ap-2 of cx-2: accept.', 'Answered ap-2 of cx-2: decline.'])

  const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
  const listed = async () => (await $.command.run({ command: 'trafficctl', args: 'approvals', ...TYPED })).text
  expect((await listed())?.split('\n')).toEqual([
    '2 Codex approvals open, at the top of the Swarm pane, where its buttons answer as you.',
    '- ap-1, owner a1, waiting 0 s: Codex session cx-1 (its subagent worker) asks to change src/a.ts.',
    '- ap-2, owner main, waiting 125 s: Codex session cx-2 asks to run `npm test` in /home/u/repo. Codex\'s reason: Run the tests.',
    'Opened the Swarm pane.',
  ])
  open = []
  b.emit(['ap-1', 'ap-2'].map((id) => ({ type: 'approval.closed', approval_id: id })))
  await b.clock.advance(500)
  expect([await listed(), (await ui.findAll({ type: 'Text' })).some((t) => t.text.startsWith('Approvals'))]).toEqual(['No Codex approval is open.', false])
  await ui.unmount()
})
