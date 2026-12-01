import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { Graph, NodeKind, NodeStatus } from '../types'
import { bandParts } from './band'
import { bootBridge } from './fake-bridge'
import { EMPTY_GRAPH } from './graph'

const graphOf = (nodes: [NodeKind, NodeStatus][], approvals = 0): Graph => ({
  ...EMPTY_GRAPH,
  nodes: [...EMPTY_GRAPH.nodes, ...nodes.map(([kind, status], i) => ({ id: `n${i}`, parentId: 'main', kind, status, label: `n${i}`, startedAt: 0, approvals: 0 }))],
  approvals: Array.from({ length: approvals }, (_, i) => ({ id: `ap-${i}`, nodeId: 'n0' })),
})
const text = (g: Graph, columns = 80) => bandParts(g, columns)?.map((part) => part.text).join('')
const MIX = graphOf([['claude', 'working'], ['workflow', 'waiting'], ['codex', 'working'], ['codex', 'needs-approval'], ['codex-sub', 'working']], 1)

test('the band text for each mix of counts', () => {
  expect(text(EMPTY_GRAPH)).toBeUndefined()
  expect(text(MIX)).toBe('swarm: 2 Claude, 3 Codex working, 1 approval waiting')
  expect(bandParts(MIX, 80)?.map((part) => part.color)).toEqual(['inactive', 'claude', 'inactive', 'suggestion', 'inactive', 'inactive', 'warning'])
  expect(text(graphOf([['claude', 'working'], ['codex', 'failed']]))).toBe('swarm: 1 Claude working')
  expect(text(graphOf([['codex', 'needs-approval'], ['codex-sub', 'needs-approval']], 2))).toBe('swarm: 2 Codex working, 2 approvals waiting')
  expect(text(graphOf([['codex', 'done']], 1))).toBe('swarm: 1 approval waiting')
  expect(text(graphOf([['claude', 'idle'], ['claude', 'done'], ['codex', 'stopped']]))).toBe('swarm: all done, nothing running')
})

test('too narrow for the full text, the band keeps the counts', () => {
  expect(text(MIX, 52)).toBe('swarm: 2 Claude, 3 Codex working, 1 approval waiting')
  expect(text(MIX, 51)).toBe('2 Claude, 3 Codex, 1 approval')
  expect(text(graphOf([['codex', 'done']]), 20)).toBe('swarm: done')
})

const BAND = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 4, bodyColumns: 75, scroll: { offset: 0, bodyRows: 4 }, view: {} }
const mount = ($: Engine, props: Partial<typeof BAND> = {}, surface: 'terminal' | 'desktop' | 'vscode' | 'mobile' = 'terminal') =>
  $.ui.mount({ plugin: 'codex-swarm', surface, component: 'AbovePrompt', props: { ...BAND, ...props } })

test('the band draws from the graph on every surface; nothing when main is alone or a survey holds the band', async ($, on) => {
  const b = await bootBridge($, on)
  let ui = await mount($)
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  await ui.unmount()

  b.emit([
    { type: 'session.started', session_id: 'cx-1', thread_id: 't-root', owner: 'main', name: 'auth' },
    { type: 'turn.started', session_id: 'cx-1', thread_id: 't-root' },
    { type: 'approval.opened', session_id: 'cx-1', thread_id: 't-root', approval_id: 'ap-1' },
  ])
  await b.clock.advance(500)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    ui = await mount($, {}, surface)
    expect((await ui.find({ type: 'Text', text: /swarm/ }))?.text).toBe('swarm: 1 Codex working, 1 approval waiting')
    await ui.unmount()
  }
  ui = await mount($, { bodyColumns: 30 })
  expect((await ui.find({ type: 'Text', text: /Codex/ }))?.text).toBe('1 Codex, 1 approval')
  await ui.unmount()
  ui = await mount($, { hasSurvey: true })
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  await ui.unmount()
})
