import type { AgentInfo, On, SessionMessage } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { bootBridge, CORE } from './fake-bridge'
import { agentLines, callLine, codexLines } from './transcript'
import type { CodexReport } from './transcript'

const PANE = { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine, surface: 'terminal' | 'desktop') =>
  $.ui.mount({ plugin: 'trafficctl', surface, component: 'Pane', requestId: 'swarm', props: PANE })

const MESSAGES: SessionMessage[] = [
  { role: 'user', text: 'Fix the flaky date tests.\nUse UTC.\nRun npm test.', toolUses: [] },
  {
    role: 'assistant', text: 'I will run the tests **first**.', toolUses: [
      { tool_use_id: 'u1', tool: 'Bash', input: { command: 'npm test', description: 'Run the tests' }, text: 'not ok 3 date\n# fail 1\n# pass 11', isError: true },
      { tool_use_id: 'u2', tool: 'Read', input: { file_path: '/repo/src/date.ts' }, text: 'export const x = 1' },
    ],
  },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'u1', text: 'not ok 3 date', isError: true }] },
  { role: 'assistant', text: 'Fixed: the parser reads \u0007UTC now.', toolUses: [] },
]

const REPORT: CodexReport = {
  thread_id: 't-root', final_message: 'Refactored the token check.', final_message_truncated: true, log_path: '/logs/final-u-1.md',
  commands: [{ command: 'npm test', exit_code: 0 }, { command: 'npm run lint', exit_code: 2 }, { command: 'sleep 5', exit_code: null }],
  files_changed: [{ path: 'src/token.ts', kind: 'update', added: 3, removed: 1 }],
}

test('an agent\'s messages as lines: the prompt\'s first lines, the text, each call on one line with its result\'s first two', () => {
  expect(agentLines(MESSAGES)).toEqual([
    { kind: 'prompt', text: 'Fix the flaky date tests.\nUse UTC.' },
    { kind: 'text', text: 'I will run the tests **first**.' },
    { kind: 'call', text: 'Bash(npm test)' },
    { kind: 'result', text: 'not ok 3 date\n# fail 1', isError: true },
    { kind: 'call', text: 'Read(/repo/src/date.ts)' },
    { kind: 'result', text: 'export const x = 1' },
    { kind: 'text', text: 'Fixed: the parser reads UTC now.' },
  ])
  expect([
    callLine({ tool: 'Grep', input: { path: 'src', pattern: 'toISOString' } }), callLine({ tool: 'TodoWrite', input: { todos: [] } }),
    callLine({ tool: 'mcp__x__y', input: { id: 7, note: `a\n${'b'.repeat(200)}` } }),
  ]).toEqual(['Grep(toISOString)', 'TodoWrite', `mcp__x__y(a ${'b'.repeat(97)}…)`])
})

test('what the bridge kept as lines: the final message, the commands with exit codes, the files changed', () => {
  expect(codexLines(REPORT, 'The whole final message.\n\nTests pass.')).toEqual([
    { kind: 'heading', text: 'Final message' }, { kind: 'text', text: 'The whole final message.\n\nTests pass.' },
    { kind: 'heading', text: 'Commands' }, { kind: 'call', text: 'npm test · exit 0' }, { kind: 'call', text: 'npm run lint · exit 2', isError: true },
    { kind: 'call', text: 'sleep 5 · running' }, { kind: 'heading', text: 'Files changed' }, { kind: 'call', text: 'update src/token.ts +3 -1' },
  ])
  // No file read: the report's own copy, said to be only the start when the bridge cut it.
  expect(codexLines(REPORT).slice(1, 3)).toEqual([{ kind: 'text', text: 'Refactored the token check.' }, { kind: 'note', text: 'The bridge kept only the start of this message.' }])
  expect(codexLines({ thread_id: 't', final_message: null, log_path: null })).toEqual([{ kind: 'heading', text: 'Final message' }, { kind: 'note', text: 'None yet.' }])
})

const listed = { id: 'a1', status: 'running', description: 'd', type: 'general-purpose', label: 'd', startTime: 0, cwd: '/home/u/repo', tokenCount: 0, kind: 'local_agent' } as unknown as AgentInfo

/** Main, one working Claude agent whose messages the test holds, and a Codex session the bridge reports on. */
async function swarm($: Engine, on: On) {
  const rows = [...MESSAGES]
  const reads: object[] = []
  const toasts: string[] = []
  const views = { deny: undefined as string | undefined, messages: undefined as string | undefined }
  on('agent.list', () => ({ value: [listed] }))
  on('session.messages', (_, e) => (reads.push(e), { value: views.messages === undefined ? [...rows] : { deny: views.messages } }))
  on('ui.view', () => ({ value: views.deny === undefined ? {} : { deny: views.deny } }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  const b = await bootBridge($, on)
  b.routes['GET /status'] = () => ({ sessions: [REPORT], approvals: [] })
  b.files['/logs/final-u-1.md'] = 'The whole final message.\n\nTests pass.'
  await $.agent.spawn({
    tool_use_id: 't', prompt: 'p', description: 'date fixer', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
  })
  b.emit([
    { type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth-refactor', model: 'gpt-x', effort: 'low', cwd: '/home/u/repo' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-root' },
  ])
  await b.clock.advance(500)
  reads.splice(0) // the session start's read of the history, for a restore
  return { b, rows, reads, toasts, views }
}

type Drawing = { findAll: (q: { type: string }) => Promise<{ text: string; props: Record<string, unknown> }[]> }
const shown = async (ui: Drawing) => ({
  markdown: (await ui.findAll({ type: 'Markdown' })).map((m) => m.props.text),
  lines: (await ui.findAll({ type: 'Text' })).map((t) => t.text).filter((t) => /^(● |  ⎿ |› )/.test(t)),
})

test('desktop: Show transcript reads the agent\'s last 40 messages into the detail, newest at the bottom, and Hide closes it', async ($, on) => {
  const { b, rows, reads } = await swarm($, on)
  const ui = await mount($, 'desktop')
  await ui.press({ key: 'a:a1' })
  // No main view to switch to here, so no View transcript; Show transcript instead.
  expect([await ui.find({ type: 'Button', key: 'transcript' }), (await ui.find({ type: 'Button', key: 'show-transcript' }))?.text]).toEqual([undefined, 'Show transcript'])
  expect(reads).toEqual([])
  await ui.press({ key: 'show-transcript' })
  expect(reads).toEqual([{ agentId: 'a1', last: 40 }])
  expect((await ui.find({ type: 'Text', text: 'Transcript, last 40 messages' }))?.props.bold).toBe(true)
  expect(await shown(ui)).toEqual({
    markdown: ['I will run the tests **first**.', 'Fixed: the parser reads UTC now.'],
    lines: ['› Fix the flaky date tests.\nUse UTC.', '● Bash(npm test)', '  ⎿ not ok 3 date\n    # fail 1', '● Read(/repo/src/date.ts)', '  ⎿ export const x = 1'],
  })
  expect((await ui.find({ type: 'Text', text: /⎿ not ok/ }))?.props.color).toBe('error')
  // While the agent works it is read again every 3 s, not on every redraw.
  rows.push({ role: 'assistant', text: 'Now the lint.', toolUses: [] })
  b.emit([{ type: 'tokens', session_id: 'cx-1', thread_id: 't-root', total: 100 }])
  await b.clock.advance(1000)
  expect([reads.length, (await shown(ui)).markdown.length]).toEqual([1, 2])
  await b.clock.advance(2000)
  expect([reads.length, (await shown(ui)).markdown.at(-1)]).toEqual([2, 'Now the lint.'])
  await ui.press({ key: 'hide-transcript' })
  expect([await shown(ui), (await ui.find({ type: 'Button', key: 'show-transcript' }))?.text]).toEqual([{ markdown: [], lines: [] }, 'Show transcript'])
  await ui.unmount()
})

test('a transcript the session cannot read says why in the detail', async ($, on) => {
  const { views } = await swarm($, on)
  views.messages = 'agent a1 finished and no transcript was saved'
  const ui = await mount($, 'desktop')
  await ui.press({ key: 'a:a1' })
  await ui.press({ key: 'show-transcript' })
  expect((await ui.find({ type: 'Text', text: /^No transcript to show/ }))?.text).toBe('No transcript to show: agent a1 finished and no transcript was saved')
  await ui.unmount()
})

test('terminal: View transcript stays the main action beside Show transcript; refused, it toasts why and shows the transcript in the pane', async ($, on) => {
  const { toasts, views } = await swarm($, on)
  const ui = await mount($, 'terminal')
  await ui.press({ key: 'a:a1' })
  expect((await ui.findAll({ type: 'Button' })).map((b) => b.key).filter((key) => /transcript/.test(key ?? ''))).toEqual(['transcript', 'show-transcript'])
  views.deny = 'the session draws no main view here.'
  await ui.press({ key: 'transcript' })
  expect(toasts).toEqual(['No transcript to show: the session draws no main view here. It is shown in the pane instead.'])
  expect((await shown(ui)).markdown).toEqual(['I will run the tests **first**.', 'Fixed: the parser reads UTC now.'])
  expect(await ui.find({ type: 'Button', key: 'hide-transcript' })).toBeDefined()
  await ui.unmount()
})

test('a Codex session: Show transcript shows what the bridge kept, the final message read from its file', async ($, on) => {
  const { b } = await swarm($, on)
  const ui = await mount($, 'desktop')
  await ui.press({ key: 'c:t-root' })
  await ui.press({ key: 'show-transcript' })
  expect((await ui.find({ type: 'Text', text: 'What the bridge kept' }))?.props.bold).toBe(true)
  expect(await shown(ui)).toEqual({
    markdown: ['The whole final message.\n\nTests pass.'],
    lines: ['● npm test · exit 0', '● npm run lint · exit 2', '● sleep 5 · running', '● update src/token.ts +3 -1'],
  })
  expect((await ui.find({ type: 'Text', text: '● npm run lint · exit 2' }))?.props.color).toBe('error')
  expect((await ui.find({ type: 'Text', text: /^Resume/ }))?.text).toBe('Resume       codex resume t-root')
  // The bridge gone: said so, nothing else.
  b.routes['GET /status'] = () => ({ sessions: [], approvals: [] })
  b.emit([{ type: 'tokens', session_id: 'cx-1', thread_id: 't-root', total: 100 }])
  await b.clock.advance(500)
  expect((await ui.find({ type: 'Text', text: /keeps no report/ }))?.text).toBe('The bridge keeps no report for this session.')
  await ui.unmount()
})
