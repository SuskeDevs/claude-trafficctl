// The glance a minimized pane shows as a widget in the desktop app (plan 11.3,
// `placement: "widget"`): the counts, up to four running nodes with a status
// mark, their short label and their model in words, and the approval waiting.
// Drawn with theme keys, so it follows the person's theme. Clicks may not reach a widget, so it
// holds no buttons. A Text row cannot hold an Svg, so a row with icons is a Box
// of the kind's 16 pixel icon and the Text; without them it shows ✻ or ✾.
// No `$` here: the pane's hook hands in the graph and its elements.

import type { BoxProps, ElementConstructor, RenderElement, SvgProps, TextProps, ThemeKey } from 'claude-code'
import type { Graph, GraphNode, NodeStatus } from '../types'
import { statusWord } from './draw-svg'
import type { Icons } from './draw-svg'
import { boxLabel, kindGlyph, runOf } from './draw-text'
import { isFinished, isLive } from './graph'

export type GlanceElements = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Svg?: ElementConstructor<SvgProps> }
export type GlanceRow = { label: string; status: string; run: string; mark: ThemeKey; glyph: string; kind: ThemeKey }
export type Glance = { counts: string; rows: GlanceRow[]; more: number; approval?: string }

const MOST = 4
// What needs the person comes first, then what works, then what waits.
const RANK: Partial<Record<NodeStatus, number>> = { 'needs-approval': 0, 'needs-answer': 0, working: 1 }

function markOf(n: GraphNode): ThemeKey {
  if (n.approvals > 0 || n.status === 'needs-approval' || n.status === 'needs-answer') return 'warning'
  if (n.status !== 'working') return 'inactive'
  return n.kind === 'codex' || n.kind === 'codex-sub' ? 'suggestion' : 'claude'
}

/** What the glance says, as data. */
export function glance(g: Graph): Glance {
  const agents = g.nodes.filter((n) => n.kind !== 'main')
  const running = agents.filter((n) => isLive(n.status))
  const done = agents.filter((n) => isFinished(n.status)).length
  const shown = running.map((n, at) => ({ n, at })).sort((a, b) => (RANK[a.n.status] ?? 2) - (RANK[b.n.status] ?? 2) || a.at - b.at).slice(0, MOST)
  const rows = shown.map(({ n }) => ({
    label: boxLabel(n), status: statusWord(n.status), run: runOf(n.model, n.effort), mark: markOf(n), glyph: kindGlyph(n), kind: n.kind === 'codex' || n.kind === 'codex-sub' ? 'suggestion' : 'claude',
  }) satisfies GlanceRow)
  const open = g.approvals.length
  const asking = g.nodes.find((n) => n.id === g.approvals[0]?.nodeId)
  const on = asking === undefined ? undefined : boxLabel(asking)
  const approval = open === 0 ? undefined : `${open} approval${open === 1 ? '' : 's'} waiting${on === undefined ? '' : `: ${on}${open > 1 ? ' and others' : ''}`}`
  return { counts: `${running.length} running, ${done} done`, rows, more: running.length - rows.length, approval }
}

/** The widget's tree, from the elements `$.ui.resolve(e)` gave the pane's hook; `icons`, each kind's list-row Svg (iconSvg). */
export function widgetGlance(g: Graph, { Box, Text, Svg }: GlanceElements, icons?: Icons): RenderElement {
  const { counts, rows, more, approval } = glance(g)
  return (
    <Box flexDirection="column">
      <Text wrap="truncate-end"><Text bold>Swarm</Text><Text color="inactive">{`  ${counts}`}</Text></Text>
      {rows.length === 0 && <Text color="inactive">nothing running</Text>}
      {rows.map((row) => {
        const icon = Svg === undefined ? '' : icons?.[row.kind === 'claude' ? 'claude' : 'codex'] ?? ''
        const line = (
          <Text wrap="truncate-end">
            {icon === '' ? <Text color={row.kind}>{`${row.glyph} `}</Text> : ''}
            <Text color={row.mark}>{'● '}</Text>
            {row.label}
            <Text color="inactive">{` ${row.status}${row.run === '' ? '' : ` · ${row.run}`}`}</Text>
          </Text>
        )
        if (Svg === undefined || icon === '') return line
        return <Box flexDirection="row" alignItems="center" gap={1}><Svg source={icon} alt={row.kind === 'claude' ? 'Claude agent' : 'Codex agent'} width={16} height={16} />{line}</Box>
      })}
      {more > 0 && <Text color="inactive">{`and ${more} more`}</Text>}
      {approval !== undefined && <Text color="warning" bold wrap="truncate-end">{approval}</Text>}
    </Box>
  )
}
