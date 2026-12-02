import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { bootBridge, CORE } from './fake-bridge'

const PANE = { title: 'Swarm', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const WIDGET = { ...PANE, bodyColumns: 36, placement: 'widget', anchoredEdges: ['bottom', 'right'], scroll: { offset: 0, bodyRows: 8 } } as const
type Surface = 'desktop' | 'vscode' | 'mobile'
const mount = ($: Engine, surface: Surface, props: object = PANE) =>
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

type Found = { type: string; key: string | undefined; props: Record<string, unknown>; text: string; children: unknown[] }
const kids = (b: Found) => b.children.filter((c): c is Found => typeof c === 'object' && c !== null)
/** An element's shown text: its strings and its children's, in order. */
const textOf = (el: unknown): string =>
  typeof el === 'string' ? el : typeof el === 'object' && el !== null ? ((el as Found).children ?? []).map(textOf).join('') : ''
/** Each card as [key, outline, colour, icon alt, label, second line], in document order. */
async function cards(ui: { findAll: (q: { type: 'Box' }) => Promise<Found[]> }) {
  const boxes = (await ui.findAll({ type: 'Box' })).filter((b) => b.key?.startsWith('card:'))
  return boxes.map((b) => {
    const [row, second] = kids(b) as [Found, Found]
    const [icon, label] = kids(row) as [Found, Found]
    return [b.key, b.props.borderStyle, b.props.borderColor, icon.props.alt, textOf(label), textOf(second)]
  })
}
const drawn = async (ui: { findAll: (q: { type: 'Box' }) => Promise<Found[]> }) =>
  JSON.stringify((await ui.findAll({ type: 'Box' })).filter((b) => b.key?.startsWith('card:')))

test('desktop draws native cards, children indented behind a bar under their parent; no Svg drawing', async ($, on) => {
  await swarm($, on)
  const ui = await mount($, 'desktop')
  expect((await ui.findAll({ type: 'Svg' })).filter((s) => String(s.props.alt).startsWith('Swarm graph'))).toEqual([])
  expect(await cards(ui)).toEqual([
    ['card:main', 'double', 'inactive', 'Main session', 'main', 'idle · this session'],
    ['card:a:a1', 'round', 'claude', 'Claude subagent', 'auth manager', 'working · m'],
    ['card:c:t-root', 'round', 'warning', 'Codex session', 'auth-refactor', 'working · GPT X Low · 1 approval waiting'],
    ['card:c:t-sub', 'dashed', 'suggestion', 'Codex subagent', 'mapper', 'queued · GPT X'],
  ])
  // Each icon is the kind's 16 pixel Svg image, the same source as the list row's; the label is bold and wraps.
  const icons = (await ui.findAll({ type: 'Svg' })).filter((s) => s.props.width === 16)
  expect(icons.slice(0, 4).map((i) => [/class="ic ic-(\w+)"/.exec(String(i.props.source))?.[1], i.props.isInteractive])).toEqual([['main', undefined], ['claude', undefined], ['codex', undefined], ['codex', undefined]])
  expect(icons[0]?.props.source).toBe(icons[4]?.props.source)
  expect((await ui.find({ type: 'Text', text: 'auth manager' }))?.props).toMatchObject({ bold: true, wrap: 'wrap' })
  // main's children sit in one Box with a bar on its left; the Codex subagent one level further in.
  const bars = (await ui.findAll({ type: 'Box' })).filter((b) => b.props.borderStyle === 'quote')
  const keyOf = (k: Found) => k.props.key ?? kids(k)[0]?.props.key
  expect(bars.map((b) => kids(b).map(keyOf))).toEqual([['card:a:a1', 'card:c:t-root'], ['card:c:t-sub']])
  // Picking a node in the list moves the double outline.
  await ui.press({ key: 'c:t-sub' })
  expect((await cards(ui)).map((c) => c[1])).toEqual(['round', 'round', 'round', 'double'])
  await ui.unmount()
})

test('VS Code and mobile still draw an Svg with a group and an icon per node, the icons cut to their paths', async ($, on) => {
  await swarm($, on)
  for (const surface of ['vscode', 'mobile'] as const) {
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
    expect(await ui.find({ type: 'Box', key: 'card:main' })).toBeUndefined()
    await ui.unmount()
  }
})

test('desktop, VS Code and mobile list rows: the kind\'s 16 pixel icon and the Button, indented by depth', async ($, on) => {
  await swarm($, on)
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await mount($, surface)
    expect((await ui.findAll({ type: 'Button' })).map((b) => b.text))
      .toEqual(['◦ main idle', '● auth manager working · m', '! auth-refactor working · GPT X Low', '○ mapper queued · GPT X'])
    const rows = (await ui.findAll({ type: 'Box' })).filter((b) => b.props.flexDirection === 'row' && b.props.alignItems === 'center')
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
  expect(rows).toEqual(['Swarm  3 running, 0 done', '● auth manager working · m', '● auth-refactor working · GPT X Low', '● mapper queued · GPT X', '1 approval waiting: auth-refactor'])
  await ui.unmount()
})

test('a redraw for anything not drawn keeps the Svg source and the desktop cards; Elapsed is in whole minutes; a hand-off changes the Svg at its start and end only', async ($, on) => {
  const b = await swarm($, on)
  await b.clock.set(600_000) // a session started after time 0, so it has an Elapsed row
  b.emit([{ type: 'session.started', session_id: 'cx-2', thread_id: 't-two', owner: 'main', name: 'second', model: 'gpt-x' }, { type: 'turn.started', session_id: 'cx-2', thread_id: 't-two' }])
  await b.clock.advance(5000) // the hand-offs are over
  const ui = await mount($, 'vscode')
  const desk = await mount($, 'desktop')
  const elapsed = async () => (await ui.find({ type: 'Text', text: /^Elapsed/ }))?.text
  await ui.press({ key: 'c:t-two' })
  const [quiet, before, cardsBefore] = [await source(ui), await elapsed(), await drawn(desk)]
  // Tokens and activity arrive, the clock moves on: the pane is drawn again with the same source and the same cards.
  for (let i = 1; i <= 4; i++) {
    b.emit([{ type: 'tokens', session_id: 'cx-2', thread_id: 't-two', total: 1000 * i, context_window: 200_000 }, { type: 'activity', session_id: 'cx-2', thread_id: 't-two', text: `step ${i}` }])
    await b.clock.advance(1000)
    expect([await source(ui), await drawn(desk)]).toEqual([quiet, cardsBefore])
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
  // On the desktop the finished node's card changes, once.
  const cardsDone = await drawn(desk)
  expect(cardsDone === cardsBefore).toBe(false)
  for (const ms of [1000, 1000, 1000]) {
    b.emit([{ type: 'tokens', session_id: 'cx-2', thread_id: 't-two', total: 9000 + ms, context_window: 200_000 }])
    await b.clock.advance(ms)
    expect([await source(ui), await drawn(desk)]).toEqual([moving, cardsDone])
  }
  await b.clock.advance(2000)
  expect([count(await source(ui), 'class="flow'), await drawn(desk)]).toEqual([0, cardsDone])
  await ui.unmount()
  await desk.unmount()
})

test('the header wraps in a narrow pane: counts on the first line, Codex usage and the defaults on the next, nothing cut', async ($, on) => {
  on('store.get', (_, e) => ({ value: e.key === 'defaults' ? { version: 1, codex: { model: 'gpt-x', effort: 'low', tier: null, checked: true }, claude: null } : undefined }))
  const b = await swarm($, on)
  b.emit([{ type: 'codex.state', state: 'ready', usedPercent: 12 }])
  await b.clock.advance(500)
  const ui = await mount($, 'desktop', { ...PANE, bodyColumns: 40 })
  const header = (await ui.findAll({ type: 'Text' })).filter((t) => t.props.wrap === 'wrap' && /^(Swarm|Codex usage)/.test(t.text)).map((t) => t.text)
  expect(header).toEqual(['Swarm  3 working · 1 approval · 0 done', 'Codex usage 12%  Defaults: Codex GPT X Low'])
  expect((await ui.findAll({ type: 'Text' })).filter((t) => /^Swarm|Codex usage|Defaults/.test(t.text) && t.props.wrap === 'truncate-end')).toEqual([])
  await ui.unmount()
})

test('hand-offs travel their edges for 4.2 s on the mocked clock, then the pane is drawn again without them', async ($, on) => {
  const b = await swarm($, on)
  const ui = await mount($, 'vscode')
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
