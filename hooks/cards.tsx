// The desktop app's drawing of the swarm graph (plan 11.3, findings 9 and 19): a
// native card per node, Box and Text in the app's own font and theme keys, so
// text stays readable instead of shrinking with a picture. A card's first row
// holds the kind's icon, its short label (boxLabel) and a status glyph; its
// second, the status in words, the model and effort; a third, any approval
// waiting. Each line is a plain Button that picks the node, as the list rows do
// on the other surfaces, and the card lights its outline under the pointer. A
// desktop draws a native button on one line, so each line is cut after a word to
// the card's width, and the card hides anything that still runs past its edge.
// Each line's Button is filled out to the card's inner width, so the whole card
// picks the node but its border, padding and icon; the label's Button ends in the
// status mark. A node that works or waits on an approval or an answer has a
// pulsing mark instead (pulse-client.tsx), which a Button cannot hold, so it sits
// just after the label's Button. A Codex hand-off draws a dot travelling its
// line (dots-client.tsx), from the pane's recent flows (flows.ts).
// Children hang under their parent from thin lines, as in a file tree: a rail
// down the children and a branch to each card's title line, the last child's
// rail ending at its branch. Box has no border on one side alone, so each line is
// a Box a fraction of a cell thick, filled with a quiet colour and stretched by
// flex. Cards keep a set width, narrower and less indented in a narrow pane. The
// icons are 16 pixel Svg images whose sources are built once per kind, and the
// cards carry no tokens, activity or clock, so a redraw for those hands the
// surface the same tree. A surface module (Client) cannot draw an Svg, so the
// pane's hook draws these cards itself; only the moving marks are surface
// modules. No `$` here: the hook hands in the graph, its elements and what a
// press does.

import type { BoxProps, ButtonProps, ClientProps, ElementConstructor, RenderElement, SvgProps, TextProps, ThemeKey } from 'claude-code'
import type { Graph, GraphNode } from '../types'
import type { DotPoint, DotProps } from './dots-client'
import { kindClass } from './draw-svg'
import type { Flow, Icons } from './draw-svg'
import { KIND_LABEL, STATUS_LABEL, boxLabel, fitWords, glyphOf, kindGlyph, secondLine, treeRows } from './draw-text'
import { FLOW_MS } from './flows'
import type { TimedFlow } from './flows'
import { isFinished } from './graph'
import type { PulseProps } from './pulse-client'

export type CardElements = {
  Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Svg: ElementConstructor<SvgProps>; Button: ElementConstructor<ButtonProps>
  /** The desktop's; without it marks stay still and no dot travels. */
  Client?: ElementConstructor<ClientProps>
}
/** What the cards need of the pane: its width in cells, what picking a node does, each node's hotkey, and the hand-offs to show. */
export type CardLayout = { columns: number; pick: (id: string) => unknown; hotkey?: (id: string) => string | undefined; flows?: readonly TimedFlow[] }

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
/** How far a dot's region reaches left of the rail, under the parent's card, so a dot on the rail is drawn whole. */
const DOT_ROOM = 0.5
/** A dot's colour by its hand-off's tone; a Claude agent's hand-offs draw none. */
const DOT_TONE: Partial<Record<Flow['tone'], ThemeKey>> = { codex: 'suggestion', amber: 'warning', ok: 'success' }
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
 * and filled out to it. A pulsing mark is a Client keyed `pulse:<key>` after the label's Button.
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
  // The label's room; a still mark joins the Button after a gap, a pulsing one follows it.
  const area = room - BESIDE_LABEL - (hotkey === undefined ? 0 : HOTKEY_BADGE)
  const label = boxLabel(n, area)
  const pulse: PulseProps | undefined = pulses(n) && Client !== undefined ? { glyph: glyphOf(n), color: statusKey(n) } : undefined
  return (
    <Box
      key={`card:${n.id}`} flexDirection="column" width={width} paddingX={1} borderColor={selected ? SELECTED : outline(n)} borderDimColor={ended && !selected}
      borderStyle={n.kind === 'codex-sub' ? 'dashed' : 'round'} hover={{ borderColor: 'text', borderDimColor: false }} overflow="hidden"
    >
      <Box flexDirection="row" alignItems="flex-start" gap={1}>
        {icon === '' ? <Text color={isCodex(n) ? 'suggestion' : 'claude'}>{kindGlyph(n)}</Text> : <Svg source={icon} alt={KIND_LABEL[n.kind]} width={16} height={16} />}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Button key={n.id} plain {...(hotkey === undefined ? {} : { hotkey })} onPress={pick}>
            <Text bold wrap="truncate-end" dimColor={ended}>{label}</Text>{fill(label, pulse === undefined ? area + 1 : area)}
            {pulse === undefined ? <Text color={statusKey(n)}>{glyphOf(n)}</Text> : ''}
          </Button>
        </Box>
        {pulse === undefined || Client === undefined ? [] : [<Client key={`pulse:${n.id}`} module="./pulse-client.tsx" props={pulse} />]}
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
      <Box flexDirection="column" marginLeft={1}>{b.kids.map((kid, i) => child(kid, i === b.kids.length - 1, depth + 1, d))}{dots(b, d)}</Box>
    </Box>
  )
}

/** A child's block below its parent, as [cells, card lines]: half a row above each card, and each card's lines. */
const extent = (b: Branch): [number, number] => b.kids.map(extent)
  .reduce(([c, l], [kc, kl]) => [c + kc, l + kl], [CHILD_GAP, b.node.kind === 'fold' ? 1 : b.node.approvals > 0 ? 3 : 2])

/**
 * A dot for each Codex hand-off between `b` and a child, travelling the child's line (dots-client.tsx).
 * Its region is the gutter beside the children, which holds the lines and no card: from under `b`'s
 * card to the children's bottom, from the rail to where the cards begin. The path runs down the rail
 * past the earlier children's blocks to this child's branch and across it. Those blocks' height in
 * rows is the app's to lay out, so the path counts their card lines, which the module measures.
 */
function dots(b: Branch, d: Drawn): RenderElement[] {
  const { Box, Client } = d.elements
  if (Client === undefined) return []
  const blocks = b.kids.map(extent)
  const sum = (some: [number, number][]): [number, number] => some.reduce(([c, l], [bc, bl]) => [c + bc, l + bl], [0, 0])
  const shown = new Set<string>()
  return (d.layout.flows ?? []).flatMap((f) => {
    const i = b.kids.findIndex((kid) => (f.from === b.node.id && f.to === kid.node.id) || (f.to === b.node.id && f.from === kid.node.id))
    const kid = b.kids[i]
    const color = DOT_TONE[f.tone]
    const key = `dot:${f.from}>${f.to}:${f.tone}:${f.start}`
    if (kid === undefined || color === undefined || !isCodex(kid.node) || shown.has(key)) return []
    shown.add(key)
    // Across from the rail to the card's edge, a dot's half short; down from half a row under the parent to the branch.
    const [rail, end] = [DOT_ROOM + RAIL_WIDTH / 2, DOT_ROOM + d.step - 0.5]
    const [cells, lines] = sum(blocks.slice(0, i))
    const branch = cells + CHILD_GAP + BRANCH_AT + BRANCH_HEIGHT / 2
    const points: DotPoint[] = [[rail, 0.5, 0], [rail, branch, lines], [end, branch, lines]]
    const props: DotProps = { points, rows: sum(blocks), up: f.from === kid.node.id, color, ms: FLOW_MS }
    return [
      <Box key={`at:${key}`} position="absolute" top={0} bottom={0} left={-DOT_ROOM} width={DOT_ROOM + d.step}>
        <Client key={key} module="./dots-client.tsx" props={props} width="100%" height="100%" />
      </Box>,
    ]
  })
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
