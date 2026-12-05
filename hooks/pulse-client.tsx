// The pulsing status mark of a desktop card whose node works or waits on an
// approval or an answer (cards.tsx), as the Svg's status dot pulses. A surface
// module: it keeps its own step and timer across the plugin's redraws. Text has
// no opacity, so the mark breathes between its colour and dim, half a 1.5 s
// cycle each. Still under reduced motion; left as it is while the window is
// not focused. No `$` here.

import type { ClientModule } from 'claude-code'

/** The mark and its theme key, from the card. */
export type PulseProps = { glyph: string; color: string }
/** Half a cycle, in milliseconds: the time the mark stays in its colour, then dim. */
export const PULSE_STEP_MS = 750

const running = new WeakSet<object>()

const Pulse: ClientModule<PulseProps, number> = ({ glyph, color }, surface) => {
  const { Text } = surface.elements
  // One timer per instance, started on the first call; the state changes only from it.
  if (!running.has(surface)) {
    running.add(surface)
    surface.every(PULSE_STEP_MS, () => {
      if (surface.isWindowFocused && !surface.isMotionReduced) surface.setState(((surface.state ?? 0) + 1) % 2)
    })
  }
  return <Text color={color} dimColor={!surface.isMotionReduced && surface.state === 1}>{glyph}</Text>
}

export default Pulse
