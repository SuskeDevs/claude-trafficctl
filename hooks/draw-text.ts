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

/** A status and, on a restored Codex root, its mark: `done · deleted` (finding 18). */
export const statusOf = (n: GraphNode): string => `${STATUS_LABEL[n.status]}${n.mark === undefined ? '' : ` · ${n.mark}`}`

export const KIND_LABEL: Record<NodeKind, string> = {
  main: 'Main session', claude: 'Claude subagent', workflow: 'Workflow agent', codex: 'Codex session', 'codex-sub': 'Codex subagent',
  fold: 'Folded finished nodes',
}

/**
 * A node's kind glyph: ✻ for the main session and Claude agents; for Codex sessions and their
 * subagents ✾ (U+273E), the GPT stand-in, a six-petalled florette that reads as the OpenAI knot.
 * Both are in the Dingbats block, which Claude Code's own ✻ already needs the terminal font to draw.
 */
export const kindGlyph = (n: GraphNode): string => (n.kind === 'codex' || n.kind === 'codex-sub' ? '✾' : '✻')

/** Whose status mark pulses on the desktop and the terminal, as the Svg's dot does: a node that works or waits on an approval or an answer, until it ends. */
export const pulses = (n: GraphNode): boolean => !['done', 'failed', 'stopped'].includes(n.status) &&
  (n.status === 'working' || n.status === 'needs-approval' || n.status === 'needs-answer' || n.approvals > 0)

/** A node's glyph: its status's, or the approval mark while an approval waits on it. */
export const glyphOf = (n: GraphNode): string =>
  n.approvals > 0 && n.status !== 'done' && n.status !== 'failed' && n.status !== 'stopped' ? GLYPH['needs-approval'] : GLYPH[n.status]

/** Text on one line: runs of white space, line breaks too, become one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

// A Claude model id: family then version (claude-opus-5-5) or version then family (claude-3-5-sonnet), and an optional date.
const CLAUDE_ID = /^claude-(?:([a-z]+)-(\d{1,2}(?:-\d{1,2})*)|(\d{1,2}(?:-\d{1,2})*)-([a-z]+))(?:-\d{8})?$/
/** The Claude model names the Agent tool takes. */
const CLAUDE_ALIAS = /^(fable|opus|sonnet|haiku)$/
const titled = (word: string): string => (word === '' ? '' : `${word[0]!.toUpperCase()}${word.slice(1)}`)

/**
 * A model id in words, the one helper every surface names a model with:
 * `claude-fable-5-2` is "Fable 5.2", `opus` is "Opus", `gpt-6.2-sol` is
 * "GPT 6.2 Sol" (any `gpt-` id is "GPT" and the rest, each part capitalised).
 * Any other id stays as it is.
 */
export function modelName(id: string): string {
  if (/^gpt-./i.test(id)) return ['GPT', ...id.slice(4).split('-').filter((part) => part !== '').map(titled)].join(' ')
  if (CLAUDE_ALIAS.test(id)) return titled(id)
  const m = CLAUDE_ID.exec(id)
  const family = m?.[1] ?? m?.[4]
  const version = m?.[2] ?? m?.[3]
  return family === undefined || version === undefined ? id : `${titled(family)} ${version.replace(/-/g, '.')}`
}

const EFFORT: Record<string, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' }

/** An effort in words: Low, Med, High, XHigh, Max, Ultra; another level capitalised, a number as it is. */
export const effortName = (effort: string): string => EFFORT[effort.toLowerCase()] ?? titled(effort)

/** A model in words and its effort: "Fable 5.2 High", "GPT 6.2 Sol Low"; empty when neither is known. */
export const runOf = (model: string | undefined, effort: string | undefined): string =>
  oneLine(`${model === undefined ? '' : modelName(model)} ${effort === undefined ? '' : effortName(effort)}`)

/**
 * Text cut to `max` characters after its last whole word that fits, with an
 * ellipsis; cut inside a word only when the first word alone is too long.
 */
export function fitWords(text: string, max: number): string {
  const chars = [...oneLine(text)]
  if (chars.length <= max) return chars.join('')
  // A word ends before a space, or before punctuation that a space follows.
  const ends = (i: number): boolean => chars[i] === ' ' || (/[,;:.!?]/.test(chars[i] ?? '') && (chars[i + 1] ?? ' ') === ' ')
  let cut = Math.max(0, max - 1) // one character for the ellipsis
  while (cut > 0 && !ends(cut)) cut -= 1
  const words = chars.slice(0, cut).join('').replace(/[\s,;:.!?-]+$/, '')
  return `${words === '' ? chars.slice(0, Math.max(0, max - 1)).join('') : words}…`
}

/**
 * The short label a box, card or widget row shows; the list and the detail
 * keep the full one. A node's own name stands (a Claude agent's `name`, a
 * Codex session's name or nickname). A label that is the Agent call's
 * description (`label` equal to `task`) gives the words after its first colon
 * ("Workstream B: title case" is "title case"), or the whole of it when nothing
 * follows the colon or there is none. Cut after a whole word at `max` characters.
 */
export function boxLabel(n: Pick<GraphNode, 'label' | 'task'>, max = Infinity): string {
  const text = oneLine(n.label)
  const colon = n.task !== undefined && n.label === n.task ? text.indexOf(':') : -1
  const rest = colon < 0 ? '' : text.slice(colon + 1).trim()
  return fitWords(rest === '' ? text : rest, max)
}

/** A node's model and effort in words, else its role. */
export const metaOf = (n: GraphNode): string => runOf(n.model, n.effort) || oneLine(n.role ?? '')

/** A box's second line: a restored Codex root's mark, metaOf, and on main's box "this session" until main's first model request names its model. */
export const secondLine = (n: GraphNode): string =>
  [n.mark, metaOf(n)].filter(Boolean).join(' · ') || (n.kind === 'main' ? 'this session' : '')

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

/** One row per node: branch lines, the kind and status glyphs, the label, then model and effort; a fold node's label alone. */
export function textTree(nodes: readonly GraphNode[]): string[] {
  return treeRows(nodes).map(({ node, prefix }) => {
    if (node.kind === 'fold') return `${prefix}${node.label}`
    const meta = metaOf(node)
    return `${prefix}${kindGlyph(node)} ${glyphOf(node)} ${oneLine(node.label)}${meta === '' ? '' : `  ${meta}`}`
  })
}
