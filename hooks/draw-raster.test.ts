import { expect, test } from 'claude-code/testing'
import type { GraphNode } from '../types'
import { PASS_MS } from './dots-client'
import { COLOURS, DEFAULT, RASTER_BOX, RASTER_WIDEST, rasterCells, rasterFrame } from './draw-raster'
import { boxLabel, effortName, fitWords, modelName, runOf, textTree } from './draw-text'
import { FLOW_MS } from './flows'
import type { TimedFlow } from './flows'
import { roomyLayout } from './layout'

const node = (id: string, kind: GraphNode['kind'], status: GraphNode['status'], extra: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind, status, label: id, startedAt: 0, approvals: 0, ...extra })
const NODES = [
  node('main', 'main', 'working'),
  node('a:a1', 'claude', 'working', { parentId: 'main', label: 'auth manager', model: 'opus', effort: 'high' }),
  node('c:t1', 'codex', 'needs-approval', { parentId: 'main', label: 'auth-refactor', model: 'gpt-x', effort: 'low', approvals: 1 }),
  node('c:t2', 'codex-sub', 'done', { parentId: 'c:t1', label: 'mapper', role: 'explorer' }),
]

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** The cells back as [codePoint, foreground, background] per cell, decoded independently of the encoder. */
function decode(cells: string): [number, number, number][] {
  const bytes: number[] = []
  for (let i = 0; i < cells.length; i += 4) {
    const v = [0, 1, 2, 3].reduce((n, k) => (n << 6) | Math.max(0, B64.indexOf(cells[i + k]!)), 0)
    bytes.push((v >> 16) & 255, ...(cells[i + 2] === '=' ? [] : [(v >> 8) & 255]), ...(cells[i + 3] === '=' ? [] : [v & 255]))
  }
  const words: number[] = []
  for (let i = 0; i < bytes.length; i += 4) words.push((bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) >>> 0)
  return Array.from({ length: words.length / 3 }, (_, i) => [words[3 * i]!, words[3 * i + 1]!, words[3 * i + 2]!])
}
function grid(nodes: GraphNode[], maxColumns: number, selected?: string, widest: number = RASTER_BOX.boxWidth) {
  const l = roomyLayout(nodes, maxColumns, RASTER_BOX, widest)
  const r = rasterCells(l, nodes, selected)
  const cells = decode(r.cells)
  const at = (x: number, y: number) => cells[y * r.columns + x]!
  return { l, r, cells, ch: (x: number, y: number) => String.fromCodePoint(at(x, y)[0]), fg: (x: number, y: number) => at(x, y)[1] }
}
// Wide (East Asian), combining, control and astral code points: none may reach a Raster.
const WIDE: [number, number][] = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]]
const oneCell = (cp: number) =>
  cp >= 0x20 && !(cp >= 0x7f && cp < 0xa0) && cp <= 0xffff && !(cp >= 0x300 && cp <= 0x36f) && !WIDE.some(([lo, hi]) => cp >= lo && cp <= hi)

test('tree mode: corners, the selected double border, and the junctions where edges meet boxes and each other', () => {
  const { l, r, cells, ch, fg } = grid(NODES, 200, 'main')
  expect([l.mode, r.columns, r.rows, cells.length]).toEqual(['tree', 42, 16, 42 * 16])
  const box = (id: string) => l.boxes.find((b) => b.id === id)!
  const [main, a1, t1, t2] = ['main', 'a:a1', 'c:t1', 'c:t2'].map(box) as [ReturnType<typeof box>, ReturnType<typeof box>, ReturnType<typeof box>, ReturnType<typeof box>]
  // The selected main box is double-lined, the others rounded, the Codex subagent dashed.
  expect([ch(main.x, 0), ch(main.x + 19, 0), ch(main.x, 3), ch(main.x + 19, 3), ch(main.x + 1, 0), ch(main.x, 1)]).toEqual(['╔', '╗', '╚', '╝', '═', '║'])
  expect([ch(a1.x, a1.y), ch(a1.x + 19, a1.y + 3), ch(t2.x + 1, t2.y), ch(t2.x, t2.y + 1)]).toEqual(['╭', '╯', '┄', '┆'])
  // main's edge leaves its double bottom border, runs down to the bar, and fans out to both children.
  const [pc, c1, c2, bar] = [main.x + 10, a1.x + 10, t1.x + 10, a1.y - 1]
  expect([ch(pc, 3), ch(pc, 4), ch(pc, bar), ch(c1, bar), ch(c2, bar), ch(c1 + 1, bar)]).toEqual(['╤', '│', '┴', '┌', '┐', '─'])
  expect([ch(c1, a1.y), ch(c2, t1.y)]).toEqual(['┴', '┴'])
  // A single child straight below: a joining glyph on each border and a plain bar between.
  expect([ch(c2, t1.y + 3), ch(c2, t2.y - 2), ch(c2, t2.y - 1), ch(c2, t2.y)]).toEqual(['┬', '│', '│', '┴'])
  // The kind glyph (✻ Claude, ✾ for GPT on Codex nodes), the status glyph, the label, and the second line.
  expect([ch(a1.x + 2, a1.y + 1), ch(a1.x + 4, a1.y + 1), ch(t1.x + 2, t1.y + 1), ch(t1.x + 4, t1.y + 1), ch(main.x + 2, 1)]).toEqual(['✻', '●', '✾', '!', '✻'])
  expect([[...'auth manager'].map((_, i) => ch(a1.x + 6 + i, a1.y + 1)).join(''), ch(a1.x + 2, a1.y + 2)]).toEqual(['auth manager', 'O'])
  expect([...Array(13)].map((_, i) => ch(t1.x + 6 + i, t1.y + 1)).join('')).toBe('auth-refactor')
  expect([fg(a1.x + 2, a1.y + 1), fg(t1.x + 2, t1.y + 1)]).toEqual([COLOURS.claude, COLOURS.codex])
  // Colours: the label in the terminal's own colour, borders by kind or amber while asking, edges amber where an asking child shares them.
  expect([fg(a1.x + 6, a1.y + 1), fg(a1.x, a1.y), fg(t1.x, t1.y), fg(main.x, 0), fg(c1, bar), fg(c2, bar), fg(pc, 4), fg(t2.x, t2.y)])
    .toEqual([DEFAULT, COLOURS.claude, COLOURS.amber, DEFAULT, COLOURS.claude, COLOURS.amber, COLOURS.amber, COLOURS.dim])
  expect(cells.every(([, , bg]) => bg === DEFAULT)).toBe(true)
})

test('indented mode: the trunk turns into each child with ├ or └ and meets its border with ┤', () => {
  const { l, ch } = grid(NODES, 30)
  expect(l.mode).toBe('indented')
  expect([ch(2, 3), ch(2, 4), ch(2, 5), ch(3, 5), ch(4, 5)]).toEqual(['┬', '│', '├', '─', '┤'])
  expect([ch(2, 9), ch(4, 9), ch(6, 11), ch(6, 13), ch(8, 13)]).toEqual(['└', '┤', '┬', '└', '┤'])
})

test('every code point is one cell wide and in the BMP, whatever the labels hold', () => {
  const odd = [...NODES, node('a:x', 'claude', 'idle', { parentId: 'main', label: 'Ñandú 表 é 🚀\ttab\nline', model: '\u0007bell' })]
  for (const columns of [200, 30]) {
    const { cells } = grid(odd, columns, 'a:x')
    expect(cells.filter(([cp]) => !oneCell(cp)).map(([cp]) => cp.toString(16))).toEqual([])
  }
  const { l, ch } = grid(odd, 200)
  const b = l.boxes.find((x) => x.id === 'a:x')!
  expect([...Array(13)].map((_, i) => ch(b.x + 6 + i, b.y + 1)).join('')).toBe('Ñandú ? e? ?…')
  expect(textTree(NODES)).toEqual(['✻ ● main', '├─ ✻ ● auth manager  Opus High', '└─ ✾ ! auth-refactor  GPT X Low', '   └─ ✾ ✓ mapper  explorer'])
})

test('model ids in words with the effort after: each Claude family, a dated or older id, GPT ids, Agent tool names; unknown ids as they are', () => {
  expect(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-3-5-sonnet-20241022'].map(modelName))
    .toEqual(['Fable 5.2', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Haiku 4.5', 'Sonnet 3.5'])
  expect(['gpt-6.2-sol', 'gpt-5.6-terra', 'gpt-5-codex', 'gpt-5.1-codex-max', 'gpt-4o-mini', 'GPT-6.2-sol', 'gpt-x'].map(modelName))
    .toEqual(['GPT 6.2 Sol', 'GPT 5.6 Terra', 'GPT 5 Codex', 'GPT 5.1 Codex Max', 'GPT 4o Mini', 'GPT 6.2 Sol', 'GPT X'])
  expect(['opus', 'fable', 'claude-next', 'm', 'o3', 'gpt', 'gpt-', 'llama-3-70b'].map(modelName)).toEqual(['Opus', 'Fable', 'claude-next', 'm', 'o3', 'gpt', 'gpt-', 'llama-3-70b'])
  expect(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'XHIGH', 'minimal', 'none', '3'].map(effortName))
    .toEqual(['Low', 'Med', 'High', 'XHigh', 'Max', 'Ultra', 'XHigh', 'Minimal', 'None', '3'])
  expect([
    runOf('gpt-6.2-sol', 'low'), runOf('claude-opus-5-5', 'high'), runOf('gpt-5.6-terra', 'medium'), runOf('claude-fable-5-2', 'high'),
    runOf('gpt-6.2-sol', 'xhigh'), runOf('claude-opus-5-5', undefined), runOf(undefined, 'max'), runOf('some-model', 'ultra'), runOf(undefined, undefined),
  ]).toEqual(['GPT 6.2 Sol Low', 'Opus 5.5 High', 'GPT 5.6 Terra Med', 'Fable 5.2 High', 'GPT 6.2 Sol XHigh', 'Opus 5.5', 'Max', 'some-model Ultra', ''])
})

test('a box label: the node\'s own name; else the words after the first colon of the description; else the description, cut at a word', () => {
  const described = (task: string) => ({ label: task, task })
  // A name stands, colon or not; a Codex node has no task, so its name stands too.
  expect([boxLabel({ label: 'planner', task: 'Plan three workstreams: A, B and C' }), boxLabel({ label: 'cx-1: auth' })]).toEqual(['planner', 'cx-1: auth'])
  expect(['Workstream B: title case', 'Workstream C:   roman numerals ', 'Workstream A:', 'Workstream A:   ', 'Plan three Codex workstreams', 'a: b: c'].map((t) => boxLabel(described(t))))
    .toEqual(['title case', 'roman numerals', 'Workstream A:', 'Workstream A:', 'Plan three Codex workstreams', 'b: c'])
  // Cut after a whole word to fit, a long remainder too.
  const long = described('Workstream B: convert every date in the report to ISO form and check the tests')
  expect([boxLabel(long, 23), boxLabel(long, 13), boxLabel(long), boxLabel(described('Plan three Codex workstreams'), 13)])
    .toEqual(['convert every date in…', 'convert…', 'convert every date in the report to ISO form and check the tests', 'Plan three…'])
})

test('a long task is cut after a whole word, inside one only when the first word is too long', () => {
  const task = 'Plan two Codex workstreams'
  expect([fitWords(task, 13), fitWords(task, 23), fitWords(task, 26), fitWords('Workstream A: rate limiter', 13), fitWords('Supercalifragilistic', 13)])
    .toEqual(['Plan two…', 'Plan two Codex…', task, 'Workstream A…', 'Supercalifra…'])
})

// Three leaves: the tree is 3 boxes and 2 gaps wide.
const THREE = [...NODES, node('a:a2', 'claude', 'working', { parentId: 'main', label: 'Plan two Codex workstreams', model: 'claude-fable-5-2', effort: 'high' })]
const row = (g: ReturnType<typeof grid>, id: string, dy: number) => {
  const b = g.l.boxes.find((x) => x.id === id)!
  return [...Array(b.w - 3)].map((_, i) => g.ch(b.x + 2 + i, b.y + dy)).join('').trim()
}

test('boxes widen with the pane from 20 to 30 columns while the tree fits, and the label and second line use the room', () => {
  const mode = (columns: number) => { const { l } = grid(THREE, columns, undefined, RASTER_WIDEST); return [l.mode, l.boxes[0]!.w, l.columns] }
  expect([64, 80, 96, 30].map(mode)).toEqual([['tree', 20, 64], ['tree', 25, 79], ['tree', 30, 94], ['indented', 20, 28]])
  const [narrow, wide] = [grid(THREE, 64, undefined, RASTER_WIDEST), grid(THREE, 96, undefined, RASTER_WIDEST)]
  expect([row(narrow, 'a:a2', 1), row(wide, 'a:a2', 1), row(narrow, 'a:a2', 2)]).toEqual(['✻ ● Plan two…', '✻ ● Plan two Codex…', 'Fable 5.2 High'])
  // Main's second line: "this session" until its first model request names the model.
  expect([row(narrow, 'main', 2), row(grid([node('main', 'main', 'working', { model: 'claude-opus-5-5', effort: 'xhigh' })], 64), 'main', 2)])
    .toEqual(['this session', 'Opus 5.5 XHigh'])
  // A box shows the words after the description's colon; the full description stays in the list and the detail.
  const described = [...NODES, node('a:a3', 'claude', 'working', { parentId: 'main', label: 'Workstream C: roman numerals', task: 'Workstream C: roman numerals' })]
  expect(row(grid(described, 96, undefined, RASTER_WIDEST), 'a:a3', 1)).toBe('✻ ● roman numerals')
})

test('a fold node is drawn as a group: its label alone and dim in a dim box, no glyphs and no second line; the text tree likewise', () => {
  const nodes = [node('main', 'main', 'working'), node('fold:main', 'fold', 'done', { parentId: 'main', label: '+12 finished' })]
  const { l, ch, fg } = grid(nodes, 80)
  const b = l.boxes.find((box) => box.id === 'fold:main')!
  const row = (y: number, from: number, n: number) => [...Array(n)].map((_, i) => ch(b.x + from + i, y)).join('')
  expect([row(b.y + 1, 1, 14), row(b.y + 2, 1, 14).trim()]).toEqual([' +12 finished ', ''])
  expect([fg(b.x + 2, b.y + 1), fg(b.x, b.y)]).toEqual([COLOURS.dim, COLOURS.dim])
  expect(textTree(nodes)).toEqual(['✻ ● main', '└─ +12 finished'])
})

test('what moves: working and asking glyphs dim every other 750 ms; a Codex hand-off runs its edge\'s line cells down or up, three passes, then is gone', () => {
  const flows: TimedFlow[] = [{ from: 'main', to: 'c:t1', tone: 'codex', start: 0 }, { from: 'c:t2', to: 'c:t1', tone: 'ok', start: 0 }, { from: 'main', to: 'a:a1', tone: 'claude', start: 0 }]
  const l = roomyLayout(NODES, 80, RASTER_BOX, RASTER_WIDEST)
  const r = rasterCells(l, NODES, undefined, flows)
  const still = decode(r.cells)
  const glyph = (id: string) => { const b = l.boxes.find((x) => x.id === id)!; return (b.y + 1) * r.columns + b.x + 4 }
  // The done subagent's glyph stays; a Claude agent's spawn draws no dot.
  expect(r.pulses).toEqual([{ i: glyph('main'), fg: COLOURS.claude }, { i: glyph('a:a1'), fg: COLOURS.claude }, { i: glyph('c:t1'), fg: COLOURS.amber }])
  expect(r.dots.map((d) => [d.up, d.fg, d.path.every((i) => '│─┌┐└┘├┤┬┴┼'.includes(String.fromCodePoint(still[i]![0])))])).toEqual([[false, COLOURS.codex, true], [true, COLOURS.green, true]])
  const [down, up] = [r.dots[0]!.path, r.dots[1]!.path]
  // The edge to the session leaves under main's box and ends over the session's; the subagent's is two cells.
  const [main, t1] = [l.boxes.find((x) => x.id === 'main')!, l.boxes.find((x) => x.id === 'c:t1')!]
  expect([Math.floor(down[0]! / r.columns), Math.floor(down[down.length - 1]! / r.columns), up.length]).toEqual([main.y + main.h, t1.y - 1, 2])
  /** At `now`: the path index of each dot's ● with its colour, and each pulsing glyph's colour. */
  const at = (now: number) => {
    const cells = decode(rasterFrame(r, now).cells)
    const dot = (path: number[]) => path.flatMap((i, k) => (cells[i]![0] === 0x25cf ? [[k, cells[i]![1]]] : []))
    return [dot(down), dot(up), r.pulses.map((p) => cells[p.i]![1])]
  }
  const [bright, dim] = [[COLOURS.claude, COLOURS.claude, COLOURS.amber], [0xab7b6b, 0xab7b6b, 0xa58b49]]
  const k = (t: number) => Math.floor((t / PASS_MS) * down.length)
  // Down from the parent's end, up from the child's, a pass each 1.4 s; glyphs and, over the last 15%, dots dim halfway to grey.
  expect(at(0)).toEqual([[[0, COLOURS.codex]], [[1, COLOURS.green]], bright])
  expect(at(700)).toEqual([[[k(700), COLOURS.codex]], [[0, COLOURS.green]], bright])
  expect(at(PASS_MS + 1000)).toEqual([[[k(1000), COLOURS.codex]], [[0, COLOURS.green]], dim])
  expect(at(2 * PASS_MS + 1399)).toEqual([[[down.length - 1, 0x8288bc]], [[0, 0x5e8d67]], dim])
  // After the hand-off, nothing; still glyphs give back the drawing's own cells, so nothing need be sent.
  expect([at(FLOW_MS), rasterFrame(r, FLOW_MS + 750)]).toEqual([[[], [], dim], { cells: r.cells, moved: '' }])
})
