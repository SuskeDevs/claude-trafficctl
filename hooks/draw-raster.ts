// The swarm graph as Raster cells for the terminal pane (plan 11.4). Each node
// is a box of box-drawing characters in its kind's colour, the selected one with
// a double border, 20 to 30 cells wide as the pane allows. The first inner row
// holds a kind glyph (✻ Claude, ✾ for GPT on Codex nodes), a status glyph and the
// short label (boxLabel) cut at a word; the second, model and effort in words, dim. Edges are
// drawn with │ ─ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼. Text and background stay the terminal's own
// (0x01000000); the kind colours are mid-tones that read on light and dark.
// What moves is listed beside the cells: each pulsing status glyph, and for each
// Codex hand-off the line cells of its edge, which rasterFrame paints at a time
// as cards.tsx's surface modules do on the desktop. Pure.

import type { GraphNode } from '../types'
import { PASSES, PASS_MS } from './dots-client'
import type { Layout } from './layout'
import { boxLabel, fitWords, glyphOf, kindGlyph, oneLine, pulses, secondLine } from './draw-text'
import { FLOW_MS } from './flows'
import type { TimedFlow } from './flows'
import { PULSE_STEP_MS } from './pulse-client'

/** The narrowest boxes: two glyphs and a 13-cell label on the first row. */
export const RASTER_BOX = { boxWidth: 20 } as const
/** The widest boxes, a 23-cell label, taken when the tree still fits the pane. */
export const RASTER_WIDEST = 30
export const DEFAULT = 0x01000000
export const COLOURS = { claude: 0xd77757, codex: 0x8491f8, amber: 0xca9612, green: 0x3d9a4f, red: 0xd9534f, dim: 0x808080 } as const
const MAX_COLUMNS = 512
const MAX_ROWS = 256
const U = 1
const D = 2
const L = 4
const R = 8
// Line glyphs by the directions that meet in a cell.
const LINES: Record<number, string> = {
  [U]: '│', [D]: '│', [U | D]: '│', [L]: '─', [R]: '─', [L | R]: '─', [D | R]: '┌', [D | L]: '┐', [U | R]: '└', [U | L]: '┘',
  [U | D | R]: '├', [U | D | L]: '┤', [D | L | R]: '┬', [U | L | R]: '┴', [U | D | L | R]: '┼',
}
type Border = { tl: string; tr: string; bl: string; br: string; h: string; v: string; joins: Record<number, string> }
const SINGLE_JOINS = { [D]: '┬', [U]: '┴', [L]: '┤', [R]: '├' }
const ROUND: Border = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│', joins: SINGLE_JOINS }
const DASHED: Border = { ...ROUND, h: '┄', v: '┆' }
const DOUBLE: Border = { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║', joins: { [D]: '╤', [U]: '╧', [L]: '╢', [R]: '╟' } }

// Code points a Raster takes as one cell: printable Latin, Greek and Cyrillic, punctuation, arrows, maths,
// box drawing, blocks and shapes, the two status ticks and the two kind marks. Anything else is drawn as '?'.
const NARROW: [number, number][] = [
  [0x20, 0x7e], [0xa1, 0xac], [0xae, 0x2ff], [0x386, 0x3ff], [0x400, 0x482], [0x48a, 0x52f], [0x1e00, 0x1eff],
  [0x2010, 0x2027], [0x2030, 0x205e], [0x2190, 0x21ff], [0x2200, 0x22ff], [0x2500, 0x25fc],
  [0x2713, 0x2713], [0x2717, 0x2717], [0x273b, 0x273b], [0x273e, 0x273e],
]
export const isNarrow = (cp: number): boolean => NARROW.some(([lo, hi]) => cp >= lo && cp <= hi)

const isCodex = (n: GraphNode): boolean => n.kind === 'codex' || n.kind === 'codex-sub'
const finished = (n: GraphNode): boolean => n.status === 'done' || n.status === 'failed' || n.status === 'stopped'
const asking = (n: GraphNode): boolean => n.approvals > 0 || n.status === 'needs-approval' || n.status === 'needs-answer'
const kindColour = (n: GraphNode): number => (isCodex(n) ? COLOURS.codex : COLOURS.claude)

function borderColour(n: GraphNode, selected: boolean): number {
  if (asking(n)) return COLOURS.amber
  if (finished(n)) return selected ? DEFAULT : COLOURS.dim
  return n.kind === 'main' ? DEFAULT : kindColour(n)
}

export function glyphColour(n: GraphNode): number {
  if (asking(n)) return COLOURS.amber
  if (n.status === 'done') return COLOURS.green
  if (n.status === 'failed') return COLOURS.red
  return n.status === 'working' ? kindColour(n) : COLOURS.dim
}

/** An edge takes its child's colour while the child runs, amber over the rest where edges share a cell. */
function edgeColour(n: GraphNode | undefined): [number, number] {
  if (n === undefined || finished(n) || n.status === 'idle') return [COLOURS.dim, 0]
  return asking(n) ? [COLOURS.amber, 2] : [kindColour(n), 1]
}

/** Text cut to `max` cells, with an ellipsis where it was cut. */
function clip(text: string, max: number): string[] {
  const chars = [...oneLine(text)]
  return chars.length <= max ? chars : [...chars.slice(0, Math.max(0, max - 1)), '…']
}

/** A colour halfway to mid grey: the dim step of a pulse and a fading dot, readable on light and dark. */
const dimmed = (fg: number): number => [16, 8, 0].reduce((c, shift) => c | ((((fg >> shift) & 0xff) + 0x80) >> 1) << shift, 0)
/** A dot's colour by its hand-off's tone; a Claude agent's hand-offs draw none. */
const DOT_TONE: Partial<Record<TimedFlow['tone'], number>> = { codex: COLOURS.codex, amber: COLOURS.amber, ok: COLOURS.green }

/**
 * The cells, and what moves on them: the cell and colour of each pulsing status glyph, and each
 * Codex hand-off's edge as its line cells from the parent to the child, never a box's own.
 */
export type RasterCells = {
  columns: number; rows: number; cells: string; bytes: Uint8Array
  pulses: { i: number; fg: number }[]; dots: { path: number[]; up: boolean; fg: number; start: number }[]
}

export function rasterCells(l: Layout, nodes: readonly GraphNode[], selectedId: string | undefined, flows: readonly TimedFlow[] = []): RasterCells {
  const columns = Math.max(1, Math.min(MAX_COLUMNS, l.columns))
  const rows = Math.max(1, Math.min(MAX_ROWS, l.rows))
  const chars = new Array<number>(columns * rows).fill(0x20)
  const fgs = new Array<number>(columns * rows).fill(DEFAULT)
  // What a box owns: its border cells by the border style, its inner cells as null.
  const owned = new Map<number, Border | null>()
  const at = (x: number, y: number): number | undefined => (x >= 0 && y >= 0 && x < columns && y < rows ? y * columns + x : undefined)
  const put = (x: number, y: number, ch: string, fg: number): void => {
    const i = at(x, y)
    const cp = ch.codePointAt(0) ?? 0x20
    if (i !== undefined) [chars[i], fgs[i]] = [isNarrow(cp) ? cp : 0x3f, fg]
  }
  const write = (x: number, y: number, text: string, max: number, fg: number): void => clip(text, max).forEach((c, k) => put(x + k, y, c, fg))
  const byId = new Map<string, GraphNode>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)

  const pulsing: RasterCells['pulses'] = []
  for (const b of l.boxes) {
    const n = byId.get(b.id)
    if (n === undefined) continue
    const selected = b.id === selectedId
    const s = selected ? DOUBLE : n.kind === 'codex-sub' ? DASHED : ROUND
    const fg = borderColour(n, selected)
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const top = y === b.y
        const bottom = y === b.y + b.h - 1
        const side = x === b.x || x === b.x + b.w - 1
        const i = at(x, y)
        if (i !== undefined) owned.set(i, top || bottom || side ? s : null)
        if (top || bottom) put(x, y, side ? (top ? (x === b.x ? s.tl : s.tr) : x === b.x ? s.bl : s.br) : s.h, fg)
        else if (side) put(x, y, s.v, fg)
      }
    }
    if (n.kind === 'fold') {
      // A group, not an agent: the label alone, dim, with no glyphs and no second line.
      if (b.h >= 3) write(b.x + 2, b.y + 1, boxLabel(n, b.w - 3), b.w - 3, COLOURS.dim)
      continue
    }
    if (b.h >= 3) {
      put(b.x + 2, b.y + 1, kindGlyph(n), kindColour(n))
      put(b.x + 4, b.y + 1, glyphOf(n), glyphColour(n))
      const i = at(b.x + 4, b.y + 1)
      if (pulses(n) && i !== undefined) pulsing.push({ i, fg: glyphColour(n) })
      write(b.x + 6, b.y + 1, boxLabel(n, b.w - 7), b.w - 7, finished(n) ? COLOURS.dim : DEFAULT)
    }
    if (b.h >= 4) write(b.x + 2, b.y + 2, fitWords(secondLine(n), b.w - 3), b.w - 3, COLOURS.dim)
  }

  // Each edge marks the directions it leaves each cell by; the glyph comes from what meets there.
  const marks = new Map<number, { dirs: number; fg: number; rank: number }>()
  const paths = new Map<string, number[]>()
  for (const e of l.edges) {
    const path: number[] = []
    paths.set(`${e.from}>${e.to}`, path)
    const [fg, rank] = edgeColour(byId.get(e.to))
    const mark = (x: number, y: number, dirs: number): void => {
      const i = at(x, y)
      if (i === undefined || dirs === 0) return
      const m = marks.get(i) ?? { dirs: 0, fg, rank }
      marks.set(i, { dirs: m.dirs | dirs, ...(rank > m.rank ? { fg, rank } : { fg: m.fg, rank: m.rank }) })
    }
    for (let k = 1; k < e.points.length; k++) {
      const a = e.points[k - 1]!
      const b = e.points[k]!
      const vertical = a.x === b.x
      const len = vertical ? b.y - a.y : b.x - a.x
      const step = Math.sign(len)
      const [toward, back] = vertical ? (step > 0 ? [D, U] : [U, D]) : step > 0 ? [R, L] : [L, R]
      for (let t = 0; t <= Math.abs(len) && step !== 0; t++) {
        const [x, y] = [vertical ? a.x : a.x + t * step, vertical ? a.y + t * step : a.y]
        mark(x, y, (t < Math.abs(len) ? toward : 0) | (t > 0 ? back : 0))
        const i = at(x, y)
        if (i !== undefined && !owned.has(i) && path[path.length - 1] !== i) path.push(i)
      }
    }
  }
  for (const [i, m] of marks) {
    const x = i % columns
    const y = Math.floor(i / columns)
    const border = owned.get(i)
    if (border === undefined) put(x, y, LINES[m.dirs] ?? '┼', m.fg)
    else if (border !== null) {
      // An edge meets a box on its border: the border keeps its colour and takes a joining glyph.
      const join = [D, U, L, R].find((dir) => (m.dirs & dir) !== 0 && border.joins[dir] !== undefined)
      const corner = [border.tl, border.tr, border.bl, border.br].includes(String.fromCodePoint(chars[i]!))
      if (join !== undefined && !corner) put(x, y, border.joins[join]!, fgs[i]!)
    }
  }

  // Each Codex hand-off once, on its edge's line cells, whichever way it goes.
  const dots = new Map<string, RasterCells['dots'][number]>()
  for (const f of flows) {
    const [down, path] = [paths.get(`${f.from}>${f.to}`), paths.get(`${f.to}>${f.from}`)]
    const child = byId.get(down === undefined ? f.from : f.to)
    const fg = DOT_TONE[f.tone]
    if ((down ?? path) === undefined || child === undefined || fg === undefined || (child.kind !== 'codex' && child.kind !== 'codex-sub')) continue
    dots.set(`${f.from}>${f.to}:${f.tone}:${f.start}`, { path: down ?? path!, up: down === undefined, fg, start: f.start })
  }

  const view = new DataView(new ArrayBuffer(columns * rows * 12))
  for (let i = 0; i < columns * rows; i++) {
    view.setUint32(i * 12, chars[i]!, true)
    view.setUint32(i * 12 + 4, fgs[i]!, true)
    view.setUint32(i * 12 + 8, DEFAULT, true)
  }
  const bytes = new Uint8Array(view.buffer)
  return { columns, rows, cells: base64(bytes), bytes, pulses: pulsing, dots: [...dots.values()] }
}

/**
 * The cells at `now` (in `$.clock.now()`'s milliseconds), as the desktop's surface modules draw them:
 * each pulsing glyph dim in every other 750 ms, each dot a ● on its edge's line cells, three passes of
 * 1.4 s down or up, dim over the last 15% of the hand-off and gone after it. `moved` names what differs
 * from the still cells, '' when nothing does, so a frame like the last need not be sent.
 */
export function rasterFrame(r: RasterCells, now: number): { cells: string; moved: string } {
  const dim = r.pulses.length > 0 && Math.floor(now / PULSE_STEP_MS) % 2 === 1
  const shown = r.dots.flatMap(({ path, up, fg, start }) => {
    const t = now - start
    if (t < 0 || t >= Math.min(FLOW_MS, PASSES * PASS_MS) || path.length === 0) return []
    const k = Math.min(path.length - 1, Math.floor(((t % PASS_MS) / PASS_MS) * path.length))
    return [{ i: path[up ? path.length - 1 - k : k]!, fg: t >= 0.85 * FLOW_MS ? dimmed(fg) : fg }]
  })
  const moved = [...(dim ? ['pulse'] : []), ...shown.map(({ i, fg }) => `${i}:${fg}`)].join(',')
  if (moved === '') return { cells: r.cells, moved }
  const bytes = r.bytes.slice()
  const view = new DataView(bytes.buffer)
  if (dim) for (const { i, fg } of r.pulses) view.setUint32(i * 12 + 4, dimmed(fg), true)
  for (const { i, fg } of shown) {
    view.setUint32(i * 12, 0x25cf, true)
    view.setUint32(i * 12 + 4, fg, true)
  }
  return { cells: base64(bytes), moved }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard padded base64, written out so the hooks need no Node import. */
export function base64(bytes: Uint8Array): string {
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]]
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out.push(B64[(n >> 18) & 63]!, B64[(n >> 12) & 63]!, b === undefined ? '=' : B64[(n >> 6) & 63]!, c === undefined ? '=' : B64[n & 63]!)
  }
  return out.join('')
}
