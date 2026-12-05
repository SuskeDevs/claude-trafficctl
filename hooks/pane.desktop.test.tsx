import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { FILL } from './cards'
import { bootBridge, CORE } from './fake-bridge'

const PANE = { title: 'Swarm', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const WIDGET = { ...PANE, bodyColumns: 36, placement: 'widget', anchoredEdges: ['bottom', 'right'], scroll: { offset: 0, bodyRows: 8 } } as const
type Surface = 'desktop' | 'vscode' | 'mobile' | 'terminal'
const mount = ($: Engine, surface: Surface, props: object = PANE) =>
  $.ui.mount({ plugin: 'trafficctl', surface, component: 'Pane', requestId: 'swarm', props: props as typeof PANE })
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
const kids = (b: Found) => (b.children ?? []).filter((c): c is Found => typeof c === 'object' && c !== null)
/** A child as its parent holds it: its key is in its props, and a Box's hover comes with it. */
const keyed = (b: Found, key: string) => kids(b).some((k) => k.props?.key === key)
/** An element's shown text: its strings and its children's, in order. */
const textOf = (el: unknown): string =>
  typeof el === 'string' ? el : typeof el === 'object' && el !== null ? ((el as Found).children ?? []).map(textOf).join('') : ''
/** A card line's words, without the fill out to the card's width and the status mark after it. */
const words = (el: unknown): string => textOf(el).split(FILL)[0]!
/** Each card as [key, outline, colour, icon alt, label, its other lines], in document order. */
async function cards(ui: { findAll: (q: { type: 'Box' }) => Promise<Found[]> }) {
  const boxes = (await ui.findAll({ type: 'Box' })).filter((b) => b.key?.startsWith('card:'))
  return boxes.map((b) => {
    const [row, ...more] = kids(b) as [Found, ...Found[]]
    const [icon, label] = kids(row) as [Found, Found]
    return [b.key, b.props.borderStyle, b.props.borderColor, icon.props.alt, words(label), more.map(words).join(' / ')]
  })
}
// A Button's press handle is new on each drawing, as the list rows' always were; what is drawn is the rest.
const drawn = async (ui: { findAll: (q: { type: 'Box' }) => Promise<Found[]> }) =>
  JSON.stringify((await ui.findAll({ type: 'Box' })).filter((b) => b.key?.startsWith('card:')), (key, value: unknown) => (key === 'press' ? undefined : value))

test('desktop draws native cards joined by tree lines, each card a press target; no Svg drawing and no list', async ($, on) => {
  await swarm($, on)
  const ui = await mount($, 'desktop')
  expect((await ui.findAll({ type: 'Svg' })).filter((s) => String(s.props.alt).startsWith('Swarm graph'))).toEqual([])
  expect(await cards(ui)).toEqual([
    ['card:main', 'round', 'text', 'Main session', 'main', 'idle · this session'],
    ['card:a:a1', 'round', 'claude', 'Claude subagent', 'auth manager', 'working · m'],
    ['card:c:t-root', 'round', 'warning', 'Codex session', 'auth-refactor', 'working · GPT X Low / 1 approval waiting'],
    ['card:c:t-sub', 'dashed', 'suggestion', 'Codex subagent', 'mapper', 'queued · GPT X'],
  ])
  // Each icon is the kind's 16 pixel Svg image; the label is bold and cut at the edge; a card keeps a set width, hides what runs past it and lights under the pointer.
  const icons = (await ui.findAll({ type: 'Svg' })).filter((s) => s.props.width === 16)
  expect(icons.map((i) => [/class="ic ic-(\w+)"/.exec(String(i.props.source))?.[1], i.props.isInteractive])).toEqual([['main', undefined], ['claude', undefined], ['codex', undefined], ['codex', undefined]])
  expect((await ui.find({ type: 'Text', text: 'auth manager' }))?.props).toMatchObject({ bold: true, wrap: 'truncate-end' })
  const main = kids((await ui.findAll({ type: 'Box' })).find((b) => keyed(b, 'card:main'))!).find((k) => k.props.key === 'card:main') as Found & { hover?: unknown }
  expect([main.props.width, main.props.overflow, main.hover]).toEqual([36, 'hidden', { borderColor: 'text', borderDimColor: false }])
  // No boxes nest the children and no list rows: thin lines join them, a rail and a branch per child, the last child's rail ending at its branch.
  const boxes = await ui.findAll({ type: 'Box' })
  expect(boxes.filter((b) => b.props.borderStyle === 'quote' || (b.props.flexDirection === 'row' && b.props.alignItems === 'center'))).toEqual([])
  const lines = boxes.filter((b) => /^(rail|branch|on):/.test(b.key ?? ''))
  expect(lines.map((b) => b.key)).toEqual(['rail:a:a1', 'branch:a:a1', 'on:a:a1', 'rail:c:t-root', 'branch:c:t-root', 'rail:c:t-sub', 'branch:c:t-sub'])
  expect(lines.every((b) => b.props.backgroundColor === 'inactive')).toBe(true)
  expect(lines.slice(0, 3).map((b) => [b.props.width, b.props.height, b.props.flexGrow])).toEqual([[0.125, 1.5, undefined], [undefined, 0.05, undefined], [0.125, undefined, 1]])
  // Each child sits beside its lines: the column holding them steps in 4 cells, and the card's own column follows it.
  const step = boxes.find((b) => keyed(b, 'rail:c:t-sub'))
  expect(step?.props.width).toBe(4)
  // Pressing a card's title or its status line picks the node, as a list row did: the selected outline moves, its style and so its size unchanged, and the details follow.
  await ui.press({ key: 'c:t-sub' })
  expect((await cards(ui)).map((c) => [c[1], c[2]])).toEqual([['round', 'inactive'], ['round', 'claude'], ['round', 'warning'], ['dashed', 'text']])
  await ui.press({ key: 'a:a1:status' })
  expect([(await cards(ui)).map((c) => [c[1], c[2]]), (await ui.find({ type: 'Text', text: /Claude subagent ·/ }))?.text])
    .toEqual([[['round', 'inactive'], ['round', 'text'], ['round', 'warning'], ['dashed', 'suggestion']], 'auth manager · Claude subagent · working'])
  expect((await ui.findAll({ type: 'Button' })).filter((b) => /^(main|a:a1|c:t-root|c:t-sub)$/.test(b.key ?? '')).map((b) => b.props.hotkey)).toEqual(['1', '2', '3', '4'])
  await ui.unmount()
})

test('a long label, a long model and an approval stay inside the card: each line is cut after a word to the room inside it', async ($, on) => {
  const b = await swarm($, on)
  b.emit([{ type: 'session.started', session_id: 'cx-2', thread_id: 't-long', owner: 'main', name: 'Migrate every date helper to the new calendar module',
    model: 'gpt-6.2-codex-sol-preview-extended', effort: 'xhigh', cwd: '/home/u/repo' },
  { type: 'thread.status', session_id: 'cx-2', thread_id: 't-long', status: 'active', flags: ['waitingOnApproval'] },
  ...[2, 3].map((n) => ({ type: 'approval.opened', session_id: 'cx-2', thread_id: 't-long', approval_id: `ap-${n}` }))])
  await b.clock.advance(500)
  for (const columns of [80, 20]) {
    const ui = await mount($, 'desktop', { ...PANE, bodyColumns: columns })
    const card = (await cards(ui)).find((c) => c[0] === 'card:c:t-long')!
    const width = (await ui.find({ type: 'Box', key: 'card:c:t-long' }))?.props.width as number
    const lines = [card[4], ...String(card[5]).split(' / ')] as string[]
    expect([width, lines]).toEqual(columns === 80
      ? [36, ['Migrate every date…', 'needs approval · GPT 6.2 Codex…', '2 approvals waiting']]
      : [17, ['Migr…', 'needs…', '2 approvals…']])
    // The label row also holds the icon, two gaps, the glyph and the hotkey's badge: 8 cells.
    expect(lines.map((line, i) => [...line].length <= width - 4 - (i === 0 ? 8 : 0))).toEqual([true, true, true])
    await ui.unmount()
  }
})

test('a pane of 100 columns or more puts the details beside the tree; a narrower one below it; the terminal keeps its list', async ($, on) => {
  await swarm($, on)
  const wide = await mount($, 'desktop', { ...PANE, bodyColumns: 120 })
  await wide.press({ key: 'a:a1' })
  const row = (await wide.findAll({ type: 'Box' })).find((b) => keyed(b, 'tree'))
  expect([row?.props.flexDirection, kids(row!).map((k) => [k.props.key, k.props.width])]).toEqual(['row', [['tree', 46], ['details', undefined]]])
  expect(textOf(kids(row!)[1])).toMatch(/^auth manager · Claude subagent · working/)
  await wide.unmount()
  const narrow = await mount($, 'desktop', { ...PANE, bodyColumns: 50 })
  expect([await narrow.find({ type: 'Box', key: 'tree' }), (await narrow.find({ type: 'Box', key: 'card:c:t-sub' }))?.props.width]).toEqual([undefined, 36])
  // Under 60 columns a level steps in 2 cells.
  expect((await narrow.findAll({ type: 'Box' })).find((b) => keyed(b, 'rail:c:t-sub'))?.props.width).toBe(2)
  await narrow.unmount()
  const terminal = await mount($ as Engine, 'terminal' as Surface, PANE)
  expect([(await terminal.findAll({ type: 'Button' })).map((b) => b.key).slice(0, 4), await terminal.find({ type: 'Box', key: 'card:main' })])
    .toEqual([['main', 'a:a1', 'c:t-root', 'c:t-sub'], undefined])
  await terminal.unmount()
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

test('VS Code and mobile list rows: the kind\'s 16 pixel icon and the Button, indented by depth', async ($, on) => {
  await swarm($, on)
  for (const surface of ['vscode', 'mobile'] as const) {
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
