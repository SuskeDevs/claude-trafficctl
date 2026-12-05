import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { bootBridge, CORE } from './fake-bridge'
import { FLOW_MS } from './flows'

const PANE = { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const
const mount = ($: Engine, props: object = {}) =>
  $.ui.mount({ plugin: 'trafficctl', surface: 'terminal', component: 'Pane', requestId: 'swarm', props: { ...PANE, ...props } as typeof PANE })
const spawn = ($: Engine) => $.agent.spawn({
  tool_use_id: 't', prompt: 'p', description: 'auth manager', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false,
})

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** Raster cells back as [codePoint, foreground] per cell. */
function decode(cells: string): [number, number][] {
  const bytes: number[] = []
  for (let i = 0; i < cells.length; i += 4) {
    const v = [0, 1, 2, 3].reduce((n, k) => (n << 6) | Math.max(0, B64.indexOf(cells[i + k]!)), 0)
    bytes.push((v >> 16) & 255, (v >> 8) & 255, v & 255)
  }
  const word = (at: number) => (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
  return Array.from({ length: Math.floor(bytes.length / 12) }, (_, i) => [word(i * 12), word(i * 12 + 4)])
}

/** A terminal session whose blits the test takes, or denies with `deny.why`; `moves` is what the animation logged. */
async function session($: Engine, on: On) {
  const blits: string[] = []
  const deny = { why: undefined as string | undefined }
  on('ui.blit', (_, e) => (blits.push((e as { cells: string }).cells), { value: deny.why === undefined ? {} : { deny: deny.why } }))
  const b = await bootBridge($, on)
  const moves = () => b.logs.filter((line) => line.startsWith('the Swarm graph'))
  /** What a blit changed from the mounted Raster's cells: [cell, glyph, colour]. */
  const changes = async (ui: { find: (q: { type: 'Raster' }) => Promise<{ props: Record<string, unknown> } | undefined> }, cells: string | undefined) => {
    const still = decode(String((await ui.find({ type: 'Raster' }))?.props.cells))
    return decode(cells ?? '').flatMap(([cp, fg], i) => (cp !== still[i]![0] || fg !== still[i]![1] ? [[i, String.fromCodePoint(cp), fg]] : []))
  }
  // Ticks of 750 ms from a multiple of 1500 fall in the glyphs' dim half.
  const align = () => b.clock.set(Math.ceil((b.clock.now() + 1) / 1500) * 1500)
  return { b, blits, deny, moves, changes, align }
}

test('nothing moves without something live, nor in a text tree; a working glyph dims every other 750 ms, held still under reduced motion and unfocused', async ($, on) => {
  const { b, blits, moves, changes, align } = await session($, on)
  let ui = await mount($)
  await b.clock.advance(3000)
  expect([blits, moves()]).toEqual([[], []])
  await ui.unmount()
  await spawn($)
  ui = await mount($, { bodyColumns: 30 })
  await b.clock.advance(3000)
  expect([await ui.find({ type: 'Client' }), blits, moves(), (await ui.findAll({ type: 'Text', text: /─ / })).map((t) => t.text)])
    .toEqual([undefined, [], [], ['└─ ✻ ● auth manager  m']])
  await ui.unmount()

  await align()
  ui = await mount($)
  expect(moves()).toEqual(['the Swarm graph moves every 750 ms'])
  await b.clock.advance(750)
  const [glyph] = await changes(ui, blits[0])
  expect([blits.length, glyph?.slice(1)]).toEqual([1, ['●', 0xab7b6b]])
  await b.clock.advance(750)
  expect([blits.length, await changes(ui, blits[1])]).toEqual([2, []])
  // Reduced motion: the still cells go back if a dim frame shows, and nothing more is sent.
  await b.clock.advance(750)
  await ui.setMotionReduced(true)
  await b.clock.advance(3000)
  expect([blits.length, await changes(ui, blits[3]), moves().slice(-1)]).toEqual([4, [], ['the Swarm graph is still']])
  // Unfocused: no new frames until the window has the focus again.
  await ui.setMotionReduced(false)
  await ui.setWindowFocused(false)
  await b.clock.advance(3000)
  await ui.setWindowFocused(true)
  expect([blits.length, moves().slice(-3)]).toEqual([4, ['the Swarm graph moves every 750 ms', 'the Swarm graph is still', 'the Swarm graph moves every 750 ms']])
  await ui.unmount()
})

test('a Codex hand-off runs a ● along its edge every 50 ms, down for a start and up for an approval, three passes, then nothing', { timeoutMs: 20000 }, async ($, on) => {
  const { b, blits, moves, changes } = await session($, on)
  await spawn($)
  await b.clock.advance(FLOW_MS)
  const ui = await mount($)
  /** The [row, column] the ● stood on, frame by frame, over `ms` in steps of `step`; a working glyph is a ● too, so its dimmed cell is left out. */
  const dots = async (ms: number, step = 50) => {
    const [from, at] = [blits.length, [] as [number, number][]]
    for (let t = 0; t < ms; t += step) await b.clock.advance(step)
    const raster = (await ui.find({ type: 'Raster' }))?.props
    const [columns, still] = [Number(raster?.columns), decode(String(raster?.cells))]
    for (const cells of blits.slice(from)) {
      for (const [i, glyph] of await changes(ui, cells)) {
        if (glyph === '●' && still[Number(i)]![0] !== 0x25cf) at.push([Math.floor(Number(i) / columns), Number(i) % columns])
      }
    }
    return at
  }
  /**
   * Whether the ● runs one way along the edge, measured as its distance from the edge's top cell under the parent's box:
   * away from it for a start (`way` 1), towards it for an approval (-1), going back only where a pass starts again (twice
   * in three passes), and then from or to that top cell.
   */
  const runs = (at: [number, number][], way: 1 | -1) => {
    const top = at.reduce((a, c) => (c[0] < a[0] ? c : a), at[0] ?? [0, 0])
    const d = at.map(([r, c]) => Math.abs(r - top[0]) + Math.abs(c - top[1]))
    const step = (i: number) => Math.sign(d[i + 1]! - d[i]!) * way
    const back = d.slice(1).flatMap((_, i) => (step(i) < 0 ? [way > 0 ? d[i + 1]! : d[i]!] : []))
    return [d.length > 10, d.slice(1).filter((_, i) => step(i) > 0).length > 2, back.length <= 2 && back.every((x) => x === 0)]
  }
  b.emit([{ type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth-refactor', model: 'gpt-x' }])
  expect(runs(await dots(FLOW_MS + 500), 1)).toEqual([true, true, true])
  expect(moves().slice(-3)).toEqual(['the Swarm graph moves every 750 ms', 'the Swarm graph moves every 50 ms', 'the Swarm graph moves every 750 ms'])
  // Past the hand-off the drawing is redrawn without it: the working agent's glyph alone moves.
  expect(await dots(3000, 750)).toEqual([])

  b.emit([{ type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' }])
  expect(runs(await dots(FLOW_MS + 500), -1)).toEqual([true, true, true])
  expect(await dots(3000, 750)).toEqual([])
  await ui.unmount()
})

test('a denied blit stops the timer quietly until the Raster is drawn again', async ($, on) => {
  const { b, blits, deny, moves, align } = await session($, on)
  await spawn($)
  await b.clock.advance(FLOW_MS)
  await align()
  const ui = await mount($)
  await b.clock.advance(750)
  deny.why = 'not mounted'
  await b.clock.advance(750)
  await b.clock.advance(3000)
  expect([blits.length, moves().slice(-2)]).toEqual([2, ['the Swarm graph is still', 'the Swarm graph stopped moving until it is drawn again: not mounted']])
  // Picking a node draws the pane again, and the glyph moves on from that drawing.
  deny.why = undefined
  await ui.press({ key: 'a:a1' })
  await b.clock.advance(750)
  expect([blits.length, moves().slice(-1)]).toEqual([3, ['the Swarm graph moves every 750 ms']])
  await ui.unmount()
})
