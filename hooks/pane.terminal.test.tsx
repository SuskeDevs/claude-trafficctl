import type { AgentInfo, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { ALIAS, COMMAND } from './commands'
import { bootBridge, CORE, posts } from './fake-bridge'

const PANE = { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine, props: object = {}) =>
  $.ui.mount({ plugin: 'trafficctl', surface: 'terminal', component: 'Pane', requestId: 'swarm', props: { ...PANE, ...props } as typeof PANE })
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const swarm = async ($: Engine, args: string, command: string = COMMAND) => (await $.command.run({ command, args, ...TYPED })).text
const APPROVAL = {
  approval_id: 'ap-1', session_id: 'cx-1', owner: 'main', from_subagent: null, kind: 'command', command: 'npm test', cwd: '/home/u/repo', reason: null,
  files: [], questions: [], decisions: [], age_s: 3,
}

const listed = (id: string) => ({ id, status: 'running', description: 'auth manager', type: 'general-purpose', label: 'auth manager', startTime: 0, cwd: '/home/u/repo', tokenCount: 0, kind: 'local_agent' }) as unknown as AgentInfo

/** A session with main, one Claude agent, and a Codex session with a subagent and an open approval. */
async function swarmOf($: Engine, on: On) {
  const opens: Record<string, unknown>[] = []
  const views: object[] = []
  const toasts: string[] = []
  const agents = { list: [listed('a1')], deny: undefined as string | undefined }
  on('ui.open', (_, e) => (opens.push(e as unknown as Record<string, unknown>), { value: { isPlaced: true } }))
  on('ui.view', (_, e) => (views.push(e), { value: agents.deny === undefined ? {} : { deny: agents.deny } }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('agent.list', () => ({ value: agents.list }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  const b = await bootBridge($, on)
  b.routes['GET /status'] = () => ({
    sessions: [{ session_id: 'cx-1', thread_id: 't-root', state: 'running', final_message: 'Refactored the token check.\n\nTests pass.', log_path: '/logs/cx-1.md',
      goal: { objective: 'Token check refactored,\n tests green', status: 'active', token_budget: 40_000, tokens_used: 12_300, time_used_s: 90 } }],
    approvals: [APPROVAL],
  })
  await $.agent.spawn({
    tool_use_id: 't', prompt: 'p', description: 'auth manager', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
  })
  b.emit([
    { type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth-refactor', model: 'gpt-x', effort: 'low', cwd: '/home/u/repo' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-root' },
    { type: 'thread.started', session_id: 'cx-1', thread_id: 't-sub', parent_thread_id: 't-root', nickname: 'mapper', role: 'explorer', model: 'gpt-x', effort: 'low' },
    { type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' },
  ])
  await b.clock.advance(500)
  return { b, opens, views, toasts, agents }
}

test('the pane draws a Raster at 80 columns and the text tree at 30, with a hotkey per node', async ($, on) => {
  await swarmOf($, on)
  let ui = await mount($)
  expect((await ui.find({ type: 'Text', text: /^Swarm/ }))?.text).toBe('Swarm  3 working · 1 approval · 0 done')
  // Two leaves of 30-column boxes and a gap: the widest boxes fit in 80 columns.
  expect((await ui.find({ type: 'Raster' }))?.props).toMatchObject({ columns: 62, rows: 16 })
  expect(await ui.find({ type: 'Text', text: /└─/ })).toBeUndefined()
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons.filter((b) => /^(main|a:|c:)/.test(b.key ?? '')).map((b) => [b.key, b.props.hotkey])).toEqual([['main', '1'], ['a:a1', '2'], ['c:t-root', '3'], ['c:t-sub', '4']])
  await ui.unmount()

  ui = await mount($, { bodyColumns: 30 })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Text', text: /─ / })).map((t) => t.text))
    .toEqual(['├─ ✻ ● auth manager  m', '└─ ✾ ! auth-refactor  GPT X Low', '   └─ ✾ ○ mapper  GPT X Low'])
  await ui.unmount()

  // Inline: the header and the text tree, no list.
  ui = await mount($, { placement: 'inline' })
  expect([await ui.find({ type: 'Raster' }), await ui.find({ type: 'Button' })]).toEqual([undefined, undefined])
  expect((await ui.find({ type: 'Text', text: /mapper/ }))?.text).toBe('   └─ ✾ ○ mapper  GPT X Low')
  await ui.unmount()
})

test('pressing a node shows its read-only detail: a transcript button for a Claude agent, the resume line for Codex', async ($, on) => {
  const { b, views } = await swarmOf($, on)
  const ui = await mount($)
  expect((await ui.find({ type: 'Text', text: /Main session/ }))?.text).toBe('main · Main session · idle')

  await ui.press({ key: 'c:t-root' })
  const text = async (pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))?.text
  expect(await text(/Codex session ·/)).toBe('auth-refactor · Codex session · working')
  expect(await text(/^Resume/)).toBe('Resume       codex resume t-root')
  expect(await text(/^Last message/)).toBe('Last message Refactored the token check.')
  expect(await text(/^Goal/)).toBe('Goal         Token check refactored, tests green · active · 12.3k of 40.0k tokens')
  expect(await text(/^Approval {5}/)).toBe('Approval     Codex session cx-1 asks to run `npm test` in /home/u/repo.')
  expect(await text(/^Owner/)).toBe('Owner        main')
  expect(await text(/^Model/)).toBe('Model        GPT X Low (gpt-x)')
  expect(await ui.find({ type: 'Button', key: 'transcript' })).toBeUndefined()

  await ui.press({ key: 'a:a1' })
  expect(await text(/Claude subagent ·/)).toBe('auth manager · Claude subagent · working')
  expect(await ui.find({ type: 'Text', text: /codex resume/ })).toBeUndefined()
  await ui.press({ key: 'transcript' })
  expect(views).toEqual([{ agentId: 'a1' }])
  // Only the Approvals section answers, and nothing sends to an agent.
  expect((await ui.findAll({ type: 'Button' })).map((b) => b.key).filter((key) => !/^(main|a:|c:)/.test(key ?? ''))).toEqual(['approve:ap-1', 'deny:ap-1', 'transcript', 'show-transcript'])
  expect(await ui.find({ type: 'Text', text: /^Task/ })).toBeUndefined() // the label is the task already

  // A named agent: the name on its box and in the list, the task in full in the detail.
  await $.agent.spawn({
    tool_use_id: 't2', prompt: 'p', name: 'planner', description: 'Plan two Codex workstreams and review them', subagentType: 'general-purpose', provider: CORE,
    parentModel: 'm', background: false, fork: false,
  })
  await b.clock.advance(500)
  await ui.press({ key: 'a:a2' })
  expect([await text(/Claude subagent ·/), await text(/^Task/)]).toEqual(['planner · Claude subagent · working', 'Task         Plan two Codex workstreams and review them'])
  await ui.unmount()
})

test('View transcript takes the agent\'s id in the agent list, toasts why when the view is refused, and is not drawn once the agent has left the list', async ($, on) => {
  const { b, views, toasts, agents } = await swarmOf($, on)
  const ui = await mount($)
  await ui.press({ key: 'a:a1' })
  agents.deny = 'the session draws no main view here'
  await ui.press({ key: 'transcript' })
  expect([views, toasts, b.logs.filter((l) => l.includes('refused'))])
    .toEqual([[{ agentId: 'a1' }], ['No transcript to show: the session draws no main view here. It is shown in the pane instead.'], ['showing the transcript of agent a1 was refused: the session draws no main view here']])
  // The agent leaves the list: no button on the next drawing.
  agents.list = []
  await b.clock.advance(2500)
  await ui.press({ key: 'main' })
  await ui.press({ key: 'a:a1' })
  expect(await ui.find({ type: 'Button', key: 'transcript' })).toBeUndefined()
  await ui.unmount()
})

test('the pane opens by itself once, as the first agent starts; /trafficctl opens it with focus', async ($, on) => {
  on('tool.call', { tool: 'Agent' }, () => ({ result: 'done' }))
  const { opens } = await swarmOf($, on)
  expect(opens).toHaveLength(0)
  for (const description of ['one', 'two']) await $.tool.call({ tool: 'Agent', description, prompt: 'p', subagent_type: 'general-purpose' })
  expect(opens).toHaveLength(1)
  expect(opens[0]).toMatchObject({ id: 'swarm', rows: 14, columns: 64 })
  expect(opens[0]!.focus).toBeUndefined()
  // Typed in a terminal 160 columns wide, the dock asks for room for the widest boxes.
  expect(await swarm($, '')).toBe('Opened the Swarm pane.')
  expect(opens[1]).toMatchObject({ id: 'swarm', focus: true, columns: 96 })
  // /swarm, the alias, does the same.
  expect(await swarm($, '', ALIAS)).toBe('Opened the Swarm pane.')
  expect(opens[2]).toMatchObject({ id: 'swarm', focus: true, columns: 96 })
})

test('opened unasked on a terminal 160 columns or wider, the dock asks for 96 columns', async ($, on) => {
  on('tool.call', { tool: 'Agent' }, () => ({ result: 'done' }))
  const { opens } = await swarmOf($, on)
  const band = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 4, bodyColumns: 195, scroll: { offset: 0, bodyRows: 4 }, view: {} }
  const ui = await $.ui.mount({ plugin: 'trafficctl', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: { columns: 200, rows: 50, isFullscreen: true } })
  await $.tool.call({ tool: 'Agent', description: 'one', prompt: 'p', subagent_type: 'general-purpose' })
  expect(opens.map((o) => o.columns)).toEqual([96])
  await ui.unmount()
})

test('/trafficctl stop interrupts the running Codex sessions only, as main', async ($, on) => {
  const { b } = await swarmOf($, on)
  b.routes['GET /status'] = () => ({
    sessions: [{ session_id: 'cx-1', state: 'running' }, { session_id: 'cx-2', state: 'completed' }, { session_id: 'cx-3', state: 'needs_approval' }],
  })
  expect(await swarm($, 'stop')).toBe('Interrupted 2 Codex sessions.')
  const stop = { caller: 'main', mode: 'interrupt' }
  expect([posts(b, '/sessions/cx-1/stop'), posts(b, '/sessions/cx-2/stop'), posts(b, '/sessions/cx-3/stop')]).toEqual([[stop], [], [stop]])
  b.routes['GET /status'] = () => ({ sessions: [{ session_id: 'cx-2', state: 'completed' }] })
  expect(await swarm($, 'stop')).toBe('No Codex session is running.')
  expect(await swarm($, 'stop', ALIAS)).toBe('No Codex session is running.')
})
