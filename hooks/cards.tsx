// The desktop app's drawing of the swarm graph (plan 11.3, findings 9 and 19): a
// native card per node, Box and Text in the app's own font and theme keys, so
// text stays readable instead of shrinking with a picture. A card's first row
// holds the kind's icon, a status glyph and its short label (boxLabel); its
// second, the status in words, the model and effort; a third, any approval
// waiting. Each line is a plain Button that picks the node, as the list rows do
// on the other surfaces, and the card lights its outline under the pointer. A
// desktop draws a native button on one line, so each line is cut after a word to
// the card's width, and the card hides anything that still runs past its edge.
// Each line's Button is filled out to the card's inner width, though the desktop
// app still takes a click on its text alone. The status mark sits before the
// label's Button, as on the terminal, so a label that draws wider than its count
// of cells loses the end of its fill, which is clipped, never the mark. A node
// that works or waits on an approval or an answer has a pulsing mark there
// instead (pulse-client.tsx).
// Children hang under their parent from thin lines, as in a file tree: a rail
// down the children and a branch to each card's title line, the last child's
// rail ending at its branch. Box has no border on one side alone, so each line is
// a Box a fraction of a cell thick, filled with a quiet colour and stretched by
// flex. Cards keep a set width, narrower and less indented in a narrow pane. The
// icons are 16 pixel Svg images whose sources are built once per kind, and the
// cards carry no tokens, activity or clock, so a redraw for those hands the
// surface the same tree. A surface module (Client) cannot draw an Svg, so the
// pane's hook draws these cards itself; only the pulsing mark is a surface
// module. No `$` here: the hook hands in the graph, its elements and what a
// press does.

import type { BoxProps, ButtonProps, ClientProps, ElementConstructor, RenderElement, SvgProps, TextProps, ThemeKey } from 'claude-code'
import type { Graph, GraphNode } from '../types'
import { kindClass } from './draw-svg'
import type { Icons } from './draw-svg'
import { KIND_LABEL, STATUS_LABEL, boxLabel, fitWords, glyphOf, kindGlyph, secondLine, treeRows } from './draw-text'
import { isFinished } from './graph'
import type { PulseProps } from './pulse-client'

export type CardElements = {
  Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Svg: ElementConstructor<SvgProps>; Button: ElementConstructor<ButtonProps>
  /** The desktop's; without it marks stay still. */
  Client?: ElementConstructor<ClientProps>
}
/** What the cards need of the pane: its width in cells, what picking a node does, and each node's hotkey. */
export type CardLayout = { columns: number; pick: (id: string) => unknown; hotkey?: (id: string) => string | undefined }

/** A card's border and side padding, in cells, and what its label row holds beside the label: the icon, two gaps, the status glyph and a hotkey's badge. */
const FRAME = 4
const BESIDE_LABEL = 5
const HOTKEY_BADGE = 3
/** A card's width in cells, at most and at least. */
const CARD_MOST = 36
const CARD_LEAST = 16
/** A line's thickness: across a rail, in cells, and down a branch, in rows; about a pixel where the surface draws part of a cell. */
const RAIL_WIDTH = 0.125
const BRANCH_HEIGHT = 0.05
/** The space above each child's card, and the rows from there to the middle of its title line, where the branch meets it. */
const CHILD_GAP = 0.5
const BRANCH_AT = 1
const LINE: ThemeKey = 'inactive'
/**
 * What fills a Button out to the card's width: a figure space, a no-break space as
 * wide as a digit, which is the desktop's cell, so the fill is about as wide as the
 * cells it stands for in the app's own font, and no trailing space is collapsed.
 */
export const FILL = '\u2007'
/** The selected card's outline. Only its colour changes: a thicker outline would change the card's size and pull the tree lines out of place. */
const SELECTED: ThemeKey = 'text'

type Branch = { node: GraphNode; kids: Branch[] }

const isCodex = (n: GraphNode): boolean => n.kind === 'codex' || n.kind === 'codex-sub'
const asking = (n: GraphNode): boolean => n.approvals > 0 || n.status === 'needs-approval' || n.status === 'needs-answer'
/** Whose status mark pulses, as the Svg's dot does: a node that works or waits on an approval or an answer, until it ends. */
export const pulses = (n: GraphNode): boolean => !isFinished(n.status) && (n.status === 'working' || asking(n))
/** `text`'s Button fill, out to `width` characters. */
const fill = (text: string, width: number): string => FILL.repeat(Math.max(0, width - [...text].length))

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

type Drawn = { selectedId: string | undefined; elements: CardElements; icons: Icons | undefined; layout: CardLayout; step: number }

/**
 * A card `width` cells wide. Its label, its status line and any approvals waiting are each a plain
 * Button that picks the node, under the node's key, `<key>:status` and `<key>:open`, cut to the room inside the card
 * and filled out to it. The status mark sits before the label's Button: a Text, or a pulsing Client keyed `pulse:<key>`.
 */
function card(n: GraphNode, width: number, { selectedId, elements: { Box, Text, Svg, Button, Client }, icons, layout }: Drawn): RenderElement {
  const icon = icons?.[kindClass(n.kind)] ?? ''
  const [ended, selected] = [isFinished(n.status), n.id === selectedId]
  const hotkey = layout.hotkey?.(n.id)
  const room = width - FRAME
  const status = fitWords(STATUS_LABEL[n.status], room)
  const left = room - [...status].length - 3 // after " · "
  const meta = left < 6 || status !== STATUS_LABEL[n.status] || secondLine(n) === '' ? '' : ` · ${fitWords(secondLine(n), left)}`
  const open = n.approvals > 0 ? fitWords(`${n.approvals} approval${n.approvals === 1 ? '' : 's'} waiting`, room) : ''
  const pick = () => layout.pick(n.id)
  if (n.kind === 'fold') {
    // A group, not an agent: a dim card of one line, the label alone, with no icon, status or model.
    const label = boxLabel(n, room - (hotkey === undefined ? 0 : HOTKEY_BADGE))
    return (
      <Box key={`card:${n.id}`} width={width} paddingX={1} borderColor={selected ? SELECTED : LINE} borderDimColor={!selected} borderStyle="round"
        hover={{ borderColor: 'text', borderDimColor: false }} overflow="hidden">
        <Button key={n.id} plain {...(hotkey === undefined ? {} : { hotkey })} onPress={pick}>
          <Text dimColor wrap="truncate-end">{label}</Text>{fill(label, room - (hotkey === undefined ? 0 : HOTKEY_BADGE))}
        </Button>
      </Box>
    )
  }
  // The label's room, after the icon and the status mark, as on the terminal.
  const area = room - BESIDE_LABEL - (hotkey === undefined ? 0 : HOTKEY_BADGE)
  const label = boxLabel(n, area)
  const pulse: PulseProps | undefined = pulses(n) && Client !== undefined ? { glyph: glyphOf(n), color: statusKey(n) } : undefined
  const mark = pulse === undefined || Client === undefined
    ? <Text color={statusKey(n)}>{glyphOf(n)}</Text>
    : <Client key={`pulse:${n.id}`} module="./pulse-client.tsx" props={pulse} />
  return (
    <Box
      key={`card:${n.id}`} flexDirection="column" width={width} paddingX={1} borderColor={selected ? SELECTED : outline(n)} borderDimColor={ended && !selected}
      borderStyle={n.kind === 'codex-sub' ? 'dashed' : 'round'} hover={{ borderColor: 'text', borderDimColor: false }} overflow="hidden"
    >
      <Box flexDirection="row" alignItems="flex-start" gap={1}>
        {icon === '' ? <Text color={isCodex(n) ? 'suggestion' : 'claude'}>{kindGlyph(n)}</Text> : <Svg source={icon} alt={KIND_LABEL[n.kind]} width={16} height={16} />}
        {mark}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Button key={n.id} plain {...(hotkey === undefined ? {} : { hotkey })} onPress={pick}>
            <Text bold wrap="truncate-end" dimColor={ended}>{label}</Text><Text wrap="clip">{fill(label, area)}</Text>
          </Button>
        </Box>
      </Box>
      <Button key={`${n.id}:status`} plain onPress={pick}>
        <Text color={statusKey(n)} wrap="truncate-end">{status}</Text>{meta === '' ? '' : <Text dimColor wrap="truncate-end">{meta}</Text>}{fill(status + meta, room)}
      </Button>
      {open === '' ? [] : [<Button key={`${n.id}:open`} plain onPress={pick}><Text color="warning" wrap="truncate-end">{open}</Text>{fill(open, room)}</Button>]}
    </Box>
  )
}

/**
 * One child's place under its parent: the lines on its left, `step` cells wide (a rail
 * to its title line, the branch across to its card, and on the rail to the next child
 * unless it is the last), and its own card and children on their right.
 */
function child(kid: Branch, last: boolean, depth: number, d: Drawn): RenderElement {
  const { Box } = d.elements
  const id = kid.node.id
  return (
    <Box flexDirection="row">
      <Box flexDirection="column" width={d.step} flexShrink={0}>
        <Box key={`rail:${id}`} width={RAIL_WIDTH} height={CHILD_GAP + BRANCH_AT} backgroundColor={LINE} />
        <Box key={`branch:${id}`} height={BRANCH_HEIGHT} backgroundColor={LINE} />
        {last ? [] : [<Box key={`on:${id}`} width={RAIL_WIDTH} flexGrow={1} backgroundColor={LINE} />]}
      </Box>
      <Box flexDirection="column" paddingTop={CHILD_GAP}>{tree(kid, depth, d)}</Box>
    </Box>
  )
}

function tree(b: Branch, depth: number, d: Drawn): RenderElement {
  const { Box } = d.elements
  const width = Math.max(CARD_LEAST, Math.min(CARD_MOST, d.layout.columns - (depth * (d.step + 1))))
  const top = card(b.node, width, d)
  if (b.kids.length === 0) return top
  // The rail hangs from under the parent's icon, a cell in from its edge.
  return (
    <Box flexDirection="column">
      {top}
      <Box flexDirection="column" marginLeft={1}>{b.kids.map((kid, i) => child(kid, i === b.kids.length - 1, depth + 1, d))}</Box>
    </Box>
  )
}

/**
 * The cards for the graph, the selected one outlined in the text colour; `icons`, each kind's 16 pixel Svg (iconSvg), else the ✻ and ✾ glyphs.
 * Each level steps in 4 cells, or 2 in a pane under 60 columns, so a deep tree still fits.
 */
export function swarmCards(g: Graph, selectedId: string | undefined, elements: CardElements, layout: CardLayout, icons?: Icons): RenderElement {
  const { Box } = elements
  const d: Drawn = { selectedId, elements, icons, layout, step: layout.columns >= 60 ? 4 : 2 }
  return <Box flexDirection="column" gap="xs">{branches(g.nodes).map((b) => tree(b, 0, d))}</Box>
}
