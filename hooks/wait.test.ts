import { expect, test } from 'claude-code/testing'
import { bootBridge, posts, tool, use } from './fake-bridge'

const row = (n: number, owner: string, state: string) => ({ session_id: `cx-${n}`, owner, state })
const AP = {
  approval_id: 'ap-1', session_id: 'cx-1', owner: 'a1', from_subagent: null, kind: 'command', command: 'curl https://example.com', cwd: '/home/u/repo',
  reason: 'needs network access.', files: [], questions: [], decisions: ['approve', 'approve_for_session', 'deny', 'escalate'], age_s: 4,
}
const APPLIED: Record<string, string> = { approve: 'accept', approve_for_session: 'acceptForSession', deny: 'decline' }
const waits = (b: { fetches: string[] }) => b.fetches.filter((f) => f.startsWith('GET /wait')).map((f) => f.slice(4))

test('wait returns what the bridge hands out: a finished turn, an approval, nothing running', async ($, on) => {
  const b = await bootBridge($, on)
  const replies = [
    { reason: 'completed', sessions: [row(1, 'a1', 'completed')], approvals: [] },
    { reason: 'approval', sessions: [row(1, 'a1', 'needs_approval')], approvals: [AP] },
    { reason: 'nothing_running', sessions: [], approvals: [] },
  ]

  for (const reply of replies) {
    b.routes['GET /wait'] = () => reply
    expect(await use($, 'wait', {}, 'a1')).toEqual({ ok: true, ...reply })
  }
  expect(waits(b)).toEqual(Array(3).fill('/wait?owner=a1&timeout=20'))
})

test('until all waits on past a finished turn while a watched session runs', async ($, on) => {
  const b = await bootBridge($, on)
  const replies = [
    { reason: 'completed', sessions: [row(1, 'main', 'completed'), row(2, 'main', 'running')], approvals: [] },
    { reason: 'timeout' },
    { reason: 'completed', sessions: [row(1, 'main', 'completed'), row(2, 'main', 'failed')], approvals: [] },
  ]
  b.routes['GET /wait'] = () => replies.shift()!

  expect(await use($, 'wait', { session_ids: ['cx-1', 'cx-2'], until: 'all' }))
    .toEqual({ ok: true, reason: 'completed', sessions: [row(1, 'main', 'completed'), row(2, 'main', 'failed')], approvals: [] })
  expect(waits(b)).toEqual(Array(3).fill('/wait?owner=main&ids=cx-1,cx-2&timeout=20'))
})

test('wait gives timeout after timeout_s, in slices of at most 20 s, with a status read of the caller\'s sessions', async ($, on) => {
  const b = await bootBridge($, on)
  b.routes['GET /wait'] = async (_, query) => (await b.clock.sleep(Number(query.get('timeout')) * 1000), { reason: 'timeout' })
  b.routes['GET /status'] = () => ({ sessions: [row(1, 'main', 'running'), row(2, 'a1', 'running')], approvals: [AP] })

  const waited = use($, 'wait', { timeout_s: 30 })
  await b.clock.settle()
  await b.clock.advance(30_000)
  expect(await waited).toEqual({ ok: true, reason: 'timeout', sessions: [row(1, 'main', 'running')], approvals: [] })
  expect(waits(b)).toEqual(['/wait?owner=main&timeout=20', '/wait?owner=main&timeout=10'])
})

test('wait ends at once with aborted when its call is abandoned, and polls no more', {
  plugins: [{
    name: 'interrupter', tier: 'prepend', register(on) {
      on('tool.call', { tool: 'mcp__codex-swarm__wait' }, async ($, e, next) => {
        void next(e).then((r) => $.ui.log(`wait said ${String(r.result)}`))
        await $.clock.sleep(5000)
        return { result: 'interrupted' }
      })
    },
  }],
}, async ($, on) => {
  const b = await bootBridge($, on)
  b.routes['GET /wait'] = async () => (await b.clock.sleep(20_000), { reason: 'timeout' })

  const called = $.tool.call({ tool: tool('wait') })
  await b.clock.settle()
  await b.clock.advance(5000)
  expect((await called).result).toBe('interrupted')
  await b.clock.advance(60_000)
  expect(b.logs).toContain(`wait said ${JSON.stringify({ ok: true, reason: 'aborted', sessions: [], approvals: [] })}`)
  expect(waits(b)).toHaveLength(1)
})

test('wait and answer check their input', async ($, on) => {
  const b = await bootBridge($, on)
  const bad: [string, object, string][] = [
    ['wait', { timeout_s: 3 }, 'timeout_s must be a whole number from 5 to 3300'], ['wait', { timeout_s: 30.5 }, 'whole number'],
    ['wait', { session_ids: 'cx-1' }, 'session_ids must be a list of strings'], ['wait', { until: 'some' }, 'until must be one of any, all'],
    ['answer', { approval_id: 'ap-1', decision: 'approve' }, 'reason is required'], ['answer', { approval_id: 'ap-1', decision: 'maybe', reason: 'x' }, 'decision must be'],
    ['answer', { approval_id: 'ap-1', decision: 'approve', reason: 'x', answers: { q1: 'yes' } }, 'answers must be an object of question id'],
  ]
  for (const [name, input, why] of bad) expect(await use($, name, input)).toEqual({ ok: false, error: 'bad_input', message: expect.stringContaining(why) })
  expect(b.fetches.filter((f) => !f.startsWith('GET /events'))).toEqual(['GET /health', 'GET /snapshot'])
})

test('answer passes the owner\'s decision to the bridge, and its refusals back', async ($, on) => {
  const b = await bootBridge($, on)
  b.routes['POST /approvals/ap-1/answer'] = (body) =>
    ({ approval_id: 'ap-1', applied: body.answers ? 'answered' : APPLIED[String(body.decision)], by: body.by, session_state: 'running' })

  for (const decision of ['approve', 'approve_for_session', 'deny']) {
    expect(await use($, 'answer', { approval_id: 'ap-1', decision, reason: 'step 2 of the plan' }, 'a1'))
      .toEqual({ ok: true, approval_id: 'ap-1', applied: APPLIED[decision], by: 'owner', session_state: 'running' })
  }
  expect((await use($, 'answer', { approval_id: 'ap-1', decision: 'approve', reason: 'q', answers: { q1: ['yes'] } }, 'a1')).applied).toBe('answered')
  expect(posts(b, '/approvals/ap-1/answer')).toEqual([
    ...['approve', 'approve_for_session', 'deny'].map((decision) => ({ caller: 'a1', decision, reason: 'step 2 of the plan', by: 'owner' })),
    { caller: 'a1', decision: 'approve', reason: 'q', answers: { q1: ['yes'] }, by: 'owner' },
  ])
  const late = { ok: false, error: 'already_answered', message: 'ap-1 was already answered' }
  b.routes['POST /approvals/ap-1/answer'] = () => late
  expect(await use($, 'answer', { approval_id: 'ap-1', decision: 'deny', reason: 'x' }, 'a1')).toEqual(late)
})

test('escalate puts the approval to the person and applies their pick, by person', async ($, on) => {
  const b = await bootBridge($, on)
  let refusal = { ok: false, error: 'bad_input', message: 'escalate is handled by the plugin' }
  b.routes['POST /approvals/ap-1/answer'] = (body) => body.decision === 'escalate' ? refusal
    : { approval_id: 'ap-1', applied: APPLIED[String(body.decision)], by: body.by, session_state: 'running' }
  b.routes['GET /status'] = () => ({ sessions: [], approvals: [AP] })
  const escalate = () => use($, 'answer', { approval_id: 'ap-1', decision: 'escalate', reason: 'the plan says nothing on network' }, 'a1')

  b.person.push('Approve for session', 'only the tests folder', null)
  expect(await escalate()).toEqual({ ok: true, approval_id: 'ap-1', applied: 'acceptForSession', by: 'person', session_state: 'running' })
  expect(b.asked[0]).toBe('Codex session cx-1 asks to run `curl https://example.com` in /home/u/repo. Codex\'s reason: needs network access. ' +
    'The agent that owns it asks you because: the plan says nothing on network. Allow it?')
  // Typed text is a deny with the person's words; a dismissed dialog is no_answer, and nothing is sent.
  expect((await escalate()).applied).toBe('decline')
  expect(await escalate()).toEqual({ ok: false, error: 'no_answer', message: expect.stringContaining('ap-1 stays open') })
  expect(posts(b, '/approvals/ap-1/answer').filter((p) => (p as { by: string }).by === 'person')).toEqual([
    { caller: 'main', decision: 'approve_for_session', reason: 'the person approved it for this session', by: 'person' },
    { caller: 'main', decision: 'deny', reason: 'only the tests folder', by: 'person' },
  ])
  // A caller the bridge refuses is told so, and the person is not asked.
  refusal = { ok: false, error: 'not_owner', message: 'cx-1 is not owned by a2 or an agent below it' }
  expect(await use($, 'answer', { approval_id: 'ap-1', decision: 'escalate', reason: 'x' }, 'a2')).toEqual(refusal)
  expect(b.asked).toHaveLength(3)
})
