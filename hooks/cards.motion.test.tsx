import type { ClientSurface, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { COMMAND } from './commands'
import { bootBridge, CORE } from './fake-bridge'
import { FLOW_MS } from './flows'
import Pulse, { PULSE_STEP_MS } from './pulse-client'

const PANE = { title: 'Swarm', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine) => $.ui.mount({ plugin: 'trafficctl', surface: 'desktop', component: 'Pane', requestId: 'swarm', props: PANE })
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

type El = { type: string; props: Record<string, unknown>; children?: unknown[] }
const textOf = (el: unknown): string => (typeof el === 'string' ? el : typeof el === 'object' && el !== null ? ((el as El).children ?? []).map(textOf).join('') : '')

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

test('desktop: every card Button is filled to the inner width; the status mark sits before the label Button, still as Text, pulsing as a Client', async ($, on) => {
  const b = await quiet($, on)
  b.emit([{ type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' }])
  await b.clock.advance(500)
  const ui = await mount($)
  const lines = async () => (await ui.findAll({ type: 'Button' })).filter((x) => /^(main|a:a1|c:t-\w+)(:status|:open)?$/.test(x.key ?? '')).map((x) => textOf(x))
  const pulses = async () => (await ui.findAll({ type: 'Client' })).filter((c) => c.key?.startsWith('pulse:')).map((c) => [c.key, c.props.module, c.props.props])
  // The card's first row, in order: as on the terminal, the icon, the mark, then the label's Button in its Box.
  const row = async (key: string): Promise<El[]> => {
    const objects = (el: El | undefined): El[] => (el?.children ?? []).filter((c): c is El => typeof c === 'object' && c !== null)
    return objects(objects((await ui.find({ type: 'Box', key: `card:${key}` })) as El | undefined)[0])
  }
  const shape = async (key: string) => (await row(key)).map((c) => (c.props.key as string | undefined) ?? c.type)
  const mark = async (key: string) => textOf((await row(key))[1])
  // A card 36 wide holds 32 cells: a label's Button gives 8 to the icon, two gaps, the mark and the hotkey's badge.
  expect((await lines()).map((l) => [[...l].length, l.replace(/ +/g, '|')])).toEqual([
    [24, 'main|'], [32, 'idle · this session|'], [24, 'auth manager|'], [32, 'working · m|'],
    [24, 'auth-refactor|'], [32, 'working · GPT X Low|'], [32, '1 approval waiting|'], [24, 'mapper|'], [32, 'working · GPT X|'],
  ])
  expect([await shape('main'), await mark('main'), await shape('a:a1')]).toEqual([['Svg', 'Text', 'Box'], '◦', ['Svg', 'pulse:a:a1', 'Box']])
  expect(await pulses()).toEqual([
    ['pulse:a:a1', 'hooks/pulse-client.tsx', { glyph: '●', color: 'claude' }], ['pulse:c:t-root', 'hooks/pulse-client.tsx', { glyph: '!', color: 'warning' }],
    ['pulse:c:t-sub', 'hooks/pulse-client.tsx', { glyph: '●', color: 'suggestion' }],
  ])
  // Pulsing: its colour for 750 ms, dim for the next, on the frame clock.
  const look = async () => (await ui.find({ type: 'Text', in: 'pulse:c:t-sub' }))?.props.dimColor
  const steps = [await look()]
  for (const ms of [PULSE_STEP_MS, PULSE_STEP_MS]) steps.push(await ui.advance(ms).then(look))
  expect(steps).toEqual([false, true, false])
  // Finished, the subagent's mark is plain Text before its label's Button, and its pulse is gone.
  b.emit([{ type: 'turn.completed', session_id: 'cx-1', thread_id: 't-sub', status: 'completed' }])
  await b.clock.advance(500)
  expect((await lines()).slice(7).map((l) => [[...l].length, l.replace(/ +/g, '|')])).toEqual([[24, 'mapper|'], [32, 'done · GPT X|']])
  expect([await shape('c:t-sub'), await mark('c:t-sub')]).toEqual([['Svg', 'Text', 'Box'], '✓'])
  expect((await pulses()).map(([key]) => key)).toEqual(['pulse:a:a1', 'pulse:c:t-root'])
  // Under reduced motion a mark stays in its colour, even half a cycle on.
  await ui.advance(PULSE_STEP_MS)
  const dim = (await ui.find({ type: 'Text', in: 'pulse:c:t-root' }))?.props.dimColor
  await ui.setMotionReduced(true)
  await ui.advance(PULSE_STEP_MS)
  expect([dim, (await ui.find({ type: 'Text', in: 'pulse:c:t-root' }))?.props.dimColor]).toEqual([true, false])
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

