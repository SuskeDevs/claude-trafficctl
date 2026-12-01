// Where each box of the swarm graph goes, counted in character cells (section
// 11.2 of the build plan). The terminal Raster draws the cells as they are and
// the desktop Svg scales them to pixels, so both surfaces share one layout.
// Pure: no `$`, no state, and the same input always gives the same output.

/** A graph node as the layout needs it. The order given is insertion order. */
export type LayoutNode = { id: string; parentId?: string }

export type LayoutOptions = {
  /** Columns per box, border included. Section 11.2 asks for 14 to 24. */
  boxWidth?: number
  /** Rows per box, border included. Section 11.2 asks for 3 or 4. */
  boxHeight?: number
  /** Blank columns between neighbouring boxes in the tree mode. */
  gapX?: number
  /** Blank rows between levels in the tree mode; the last one holds the bar. */
  gapY?: number
  /** Columns of indent per depth in the indented mode. */
  indent?: number
}

export type Box = { id: string; x: number; y: number; w: number; h: number; depth: number }

export type Point = { x: number; y: number }

/**
 * A connector as cells joined by straight runs. The first point is on the
 * parent's bottom border and the last on the child's border, where a renderer
 * draws the joining glyph. Tree mode has four points: the parent's bottom
 * centre, the bar row under it, the bar row over the child, the child's top
 * centre. Indented mode has three: the trunk on the parent's bottom border,
 * the trunk on the child's label row, the child's left border on that row.
 */
export type Edge = { from: string; to: string; points: Point[] }

export type Layout = {
  mode: 'tree' | 'indented'
  /** One per node, in the order of `order`. */
  boxes: Box[]
  /** One per node but the root, in the order of `order`. */
  edges: Edge[]
  columns: number
  rows: number
  /** Node ids in pre-order: a node, then each child's subtree in insertion order. */
  order: string[]
}

type Sizes = Required<LayoutOptions>

/** The terminal's sizes, as in the mockup: 18 by 4 boxes with 2-cell gaps. */
export const LAYOUT_DEFAULTS: Readonly<Sizes> = { boxWidth: 18, boxHeight: 4, gapX: 2, gapY: 2, indent: 4 }

/**
 * Lays the graph out top-down with each parent centred over its children
 * (`tree`), or one node per band (`indented`) when the tree is wider than
 * `maxColumns`.
 */
export function layout(nodes: readonly LayoutNode[], maxColumns: number, options: LayoutOptions = {}): Layout {
  const sizes = normalise(options)
  const shape = shapeOf(nodes)
  const tree = placeTree(shape, sizes)
  return tree.columns <= maxColumns ? tree : placeIndented(shape, sizes)
}

/**
 * The tree with the widest boxes, from `widest` columns down to the options'
 * `boxWidth`, that fits in `maxColumns`; else `layout` with the options as given.
 */
export function roomyLayout(nodes: readonly LayoutNode[], maxColumns: number, options: LayoutOptions, widest: number): Layout {
  for (let w = Math.floor(widest); w > (options.boxWidth ?? LAYOUT_DEFAULTS.boxWidth); w--) {
    const l = layout(nodes, maxColumns, { ...options, boxWidth: w })
    if (l.mode === 'tree') return l
  }
  return layout(nodes, maxColumns, options)
}

/** Whole numbers with the least each drawing needs; a missing or odd value takes the default. */
function normalise(o: LayoutOptions): Sizes {
  const whole = (v: number | undefined, fallback: number, least: number): number =>
    v !== undefined && Number.isFinite(v) ? Math.max(least, Math.floor(v)) : fallback
  const boxWidth = whole(o.boxWidth, LAYOUT_DEFAULTS.boxWidth, 3)
  return {
    boxWidth,
    boxHeight: whole(o.boxHeight, LAYOUT_DEFAULTS.boxHeight, 1),
    gapX: whole(o.gapX, LAYOUT_DEFAULTS.gapX, 0),
    // The bar between a parent and its children needs a row of its own.
    gapY: whole(o.gapY, LAYOUT_DEFAULTS.gapY, 1),
    // The trunk runs at half the indent, which has to stay inside the parent's box.
    indent: Math.min(whole(o.indent, LAYOUT_DEFAULTS.indent, 2), boxWidth),
  }
}

type Shape = {
  /** Children as drawn, each list in insertion order. */
  kids: Map<string, string[]>
  parent: Map<string, string>
  depth: Map<string, number>
  /** Pre-order; the root comes first. */
  order: string[]
}

function shapeOf(nodes: readonly LayoutNode[]): Shape {
  const named = new Map<string, string | undefined>()
  // A repeated id keeps its first entry.
  for (const n of nodes) if (!named.has(n.id)) named.set(n.id, n.parentId)
  const ids = [...named.keys()]
  const shape: Shape = { kids: new Map(), parent: new Map(), depth: new Map(), order: [] }
  // The root is the first node with no parent (the main session), else the first node.
  const root = ids.find(id => named.get(id) === undefined) ?? ids[0]
  if (root === undefined) return shape

  const listed = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const id of ids) {
    if (id === root) continue
    const p = named.get(id)
    // A node whose parent is missing (not among the nodes, or itself), and any
    // second node with no parent, is placed under the root rather than lost,
    // so the drawing always shows every node it is given.
    const under = p !== undefined && p !== id && listed.has(p) ? p : root
    listed.get(under)?.push(id)
  }

  const visit = (id: string, parent: string | undefined, depth: number): void => {
    shape.order.push(id)
    shape.depth.set(id, depth)
    shape.kids.set(id, [])
    if (parent !== undefined) {
      shape.parent.set(id, parent)
      shape.kids.get(parent)?.push(id)
    }
    for (const child of listed.get(id) ?? []) if (!shape.depth.has(child)) visit(child, id, depth + 1)
  }
  visit(root, undefined, 0)
  // Nodes in a parent loop never lead back to the root. The first node of
  // such a loop goes under the root, so the loop is drawn as a chain.
  for (const id of ids) if (!shape.depth.has(id)) visit(id, root, 1)
  return shape
}

function placeTree(shape: Shape, z: Sizes): Layout {
  const x = new Map<string, number>()
  let leaves = 0
  // Each leaf takes the next slot from the left, and a parent sits midway
  // between its first and last child. Every subtree then keeps to its own
  // columns, so boxes on one level never meet and their bars never cross.
  const place = (id: string): number => {
    const xs = (shape.kids.get(id) ?? []).map(place)
    const first = xs[0]
    const last = xs[xs.length - 1]
    const at = first === undefined || last === undefined ? leaves++ * (z.boxWidth + z.gapX) : Math.floor((first + last) / 2)
    x.set(id, at)
    return at
  }
  const root = shape.order[0]
  if (root !== undefined) place(root)

  const boxes = shape.order.map(id => {
    const depth = shape.depth.get(id) ?? 0
    return { id, x: x.get(id) ?? 0, y: depth * (z.boxHeight + z.gapY), w: z.boxWidth, h: z.boxHeight, depth }
  })
  const mid = Math.floor(z.boxWidth / 2)
  return finish('tree', shape, boxes, (p, c) => {
    // The bar is the blank row right over the children.
    const bar = c.y - 1
    return [
      { x: p.x + mid, y: p.y + p.h - 1 },
      { x: p.x + mid, y: bar },
      { x: c.x + mid, y: bar },
      { x: c.x + mid, y: c.y },
    ]
  })
}

function placeIndented(shape: Shape, z: Sizes): Layout {
  // One node per band of boxHeight rows, in pre-order, each depth indent
  // columns further right. A parent's trunk runs down at half the indent,
  // under its own bottom border, and turns right into each child's left
  // border on the child's label row (its first inner row).
  const boxes = shape.order.map((id, band) => {
    const depth = shape.depth.get(id) ?? 0
    return { id, x: depth * z.indent, y: band * z.boxHeight, w: z.boxWidth, h: z.boxHeight, depth }
  })
  const trunk = Math.floor(z.indent / 2)
  return finish('indented', shape, boxes, (p, c) => {
    const elbow = c.y + Math.min(1, c.h - 1)
    return [
      { x: p.x + trunk, y: p.y + p.h - 1 },
      { x: p.x + trunk, y: elbow },
      { x: c.x, y: elbow },
    ]
  })
}

function finish(mode: Layout['mode'], shape: Shape, boxes: Box[], route: (parent: Box, child: Box) => Point[]): Layout {
  const byId = new Map(boxes.map(b => [b.id, b]))
  const edges: Edge[] = []
  for (const child of boxes) {
    const from = shape.parent.get(child.id)
    const parent = from === undefined ? undefined : byId.get(from)
    if (from !== undefined && parent !== undefined) edges.push({ from, to: child.id, points: route(parent, child) })
  }
  return {
    mode,
    boxes,
    edges,
    columns: Math.max(0, ...boxes.map(b => b.x + b.w)),
    rows: Math.max(0, ...boxes.map(b => b.y + b.h)),
    order: [...shape.order],
  }
}
