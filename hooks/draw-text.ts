// The words of the terminal pane (plan 11.4): a glyph and a label per status,
// the second line of a node's box, and the text tree drawn under 44 columns and
// in the inline seat, one row per node. Pure.

import type { GraphNode, NodeKind, NodeStatus } from '../types'
import { layout } from './layout'

/** One glyph per status, each printable, one cell wide and in the BMP, so a Raster takes it. */
export const GLYPH: Record<NodeStatus, string> = {
  queued: '○', working: '●', waiting: '◌', 'needs-approval': '!', 'needs-answer': '?', idle: '◦', done: '✓', failed: '✗', stopped: '■',
}

export const STATUS_LABEL: Record<NodeStatus, string> = {
  queued: 'queued', working: 'working', waiting: 'waiting', 'needs-approval': 'needs approval', 'needs-answer': 'needs an answer',
  idle: 'idle', done: 'done', failed: 'failed', stopped: 'stopped',
}

export const KIND_LABEL: Record<NodeKind, string> = {
  main: 'Main session', claude: 'Claude subagent', workflow: 'Workflow agent', codex: 'Codex session', 'codex-sub': 'Codex subagent',
}

/**
 * A node's kind glyph: ✻ for the main session and Claude agents; for Codex sessions and their
 * subagents ✾ (U+273E), the GPT stand-in, a six-petalled florette that reads as the OpenAI knot.
 * Both are in the Dingbats block, which Claude Code's own ✻ already needs the terminal font to draw.
 */
export const kindGlyph = (n: GraphNode): string => (n.kind === 'codex' || n.kind === 'codex-sub' ? '✾' : '✻')

/** A node's glyph: its status's, or the approval mark while an approval waits on it. */
export const glyphOf = (n: GraphNode): string =>
  n.approvals > 0 && n.status !== 'done' && n.status !== 'failed' && n.status !== 'stopped' ? GLYPH['needs-approval'] : GLYPH[n.status]

/** Text on one line: runs of white space, line breaks too, become one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** A node's second line: its model and effort, else its role. */
export const metaOf = (n: GraphNode): string => oneLine([n.model, n.effort].filter(Boolean).join(' ') || n.role || '')

/** The graph as the layout orders it (pre-order, main first), each node with its depth and the branch lines before it. */
export function treeRows(nodes: readonly GraphNode[]): { node: GraphNode; depth: number; prefix: string }[] {
  const l = layout(nodes, Infinity)
  const byId = new Map<string, GraphNode>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const parent = new Map(l.edges.map((e) => [e.to, e.from]))
  const kids = new Map<string, string[]>()
  for (const id of l.order) {
    const p = parent.get(id)
    if (p !== undefined) kids.set(p, [...(kids.get(p) ?? []), id])
  }
  const rows: { node: GraphNode; depth: number; prefix: string }[] = []
  // The prefix carries a bar for each ancestor that has a later sibling.
  const walk = (id: string, depth: number, above: string, last: boolean): void => {
    const node = byId.get(id)
    if (node === undefined) return
    rows.push({ node, depth, prefix: depth === 0 ? '' : `${above}${last ? '└─ ' : '├─ '}` })
    const children = kids.get(id) ?? []
    const below = depth === 0 ? '' : `${above}${last ? '   ' : '│  '}`
    children.forEach((child, i) => walk(child, depth + 1, below, i === children.length - 1))
  }
  if (l.order[0] !== undefined) walk(l.order[0], 0, '', true)
  return rows
}

/** One row per node: branch lines, the kind and status glyphs, the label, then model and effort. */
export function textTree(nodes: readonly GraphNode[]): string[] {
  return treeRows(nodes).map(({ node, prefix }) => {
    const meta = metaOf(node)
    return `${prefix}${kindGlyph(node)} ${glyphOf(node)} ${oneLine(node.label)}${meta === '' ? '' : `  ${meta}`}`
  })
}
