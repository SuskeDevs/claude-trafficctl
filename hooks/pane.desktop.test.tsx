import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { bootBridge, CORE } from './fake-bridge'

const PANE = { title: 'Swarm', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const WIDGET = { ...PANE, bodyColumns: 36, placement: 'widget', anchoredEdges: ['bottom', 'right'], scroll: { offset: 0, bodyRows: 8 } } as const
type Surface = 'desktop' | 'vscode' | 'mobile'
const mount = ($: Engine, surface: Surface = 'desktop', props: object = PANE) =>
  $.ui.mount({ plugin: 'codex-swarm', surface, component: 'Pane', requestId: 'swarm', props: props as typeof PANE })
const source = async (ui: { find: (q: { type: 'Svg' }) => Promise<{ props: { source?: unknown } } | undefined> }) => String((await ui.find({ type: 'Svg' }))?.props.source)
const count = (src: string, part: string) => src.split(part).length - 1

/** Main, one Claude agent, and a Codex session with a subagent and an open approval, as the pane's hook reads them. */
async function swarm($: Engine, on: On) {
  const b = await bootBridge($, on)
  await $.agent.spawn({
    tool_use_id: 't', prompt: 'p', description: 'auth manager', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
  })
  b.emit([
    { type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth-refactor', model: 'gpt-x', effort: 'low', cwd: '/home/u/repo' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-root' },
    { type: 'thread.started', session_id: 'cx-1', thread_id: 't-sub', parent_thread_id: 't-root', nickname: 'mapper', role: 'explorer', model: 'gpt-x' },
    { type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' },
  ])
  await b.clock.advance(500)
  return b
}

test('desktop, VS Code and mobile draw an Svg with a group and an icon per node, the icons cut to their paths', async ($, on) => {
  await swarm($, on)
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await mount($, surface)
    const svg = await ui.find({ type: 'Svg' })
    expect([svg?.props.alt, svg?.props.isInteractive]).toEqual(['Swarm graph of 4 nodes, 3 running, 1 approval waiting', true])
    const src = await source(ui)
    expect([count(src, '<g class="node '), count(src, '<svg class="ic ')]).toEqual([4, 4])
    expect([count(src, 'class="ic ic-main"'), count(src, 'class="ic ic-claude"'), count(src, 'class="ic ic-codex"')]).toEqual([1, 1, 2])
    expect(src).toContain('viewBox="0 0 24 24"><path d="M2 2h20v20z" fill-rule="evenodd"/></svg>')
    expect(src).not.toMatch(/<script|onload|onclick|style="|claudecode\.svg|openai\.svg/)
    // The list keeps the terminal's glyphs, since a Button holds only strings and Text.
    expect((await ui.findAll({ type: 'Button' })).map((b) => b.text))
      .toEqual(['✻ ◦ main idle', '  ✻ ● auth manager working · m', '  ✾ ! auth-refactor working · gpt-x low', '    ✾ ○ mapper queued · gpt-x'])
    await ui.unmount()
  }
})

test('the widget seat draws the glance, with the kind glyphs and no drawing', async ($, on) => {
  await swarm($, on)
  const ui = await mount($, 'desktop', WIDGET)
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  const rows = (await ui.findAll({ type: 'Text', text: /./ })).filter((t) => t.props.wrap === 'truncate-end').map((t) => t.text)
  expect(rows).toEqual(['Swarm  3 running, 0 done', '✻ ● auth manager working · m', '✾ ● auth-refactor working · gpt-x low', '✾ ● mapper queued · gpt-x', '1 approval waiting: auth-refactor'])
  await ui.unmount()
})

test('hand-offs travel their edges for 4.2 s on the mocked clock, then the pane is drawn again without them', async ($, on) => {
  const b = await swarm($, on)
  const ui = await mount($)
  const dots = async () => [...(await source(ui)).matchAll(/<circle class="flow (fl-\w+)"/g)].map((m) => m[1])
  // A spawn and two starts go down, the approval goes up.
  expect(await dots()).toEqual(['fl-claude', 'fl-codex', 'fl-codex', 'fl-amber'])
  await b.clock.advance(3000)
  b.emit([{ type: 'approval.closed', session_id: 'cx-1', approval_id: 'ap-1', how: 'answered' }])
  await b.clock.advance(1200)
  expect(await dots()).toEqual(['fl-ok'])
  await b.clock.advance(3000)
  expect(await dots()).toEqual([])
  await ui.unmount()
})
