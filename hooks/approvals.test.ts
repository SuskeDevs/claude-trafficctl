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
