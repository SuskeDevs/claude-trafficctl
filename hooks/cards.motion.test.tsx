import type { ClientSurface, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { COMMAND } from './commands'
import HandoffDot, { PASS_MS, dotAt } from './dots-client'
import type { DotProps } from './dots-client'
import { bootBridge, CORE } from './fake-bridge'
import { FLOW_MS } from './flows'
import Pulse, { PULSE_STEP_MS } from './pulse-client'

const PANE = { title: 'Swarm', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine) => $.ui.mount({ plugin: 'trafficctl', surface: 'desktop', component: 'Pane', requestId: 'swarm', props: PANE })
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

type El = { type: string; props: Record<string, unknown>; children?: unknown[] }
const kids = (el: El): El[] => (el.children ?? []).filter((c): c is El => typeof c === 'object' && c !== null)
const textOf = (el: unknown): string => (typeof el === 'string' ? el : typeof el === 'object' && el !== null ? ((el as El).children ?? []).map(textOf).join('') : '')
/** Every element of a tree, each with its parent. */
const walk = (el: El, parent?: El): [El, El | undefined][] => [[el, parent], ...kids(el).flatMap((k) => walk(k, el))]

/** Main, a Claude agent, and a Codex session working with a working subagent; their hand-offs over. */
async function quiet($: Engine, on: On) {
  const b = await bootBridge($, on)
  await $.agent.spawn({
    tool_use_id: 't', prompt: 'p', description: 'auth manager', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
  })
  b.emit([
    { type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth-refactor', model: 'gpt-x', effort: 'low' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-root' },
    { type: 'thread.started', session_id: 'cx-1', thread_id: 't-sub', parent_thread_id: 't-root', nickname: 'mapper', model: 'gpt-x' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-sub' },
  ])
  await b.clock.advance(FLOW_MS + 500)
  return b
}

test('desktop: every card Button is filled to the inner width; a still mark ends the label Button, a pulsing one is a Client after it', async ($, on) => {
  const b = await quiet($, on)
  b.emit([{ type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' }])
  await b.clock.advance(500)
  const ui = await mount($)
  const lines = async () => (await ui.findAll({ type: 'Button' })).filter((x) => /^(main|a:a1|c:t-\w+)(:status|:open)?$/.test(x.key ?? '')).map((x) => textOf(x))
  const pulses = async () => (await ui.findAll({ type: 'Client' })).filter((c) => c.key?.startsWith('pulse:')).map((c) => [c.key, c.props.module, c.props.props])
  // A card 36 wide holds 32 cells: a label's Button gives 8 to the icon, two gaps, the mark and the hotkey's badge, and takes back 2 when the mark is in it.
  expect((await lines()).map((l) => [[...l].length, l.replace(/ +/g, '|')])).toEqual([
    [26, 'main|◦'], [32, 'idle · this session|'], [24, 'auth manager|'], [32, 'working · m|'],
    [24, 'auth-refactor|'], [32, 'working · GPT X Low|'], [32, '1 approval waiting|'], [24, 'mapper|'], [32, 'working · GPT X|'],
  ])
  expect(await pulses()).toEqual([
    ['pulse:a:a1', 'hooks/pulse-client.tsx', { glyph: '●', color: 'claude' }], ['pulse:c:t-root', 'hooks/pulse-client.tsx', { glyph: '!', color: 'warning' }],
    ['pulse:c:t-sub', 'hooks/pulse-client.tsx', { glyph: '●', color: 'suggestion' }],
  ])
  // Pulsing: its colour for 750 ms, dim for the next, on the frame clock.
  const look = async () => (await ui.find({ type: 'Text', in: 'pulse:c:t-sub' }))?.props.dimColor
  const steps = [await look()]
  for (const ms of [PULSE_STEP_MS, PULSE_STEP_MS]) steps.push(await ui.advance(ms).then(look))
  expect(steps).toEqual([false, true, false])
  // Finished, the subagent's mark is plain Text at the end of its label's Button, and its pulse is gone.
  b.emit([{ type: 'turn.completed', session_id: 'cx-1', thread_id: 't-sub', status: 'completed' }])
  await b.clock.advance(500)
  expect((await lines()).slice(7).map((l) => [[...l].length, l.replace(/ +/g, '|')])).toEqual([[26, 'mapper|✓'], [32, 'done · GPT X|']])
  expect((await pulses()).map(([key]) => key)).toEqual(['pulse:a:a1', 'pulse:c:t-root'])
  await ui.unmount()
})

/** A surface as a module sees it, its timers held for the test to fire. */
function fake<S>() {
  const timers: { ms: number; fn: () => void; stopped: boolean }[] = []
  const sets: S[] = []
  const el = (type: string) => (props: Record<string, unknown>) => ({ type, props, children: props.children })
  const surface = {
    elements: { Box: el('Box'), Text: el('Text') }, state: undefined as S | undefined, columns: 0, rows: 0, beneath: [],
    isWindowFocused: true, isMotionReduced: false, onPointer: () => () => {}, onKey: () => () => {}, post: () => {},
    setState: (next: S) => void (sets.push(next), (surface.state = next)),
    every: (ms: number, fn: () => void) => {
      const timer = { ms, fn, stopped: false }
      timers.push(timer)
      return () => void (timer.stopped = true)
    },
  }
  const tick = (n = 1) => { for (let i = 0; i < n; i++) timers.filter((t) => !t.stopped).forEach((t) => t.fn()) }
  return { surface, as: surface as unknown as ClientSurface<S>, timers, sets, tick }
}
/** The JSX children as the fake's elements hold them. */
const flat = (el: unknown): El[] => [el].flat(Infinity).filter((c): c is El => typeof c === 'object' && c !== null)

test('the pulse module: one timer, state set from it alone, a step each 750 ms; still under reduced motion; no step while the window is not focused', () => {
  const f = fake<number>()
  const draw = () => {
    const t = Pulse({ glyph: '●', color: 'claude' }, f.as) as unknown as El
    return [t.props.color, t.props.dimColor, textOf({ ...t, children: [t.props.children].flat() })]
  }
  // Drawn three times with nothing between, as a resize and new props would: one timer, no state.
  expect([[draw(), draw(), draw()], f.timers.map((t) => t.ms), f.sets]).toEqual([[['claude', false, '●'], ['claude', false, '●'], ['claude', false, '●']], [PULSE_STEP_MS], []])
  f.tick()
  expect([f.sets, draw()]).toEqual([[1], ['claude', true, '●']])
  f.tick()
  expect([f.sets, draw()]).toEqual([[1, 0], ['claude', false, '●']])
  f.surface.isWindowFocused = false
  f.tick()
  f.surface.isWindowFocused = true
  f.surface.isMotionReduced = true
  f.tick()
  f.surface.state = 1
  expect([f.sets, draw()]).toEqual([[1, 0], ['claude', false, '●']])
})

const LINE: DotProps = { points: [[0.5, 0.5, 0], [0.5, 2.5, 2], [4, 2.5, 2]], rows: [1.5, 7], up: false, color: 'suggestion', ms: FLOW_MS }
const near = (p: { x: number; y: number } | undefined) => p && [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]

test('the dot runs its points down from the parent or up from the child, three passes of 1.4 s, and is gone after the hand-off', () => {
  // A card line one row tall: down the rail to 4.5, then across to 4. A row weighs two columns, so the drop is 8 of 11.5.
  const at = (p: DotProps, t: number) => near(dotAt(p, t, 1))
  expect([0, PASS_MS / 2, PASS_MS * (8 / 11.5), PASS_MS - 1].map((t) => at(LINE, t))).toEqual([[0.5, 0.5], [0.5, 3.4], [0.5, 4.5], [4, 4.5]])
  const up = { ...LINE, up: true }
  expect([0, PASS_MS / 2, PASS_MS * (3.5 / 11.5), PASS_MS - 1].map((t) => at(up, t))).toEqual([[4, 4.5], [0.5, 3.4], [0.5, 4.5], [0.5, 0.5]])
  // Each pass starts again from its end; the third is the last, and the hand-off's time cuts it short.
  expect([PASS_MS, 2 * PASS_MS + PASS_MS / 2, 3 * PASS_MS, -1].map((t) => at(LINE, t))).toEqual([[0.5, 0.5], [0.5, 3.4], undefined, undefined])
  expect(at({ ...LINE, ms: 2000 }, 2000)).toBeUndefined()
  // Card lines drawn 1.5 rows tall move the branch down to 5.5.
  expect(near(dotAt(LINE, PASS_MS - 1, 1.5))).toEqual([4, 5.5])
})

test('the dot module: its frame clock moves it, measured to its region; none under reduced motion, a still frame while unfocused, none after the hand-off', () => {
  const f = fake<number>()
  f.surface.rows = 1.5 + 7 * 1.25 // card lines 1.25 rows tall: the branch at 2.5 + 2.5
  const dot = () => {
    const [placed] = flat((HandoffDot(LINE, f.as) as unknown as El).props.children)
    return placed === undefined ? undefined : [placed.props.top, placed.props.left, flat(placed.props.children)[0]?.props.dimColor]
  }
  expect([dot(), dot(), f.sets, f.timers.length]).toEqual([[0, 0, false], [0, 0, false], [], 1])
  // Half a pass in, 0.7 s: 6.25 of the path's 12.5, down the rail to 3.625, the dot's middle.
  f.tick(14)
  expect(dot()).toEqual([3.125, 0, false])
  f.surface.isWindowFocused = false
  f.tick(4)
  expect([f.sets.length, dot()]).toEqual([14, [3.125, 0, false]])
  f.surface.isWindowFocused = true
  f.surface.isMotionReduced = true
  expect(dot()).toBeUndefined()
  f.surface.isMotionReduced = false
  f.tick(54) // to 3.6 s, past 85% of the hand-off: the dot dims
  expect(dot()?.[2]).toBe(true)
  f.tick(FLOW_MS / 50)
  expect([f.surface.state, f.timers[0]?.stopped, dot()]).toEqual([FLOW_MS, true, undefined])
})

test('desktop: a Codex hand-off puts one dot Client in the gutter beside the children, under the parent and clear of every card, until it ends', async ($, on) => {
  const b = await quiet($, on)
  const ui = await mount($)
  const dots = async () => (await ui.findAll({ type: 'Client' })).filter((c) => c.key?.startsWith('dot:'))
  expect(await dots()).toEqual([])
  const start = b.clock.now()
  b.emit([{ type: 'session.started', session_id: 'cx-2', thread_id: 't-two', owner: 'main', name: 'second', model: 'gpt-x' }])
  await b.clock.advance(300)
  const [one, ...more] = await dots()
  const props = one?.props.props as DotProps
  expect([one?.key, one?.props.module, props.up, props.color, more]).toEqual([`dot:main>c:t-two:codex:${start}`, 'hooks/dots-client.tsx', false, 'suggestion', []])
  // Down main's rail past the agent's card (2 lines) and the session's block (two cards, 4 lines), to the new card's branch and across.
  expect([props.points, props.rows]).toEqual([[[0.5625, 0.5, 0], [0.5625, 3.025, 6], [4, 3.025, 6]], [2, 8]])
  const all = walk((await ui.drawn()) as El)
  const [holder, container] = all.find(([el]) => kids(el).some((k) => k.type === 'Client' && k.props.key === one?.key))!
  expect(holder.props).toEqual({ key: 'at:dot:main>c:t-two:codex:4700', position: 'absolute', top: 0, bottom: 0, left: -0.5, width: 4.5 })
  // Its Box holds main's children: right under main's card, and each child's row starts with a column of lines 4 wide, its cards beyond.
  const parent = all.find(([el]) => el === container)![1]!
  expect(kids(parent)[0]?.props.key).toBe('card:main')
  const rows = kids(container!).filter((k) => k !== holder && k.props.position !== 'absolute')
  expect(rows.map((r) => [kids(r)[0]?.props.width, walk(kids(r)[0]!).some(([el]) => String(el.props.key).startsWith('card:'))])).toEqual([[4, false], [4, false], [4, false]])
  expect(walk(holder).filter(([el]) => String(el.props.key).startsWith('card:'))).toEqual([])
  // An approval goes up in amber; a Claude agent's spawn draws no dot.
  b.emit([{ type: 'approval.opened', session_id: 'cx-2', thread_id: 't-two', approval_id: 'ap-2' }])
  await $.agent.spawn({ tool_use_id: 'u', prompt: 'p', description: 'tester', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false })
  await b.clock.advance(300)
  expect((await dots()).map((c) => [(c.props.props as DotProps).up, (c.props.props as DotProps).color])).toEqual([[false, 'suggestion'], [true, 'warning']])
  // Reduced motion draws no dot and keeps the marks still.
  await ui.setMotionReduced(true)
  await ui.advance(PULSE_STEP_MS)
  expect([await ui.find({ type: 'Text', in: one!.key }), (await ui.find({ type: 'Text', in: 'pulse:c:t-two' }))?.props.dimColor]).toEqual([undefined, false])
  await b.clock.advance(FLOW_MS)
  expect(await dots()).toEqual([])
  await ui.unmount()
})

test('/trafficctl with no surface attached yet says the pane shows once the app draws it; any other reason is given as before', async ($, on) => {
  let reason = 'no-surface: no surface is attached ($.session.surfaces() is empty)'
  on('ui.open', () => ({ value: { isPlaced: false, reason } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  await bootBridge($, on)
  const run = async () => (await $.command.run({ command: COMMAND, args: '', ...TYPED })).text
  expect(await run()).toBe('Opened the Swarm pane; it shows as soon as the app draws it.')
  reason = 'the terminal is 100 columns wide, under 110'
  expect(await run()).toBe('The Swarm pane is open but not drawn yet: the terminal is 100 columns wide, under 110')
})

