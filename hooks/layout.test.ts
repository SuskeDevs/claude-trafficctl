import { expect, test } from 'claude-code/testing'
import type { Box, Layout, LayoutNode, LayoutOptions, Point } from './layout'
import { layout } from './layout'

const name = (i: number): string => (i === 0 ? 'main' : `n${i}`)

/** main, then each node under the one before it. */
const chain = (n: number): LayoutNode[] =>
  Array.from({ length: n }, (_, i) => (i === 0 ? { id: 'main' } : { id: name(i), parentId: name(i - 1) }))

/** main, then every other node directly under it. */
const fan = (n: number): LayoutNode[] =>
  Array.from({ length: n }, (_, i) => (i === 0 ? { id: 'main' } : { id: name(i), parentId: 'main' }))

/** A fixed tree that looks random: node i hangs under one of the nodes before it. */
function grown(n: number, seed: number): LayoutNode[] {
  let s = seed
  return Array.from({ length: n }, (_, i) => {
    if (i === 0) return { id: 'main' }
    s = (s * 48271) % 2147483647
    return { id: name(i), parentId: name(s % i) }
  })
}

const SHAPES: [string, LayoutNode[]][] = [
  ['1 node', grown(1, 1)],
  ['5 nodes', grown(5, 7)],
  ['20 nodes', grown(20, 11)],
  ['60 nodes', grown(60, 13)],
  ['a deep chain of 40', chain(40)],
  ['a wide fan of 40', fan(40)],
]
const WIDTHS = [44, 64, 144, Infinity]
const SIZES: LayoutOptions[] = [{}, { boxWidth: 14, boxHeight: 3, gapX: 1, gapY: 1 }]

/** Runs a check on every shape, at every width, with both box sizes. */
function everyCase(check: (l: Layout, nodes: LayoutNode[], max: number, sizes: LayoutOptions, where: string) => void): void {
  for (const [label, nodes] of SHAPES)
    for (const max of WIDTHS)
      for (const sizes of SIZES) check(layout(nodes, max, sizes), nodes, max, sizes, `${label}, ${max} columns, ${JSON.stringify(sizes)}`)
}

const inside = (b: Box, p: Point): boolean => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h

/** The cells of a straight run, both ends included. */
function cells(a: Point, b: Point): Point[] {
  const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + Math.sign(b.x - a.x) * i, y: a.y + Math.sign(b.y - a.y) * i }))
}

test('every node gets one box on whole cells inside the drawing, and no two boxes overlap', () => {
  everyCase((l, nodes, _max, _sizes, where) => {
    expect(l.boxes.map(b => b.id), where).toEqual(l.order)
    expect([...l.order].sort(), where).toEqual(nodes.map(n => n.id).sort())
    const bad: string[] = []
    l.boxes.forEach((a, i) => {
      if (![a.x, a.y, a.w, a.h].every(v => Number.isInteger(v))) bad.push(`${a.id} is off the grid`)
      if (a.x < 0 || a.y < 0 || a.x + a.w > l.columns || a.y + a.h > l.rows) bad.push(`${a.id} is outside`)
      for (const b of l.boxes.slice(i + 1)) {
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
        if (!apart) bad.push(`${a.id} overlaps ${b.id}`)
      }
    })
    expect(bad, where).toEqual([])
  })
})

test('every edge joins its two boxes in straight runs that cross no other box', () => {
  everyCase((l, nodes, _max, _sizes, where) => {
    const box = new Map(l.boxes.map(b => [b.id, b]))
    const parentOf = new Map(nodes.map(n => [n.id, n.parentId]))
    expect(l.edges.map(e => e.to), where).toEqual(l.order.slice(1))
    const bad: string[] = []
    for (const e of l.edges) {
      const from = box.get(e.from)
      const to = box.get(e.to)
      const first = e.points[0]
      const last = e.points[e.points.length - 1]
      if (!from || !to || !first || !last) {
        bad.push(`${e.to} has a missing end`)
        continue
      }
      if (parentOf.get(e.to) !== e.from) bad.push(`${e.to} hangs under ${e.from}`)
      if (first.y !== from.y + from.h - 1 || !inside(from, first)) bad.push(`${e.to} does not leave its parent's bottom border`)
      const onBorder = l.mode === 'tree' ? last.y === to.y : last.x === to.x
      if (!onBorder || !inside(to, last)) bad.push(`${e.to} does not reach its own border`)
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1]
        const b = e.points[i]
        if (!a || !b) continue
        if (a.x !== b.x && a.y !== b.y) bad.push(`${e.to} has a slanted run`)
        for (const c of cells(a, b)) {
          const end = (c.x === first.x && c.y === first.y) || (c.x === last.x && c.y === last.y)
          if (!end && l.boxes.some(other => inside(other, c))) bad.push(`${e.to} crosses a box at ${c.x},${c.y}`)
        }
      }
    }
    expect(bad, where).toEqual([])
  })
})

test('the tree is used when it fits in maxColumns, else the indented mode', () => {
  everyCase((l, nodes, max, sizes, where) => {
    const tree = layout(nodes, Infinity, sizes)
    expect(tree.mode, where).toBe('tree')
    if (tree.columns <= max) expect(l, where).toEqual(tree)
    else expect(l.mode, where).toBe('indented')
  })
})

test('the same input gives the same output, and the input is left as it was', () => {
  everyCase((l, nodes, max, sizes, where) => {
    const copy = nodes.map(n => ({ ...n }))
    expect(layout(copy, max, { ...sizes }), where).toEqual(l)
    expect(copy, where).toEqual(nodes)
  })
})

const FIVE: LayoutNode[] = [
  { id: 'main' },
  { id: 'a', parentId: 'main' },
  { id: 'c', parentId: 'a' },
  { id: 'b', parentId: 'main' },
  { id: 'd', parentId: 'a' },
]
const places = (l: Layout) => l.boxes.map(b => [b.id, b.x, b.y, b.depth])
const route = (l: Layout, to: string) => l.edges.find(e => e.to === to)?.points.map(p => [p.x, p.y])

test('no nodes draw nothing, and one node is one box in the top left corner', () => {
  expect(layout([], 44)).toEqual({ mode: 'tree', boxes: [], edges: [], columns: 0, rows: 0, order: [] })
  expect(layout([{ id: 'main' }], 44)).toEqual({
    mode: 'tree',
    boxes: [{ id: 'main', x: 0, y: 0, w: 18, h: 4, depth: 0 }],
    edges: [],
    columns: 18,
    rows: 4,
    order: ['main'],
  })
})

test('a parent sits centred over its children, which keep their insertion order', () => {
  const l = layout(FIVE, 80)
  expect(l.mode).toBe('tree')
  expect(l.order).toEqual(['main', 'a', 'c', 'd', 'b'])
  // Leaves c, d and b take the 20-column slots at 0, 20 and 40; a sits midway
  // over c and d, and main midway over a and b.
  expect(places(l)).toEqual([['main', 25, 0, 0], ['a', 10, 6, 1], ['c', 0, 12, 2], ['d', 20, 12, 2], ['b', 40, 6, 1]])
  expect([l.columns, l.rows]).toEqual([58, 16])
  // Down from main's bottom centre, along the bar row over a, into a's top centre.
  expect(route(l, 'a')).toEqual([[34, 3], [34, 5], [19, 5], [19, 6]])
})

test('the indented mode gives each node its own band, 4 columns further in per depth', () => {
  const l = layout(FIVE, 40)
  expect(l.mode).toBe('indented')
  expect(places(l)).toEqual([['main', 0, 0, 0], ['a', 4, 4, 1], ['c', 8, 8, 2], ['d', 8, 12, 2], ['b', 4, 16, 1]])
  expect([l.columns, l.rows]).toEqual([26, 20])
  // The trunk leaves main's bottom border 2 columns in, runs down to b's label
  // row and turns right into b's left border.
  expect(route(l, 'b')).toEqual([[2, 3], [2, 17], [4, 17]])
  expect(route(l, 'd')).toEqual([[6, 7], [6, 13], [8, 13]])
})

test('box size and gaps come from the options', () => {
  const l = layout(FIVE, 80, { boxWidth: 14, boxHeight: 3, gapX: 1, gapY: 1 })
  expect(places(l)).toEqual([['main', 18, 0, 0], ['a', 7, 4, 1], ['c', 0, 8, 2], ['d', 15, 8, 2], ['b', 30, 4, 1]])
  expect([l.columns, l.rows]).toEqual([44, 11])
  // With one blank row between levels, the bar sits right under the parent.
  expect(route(l, 'a')).toEqual([[25, 2], [25, 3], [14, 3], [14, 4]])
})

test('a deep chain stays one box wide; a wide fan spreads out, or indents when too wide', () => {
  const deep = layout(chain(40), 44)
  expect(deep.mode).toBe('tree')
  expect([deep.columns, deep.rows]).toEqual([18, 40 * 6 - 2])
  expect(deep.boxes.every(b => b.x === 0)).toBe(true)

  const spread = layout(fan(40), Infinity)
  expect(spread.columns).toBe(39 * 20 - 2)
  // Midway between the first child at 0 and the last at 760.
  expect(spread.boxes[0]).toEqual({ id: 'main', x: 380, y: 0, w: 18, h: 4, depth: 0 })

  const narrow = layout(fan(40), 80)
  expect(narrow.mode).toBe('indented')
  expect([narrow.columns, narrow.rows]).toEqual([22, 40 * 4])
})

test('a node whose parent is missing is placed under the root rather than lost', () => {
  // The graph should not hold such a node, but if one slips through (its
  // parent dropped or not yet added, or two nodes naming each other as
  // parent), the drawing still shows it, hung under the root.
  const l = layout(
    [
      { id: 'main' },
      { id: 'a', parentId: 'main' },
      { id: 'orphan', parentId: 'gone' },
      { id: 'x', parentId: 'y' },
      { id: 'y', parentId: 'x' },
    ],
    200,
  )
  expect(l.order).toEqual(['main', 'a', 'orphan', 'x', 'y'])
  expect(l.edges.map(e => [e.from, e.to])).toEqual([['main', 'a'], ['main', 'orphan'], ['main', 'x'], ['x', 'y']])
})
