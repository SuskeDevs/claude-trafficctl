// The desktop app's drawing of the swarm graph (plan 11.3, finding 9): a native
// card per node, Box and Text in the app's own font and theme keys, so labels
// wrap at the pane's width instead of shrinking with a picture. A card's first
// row holds the kind's icon, its short label (boxLabel) and a status glyph; its
// second, the status in words, the model and effort, and any approval waiting.
// Children sit under their parent, indented behind a dim bar on the left. The
// icons are 16 pixel Svg images whose sources are built once per kind, and the
// cards carry no tokens, activity or clock, so a redraw for those hands the
// surface the same tree. A surface module (Client) cannot draw an Svg, so the
// pane's hook draws these cards itself. No `$` here: the hook hands in the
// graph and its elements.

import type { BoxProps, ElementConstructor, RenderElement, SvgProps, TextProps, ThemeKey } from 'claude-code'
import type { Graph, GraphNode } from '../types'
import { kindClass } from './draw-svg'
import type { Icons } from './draw-svg'
import { KIND_LABEL, STATUS_LABEL, boxLabel, glyphOf, kindGlyph, secondLine, treeRows } from './draw-text'
import { isFinished } from './graph'

export type CardElements = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Svg: ElementConstructor<SvgProps> }

/** The longest label a card shows; the list and the detail have the full one. */
export const CARD_LABEL_MOST = 60

type Branch = { node: GraphNode; kids: Branch[] }

const isCodex = (n: GraphNode): boolean => n.kind === 'codex' || n.kind === 'codex-sub'
const asking = (n: GraphNode): boolean => n.approvals > 0 || n.status === 'needs-approval' || n.status === 'needs-answer'

/** The theme key of a node's status: amber while it asks, green done, red failed, its kind's colour working, else grey. */
export function statusKey(n: GraphNode): ThemeKey {
  if (asking(n)) return 'warning'
  if (n.status === 'done') return 'success'
  if (n.status === 'failed') return 'error'
  return n.status === 'working' ? (isCodex(n) ? 'suggestion' : 'claude') : 'inactive'
}

/** A card's outline: amber while it asks, else its kind's colour, grey for main. */
const outline = (n: GraphNode): ThemeKey => (asking(n) ? 'warning' : n.kind === 'main' ? 'inactive' : isCodex(n) ? 'suggestion' : 'claude')

/** The graph as the layout orders it, each node with its children. */
export function branches(nodes: readonly GraphNode[]): Branch[] {
  const roots: Branch[] = []
  const path: Branch[] = []
  for (const { node, depth } of treeRows(nodes)) {
    const branch: Branch = { node, kids: [] }
    const into = depth === 0 ? roots : path[depth - 1]?.kids ?? roots
    into.push(branch)
    path.length = depth
    path.push(branch)
  }
  return roots
}

function card(n: GraphNode, selected: boolean, { Box, Text, Svg }: CardElements, icons: Icons | undefined): RenderElement {
  const icon = icons?.[kindClass(n.kind)] ?? ''
  const ended = isFinished(n.status)
  const meta = secondLine(n)
  const open = n.approvals > 0 ? `${n.approvals} approval${n.approvals === 1 ? '' : 's'} waiting` : ''
  return (
    <Box
      key={`card:${n.id}`} flexDirection="column" paddingX={1} borderColor={outline(n)} borderDimColor={ended && !selected}
      borderStyle={selected ? 'double' : n.kind === 'codex-sub' ? 'dashed' : 'round'}
    >
      <Box flexDirection="row" alignItems="flex-start" gap={1}>
        {icon === '' ? <Text color={isCodex(n) ? 'suggestion' : 'claude'}>{kindGlyph(n)}</Text> : <Svg source={icon} alt={KIND_LABEL[n.kind]} width={16} height={16} />}
        <Box flexGrow={1} flexShrink={1}><Text bold wrap="wrap" dimColor={ended}>{boxLabel(n, CARD_LABEL_MOST)}</Text></Box>
        <Text color={statusKey(n)}>{glyphOf(n)}</Text>
      </Box>
      <Text wrap="wrap">
        <Text color={statusKey(n)}>{STATUS_LABEL[n.status]}</Text>
        {meta === '' ? '' : <Text dimColor>{` · ${meta}`}</Text>}
        {open === '' ? '' : <Text color="warning">{` · ${open}`}</Text>}
      </Text>
    </Box>
  )
}

function tree(b: Branch, selectedId: string | undefined, elements: CardElements, icons: Icons | undefined): RenderElement {
  const { Box } = elements
  const top = card(b.node, b.node.id === selectedId, elements, icons)
  if (b.kids.length === 0) return top
  return (
    <Box flexDirection="column" gap="xs">
      {top}
      <Box flexDirection="column" gap="xs" marginLeft={1} paddingLeft={1} borderStyle="quote" borderColor="inactive" borderDimColor>
        {b.kids.map((kid) => tree(kid, selectedId, elements, icons))}
      </Box>
    </Box>
  )
}

/** The cards for the graph, the selected one with a double outline; `icons`, each kind's 16 pixel Svg (iconSvg), else the ✻ and ✾ glyphs. */
export function swarmCards(g: Graph, selectedId: string | undefined, elements: CardElements, icons?: Icons): RenderElement {
  const { Box } = elements
  return <Box flexDirection="column" gap="xs">{branches(g.nodes).map((b) => tree(b, selectedId, elements, icons))}</Box>
}
