import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { COMMAND } from './commands'
import { bootBridge } from './fake-bridge'

const PANE = { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine, surface: 'terminal' | 'desktop' | 'vscode', props: object = {}) =>
  $.ui.mount({ plugin: 'trafficctl', surface, component: 'Pane', requestId: 'swarm', props: { ...PANE, ...props } as typeof PANE })
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const SUBS = 30

/** 63 nodes: main and two running Codex sessions, each with 30 finished subagents; those of cx-1 ended a minute before those of cx-2. */
async function bigSwarm($: Engine, on: On) {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('fs.exists', () => ({ value: true }))
  on('fs.write', () => ({ value: undefined }))
  const b = await bootBridge($, on)
  await b.clock.advance(1000)
  const subs = (n: number) => Array.from({ length: SUBS }, (_, i) => `s${n}-${i}`)
  for (const n of [1, 2]) {
    b.emit([
      { type: 'session.started', session_id: `cx-${n}`, thread_id: `t-${n}`, owner: 'main', name: `build-${n}` },
      { type: 'turn.started', session_id: `cx-${n}`, thread_id: `t-${n}` },
      ...subs(n).map((id, i) => ({ type: 'thread.started', session_id: `cx-${n}`, thread_id: id, parent_thread_id: `t-${n}`, nickname: `worker-${n}-${i}` })),
    ])
  }
  for (const n of [1, 2]) {
    await b.clock.advance(60_000)
    b.emit(subs(n).map((id) => ({ type: 'turn.completed', session_id: `cx-${n}`, thread_id: id, turn_id: `u-${id}`, status: 'completed' })))
  }
  await b.clock.advance(500)
  return b
}

const header = async (ui: { find: (q: { type: 'Text'; text: RegExp }) => Promise<{ text: string } | undefined> }) => (await ui.find({ type: 'Text', text: /^Swarm/ }))?.text

test('past 60 nodes the oldest finished branch folds; its node has a hotkey, its detail lists what it holds, and Show all and Fold switch', async ($, on) => {
  await bigSwarm($, on)
  const ui = await mount($, 'terminal')
  expect(await header(ui)).toBe('Swarm  2 working · 0 approvals · 60 done · 30 folded')
  const keys = async () => (await ui.findAll({ type: 'Button' })).map((b) => [b.key, b.props.hotkey])
  expect((await keys()).slice(0, 5)).toEqual([['unfold', undefined], ['main', '1'], ['c:t-1', '2'], ['fold:c:t-1', '3'], ['c:t-2', '4']])
  expect(await ui.find({ type: 'Raster' })).toBeDefined()

  await ui.press({ key: 'fold:c:t-1' })
  expect((await ui.find({ type: 'Text', text: /Folded finished nodes/ }))?.text).toBe('+30 finished · Folded finished nodes')
  const lines = (await ui.findAll({ type: 'Text', text: /^worker-1-\d+ · / })).map((t) => t.text)
  expect([lines.length, lines[0]]).toEqual([SUBS, 'worker-1-0 · done · 1m'])

  await ui.press({ key: 'show-all' })
  expect(await header(ui)).toBe('Swarm  2 working · 0 approvals · 60 done')
  expect((await keys()).filter(([key]) => /^(main|c:)/.test(String(key)))).toHaveLength(63)
  expect((await keys())[0]).toEqual(['fold', undefined])
  // The picked fold is gone, so the detail falls back to main.
  expect((await ui.find({ type: 'Text', text: /Main session/ }))?.text).toBe('main · Main session · idle')
  await ui.press({ key: 'fold' })
  expect(await header(ui)).toBe('Swarm  2 working · 0 approvals · 60 done · 30 folded')
  await ui.unmount()

  // The narrow text tree draws the fold as a row of its own.
  const narrow = await mount($, 'terminal', { bodyColumns: 30 })
  expect((await narrow.find({ type: 'Text', text: /\+30 finished$/ }))?.text).toBe('│  └─ +30 finished')
  await narrow.unmount()

  // Clear hides the finished nodes; the 3 left need no folding, so nothing is counted twice.
  expect((await $.command.run({ command: COMMAND, args: 'clear', ...TYPED })).text).toBe('Cleared 60 finished nodes from the pane. The history and the bridge keep them.')
  const cleared = await mount($, 'terminal')
  expect(await header(cleared)).toBe('Swarm  2 working · 0 approvals · 0 done · 60 cleared')
  expect(await cleared.find({ type: 'Button', key: 'unfold' })).toBeUndefined()
})

test('the fold node draws as a dim one-line card on desktop and as a group in the Svg picture', async ($, on) => {
  await bigSwarm($, on)
  const desktop = await mount($, 'desktop')
  const card = await desktop.find({ type: 'Box', key: 'card:fold:c:t-1' })
  expect([card?.props.borderColor, card?.props.borderDimColor]).toEqual(['inactive', true])
  // Its one Button is filled out to the card's room less the hotkey's badge, so the whole card picks it.
  const fold = await desktop.find({ type: 'Button', key: 'fold:c:t-1' })
  expect([fold?.props.hotkey, fold?.text.replace(/\u2007+/, '|'), [...(fold?.text ?? '')].length]).toEqual(['3', '+30 finished|', 29])
  expect((await desktop.findAll({ type: 'Text', text: '+30 finished' })).length).toBe(1)
  await desktop.unmount()

  const vscode = await mount($, 'vscode')
  const source = String((await vscode.find({ type: 'Svg' }))?.props.source)
  expect(source).toMatch(/<g class="node fold"[^>]*><title>\+30 finished, folded finished nodes<\/title>/)
  expect((await vscode.find({ type: 'Button', key: 'fold:c:t-1' }))?.props.hotkey).toBe('3')
})
