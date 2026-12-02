import { expect, test } from 'claude-code/testing'
import type { Graph, GraphNode } from '../types'
import { EMPTY_GRAPH } from './graph'
import { glance, widgetGlance } from './widget'

const node = (id: string, kind: GraphNode['kind'], status: GraphNode['status'], approvals = 0): GraphNode =>
  ({ id, parentId: 'main', kind, label: id, status, startedAt: 0, approvals })
const GRAPH: Graph = {
  ...EMPTY_GRAPH,
  nodes: [
    ...EMPTY_GRAPH.nodes, node('planner', 'claude', 'done'), { ...node('auth', 'claude', 'working'), model: 'claude-opus-5-5', effort: 'high' },
    node('rate', 'claude', 'waiting'),
    node('auth-refactor', 'codex', 'needs-approval', 1), node('mapper', 'codex-sub', 'working'), node('tests', 'codex-sub', 'failed'),
    node('rate-limiter', 'codex', 'working'), node('bench', 'codex-sub', 'idle'),
  ],
  approvals: [{ id: 'ap-1', nodeId: 'auth-refactor' }],
}

test('the glance: counts, at most four running nodes with what needs the person first, and the approval line', () => {
  expect(glance(GRAPH)).toEqual({
    counts: '5 running, 2 done',
    rows: [
      { label: 'auth-refactor', status: 'needs approval', run: '', mark: 'warning', glyph: '✾', kind: 'suggestion' },
      { label: 'auth', status: 'working', run: 'Opus 5.5 High', mark: 'claude', glyph: '✻', kind: 'claude' },
      { label: 'mapper', status: 'working', run: '', mark: 'suggestion', glyph: '✾', kind: 'suggestion' },
      { label: 'rate-limiter', status: 'working', run: '', mark: 'suggestion', glyph: '✾', kind: 'suggestion' },
    ],
    more: 1,
    approval: '1 approval waiting: auth-refactor',
  })
  expect(glance(EMPTY_GRAPH)).toEqual({ counts: '0 running, 0 done', rows: [], more: 0, approval: undefined })
  // A row and the approval line give the words after a description's colon.
  const described = { ...node('a:c', 'claude', 'needs-approval', 1), label: 'Workstream C: roman numerals', task: 'Workstream C: roman numerals' }
  expect(glance({ ...EMPTY_GRAPH, nodes: [...EMPTY_GRAPH.nodes, described], approvals: [{ id: 'ap-2', nodeId: 'a:c' }] }))
    .toMatchObject({ rows: [{ label: 'roman numerals' }], approval: '1 approval waiting: roman numerals' })
})

const WIDGET = {
  plugin: 'codex-swarm', component: 'Pane', requestId: 'glance-test',
  props: { title: 'Swarm', isFocused: false, bodyColumns: 36, placement: 'widget', anchoredEdges: ['bottom', 'right'], scroll: { offset: 0, bodyRows: 8 }, view: {} },
} as const

test('the widget draws the glance with theme keys: counts, four rows and the approval line; nothing running says so', async ($, on) => {
  let g = GRAPH
  on('ui.render', { component: 'Pane', requestId: 'glance-test' }, ($, e) => widgetGlance(g, $.ui.resolve(e)))
  let ui = await $.ui.mount({ ...WIDGET, surface: 'desktop' })
  const texts = async () => (await ui.findAll({ type: 'Text', text: /./ })).filter((t) => t.props.wrap !== undefined || t.props.bold === true).map((t) => t.text)
  expect(await texts()).toEqual([
    'Swarm  5 running, 2 done', 'Swarm', '✾ ● auth-refactor needs approval', '✻ ● auth working · Opus 5.5 High', '✾ ● mapper working', '✾ ● rate-limiter working',
    '1 approval waiting: auth-refactor',
  ])
  expect((await ui.find({ type: 'Text', text: 'and 1 more' }))?.props.color).toBe('inactive')
  expect((await ui.find({ type: 'Text', text: /^1 approval/ }))?.props.color).toBe('warning')
  const marks = (await ui.findAll({ type: 'Text', text: '● ' })).filter((t) => t.text === '● ')
  expect(marks.map((t) => t.props.color)).toEqual(['warning', 'claude', 'suggestion', 'suggestion'])
  await ui.unmount()

  g = EMPTY_GRAPH
  ui = await $.ui.mount({ ...WIDGET, surface: 'desktop' })
  expect((await ui.findAll({ type: 'Text', text: /./ })).map((t) => t.text)).toEqual(['Swarm  0 running, 0 done', 'Swarm', '  0 running, 0 done', 'nothing running'])
  await ui.unmount()
})
