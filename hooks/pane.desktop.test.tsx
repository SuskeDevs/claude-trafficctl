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
    // In CSS pixels, the drawing's own size: two leaves of 28-cell boxes fit a pane of 80 code-font cells.
    expect([svg?.props.width, svg?.props.height]).toEqual([488, 310])
    expect(String(svg?.props.source)).toMatch(/^<svg [^>]* width="488" height="310">/)
    const src = await source(ui)
    expect([count(src, '<g class="node '), count(src, '<svg class="ic ')]).toEqual([4, 4])
    expect([count(src, 'class="ic ic-main"'), count(src, 'class="ic ic-claude"'), count(src, 'class="ic ic-codex"')]).toEqual([1, 1, 2])
    expect(src).toContain('viewBox="0 0 24 24"><path d="M2 2h20v20z" fill-rule="evenodd"/></svg>')
    expect(src).not.toMatch(/<script|onload|onclick|style="|claudecode\.svg|openai\.svg/)
    // Each list row is a Box of its kind's 16 pixel icon and the Button, indented by depth; the status glyph stays in the text.
    expect((await ui.findAll({ type: 'Button' })).map((b) => b.text))
      .toEqual(['◦ main idle', '● auth manager working · m', '! auth-refactor working · gpt-x low', '○ mapper queued · gpt-x'])
    const rows = (await ui.findAll({ type: 'Box' })).filter((b) => b.props.flexDirection === 'row')
    const icons = rows.map((b) => b.children[0] as { type: string; props: { source: string; alt: string; width: number } })
    expect(rows.map((b) => [b.props.paddingLeft, (b.children[1] as { type: string }).type])).toEqual([[0, 'Button'], [2, 'Button'], [2, 'Button'], [4, 'Button']])
    expect(icons.map((i) => [i.type, i.props.alt, i.props.width, /class="ic ic-(\w+)"/.exec(i.props.source)?.[1]]))
      .toEqual([['Svg', 'Main session', 16, 'main'], ['Svg', 'Claude subagent', 16, 'claude'], ['Svg', 'Codex session', 16, 'codex'], ['Svg', 'Codex subagent', 16, 'codex']])
    await ui.press({ key: 'c:t-sub' })
    expect((await ui.find({ type: 'Text', text: /Codex subagent ·/ }))?.text).toBe('mapper · Codex subagent · queued')
    await ui.press({ key: 'main' })
    await ui.unmount()
  }
})

test('the widget seat draws the glance with an icon per row and no drawing', async ($, on) => {
  await swarm($, on)
  const ui = await mount($, 'desktop', WIDGET)
  expect((await ui.findAll({ type: 'Svg' })).map((i) => [i.props.alt, i.props.width])).toEqual([['Claude agent', 16], ['Codex agent', 16], ['Codex agent', 16]])
  const rows = (await ui.findAll({ type: 'Text', text: /./ })).filter((t) => t.props.wrap === 'truncate-end').map((t) => t.text)
  expect(rows).toEqual(['Swarm  3 running, 0 done', '● auth manager working · m', '● auth-refactor working · gpt-x low', '● mapper queued · gpt-x', '1 approval waiting: auth-refactor'])
  await ui.unmount()
})

test('a redraw for anything not drawn keeps the source; Elapsed is in whole minutes; a hand-off changes it at its start and end only', async ($, on) => {
  const b = await swarm($, on)
  await b.clock.set(600_000) // a session started after time 0, so it has an Elapsed row
  b.emit([{ type: 'session.started', session_id: 'cx-2', thread_id: 't-two', owner: 'main', name: 'second', model: 'gpt-x' }, { type: 'turn.started', session_id: 'cx-2', thread_id: 't-two' }])
  await b.clock.advance(5000) // the hand-offs are over
  const ui = await mount($)
  const elapsed = async () => (await ui.find({ type: 'Text', text: /^Elapsed/ }))?.text
  await ui.press({ key: 'c:t-two' })
  const [quiet, before] = [await source(ui), await elapsed()]
  // Tokens and activity arrive, the clock moves on: the pane is drawn again with the same source.
  for (let i = 1; i <= 4; i++) {
    b.emit([{ type: 'tokens', session_id: 'cx-2', thread_id: 't-two', total: 1000 * i, context_window: 200_000 }, { type: 'activity', session_id: 'cx-2', thread_id: 't-two', text: `step ${i}` }])
    await b.clock.advance(1000)
    expect(await source(ui)).toBe(quiet)
  }
  expect([before, await elapsed(), (await ui.find({ type: 'Text', text: /^Tokens/ }))?.text]).toEqual(['Elapsed      under 1m', 'Elapsed      under 1m', 'Tokens       4.0k of 200.0k'])
  await b.clock.advance(60_000)
  b.emit([{ type: 'tokens', session_id: 'cx-2', thread_id: 't-two', total: 5000, context_window: 200_000 }])
  await b.clock.advance(500)
  expect([await elapsed(), await source(ui)]).toEqual(['Elapsed      1m', quiet])
  // A finished turn goes up as a dot: one new source at its start, the same one while it travels, one without the dot at its end.
  const quieter = await source(ui)
  b.emit([{ type: 'turn.completed', session_id: 'cx-1', thread_id: 't-sub', status: 'completed' }])
  await b.clock.advance(300)
  const moving = await source(ui)
  expect([moving === quieter, count(moving, 'class="flow fl-ok"')]).toEqual([false, 1])
  for (const ms of [1000, 1000, 1000]) {
    b.emit([{ type: 'tokens', session_id: 'cx-2', thread_id: 't-two', total: 9000 + ms, context_window: 200_000 }])
    await b.clock.advance(ms)
    expect(await source(ui)).toBe(moving)
  }
  await b.clock.advance(2000)
  expect(count(await source(ui), 'class="flow')).toBe(0)
  await ui.unmount()
})

test('the header wraps in a narrow pane: counts on the first line, Codex usage and the defaults on the next, nothing cut', async ($, on) => {
  on('store.get', (_, e) => ({ value: e.key === 'defaults' ? { version: 1, codex: { model: 'gpt-x', effort: 'low', tier: null, checked: true }, claude: null } : undefined }))
  const b = await swarm($, on)
  b.emit([{ type: 'codex.state', state: 'ready', usedPercent: 12 }])
  await b.clock.advance(500)
  const ui = await mount($, 'desktop', { ...PANE, bodyColumns: 40 })
  const header = (await ui.findAll({ type: 'Text' })).filter((t) => t.props.wrap === 'wrap').map((t) => t.text)
  expect(header).toEqual(['Swarm  3 working · 1 approval · 0 done', 'Codex usage 12%  Defaults: Codex gpt-x low'])
  expect((await ui.findAll({ type: 'Text' })).filter((t) => /^Swarm|Codex usage|Defaults/.test(t.text) && t.props.wrap === 'truncate-end')).toEqual([])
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
