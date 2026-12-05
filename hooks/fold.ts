// Folding a big graph: past FOLD_AT shown nodes, finished branches give way to
// live work. Under one parent, the child subtrees that are wholly finished with no
// approval open become one fold node, the parent's last child, "+N finished".
// The groups whose newest end is oldest fold first, until FOLD_AT or fewer nodes
// show. Main, the selected node and the nodes above it never fold, and neither
// does a live node or anything above one. Pure: the same graph and selection
// always give the same result, which every surface of the pane draws.

import type { Graph, GraphNode } from '../types'
import { isFinished } from './graph'
import { layout } from './layout'

export const FOLD_AT = 60
/** The graph to draw, each fold node's id with the nodes folded into it (in tree order), and how many nodes were folded. */
export type Folded = { graph: Graph; folds: ReadonlyMap<string, readonly GraphNode[]>; count: number }

/** The id of the fold node under a parent. */
export const foldId = (parentId: string): string => `fold:${parentId}`

export function foldGraph(g: Graph, selectedId: string | undefined): Folded {
  const unchanged: Folded = { graph: g, folds: new Map(), count: 0 }
  if (g.nodes.length <= FOLD_AT) return unchanged
  // The layout's own tree, so a node whose parent is missing hangs under main here as it is drawn.
  const l = layout(g.nodes, Infinity)
  const parent = new Map(l.edges.map((e) => [e.to, e.from]))
  const byId = new Map<string, GraphNode>()
  for (const n of g.nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const kept = new Set<string>([l.order[0] ?? 'main'])
  for (let at = byId.has(selectedId ?? '') ? selectedId : undefined; at !== undefined && !kept.has(at); at = parent.get(at)) kept.add(at)
  const asking = new Set(g.approvals.map((a) => a.nodeId))
  // Children come after their parent in the order, so walking it backwards judges every child first.
  const foldable = new Set<string>()
  const blocked = new Set<string>() // a parent with a child that does not fold
  for (const id of [...l.order].reverse()) {
    const n = byId.get(id)!
    if (!kept.has(id) && !blocked.has(id) && isFinished(n.status) && n.approvals === 0 && !asking.has(id)) foldable.add(id)
    else blocked.add(parent.get(id) ?? '')
  }
  // Each foldable node joins the group of the first parent above it that does not fold.
  const groups = new Map<string, string[]>()
  const groupOf = new Map<string, string>()
  for (const id of l.order) {
    if (!foldable.has(id)) continue
    const above = parent.get(id)!
    const key = foldable.has(above) ? groupOf.get(above)! : above
    groupOf.set(id, key)
    groups.set(key, [...(groups.get(key) ?? []), id])
  }
  const end = (id: string): number => byId.get(id)?.endedAt ?? 0
  const newest = (ids: readonly string[]): number => Math.max(...ids.map(end))
  // A group of one saves nothing. Ties go by place in the tree.
  const order = new Map(l.order.map((id, i) => [id, i]))
  const ranked = [...groups].filter(([, ids]) => ids.length > 1)
    .sort(([a, x], [b, y]) => newest(x) - newest(y) || order.get(a)! - order.get(b)!)
  let shown = g.nodes.length
  const chosen: [string, string[]][] = []
  for (const group of ranked) {
    if (shown <= FOLD_AT) break
    chosen.push(group)
    shown -= group[1].length - 1
  }
  if (chosen.length === 0) return unchanged
  const hidden = new Set(chosen.flatMap(([, ids]) => ids))
  const folds = new Map(chosen.map(([above, ids]) => [foldId(above), ids.map((id) => byId.get(id)!)]))
  // Added after every node, so the layout places each fold as its parent's last child.
  const added: GraphNode[] = chosen.map(([above, ids]) => ({
    id: foldId(above), parentId: above, kind: 'fold', label: `+${ids.length} finished`, status: 'done', startedAt: 0, endedAt: newest(ids), approvals: 0,
  }))
  return { graph: { ...g, nodes: [...g.nodes.filter((n) => !hidden.has(n.id)), ...added] }, folds, count: hidden.size }
}
