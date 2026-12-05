// A Codex hand-off's dot on the desktop cards (cards.tsx): it travels the tree
// line between a parent and a child three times, 1.4 s a pass, down or up, as
// the Svg's dot did, dims over the last 15% and is gone after the hand-off's
// time. A surface module: it times itself on its own frame clock from when it
// is first drawn, which is the plugin's redraw at the hand-off's start, so the
// plugin draws again only when the hand-off starts and ends. No dot under
// reduced motion; the frame is left as it is while the window is not focused.
// No `$` here.

import type { ClientModule } from 'claude-code'

/**
 * A point on the line, in the region's cells: across, then down, and below that
 * the card lines above it, whose drawn height the module measures (see `rows`).
 */
export type DotPoint = [x: number, y: number, lines: number]
/**
 * What the card draws the dot from: its path from the parent to the child, the
 * region's own height in the same terms, which way it goes, its theme key and
 * the hand-off's time in milliseconds.
 */
export type DotProps = { points: DotPoint[]; rows: [cells: number, lines: number]; up: boolean; color: string; ms: number }

export const PASS_MS = 1400
export const PASSES = 3
const STEP_MS = 50
/** A row is about two columns tall: weighting rows so keeps the dot at one speed down and across. */
const ROW = 2

/**
 * Where the dot is `t` ms into the hand-off, in the region's cells, with each card
 * line `line` rows tall; undefined before it starts and once its passes or its time are over.
 */
export function dotAt(p: DotProps, t: number, line: number): { x: number; y: number } | undefined {
  if (t < 0 || t >= Math.min(p.ms, PASSES * PASS_MS) || p.points.length === 0) return undefined
  const path = p.points.map(([x, y, lines]) => ({ x, y: y + lines * line }))
  if (p.up) path.reverse()
  let along = ((t % PASS_MS) / PASS_MS) * path.slice(1).reduce((sum, q, i) => sum + span(path[i]!, q), 0)
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!]
    const length = span(a, b)
    if (along <= length) {
      const f = length === 0 ? 0 : along / length
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
    }
    along -= length
  }
  return path[path.length - 1]
}

const span = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(b.x - a.x, (b.y - a.y) * ROW)

const running = new WeakSet<object>()

const HandoffDot: ClientModule<DotProps, number> = (p, surface) => {
  const { Box, Text } = surface.elements
  if (!running.has(surface)) {
    // One timer per instance, started on the first call; the state changes only from it.
    running.add(surface)
    let t = 0
    const stop = surface.every(STEP_MS, () => {
      t += STEP_MS
      if (t >= p.ms) stop()
      if (surface.isWindowFocused && !surface.isMotionReduced) surface.setState(t)
    })
  }
  const t = surface.state ?? 0
  // A card line's drawn height: the region's measured rows less its fixed cells, shared by its card lines; one row until it is laid out.
  const [cells, lines] = p.rows
  const line = lines > 0 && surface.rows > cells ? (surface.rows - cells) / lines : 1
  const at = surface.isMotionReduced ? undefined : dotAt(p, t, line)
  return (
    <Box width="100%" height="100%">
      {at === undefined ? [] : [
        <Box key="dot" position="absolute" top={at.y - 0.5} left={at.x - 0.5}>
          <Text color={p.color} dimColor={t >= 0.85 * p.ms}>●</Text>
        </Box>,
      ]}
    </Box>
  )
}

export default HandoffDot
