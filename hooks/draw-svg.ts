// The desktop and VS Code drawing of the swarm graph (plan 11.3): layout cells
// scaled to pixels; boxes outlined in the Claude or Codex colour, dashed for a
// Codex subagent, amber with a badge for open approvals; a status dot that pulses
// and edges that move while a node works; a dot along an edge for a recent
// hand-off; a <title> per node; the product icon before each label. Theme keys
// cannot reach an Svg, so it carries Claude Code's default light and dark
// shades. Pure: no `$` and no state. The source holds only what changes when
// something drawn changes (no tokens, activity or clock), so a redraw for
// anything else hands the surface the same string and the frame is left alone.

import type { GraphNode, NodeKind, NodeStatus } from '../types'
import { boxLabel, fitWords, modelName, runOf } from './draw-text'
import { layout, roomyLayout } from './layout'
import type { Box, Edge, Layout, LayoutNode, LayoutOptions } from './layout'

/** Pixels per layout cell. */
export const SVG_CELL = { w: 8, h: 22 } as const
/**
 * Layout sizes for the drawing: 144 by 66 pixel boxes, so two leaves fit a 380
 * pixel side panel at full size. A tree too wide for the pane is drawn indented,
 * one node a row, which the pane scrolls; it is scaled down only when even that
 * is wider than the pane (a deep tree, see svgSize).
 */
export const SVG_LAYOUT: Readonly<LayoutOptions> = { boxWidth: 18, boxHeight: 3, gapX: 2, gapY: 2 }
/** The widest boxes, 224 pixels, taken when the tree still fits the pane. */
export const SVG_WIDEST = 28
/** The most an Svg's source may hold (SvgProps). */
export const SVG_MAX = 131_072

/** A hand-off to show: a report or an answer going down, an approval or a report coming up. */
export type Flow = { from: string; to: string; tone: 'claude' | 'codex' | 'amber' | 'ok' }
/** Each kind's icon as `<path>` markup on a 24 by 24 grid (from iconPaths): the main session's, a Claude agent's, a Codex thread's. */
export type Icons = { main: string; claude: string; codex: string }

const PAD = 12 // room around the boxes for the selection ring and the badge
/** A remote pane's cell is its code font's advance: about this many CSS pixels (an estimate, kept low so the drawing fits). */
const PX_PER_COLUMN = 7.5
const INSET = 2 // pixels each box gives up on every side, so neighbours never touch
const FINISHED: ReadonlySet<NodeStatus> = new Set(['done', 'failed', 'stopped'])
const MOVING: ReadonlySet<NodeStatus> = new Set(['working', 'needs-approval', 'needs-answer'])
/** A status in words. */
export const statusWord = (s: NodeStatus): string => (s === 'needs-approval' ? 'needs approval' : s === 'needs-answer' ? 'needs an answer' : s)
const KIND: Record<NodeKind, string> = {
  main: 'main session', claude: 'Claude subagent', workflow: 'workflow agent', codex: 'Codex session', 'codex-sub': 'Codex subagent', fold: 'folded finished nodes',
}

// Claude Code's default claude, suggestion, warning and success, with the mockup's neutrals and soft fills.
const LIGHT = '--fg:#141413;--muted:#6F6E69;--line:#DEDCD1;--surface:#FAF9F5;--claude:#D77757;--claude-soft:#F8E7DF;' +
  '--codex:#5769F7;--codex-soft:#E8EAFE;--amber:#966C1E;--amber-soft:#F5EBD5;--ok:#2C7A39'
const DARK = '--fg:#FAF9F5;--muted:#A6A39A;--line:#3A3936;--surface:#262624;--claude:#D77757;--claude-soft:#3A2820;' +
  '--codex:#B1B9F9;--codex-soft:#2A2D45;--amber:#FFC107;--amber-soft:#3D3214;--ok:#4EBA65'
const STYLE = `.swarm{${LIGHT};font-family:system-ui,-apple-system,'Segoe UI',sans-serif}` +
  `@media (prefers-color-scheme: dark){.swarm{${DARK}}}` +
  '.box{stroke-width:1.4}.k-main .box{fill:var(--surface);stroke:var(--fg)}' +
  '.k-claude .box{fill:var(--claude-soft);stroke:var(--claude)}.k-codex .box{fill:var(--codex-soft);stroke:var(--codex)}' +
  '.sub .box{stroke-dasharray:5 3}.appr .box{fill:var(--amber-soft);stroke:var(--amber);stroke-width:2.6;stroke-dasharray:none}' +
  '.end{opacity:.5}.ring{fill:none;stroke:var(--fg);stroke-width:1.6}.ic{fill:currentColor;color:var(--fg)}.ic-main{color:var(--claude)}' +
  '.lbl{font-size:15px;font-weight:700;fill:var(--fg)}.meta,.more{font:12.5px ui-monospace,Menlo,Consolas,monospace;fill:var(--muted)}' +
  '.dot{fill:var(--muted)}.k-main .dot,.k-claude .dot{fill:var(--claude)}.k-codex .dot{fill:var(--codex)}' +
  '.s-queued .dot,.s-waiting .dot,.s-idle .dot,.s-failed .dot,.s-stopped .dot{fill:var(--muted)}.s-done .dot{fill:var(--ok)}.appr .dot{fill:var(--amber)}' +
  '.s-working .dot,.appr .dot{animation:pulse 1.5s ease-in-out infinite;transform-box:fill-box;transform-origin:center}' +
  '.badge circle{fill:var(--amber)}.badge text{font-size:12px;font-weight:700;fill:var(--surface);text-anchor:middle}' +
  '.edge{fill:none;stroke:var(--line);stroke-width:1.6}.edge.live{stroke-dasharray:5 6;animation:dash .9s linear infinite}' +
  '.edge.live.k-claude{stroke:var(--claude)}.edge.live.k-codex{stroke:var(--codex)}.edge.live.appr{stroke:var(--amber)}' +
  '.flow{fill:var(--claude);animation:fade 4.2s linear forwards}.fl-codex{fill:var(--codex)}.fl-amber{fill:var(--amber)}.fl-ok{fill:var(--ok)}' +
  '@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(1.55)}}' +
  '@keyframes dash{to{stroke-dashoffset:-11}}@keyframes fade{0%,85%{opacity:1}100%{opacity:0}}' +
  '.fold .box{fill:none;stroke:var(--line);stroke-dasharray:3 3}.fold .lbl{font-weight:400;fill:var(--muted)}' +
  '@media (prefers-reduced-motion: reduce){.dot,.edge{animation:none}.flow{display:none}}'

/** Text safe inside an element: no control characters, and the five XML specials escaped. */
export function escapeXml(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&apos;')
}

const SAFE = new Set(['d', 'fill', 'fill-rule', 'clip-rule', 'fill-opacity', 'opacity'])
const ICON_MOST = 2000

/**
 * An icon file cut down to its `<path>` elements, rebuilt with only the
 * attributes that draw them, each value free of anything but words, numbers,
 * `#`, dots, commas and minus signs (so no `url()`): no title, script, link,
 * style or event attribute survives. The file's fill rule is carried down to
 * its paths. Empty when nothing is left or it would pass ICON_MOST characters.
 */
export function iconPaths(file: string): string {
  const attrs = (text: string) => [...text.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)]
    .filter(([, key = '', value = '']) => SAFE.has(key) && /^[\w\s#.,-]*$/.test(value)).map(([, key = '', value = '']) => [key, value] as const)
  const rules = attrs(/<svg\b([^>]*)>/.exec(file)?.[1] ?? '').filter(([key]) => key.endsWith('-rule'))
  const paths = [...file.matchAll(/<path\b([^>]*)>/g)].map(([, inside = '']) => {
    const own = attrs(inside)
    const kept = [...own, ...rules.filter(([key]) => !own.some(([mine]) => mine === key))]
    return kept.some(([key]) => key === 'd') ? `<path ${kept.map(([key, value]) => `${key}="${value}"`).join(' ')}/>` : ''
  }).join('')
  return paths.length > ICON_MOST ? '' : paths
}

const cut = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, Math.max(1, most - 1))}…`)
/** Which icon a node of this kind carries. */
export const kindClass = (kind: NodeKind): keyof Icons => (kind === 'main' ? 'main' : kind === 'claude' || kind === 'workflow' ? 'claude' : 'codex')
const amber = (n: GraphNode): boolean => n.approvals > 0 || n.status === 'needs-approval'

/** The second line: a failure or a stop said in words, a restored session's mark (deleted, archived, unavailable), and what runs it. */
function metaOf(n: GraphNode): string {
  const bits = n.kind === 'codex-sub' ? [n.role ?? 'subagent', n.model === undefined ? undefined : modelName(n.model)] : [runOf(n.model, n.effort)]
  const ended = n.status === 'failed' || n.status === 'stopped' ? statusWord(n.status) : undefined
  return [ended, n.mark, ...bits].filter((b): b is string => b !== undefined && b !== '').join(' · ') || KIND[n.kind]
}

/**
 * The hover summary, kept short whatever the agent wrote. Tokens and activity
 * change every few hundred milliseconds while a node works, so they stay in the
 * pane's detail: here they would hand the surface a new source on every poll.
 */
function titleOf(n: GraphNode, lean: boolean): string {
  const head = `${cut(n.label, 80)}, ${KIND[n.kind]}${n.role === undefined ? '' : ` (${cut(n.role, 40)})`}: ${statusWord(n.status)}`
  if (lean) return head
  const run = runOf(n.model, n.effort)
  const open = n.approvals > 0 ? `${n.approvals} approval${n.approvals === 1 ? '' : 's'} open` : undefined
  return [head, ...[run, open].filter((b): b is string => b !== undefined && b !== '')].map((b) => cut(b, 200)).join('; ')
}

type Rect = { x: number; y: number; w: number; h: number }
const rectOf = (b: Box): Rect =>
  ({ x: b.x * SVG_CELL.w + INSET, y: b.y * SVG_CELL.h + INSET, w: b.w * SVG_CELL.w - 2 * INSET, h: b.h * SVG_CELL.h - 2 * INSET })

/** A curve from the parent's bottom to the child's top (tree), or down the trunk and into the child's left side (indented). */
function pathOf(mode: Layout['mode'], e: Edge, p: Rect, c: Rect): string {
  if (mode === 'tree') {
    const x1 = p.x + p.w / 2
    const y1 = p.y + p.h
    const x2 = c.x + c.w / 2
    const mid = (y1 + c.y) / 2
    return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${c.y}`
  }
  const x1 = ((e.points[0]?.x ?? 0) + 0.5) * SVG_CELL.w
  const y2 = ((e.points[1]?.y ?? 0) + 0.5) * SVG_CELL.h
  const r = Math.max(0, Math.min(8, y2 - p.y - p.h, c.x - x1))
  return `M${x1} ${p.y + p.h}V${y2 - r}Q${x1} ${y2} ${x1 + r} ${y2}H${c.x}`
}

function nodeOf(n: GraphNode, r: Rect, selected: boolean, lean: boolean, icons: Icons | undefined): string {
  const ring = selected ? `<rect class="ring" x="-4" y="-4" width="${r.w + 8}" height="${r.h + 8}" rx="12"/>` : ''
  if (n.kind === 'fold') {
    // A group, not an agent: a dashed outline and the label alone, with no icon, status dot or second line.
    return `<g class="node fold" transform="translate(${r.x} ${r.y})"><title>${escapeXml(`${n.label}, ${KIND.fold}`)}</title>${ring}` +
      `<rect class="box" width="${r.w}" height="${r.h}" rx="10"/><text class="lbl" x="12" y="${r.h / 2 + 5}">${escapeXml(boxLabel(n))}</text></g>`
  }
  const kind = kindClass(n.kind)
  const icon = icons?.[kind] ?? ''
  const at = icon === '' ? 12 : 34 // the label moves right of the icon
  const y = lean ? r.h / 2 + 5 : 25
  const classes = ['node', `k-${kind}`, `s-${n.status}`, n.kind === 'codex-sub' ? 'sub' : '', amber(n) ? 'appr' : '', FINISHED.has(n.status) ? 'end' : '']
  // 9 px a character for the 15 px bold label keeps a wide label clear of the status dot; 7.6 for the 12.5 px monospace line.
  const label = boxLabel(n, Math.max(4, Math.floor((r.w - 28 - at) / 9)))
  const meta = lean ? '' : `<text class="meta" x="12" y="${r.h - 12}">${escapeXml(fitWords(metaOf(n), Math.max(4, Math.floor((r.w - 22) / 7.6))))}</text>`
  const badge = n.approvals > 0
    ? `<g class="badge" transform="translate(${r.w - 2} 2)"><circle r="10"/><text y="4">${n.approvals > 9 ? '9+' : n.approvals}</text></g>` : ''
  return `<g class="${classes.filter((c) => c !== '').join(' ')}" transform="translate(${r.x} ${r.y})"><title>${escapeXml(titleOf(n, lean))}</title>` +
    ring +
    `<rect class="box" width="${r.w}" height="${r.h}" rx="10"/><circle class="dot" cx="${r.w - 16}" cy="19" r="5.5"/>` +
    (icon === '' ? '' : `<svg class="ic ic-${kind}" x="10" y="${y - 14}" width="17" height="17" viewBox="0 0 24 24">${icon}</svg>`) +
    `<text class="lbl" x="${at}" y="${y}">${escapeXml(label)}</text>${meta}${badge}</g>`
}

function flowOf(f: Flow, mode: Layout['mode'], edges: readonly Edge[], rects: ReadonlyMap<string, Rect>): string {
  const down = edges.find((e) => e.from === f.from && e.to === f.to)
  const edge = down ?? edges.find((e) => e.from === f.to && e.to === f.from)
  const p = edge === undefined ? undefined : rects.get(edge.from)
  const c = edge === undefined ? undefined : rects.get(edge.to)
  if (edge === undefined || p === undefined || c === undefined) return ''
  const back = down === undefined ? ' keyPoints="1;0" keyTimes="0;1" calcMode="linear"' : ''
  return `<circle class="flow fl-${f.tone}" r="4.5"><animateMotion dur="1.4s" repeatCount="3" fill="freeze" path="${pathOf(mode, edge, p, c)}"${back}/></circle>`
}

/** One pass: the nodes in the layout's order, so each parent before its children, while they fit in `budget`. */
function draw(l: Layout, nodes: readonly GraphNode[], selectedId: string | undefined, flows: readonly Flow[], lean: boolean, budget: number, icons?: Icons): string {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const rects = new Map<string, Rect>()
  const into = new Map(l.edges.map((e) => [e.to, e]))
  let [edges, boxes] = ['', '']
  let [left, right, bottom] = [0, 0, 0]
  for (const b of l.boxes) {
    const n = byId.get(b.id)
    if (n === undefined) continue
    const r = rectOf(b)
    const e = into.get(b.id)
    const p = e === undefined ? undefined : rects.get(e.from)
    const live = MOVING.has(n.status) ? ' live' : ''
    const edge = e === undefined || p === undefined ? '' : `<path class="edge k-${kindClass(n.kind)}${live}${amber(n) ? ' appr' : ''}" d="${pathOf(l.mode, e, p, r)}"/>`
    const box = nodeOf(n, r, n.id === selectedId, lean, icons)
    // Once one node does not fit, none after it is drawn, so no child shows without its parent.
    if (left > 0 || edges.length + boxes.length + edge.length + box.length > budget) {
      left += 1
      continue
    }
    rects.set(b.id, r)
    edges += edge
    boxes += box
    right = Math.max(right, r.x + r.w + INSET)
    bottom = Math.max(bottom, r.y + r.h + INSET)
  }
  const more = left === 0 ? '' : `<text class="more" x="0" y="${bottom + 16}">${left} more not drawn; the list below has every node</text>`
  if (left > 0) bottom += 22
  const moving = lean ? '' : flows.map((f) => flowOf(f, l.mode, l.edges, rects)).join('')
  const w = right + 2 * PAD
  const h = bottom + 2 * PAD
  return `<svg xmlns="http://www.w3.org/2000/svg" class="swarm" viewBox="${-PAD} ${-PAD} ${w} ${h}" width="${w}" height="${h}">` +
    `<style>${STYLE}</style><g class="edges">${edges}</g><g class="nodes">${boxes}</g>${moving}${more}</svg>`
}

/**
 * The Svg source for the graph, at most SVG_MAX characters. `layout` is in
 * cells, from `layout(nodes, columns, SVG_LAYOUT)`. `icons`, when given, are
 * drawn inline in each node, as an Svg holds no links. A graph too big for the
 * cap is drawn lean (labels only, short titles, no travelling dots), and past
 * that with as many nodes as fit and a line saying how many are left out.
 */
export function svgSource(layout: Layout, nodes: readonly GraphNode[], selectedId?: string, recentFlows: readonly Flow[] = [], icons?: Icons): string {
  const full = draw(layout, nodes, selectedId, recentFlows, false, Infinity, icons)
  if (full.length <= SVG_MAX) return full
  const lean = draw(layout, nodes, selectedId, [], true, Infinity, icons)
  if (lean.length <= SVG_MAX) return lean
  return draw(layout, nodes, selectedId, [], true, SVG_MAX - STYLE.length - 600, icons)
}

/** The layout cells the drawing may take across a remote pane `bodyColumns` wide. */
export const svgColumns = (bodyColumns: number): number => Math.max(1, Math.floor((bodyColumns * PX_PER_COLUMN - 2 * PAD) / SVG_CELL.w))

/** The tree with the widest boxes that fit the pane; else the indented layout, its boxes as wide as the pane allows. */
export function svgLayout(nodes: readonly LayoutNode[], bodyColumns: number): Layout {
  const columns = svgColumns(bodyColumns)
  const fitted = roomyLayout(nodes, columns, SVG_LAYOUT, SVG_WIDEST)
  for (let w = SVG_WIDEST; fitted.mode === 'indented' && w > (SVG_LAYOUT.boxWidth ?? 0); w--) {
    const wide = layout(nodes, columns, { ...SVG_LAYOUT, boxWidth: w })
    if (wide.columns <= columns) return wide
  }
  return fitted
}

/**
 * The Svg element's size in CSS pixels: the drawing's own, so the surface never
 * scales it, or scaled down to the pane when the drawing is wider (a deep tree).
 */
export function svgSize(source: string, bodyColumns: number): { width: number; height: number } {
  const [, w = '1', h = '1'] = /^<svg [^>]*width="(\d+)" height="(\d+)"/.exec(source) ?? []
  const scale = Math.min(1, Math.floor(bodyColumns * PX_PER_COLUMN) / Number(w))
  return { width: Math.round(Number(w) * scale), height: Math.round(Number(h) * scale) }
}

const ROW_STYLE = '.swarm{color:#141413}@media (prefers-color-scheme: dark){.swarm{color:#FAF9F5}}.ic{fill:currentColor}.ic-main{color:#D77757}'

/** A node list row's icon as a 16 pixel Svg of its own, from iconPaths; empty when there are no paths. Built once per kind. */
export function iconSvg(paths: string, kind: keyof Icons): string {
  return paths === '' ? '' : `<svg xmlns="http://www.w3.org/2000/svg" class="swarm" viewBox="0 0 24 24" width="16" height="16">` +
    `<style>${ROW_STYLE}</style><g class="ic ic-${kind}">${paths}</g></svg>`
}

/** The Svg's `alt`: what the drawing shows, in one line. */
export function svgAlt(nodes: readonly GraphNode[]): string {
  const running = nodes.filter((n) => n.kind !== 'main' && !FINISHED.has(n.status) && n.status !== 'idle').length
  const approvals = nodes.reduce((sum, n) => sum + n.approvals, 0)
  return `Swarm graph of ${nodes.length} node${nodes.length === 1 ? '' : 's'}, ${running} running` +
    `${approvals > 0 ? `, ${approvals} approval${approvals === 1 ? '' : 's'} waiting` : ''}`
}
