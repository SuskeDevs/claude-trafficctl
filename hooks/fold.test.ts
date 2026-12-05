import { expect, test } from 'claude-code/testing'
import type { Graph, GraphNode } from '../types'
import { shownGraph } from './cleared'
import { treeRows } from './draw-text'
import { foldGraph } from './fold'

const node = (id: string, parentId: string | undefined, status: GraphNode['status'], endedAt?: number, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, parentId, kind: id === 'main' ? 'main' : id.startsWith('a:') ? 'claude' : 'codex', label: id, status, startedAt: 1, approvals: 0,
  ...(endedAt === undefined ? {} : { endedAt }), ...extra,
})
const graph = (nodes: GraphNode[], approvals: Graph['approvals'] = []): Graph => ({ nodes, codex: 'ready', seq: 0, approvals })
/** `count` finished children of `parent`, ending at `end`, `end + 1` and so on. */
const done = (parent: string, count: number, end: number) => Array.from({ length: count }, (_, i) => node(`c:${parent.slice(2)}-${i}`, parent, 'done', end + i))
const ids = (g: Graph) => treeRows(g.nodes).map((r) => r.node.id)
const folds = (g: Graph) => treeRows(g.nodes).filter((r) => r.node.kind === 'fold').map((r) => [r.node.id, r.node.label, r.depth])

test('70 nodes fold to 60 or fewer: live work, approvals and the selected path stay, each fold is its parent\'s last child', () => {
  const g = graph([
    node('main', undefined, 'working'),
    node('a:m1', 'main', 'working'), ...done('a:m1', 30, 100), node('c:ask', 'a:m1', 'stopped'),
    node('a:m2', 'main', 'working'), node('c:live', 'a:m2', 'working'), ...done('a:m2', 25, 1000),
    node('a:m3', 'main', 'done', 50), ...done('a:m3', 9, 40),
  ], [{ id: 'ap-1', nodeId: 'c:ask' }])
  expect(g.nodes).toHaveLength(70)

  const f = foldGraph(g, 'c:m1-5')
  // The finished branch under main (10 nodes) ends first, then 29 under a:m1; a:m2's newer 25 stay.
  expect([f.graph.nodes.length, f.count]).toEqual([33, 39])
  expect(folds(f.graph)).toEqual([['fold:a:m1', '+29 finished', 2], ['fold:main', '+10 finished', 1]])
  const shown = ids(f.graph)
  expect(shown.slice(0, 6)).toEqual(['main', 'a:m1', 'c:m1-5', 'c:ask', 'fold:a:m1', 'a:m2'])
  expect(shown.at(-1)).toBe('fold:main')
  for (const id of ['c:live', ...done('a:m2', 25, 0).map((n) => n.id)]) expect(shown).toContain(id)
  expect(f.folds.get('fold:main')?.map((n) => n.id)).toEqual(['a:m3', ...done('a:m3', 9, 0).map((n) => n.id)])
})

test('nothing folds at 60 nodes; at 61 a branch folds', () => {
  const sixty = graph([node('main', undefined, 'idle'), node('a:m1', 'main', 'working'), ...done('a:m1', 58, 0)])
  expect(foldGraph(sixty, 'main')).toEqual({ graph: sixty, folds: new Map(), count: 0 })
  const more = graph([...sixty.nodes, node('c:extra', 'a:m1', 'done', 99)])
  expect(foldGraph(more, 'main').graph.nodes.map((n) => n.id)).toEqual(['main', 'a:m1', 'fold:a:m1'])
})

test('the oldest finished group folds first, ties go by place in the tree, and the result is the same every time', () => {
  const parents = (ends: [number, number, number]) => graph([
    node('main', undefined, 'idle'),
    node('a:m1', 'main', 'working'), ...done('a:m1', 25, ends[0]),
    node('a:m2', 'main', 'working'), ...done('a:m2', 25, ends[1]),
    node('a:m3', 'main', 'working'), ...done('a:m3', 15, ends[2]),
  ])
  const first = foldGraph(parents([100, 200, 300]), 'main')
  expect(folds(first.graph)).toEqual([['fold:a:m1', '+25 finished', 2]])
  expect(foldGraph(parents([100, 200, 300]), 'main')).toEqual(first)
  expect(folds(foldGraph(parents([100, 0, 300]), 'main').graph)).toEqual([['fold:a:m2', '+25 finished', 2]])
  expect(folds(foldGraph(parents([100, 100, 300]), 'main').graph)).toEqual([['fold:a:m1', '+25 finished', 2]])
})

test('clear and fold together count each node once: cleared nodes are gone before folding, and the fold holds only what is shown', () => {
  const full = graph([node('main', undefined, 'idle'), node('a:m1', 'main', 'working'), ...done('a:m1', 40, 100), node('a:m2', 'main', 'working'), ...done('a:m2', 34, 200)])
  const cleared = done('a:m1', 10, 0).map((n) => n.id)
  const shown = shownGraph(full, cleared)
  const f = foldGraph(shown, 'main')
  expect([full.nodes.length, shown.nodes.length, f.count]).toEqual([77, 67, 30])
  expect(folds(f.graph)).toEqual([['fold:a:m1', '+30 finished', 2]])
  expect(f.folds.get('fold:a:m1')?.some((n) => cleared.includes(n.id))).toBe(false)
  // Cleared, folded and drawn real nodes add up to the whole graph.
  expect((full.nodes.length - shown.nodes.length) + f.count + f.graph.nodes.filter((n) => n.kind !== 'fold').length).toBe(77)
})
