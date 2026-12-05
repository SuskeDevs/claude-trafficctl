import type { AgentInfo, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { bootBridge, use } from './fake-bridge'

// The test hooks stand for the agent list and the delivery of $.session.send.
// Each test has owners, sessions and approvals of its own.

const started = (n: number, owner: string) => ({ type: 'session.started', session_id: `cx-${n}`, thread_id: `thr-${n}`, owner, name: `job-${n}` })
const approval = (id: string, n: number, owner: string, fields: object = {}) => ({
  type: 'approval.opened', approval_id: id, session_id: `cx-${n}`, thread_id: `thr-${n}`, owner, from_subagent: null, kind: 'command', command: 'pnpm test',
  cwd: '/home/u/repo', reason: null, files: [], questions: [], decisions: ['approve', 'deny', 'escalate'], age_s: 0, ...fields,
})
const turnEnd = (n: number, status: string, thread = `thr-${n}`) => ({ type: 'turn.completed', session_id: `cx-${n}`, thread_id: thread, turn_id: `t-${n}`, status })
const asks = (id: string, n: number) => `trafficctl: cx-${n} (job-${n}) waits on approval ${id}: run pnpm test. Answer it with the answer tool from your plan, or escalate.`
const DONE = 'finished its turn. Read the result with status or wait.'

function agents(on: On, listed: Partial<AgentInfo>[]) {
  const w = { listed, sent: [] as { to: string; text: string }[], delivered: true }
  on('agent.list', () => ({ value: w.listed as AgentInfo[] }))
  on('session.send', (_, e) => (w.sent.push({ to: e.to, text: e.text }), w.delivered ? { isDelivered: true as const } : { isDelivered: false as const, reason: 'gone' }))
  return w
}

test('a busy subagent owner is nudged once for an approval, and the person is still asked at approvalSeconds', async ($, on) => {
  const w = agents(on, [{ id: 'a1', status: 'running' }])
  const b = await bootBridge($, on)
  b.routes['GET /status'] = () => ({ sessions: [], approvals: [approval('ap-11', 11, 'a1')] })
  b.person.push(null)

  b.emit([started(11, 'a1'), approval('ap-11', 11, 'a1')])
  await b.clock.settle()
  expect(w.sent).toEqual([{ to: 'a1', text: asks('ap-11', 11) }])
  b.emit([approval('ap-11', 11, 'a1')])
  await b.clock.advance(120_000)
  expect([w.sent.length, b.asked.length]).toEqual([1, 1])
})

test('events within 30 s of a nudge go out together as the next one', async ($, on) => {
  const w = agents(on, [{ id: 'a2', status: 'running' }])
  const b = await bootBridge($, on)
  const question = { kind: 'question', command: null, questions: [{ id: 'q', question: 'Which port?', options: [] }] }

  b.emit([started(21, 'a2'), started(22, 'a2'), approval('ap-21', 21, 'a2')])
  await b.clock.settle()
  await b.clock.advance(5000)
  b.emit([approval('ap-22', 22, 'a2', question)])
  await b.clock.advance(5000)
  b.emit([turnEnd(21, 'failed')])
  await b.clock.advance(19_000)
  expect(w.sent).toHaveLength(1)
  await b.clock.advance(1000)
  expect(w.sent.map((s) => s.text)).toEqual([asks('ap-21', 21), [
    'trafficctl: cx-22 (job-22) asks question ap-22: Which port? Answer it with the answer tool, or escalate.',
    'trafficctl: cx-21 (job-21) failed its turn. Read the error with status.',
  ].join('\n')])
})

test('no nudge for what a wait in flight returns on; a turn end of a session it does not watch still goes', async ($, on) => {
  const w = agents(on, [{ id: 'a3', status: 'running' }])
  const b = await bootBridge($, on)
  b.routes['GET /wait'] = async (_, query) => (await b.clock.sleep(Number(query.get('timeout')) * 1000), { reason: 'timeout' })

  b.emit([started(31, 'a3'), started(32, 'a3')])
  await b.clock.settle()
  const waited = use($, 'wait', { session_ids: ['cx-31'], timeout_s: 20 }, 'a3')
  await b.clock.settle()
  b.emit([approval('ap-31', 31, 'a3'), turnEnd(31, 'completed'), turnEnd(32, 'completed')])
  await b.clock.settle()
  expect(w.sent.map((s) => s.text)).toEqual([`trafficctl: cx-32 (job-32) ${DONE}`])
  await b.clock.advance(20_000)
  await waited
  b.emit([approval('ap-32', 32, 'a3')])
  await b.clock.advance(30_000)
  expect(w.sent.map((s) => s.text)).toEqual([`trafficctl: cx-32 (job-32) ${DONE}`, asks('ap-32', 32)])
})

test('main is never nudged', async ($, on) => {
  const w = agents(on, [])
  const b = await bootBridge($, on)
  b.emit([started(41, 'main'), approval('ap-41', 41, 'main'), turnEnd(41, 'completed')])
  await b.clock.advance(60_000)
  // Passed over before the agent list is read: no line about a nudge at all.
  expect([w.sent, b.logs.filter((line) => line.includes('nudge'))]).toEqual([[], []])
})

test('an owner that has finished, or waits between turns, is not sent one, so it is never resumed', async ($, on) => {
  const w = agents(on, [{ id: 'a5', status: 'completed' }, { id: 'a6', status: 'idle' }])
  const b = await bootBridge($, on)
  b.emit([started(51, 'a5'), started(52, 'a6'), approval('ap-51', 51, 'a5'), turnEnd(52, 'completed')])
  await b.clock.advance(60_000)
  expect(w.sent).toEqual([])
  expect(b.logs).toEqual(expect.arrayContaining(['no nudge for a5: it is completed', 'no nudge for a6: it is idle']))
})

test('no nudge when nudgeManagers is off', { options: { nudgeManagers: false } }, async ($, on) => {
  const w = agents(on, [{ id: 'a7', status: 'running' }])
  const b = await bootBridge($, on)
  b.emit([started(71, 'a7'), approval('ap-71', 71, 'a7'), turnEnd(71, 'completed')])
  await b.clock.advance(60_000)
  expect(w.sent).toEqual([])
})

test('a turn end on a root session nudges, a subagent turn does not, and an undelivered nudge goes to the debug log only', async ($, on) => {
  const w = agents(on, [{ id: 'a8', status: 'running' }])
  const b = await bootBridge($, on)
  w.delivered = false
  b.emit([started(81, 'a8'), { type: 'thread.started', session_id: 'cx-81', thread_id: 'sub-81', parent_thread_id: 'thr-81', nickname: 'helper' }])
  b.emit([turnEnd(81, 'completed', 'sub-81'), turnEnd(81, 'interrupted')])
  await b.clock.settle()
  expect(w.sent).toEqual([{ to: 'a8', text: 'trafficctl: cx-81 (job-81) was interrupted. Read where it stopped with status.' }])
  expect(b.logs).toContain('the nudge to a8 was not delivered: gone')
})

/** A session as a wait or status result reports it to its owner. */
const report = (n: number, owner: string, state: string) => ({ session_id: `cx-${n}`, thread_id: `thr-${n}`, owner, state, turn_id: `t-${n}`, final_message: 'done' })

test('a turn end a wait already returned to its subagent owner is not nudged when its event comes after', async ($, on) => {
  const w = agents(on, [{ id: 'a9', status: 'running' }])
  const b = await bootBridge($, on)
  b.routes['GET /wait'] = () => ({ reason: 'completed', sessions: [report(91, 'a9', 'completed')], approvals: [] })
  b.emit([started(91, 'a9')])
  await b.clock.settle()
  // The wait returns first and stops counting as in flight; then the events loop brings the same turn.completed.
  expect((await use($, 'wait', {}, 'a9')).reason).toBe('completed')
  b.emit([turnEnd(91, 'completed')])
  await b.clock.advance(60_000)
  expect(w.sent).toEqual([])
})

test('lines waiting out the 30 s gap are dropped once a wait hands their turn end and approval to the owner; a turn still running is nudged later', async ($, on) => {
  const w = agents(on, [{ id: 'a10', status: 'running' }])
  const b = await bootBridge($, on)
  b.emit([started(101, 'a10'), started(102, 'a10'), approval('ap-101', 101, 'a10')])
  await b.clock.settle()
  expect(w.sent.map((s) => s.text)).toEqual([asks('ap-101', 101)])
  // Within the gap, session 101's turn ends and session 102 asks: two lines wait for the next nudge.
  await b.clock.advance(5000)
  b.emit([turnEnd(101, 'completed'), approval('ap-102', 102, 'a10')])
  await b.clock.advance(5000)
  b.routes['GET /wait'] = () => ({
    reason: 'approval', sessions: [report(101, 'a10', 'completed'), report(102, 'a10', 'needs_approval')],
    approvals: [{ approval_id: 'ap-102', session_id: 'cx-102', owner: 'a10' }],
  })
  expect((await use($, 'wait', {}, 'a10')).reason).toBe('approval')
  await b.clock.advance(60_000)
  expect(w.sent.map((s) => s.text)).toEqual([asks('ap-101', 101)])
  // Session 102's turn had not ended in that result, so its end is still nudged.
  b.emit([turnEnd(102, 'completed')])
  await b.clock.settle()
  expect(w.sent.map((s) => s.text)).toEqual([asks('ap-101', 101), `trafficctl: cx-102 (job-102) ${DONE}`])
})

test('a status result counts for the caller\'s own sessions only', async ($, on) => {
  const w = agents(on, [{ id: 'a11', status: 'running' }, { id: 'a12', status: 'running' }])
  const b = await bootBridge($, on)
  b.routes['GET /status'] = () => ({ sessions: [report(111, 'a11', 'completed'), report(112, 'a12', 'completed')], approvals: [] })
  b.emit([started(111, 'a11'), started(112, 'a12')])
  await b.clock.settle()
  await use($, 'status', { all: true }, 'a11')
  b.emit([turnEnd(111, 'completed'), turnEnd(112, 'completed')])
  await b.clock.settle()
  expect(w.sent).toEqual([{ to: 'a12', text: `trafficctl: cx-112 (job-112) ${DONE}` }])
})
