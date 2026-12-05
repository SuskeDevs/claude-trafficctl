// The terminal pane's moving marks (plan 11.4): the pulsing status glyphs and
// the hand-off dots on the graph's Raster. A surface module cannot draw a
// Raster, so a `$.clock` timer repaints the mounted one with `$.ui.blit`,
// never running the render hook: every 750 ms while only marks pulse, every
// 50 ms while a dot travels, and a frame only when something on it moved.
// Each drawing of the Raster hands its cells and what moves on them here, so
// the frames always start from the last drawing. The timer runs only while
// something moves, the window has the focus and the person has not asked for
// less motion, as viewer-client.tsx reports; until it has, nothing moves. A
// denied blit (the pane closed, drawn again at another size) stops it until
// the next drawing.

import type { EngineInterface, On } from 'claude-code'
import type { RasterCells } from './draw-raster'
import { rasterFrame } from './draw-raster'
import { PULSE_STEP_MS } from './pulse-client'
import type { Viewer } from './viewer-client'

/** The key the viewer report's Client is drawn under, beside the Raster. */
export const VIEWER = 'viewer'
const FRAME_MS = 50

type Scene = { requestId: string; key: string; r: RasterCells; moved: string }
let scene: Scene | undefined
let viewer: Viewer | undefined
let timer: { ms: number; cancel: () => void } | undefined

function stop($: EngineInterface): void {
  if (timer === undefined) return
  timer.cancel()
  timer = undefined
  $.ui.log('the Swarm graph is still', { to: 'debug' })
}

/** Starts, changes or stops the timer for what moves now; under reduced motion, puts the still cells back first. */
function sync($: EngineInterface): void {
  const s = scene
  const live = s !== undefined && (s.r.pulses.length > 0 || s.r.dots.length > 0)
  if (s !== undefined && s.moved !== '' && viewer?.reduced === true) void paint($, s, s.r.cells, '')
  if (!live || viewer === undefined || viewer.reduced || !viewer.focused) return stop($)
  const ms = s.r.dots.length > 0 ? FRAME_MS : PULSE_STEP_MS
  if (timer?.ms === ms) return
  timer?.cancel()
  const every = $.clock.every(ms, () => void tick($))
  timer = { ms, cancel: () => every.cancel() }
  $.ui.log(`the Swarm graph moves every ${ms} ms`, { to: 'debug' })
}

async function tick($: EngineInterface): Promise<void> {
  const s = scene
  if (s === undefined) return stop($)
  const frame = rasterFrame(s.r, await $.clock.now())
  if (scene === s && frame.moved !== s.moved) await paint($, s, frame.cells, frame.moved)
}

async function paint($: EngineInterface, s: Scene, cells: string, moved: string): Promise<void> {
  s.moved = moved
  const done = await $.ui.blit({ requestId: s.requestId, key: s.key, cells, columns: s.r.columns, rows: s.r.rows })
    .catch((err: unknown) => ({ deny: String(err) }))
  if (done.deny === undefined || scene !== s) return
  scene = undefined
  stop($)
  $.ui.log(`the Swarm graph stopped moving until it is drawn again: ${done.deny}`, { to: 'debug' })
}

/** Whether the viewer report has come since this module loaded; drawn as the report's props, so a change asks it again (after a reload, say). */
export const viewerKnown = (): boolean => viewer !== undefined

/** A drawing of the Raster keyed `key` in the pane `requestId`, or none (`r` undefined): what the frames start from now. */
export function rasterDrawn($: EngineInterface, requestId: string, key: string, r: RasterCells | undefined): void {
  scene = r === undefined ? undefined : { requestId, key, r, moved: '' }
  sync($)
}

export function addRasterMotionHooks(on: On): void {
  on('ui.message', ($, e, next) => {
    const data = e.data as Partial<Viewer> | null
    if (e.element === VIEWER && typeof data?.reduced === 'boolean' && typeof data.focused === 'boolean') {
      viewer = { reduced: data.reduced, focused: data.focused }
      sync($)
    }
    return next(e)
  })
}
