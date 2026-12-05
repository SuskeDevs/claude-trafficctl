// Tells the hooks what only a surface module learns of the terminal: whether
// the person asked for less motion and whether the window has the focus. The
// engine calls it again when either changes or its props do, and each call
// posts both, which raster-motion.ts reads. It draws an empty Box, so it takes
// no room and no pointer. No `$` here.

import type { ClientModule } from 'claude-code'

/** What the module posts to the hooks. */
export type Viewer = { reduced: boolean; focused: boolean }

const ViewerReport: ClientModule<{ known: boolean }> = (_, surface) => {
  surface.post({ reduced: surface.isMotionReduced, focused: surface.isWindowFocused })
  const { Box } = surface.elements
  return <Box />
}

export default ViewerReport
