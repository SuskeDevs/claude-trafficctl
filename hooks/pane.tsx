// The Swarm pane (plan 11.1, 11.3 and 11.4): a header with the counts, Codex
// usage and the saved defaults; the drawing; the node list as Buttons with
// hotkeys, which is the picker; and the picked node's details. The drawing is a
// Raster of box-drawing characters on the terminal from 44 columns, its marks
// moved between drawings by raster-motion.ts, a text tree below that and in
// the inline seat, native cards in the desktop app (cards.tsx), and an Svg
// with the product icons in VS Code and on mobile. Off the terminal a
// minimized pane shows the widget glance, and a list row is a Box of the kind's
// 16 pixel icon and the Button, since a Button holds only strings and Text; the
// terminal keeps the ✻ and ✾ glyphs.
// The header wraps rather than cuts: counts first, then Codex usage and defaults.
// A Claude agent's detail offers its transcript: in the main view on the
// terminal (View transcript), and in the pane on every surface (Show
// transcript, transcript.tsx), as also after the main view refuses; a Codex
// session's offers what the bridge kept of it.
// While a Codex approval is open, an Approvals section at the top lists each one
// with buttons that answer it as the person. Nothing here sends text to an agent.
// Nodes cleared by /trafficctl clear are left out while they stay finished (cleared.ts).
// Past 60 nodes, finished branches fold into "+N finished" nodes (fold.ts), which
// every drawing gets alike; Show all unfolds them until Fold is pressed.

import { atom, read, update } from 'claude-code'
import type { AgentInfo, ElementConstructor, EngineInterface, On, SvgProps } from 'claude-code'
import type { Graph, GraphNode } from '../types'
import type { Approval } from './approvals'
import { answerAsPerson, decideByPerson, describe } from './approvals'
import { callIfUp } from './bridge-client'
import { statusKey, swarmCards } from './cards'
import { clearedIds, shownGraph } from './cleared'
import { getDefaults } from './defaults'
import type { Folded } from './fold'
import { FOLD_AT, foldGraph } from './fold'
import { RASTER_BOX, RASTER_WIDEST, rasterCells } from './draw-raster'
import { iconPaths, iconSvg, kindClass, svgAlt, svgLayout, svgSize, svgSource } from './draw-svg'
import type { Icons } from './draw-svg'
import { KIND_LABEL, glyphOf, kindGlyph, modelName, oneLine, runOf, statusOf, textTree, treeRows } from './draw-text'
import { recentFlows } from './flows'
import { isLive, PANE, readGraph } from './graph'
import { roomyLayout } from './layout'
import { VIEWER, addRasterMotionHooks, rasterDrawn, viewerKnown } from './raster-motion'
import type { CodexReport } from './transcript'
import { READ_MOST, agentTranscript, codexTranscript, transcriptView } from './transcript'
import { widgetGlance } from './widget'

// rows is what the inline seat asks for; the dock's columns come from dockColumns.
const OPEN = { id: PANE, title: 'Swarm', rows: 14 } as const
/** From this terminal width the dock asks for room for 30-column boxes. */
const WIDE_TERMINAL = 160
const HOTKEYS = '1234567890abcdefghijklmnopqrstuvwxyz'
const RASTER_FROM = 44
/** From this pane width the desktop puts the picked node's details beside the tree, in a column this wide, instead of below it. */
const SIDE_BY_SIDE = 100
const TREE_COLUMNS = 46
const selected = atom({ plugin: 'trafficctl', key: 'selected' } as const, 'main')
const autoOpened = atom({ plugin: 'trafficctl', key: 'paneAutoOpened' } as const, false)
const transcriptOf = atom({ plugin: 'trafficctl', key: 'transcript' } as const, '')
const unfolded = atom({ plugin: 'trafficctl', key: 'unfolded' } as const, false)
/** Whether the terminal is fullscreen, as it says while drawing the band; fixed for the session. */
let fullscreen: boolean | undefined
/** The terminal's width, as it says while drawing the band. */
let terminalColumns: number | undefined
/** The icons' paths for the drawing, and each kind's list-row Svg, built once so a row's source never changes. */
type NodeIcons = { paths: Icons; rows: Icons }
let icons: Promise<NodeIcons | undefined> | undefined

type Status = { sessions?: CodexReport[]; approvals?: Approval[] }

const isCodex = (n: GraphNode): boolean => n.kind === 'codex' || n.kind === 'codex-sub'
/** What a restored Codex root's mark means, for its detail (finding 18). */
function markLine(n: GraphNode): string | undefined {
  if (n.mark === 'deleted') return 'Session deleted in Codex; its saved summary is shown'
  if (n.mark === 'archived') return `Archived in Codex; codex unarchive ${n.id.slice(2)} brings it back`
  return n.mark === 'unavailable' ? 'Codex unavailable; restored from the saved summary' : undefined
}

/** The counts of the real nodes shown, whether drawn or folded, then how many are cleared and folded. */
function counts(g: Graph, cleared: number, folded: number): string {
  const of = (test: (n: GraphNode) => boolean): number => g.nodes.filter(test).length
  const [working, done, failed, approvals] = [of((n) => isLive(n.status)), of((n) => n.status === 'done'), of((n) => n.status === 'failed'), g.approvals.length]
  return [`${working} working`, `${approvals} approval${approvals === 1 ? '' : 's'}`, `${done} done`, ...(failed > 0 ? [`${failed} failed`] : []),
    ...(cleared > 0 ? [`${cleared} cleared`] : []), ...(folded > 0 ? [`${folded} folded`] : [])].join(' · ')
}

const usage = (g: Graph): string =>
  g.codex === 'unavailable' ? 'Codex unavailable' : g.usedPercent === undefined ? '' : `Codex usage ${Math.round(g.usedPercent)}%`

async function defaultsLine($: EngineInterface): Promise<string> {
  const { codex, claude } = await getDefaults($)
  const parts = [
    codex && `Codex ${[runOf(codex.model, codex.effort ?? undefined), codex.tier].filter(Boolean).join(' ')}`,
    claude && `Claude ${runOf(claude.model, claude.effort ?? undefined)}`,
  ]
  const saved = parts.filter((part): part is string => typeof part === 'string')
  return saved.length === 0 ? '' : `Defaults: ${saved.join('; ')}`
}

const two = (n: number): string => String(n).padStart(2, '0')
/** In whole minutes, so the detail changes once a minute, not on every redraw. */
const elapsed = (ms: number): string => {
  const m = Math.max(0, Math.floor(ms / 60_000))
  return m === 0 ? 'under 1m' : m >= 60 ? `${Math.floor(m / 60)}h ${two(m % 60)}m` : `${m}m`
}
const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const GOAL_STATUS: Record<string, string> = { usageLimited: 'usage limit reached', budgetLimited: 'token budget used up' }
/** A Codex goal in one line: its objective, its status, and the tokens used of its budget when it has one. */
function goalLine(goal: CodexReport['goal']): string | undefined {
  if (goal === undefined || goal === null) return undefined
  const text = oneLine(goal.objective)
  const budget = goal.token_budget === null ? '' : ` · ${tokens(goal.tokens_used)} of ${tokens(goal.token_budget)} tokens`
  return `${text.length > 120 ? `${text.slice(0, 119)}…` : text} · ${GOAL_STATUS[goal.status] ?? goal.status}${budget}`
}

/** The columns the dock asks for: 64, or 96 on a terminal of 160 columns or more. */
export const dockColumns = (terminal: number | undefined): number => (terminal !== undefined && terminal >= WIDE_TERMINAL ? 96 : 64)

/** The model in words with its effort, and the id it came from when the words differ. */
function modelLine(n: GraphNode): string | undefined {
  const run = runOf(n.model, n.effort)
  return run === '' ? undefined : n.model !== undefined && modelName(n.model) !== n.model ? `${run} (${n.model})` : run
}

/** The picked node's rows, label and value. A Codex node's last message and open approvals come from the bridge's `status` when it is up. */
async function details($: EngineInterface, g: Graph, n: GraphNode, status: Status | undefined, report: CodexReport | undefined): Promise<[string, string][]> {
  const label = (id: string | undefined): string | undefined => g.nodes.find((m) => m.id === id)?.label ?? id
  const now = await $.clock.now()
  const rows: [string, string | undefined][] = [
    ['Task', n.task === n.label ? undefined : n.task], ['Role', n.role], ['Model', modelLine(n)],
    n.kind === 'codex' ? ['Owner', n.owner === undefined || n.owner === 'main' ? 'main' : label(`a:${n.owner}`)] : ['Started by', label(n.parentId)],
    ['Folder', n.cwd],
    ['Tokens', n.tokens === undefined ? undefined : tokens(n.tokens) + (n.contextWindow ? ` of ${tokens(n.contextWindow)}` : '')],
    ['Elapsed', n.startedAt > 0 ? elapsed((n.endedAt ?? now) - n.startedAt) : undefined],
    ['Activity', n.activity], ['Codex', markLine(n)],
  ]
  const open = g.approvals.filter((a) => a.nodeId === n.id).map((a) => a.id)
  if (isCodex(n)) {
    rows.push(['Goal', goalLine(report?.goal)])
    const lines = (report?.final_message ?? '').split('\n').filter((line) => line.trim() !== '').slice(0, 3)
    lines.forEach((line, i) => rows.push([i === 0 ? 'Last message' : '', line]))
    const asked = (status?.approvals ?? []).filter((a) => open.includes(a.approval_id))
    if (status === undefined && open.length > 0) rows.push(['Approvals', `${open.length} open`])
    for (const a of asked) rows.push(['Approval', describe(a)])
    rows.push(['Log', report?.log_path ?? undefined])
  }
  return rows.filter((row): row is [string, string] => row[1] !== undefined && row[1] !== '')
}

/** The node icons, read once from the plugin's assets and cut to their paths; none when a file cannot be read. */
function readIcons($: EngineInterface): Promise<NodeIcons | undefined> {
  const one = async (file: string): Promise<string> => iconPaths(await $.fs.read(`${$.plugin.root}/assets/icons/${file}`))
  icons ??= Promise.all([one('claudecode.svg'), one('claude-color.svg'), one('openai.svg')]).then(([main, claude, codex]) => ({
    paths: { main, claude, codex }, rows: { main: iconSvg(main, 'main'), claude: iconSvg(claude, 'claude'), codex: iconSvg(codex, 'codex') },
  }), (err: unknown) => {
    $.ui.log(`reading the node icons failed: ${String(err)}`, { to: 'debug' })
    return undefined
  })
  return icons
}

/**
 * The agent's entry in `$.agent.list()`, whose id the transcript view takes;
 * none once the agent has left the list, so no button is drawn for it.
 */
async function listedAgent($: EngineInterface, n: GraphNode): Promise<AgentInfo | undefined> {
  if (n.kind !== 'claude') return undefined
  const agents = await $.agent.list().catch((err: unknown) => {
    $.ui.log(`reading the agent list for the transcript button failed: ${String(err)}`, { to: 'debug' })
    return []
  })
  return agents.find((a) => `a:${a.id}` === n.id)
}

/** The View transcript press: the agent's transcript in the main view; refused, a toast saying why and the transcript in the pane. */
async function viewTranscript($: EngineInterface, agentId: string, nodeId: string): Promise<void> {
  const shown = await $.ui.view({ agentId })
  if (shown.deny === undefined) return
  $.ui.log(`showing the transcript of agent ${agentId} was refused: ${shown.deny}`, { to: 'debug' })
  $.ui.toast(`No transcript to show: ${shown.deny.replace(/[.\s]+$/, '')}. It is shown in the pane instead.`)
  await update($, transcriptOf, () => nodeId)
}

/** /trafficctl (or /swarm): opens the pane with the keyboard; asked by the person, so it is placed at any width. `columns` is the terminal's. */
export async function openPane($: EngineInterface, columns?: number): Promise<string> {
  const opened = await $.ui.open({ ...OPEN, columns: dockColumns(columns ?? terminalColumns), focus: true })
  if (opened.isPlaced) return 'Opened the Swarm pane.'
  // With no surface attached yet, the app draws the pane as it attaches: a moment later, as a rule.
  return opened.reason.startsWith('no-surface') ? 'Opened the Swarm pane; it shows as soon as the app draws it.' : `The Swarm pane is open but not drawn yet: ${opened.reason}`
}

/**
 * The first subagent or Codex session of the session opens the pane, unasked:
 * the engine places it from 144 columns. Not on the terminal's main screen,
 * where it would sit over the prompt rather than beside the transcript.
 */
export async function autoOpenPane($: EngineInterface): Promise<void> {
  try {
    if (fullscreen === false || (await read($, autoOpened))) return
    await update($, autoOpened, () => true)
    const opened = await $.ui.open({ ...OPEN, columns: dockColumns(terminalColumns) })
    if (!opened.isPlaced) $.ui.log(`the Swarm pane waits to be drawn: ${opened.reason}`, { to: 'debug' })
  } catch (err) {
    $.ui.log(`opening the Swarm pane failed: ${String(err)}`, { to: 'debug' })
  }
}

/** At session.end: the next session's first agent opens the pane again. */
export async function resetPane($: EngineInterface): Promise<void> {
  await update($, autoOpened, () => false)
  await update($, unfolded, () => false)
}

/** A fold node's detail: each node folded into it, one line each, and Show all. */
function foldDetail($: EngineInterface, n: GraphNode, folded: Folded, now: number, { Button, Text }: Pick<ReturnType<EngineInterface['ui']['resolve']>, 'Button' | 'Text'>) {
  return [
    <Text wrap="truncate-end"><Text bold>{n.label}</Text> · <Text dimColor>{KIND_LABEL.fold}</Text></Text>,
    ...(folded.folds.get(n.id) ?? []).map((m) => (
      <Text wrap="truncate-end">{[oneLine(m.label), statusOf(m), ...(m.startedAt > 0 ? [elapsed((m.endedAt ?? now) - m.startedAt)] : [])].join(' · ')}</Text>
    )),
    <Button key="show-all" onPress={() => update($, unfolded, () => true)}>Show all</Button>,
  ]
}

export function addPaneHooks(on: On): void {
  addRasterMotionHooks(on)
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (e.viewport?.isFullscreen !== undefined) fullscreen = e.viewport.isFullscreen
    if (e.surface === 'terminal' && e.viewport !== undefined) terminalColumns = e.viewport.columns
    return next(e)
  })

  // A subagent or a Codex session is about to start. (The graph's writes come from a timer,
  // which a plugin's own hooks do not hear, and the agent.spawn hook is agents.ts's.)
  on('tool.call', { tool: ['Agent', 'mcp__trafficctl__start'] }, async ($, e, next) => {
    await autoOpenPane($)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const full = await readGraph($)
    // g is what the counts and the widget read; view, folded past FOLD_AT nodes, is what every drawing and the list show.
    const g = shownGraph(full, await clearedIds($))
    const picked = await read($, selected)
    const isUnfolded = await read($, unfolded)
    const folded: Folded = isUnfolded ? { graph: g, folds: new Map(), count: 0 } : foldGraph(g, picked)
    const view = folded.graph
    const node = view.nodes.find((n) => n.id === picked) ?? view.nodes[0]
    const [use, defaults] = [usage(g), await defaultsLine($)]
    const foldButton = folded.count > 0 ? [<Button key="unfold" onPress={() => update($, unfolded, () => true)}>Show all</Button>]
      : isUnfolded && g.nodes.length > FOLD_AT ? [<Button key="fold" onPress={() => update($, unfolded, () => false)}>Fold</Button>] : []
    const header = [
      <Text wrap="wrap"><Text bold>Swarm</Text>{'  '}<Text dimColor>{counts(g, full.nodes.length - g.nodes.length, folded.count)}</Text></Text>,
      ...foldButton,
      ...(use === '' && defaults === '' ? [] : [
        <Text wrap="wrap"><Text color="suggestion">{use}</Text>{use === '' || defaults === '' ? '' : '  '}<Text dimColor>{defaults}</Text></Text>,
      ]),
    ]
    const tree = textTree(view.nodes).map((line) => <Text wrap="truncate-end">{line}</Text>)
    let drawing = tree
    let rowIcons: { Svg: ElementConstructor<SvgProps>; sources: Icons } | undefined
    const rows = treeRows(view.nodes)
    const hotkeys = new Map(rows.slice(0, HOTKEYS.length).map(({ node: n }, i) => [n.id, HOTKEYS[i]!]))
    const isDesktop = e.surface === 'desktop' && e.props.placement !== 'widget'
    const beside = isDesktop && e.props.bodyColumns >= SIDE_BY_SIDE
    if (e.surface === 'terminal') {
      // The Raster's marks move between drawings (raster-motion.ts); the text trees stay still.
      const raster = e.props.placement !== 'inline' && e.props.bodyColumns >= RASTER_FROM
        ? rasterCells(roomyLayout(view.nodes, e.props.bodyColumns, RASTER_BOX, RASTER_WIDEST), view.nodes, node?.id, recentFlows(view.nodes, await $.clock.now()))
        : undefined
      rasterDrawn($, PANE, 'graph', raster)
      if (e.props.placement === 'inline') return <Box flexDirection="column">{header}{tree}</Box>
      if (raster !== undefined) {
        const { Raster, Client } = $.ui.resolve(e)
        // Beside it, the report of whether the marks may move: an empty Client, taking no room.
        drawing = [<Raster key="graph" columns={raster.columns} rows={raster.rows} cells={raster.cells} />, <Client key={VIEWER} module="./viewer-client.tsx" props={{ known: viewerKnown() }} />]
      }
    } else {
      const elements = $.ui.resolve(e)
      const { Svg } = elements
      const got = await readIcons($)
      if (got !== undefined) rowIcons = { Svg, sources: got.rows }
      if (e.props.placement === 'widget') return widgetGlance(g, elements, got?.rows)
      if (e.surface === 'desktop') {
        // Native cards: the app redraws its own Box and Text in place, where it reloaded the Svg's frame. They are the picker here.
        const layout = {
          columns: beside ? TREE_COLUMNS : e.props.bodyColumns, pick: (id: string) => update($, selected, () => id), hotkey: (id: string) => hotkeys.get(id),
          flows: recentFlows(view.nodes, await $.clock.now()),
        }
        drawing = [swarmCards(view, node?.id, elements, layout, got?.rows)]
      } else {
        // The same nodes as drawn, pick and hand-offs give the same source and size, so a redraw for
        // tokens, activity or Elapsed hands the surface an Svg equal to the last (SvgProps takes no key).
        const flows = recentFlows(view.nodes, await $.clock.now())
        const source = svgSource(svgLayout(view.nodes, e.props.bodyColumns), view.nodes, node?.id, flows, got?.paths)
        drawing = [<Svg source={source} alt={svgAlt(view.nodes)} {...svgSize(source, e.props.bodyColumns)} isInteractive />]
      }
    }

    const list = isDesktop ? [] : rows.map(({ node: n, depth }, i) => {
      const keyed = i < HOTKEYS.length ? { hotkey: HOTKEYS[i] } : {}
      if (n.kind === 'fold') {
        return <Button key={n.id} plain {...keyed} onPress={() => update($, selected, () => n.id)}>{'  '.repeat(depth)}<Text dimColor bold={n.id === node?.id}>{n.label}</Text></Button>
      }
      const run = runOf(n.model, n.effort)
      const icon = rowIcons?.sources[kindClass(n.kind)] ?? ''
      const mark = icon === '' ? ['  '.repeat(depth), <Text color={isCodex(n) ? 'suggestion' : 'claude'}>{kindGlyph(n)}</Text>, ' '] : []
      const button = (
        <Button key={n.id} plain {...keyed} onPress={() => update($, selected, () => n.id)}>
          {mark}<Text color={statusKey(n)}>{glyphOf(n)}</Text> <Text bold={n.id === node?.id}>{oneLine(n.label)}</Text>
          {' '}<Text dimColor>{statusOf(n)}</Text>{run === '' ? '' : <Text dimColor>{` · ${run}`}</Text>}
        </Button>
      )
      if (rowIcons === undefined || icon === '') return button
      const { Svg } = rowIcons
      return (
        <Box flexDirection="row" alignItems="center" gap={1} paddingLeft={2 * depth}>
          <Svg source={icon} alt={KIND_LABEL[n.kind]} width={16} height={16} />{button}
        </Box>
      )
    })
    // The main view switches to an agent on the terminal alone; the desktop app has none to switch.
    const agent = node === undefined || e.surface !== 'terminal' ? undefined : await listedAgent($, node)
    const status = (node !== undefined && isCodex(node)) || g.approvals.length > 0 ? ((await callIfUp($, 'GET', '/status?all=true')) as Status | undefined) : undefined
    // Each open approval with who owns it and how long it has waited, and the answers Codex offers, given as the person.
    const owner = (id: string): string => (id === 'main' ? 'main' : full.nodes.find((n) => n.id === `a:${id}`)?.label ?? id)
    const answer = (a: Approval, decision: 'approve' | 'approve_for_session' | 'deny') => async () => $.ui.toast(await answerAsPerson($, a, decision))
    const open = status?.approvals ?? []
    const asks = open.length === 0 ? [] : [
      <Box key="approvals" flexDirection="column" marginTop={1}>
        <Text bold color="warning">{`Approvals (${open.length})`}</Text>
        {open.map((a) => (
          <Box key={a.approval_id} flexDirection="column" marginTop={1}>
            <Text wrap="wrap">{describe(a)}</Text>
            <Text dimColor wrap="wrap">{`Owned by ${owner(a.owner)} · waiting ${elapsed(a.age_s * 1000)}`}</Text>
            <Box flexDirection="row" gap={1}>
              {a.kind === 'question' ? [<Button key={`answer:${a.approval_id}`} onPress={() => void decideByPerson($, a, 'Asked from the Swarm pane.')}>Answer</Button>] : [
                <Button key={`approve:${a.approval_id}`} onPress={answer(a, 'approve')}>Approve</Button>,
                ...(a.decisions.includes('approve_for_session') ? [<Button key={`session:${a.approval_id}`} onPress={answer(a, 'approve_for_session')}>Approve for session</Button>] : []),
                <Button key={`deny:${a.approval_id}`} onPress={answer(a, 'deny')}>Deny</Button>,
              ]}
            </Box>
          </Box>
        ))}
      </Box>,
    ]
    const report = node?.kind === 'codex' ? status?.sessions?.find((r) => `c:${r.thread_id}` === node.id) : undefined
    // A Claude agent's messages, or what the bridge kept of a Codex session, shown here on Show transcript.
    const showing = node !== undefined && (node.kind === 'claude' || node.kind === 'codex') && (await read($, transcriptOf)) === node.id
    const shown = node === undefined || !showing ? [] : [
      node.kind === 'claude'
        ? transcriptView(`Transcript, last ${READ_MOST} messages`, await agentTranscript($, node.id.slice(2), isLive(node.status)), { Box, Text, Markdown })
        : node.mark === 'deleted' ? transcriptView('Transcript', [{ kind: 'note', text: 'Session deleted' }], { Box, Text, Markdown })
        : transcriptView('What the bridge kept', await codexTranscript($, report, status !== undefined, node.sessionId, isLive(node.status)), { Box, Text, Markdown }),
    ]
    const detail = node === undefined ? [] : node.kind === 'fold' ? foldDetail($, node, folded, await $.clock.now(), { Button, Text }) : [
      <Text wrap="truncate-end">
        <Text bold>{oneLine(node.label)}</Text> · <Text color={isCodex(node) ? 'suggestion' : 'claude'}>{KIND_LABEL[node.kind]}</Text>
        {' · '}<Text color={statusKey(node)}>{statusOf(node)}</Text>
      </Text>,
      ...(await details($, g, node, status, report)).map(([key, value]) => <Text wrap="truncate-end"><Text dimColor>{key.padEnd(13)}</Text>{oneLine(value)}</Text>),
      ...(agent === undefined ? [] : [<Button key="transcript" onPress={() => viewTranscript($, agent.id, node.id)}>View transcript</Button>]),
      ...(node.kind !== 'claude' && node.kind !== 'codex' ? [] : [showing
        ? <Button key="hide-transcript" onPress={() => update($, transcriptOf, () => '')}>Hide transcript</Button>
        : <Button key="show-transcript" onPress={() => update($, transcriptOf, () => node.id)}>Show transcript</Button>]),
      ...(node.kind === 'codex' && node.mark !== 'deleted' ? [
        <Text><Text dimColor>{'Resume'.padEnd(13)}</Text>{`codex resume ${node.id.slice(2)}`}</Text>,
        <Button key="copy-resume" onPress={(press) => $.ui.copy({ text: `codex resume ${node.id.slice(2)}`, surface: press.surface })}>Copy</Button>,
      ] : []),
      <Text dimColor>Agents take instructions from the agent above them, not from this pane.</Text>,
      ...shown,
    ]
    if (beside) {
      return (
        <Box flexDirection="column">
          {header}
          {asks}
          <Box flexDirection="row" marginTop={1} gap={2}>
            <Box key="tree" flexDirection="column" width={TREE_COLUMNS} flexShrink={0}>{drawing}</Box>
            <Box key="details" flexDirection="column" flexGrow={1} flexShrink={1}>{detail}</Box>
          </Box>
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {header}
        {asks}
        <Box flexDirection="column" marginTop={1}>{drawing}</Box>
        {list.length === 0 ? [] : [<Box flexDirection="column" marginTop={1}>{list}</Box>]}
        <Box flexDirection="column" marginTop={1}>{detail}</Box>
      </Box>
    )
  })
}
