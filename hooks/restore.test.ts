import type { On, SessionMessage, ToolUseSummary } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { Graph, GraphNode } from '../types'
import { shownGraph } from './cleared'
import { COMMAND } from './commands'
import { callTool } from './fake-bridge'

// A new Claude Code process on a session that ran before (finding 18). The test
// hooks stand for the machine: the session's history, the state folder an
// earlier bridge left, and a bridge that answers only once it is launched.

const SESSION = 'feedc0ffee00-restore'
const STATE = `/home/u/.local/state/claude-trafficctl/${SESSION}`
const TOKENS = { input: 14_909, cached_input: 11_648, output: 5, reasoning: 0, total: 14_914, context_window: 258_400 }
const SAVED = [
  { session_id: 'cx-1', thread_id: 'thr-1', name: 'fix-dates', owner: 'a2', state: 'completed', model: 'gpt-6.2-sol', effort: 'low', cwd: '/home/u/repo', tokens: TOKENS,
    final_message: 'Done.', log_path: null, commands: [{ command: 'npm test', exit_code: 0 }], files_changed: [{ path: 'src/date.ts', kind: 'update', added: 2, removed: 1 }], mark: 'deleted',
    started_at: '2026-12-01T10:00:00.000Z', ended_at: '2026-12-01T10:12:30.000Z' },
  { session_id: 'cx-2', thread_id: 'thr-2', name: 'lint', owner: 'main', state: 'interrupted', cwd: '/home/u/repo', tokens: TOKENS, final_message: null, log_path: null },
]
const PANE = { title: 'Swarm', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} } as const

const said = (...toolUses: ToolUseSummary[]): SessionMessage => ({ role: 'assistant', text: '', toolUses })
const agent = (agentId: string, input: Record<string, unknown>, result?: object): ToolUseSummary =>
  ({ tool_use_id: `u-${agentId}`, tool: 'Agent', input, agentId, ...(result === undefined ? {} : { result: { agentId, ...result }, text: 'ok' }) })
const codex = (tool: string, answer: object): ToolUseSummary => ({ tool_use_id: `u-${tool}`, tool, input: {}, text: JSON.stringify(answer) })
const notice = (id: string, status: string): SessionMessage =>
  ({ role: 'user', text: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`, toolUses: [] })

type Boot = { saved?: boolean; codex?: boolean; transcripts?: Record<string, SessionMessage[]>; sessions?: object[]; listed?: object[] }
async function boot($: Engine, on: On, w0: Boot = {}) {
  const clock = mock.clock(on)
  const w = { up: false, runs: [] as string[], fetches: [] as string[], writes: [] as Graph[], tools: [] as string[], queued: [] as object[], held: [] as (() => void)[],
    files: {} as Record<string, string> }
  const codexState = w0.codex === false ? { state: 'unavailable', reason: 'codex app-server did not start: spawn codex ENOENT' } : { state: 'ready' }
  const ok = (r: object, status = 200) => ({ value: { status, ok: status === 200, headers: {}, text: JSON.stringify({ ok: status === 200, ...r }) } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: SESSION }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000' } as Record<string, string>)[e.name] }))
  on('fs.read', (_, e) => ({ value: w.files[e.path] ?? (e.path.endsWith('.svg') ? '<svg><path d="M0 0h1z"/></svg>' : '{ "version": "0.2.0" }') }))
  on('fs.write', (_, e) => ((w.files[e.path] = e.text), { value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', (_, e) => {
    if (w0.saved !== true || e.path !== STATE) throw new Error(`ENOENT: ${e.path}`)
    return { value: [{ name: 'cx-1', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }, { name: 'bridge.log', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] }
  })
  on('session.messages', (_, e) => ({ value: w0.transcripts?.[(e as { agentId?: string }).agentId ?? 'main'] ?? [] }))
  on('agent.list', () => ({ value: (w0.listed ?? []) as never }))
  on('ui.log', () => ({ value: undefined }))
  on('tool.register', (_, e) => (w.tools.push(e.name), { value: { tool: `mcp__trafficctl__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('process.run', (_, e) => {
    w.runs.push(e.argv[0] === 'node' ? 'launch' : e.argv.join(' '))
    if (e.argv[0] === 'codex' && w0.codex === false) throw new Error('Executable not found in $PATH: "codex"')
    if (e.argv[0] === 'node') w.up = true
    return { value: { exitCode: 0, stdout: e.argv[0] === 'node' ? '{"pid":7}\n' : 'codex-cli 0.172.0\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', async (_, e) => {
    const route = `${e.init?.method ?? 'GET'} ${new URL(e.url).pathname}`
    w.fetches.push(`${route}${e.init?.body ? ` ${String(e.init.body)}` : ''}`)
    if (!w.up) throw new Error('connect ENOENT')
    if (route === 'GET /events') {
      if (w.queued.length === 0) await new Promise<void>((resolve) => w.held.push(resolve))
      const events = w.queued.splice(0) as { seq: number }[]
      return ok({ events, next: events.at(-1)?.seq ?? 0 })
    }
    if (route === 'POST /sessions/cx-1/send') return ok({ error: 'deleted', message: 'Session deleted' }, 410)
    return ok({ version: '0.2.0', pid: 7, codex: codexState, seq: 0, sessions: w0.sessions ?? [], approvals: [], agents: [], restored: ['cx-3', 'cx-4'] })
  })
  on('state.set', (_, e, next) => {
    if (e.key === 'graph') w.writes.push((e.value as { value: Graph }).value)
    return next(e)
  })
  await $.session.start({ cwd: '/home/u/repo', surface: 'desktop', isInteractive: true })
  await clock.settle()
  await clock.advance(1000)
  let seq = 0
  const emit = (events: object[]) => {
    w.queued.push(...events.map((event) => ({ seq: (seq += 1), at: '', ...event })))
    w.held.shift()?.()
  }
  const node = (id: string) => w.writes.at(-1)?.nodes.find((n) => n.id === id)
  return { w, clock, emit, node }
}

type Drawing = { findAll: (q: { type: string }) => Promise<{ text: string }[]> }
const texts = async (ui: Drawing): Promise<string[]> => (await ui.findAll({ type: 'Text' })).map((t) => t.text)
/** The detail's rows, key padded to 13, with a value. */
const rows = async (ui: Drawing, key: RegExp): Promise<string[]> => (await texts(ui)).filter((t) => key.test(t.slice(0, 13).trim()) && t.length > 13)

test('a restart with saved files: Claude agents come back from the history, finished, and Codex sessions from the bridge, marked', async ($, on) => {
  const transcripts = {
    main: [
      said(agent('a1', { description: 'Plan the work', subagent_type: 'Plan', name: 'planner' }, { status: 'completed', resolvedModel: 'claude-fable-5-2' }),
        agent('a2', { description: 'Workstream B: dates', model: 'opus', effort: 'high' }, { status: 'async_launched' })),
      notice('a2', 'failed'),
    ],
    a1: [said(agent('a3', { description: 'Look around', subagent_type: 'Explore' }))], // in flight when the process ended
  }
  const { w, clock, emit, node } = await boot($, on, { saved: true, transcripts, sessions: SAVED })

  expect(w.runs).toEqual(['codex --version', 'launch'])
  expect(w.fetches.filter((f) => f.startsWith('POST'))).toEqual([]) // the bridge restores its own files; the history named none
  expect(w.writes.at(-1)?.nodes.map((n) => [n.id, n.parentId ?? null, n.status])).toEqual([
    ['main', null, 'idle'], ['a:a1', 'main', 'done'], ['a:a2', 'main', 'failed'], ['a:a3', 'a:a1', 'stopped'], ['c:thr-1', 'a:a2', 'done'], ['c:thr-2', 'main', 'stopped'],
  ])
  expect([node('a:a1'), node('a:a2')]).toMatchObject([{ label: 'planner', role: 'Plan', model: 'claude-fable-5-2' }, { label: 'Workstream B: dates', model: 'opus', effort: 'high' }])
  expect(node('c:thr-1')).toMatchObject({ label: 'fix-dates', mark: 'deleted', tokens: 14_914, contextWindow: 258_400, sessionId: 'cx-1' })

  // Deleted: the detail keeps the saved summary, the transcript says only that, and a send is refused.
  const ui = await $.ui.mount({ plugin: 'trafficctl', surface: 'desktop', component: 'Pane', requestId: 'swarm', props: PANE })
  await ui.press({ key: 'c:thr-1' })
  expect((await texts(ui)).filter((t) => t.startsWith('fix-dates ·'))).toEqual(['fix-dates · Codex session · done · deleted'])
  expect(await rows(ui, /^(Tokens|Elapsed|Codex|Last message|Resume)$/)).toEqual([
    'Tokens       14.9k of 258.4k', 'Elapsed      12m', 'Codex        Session deleted in Codex; its saved summary is shown', 'Last message Done.',
  ])
  // The card says so too; Elapsed comes from the saved summary's start and end, and a session saved with no start shows none.
  await ui.press({ key: 'c:thr-2' })
  expect(await rows(ui, /^Elapsed$/)).toEqual([])
  await ui.press({ key: 'c:thr-1' })
  expect((await texts(ui)).some((t) => t.startsWith('done') && t.includes('deleted'))).toBe(true)
  await ui.press({ key: 'show-transcript' })
  expect((await texts(ui)).slice((await texts(ui)).indexOf('Transcript'))).toEqual(['Transcript', 'Session deleted'])
  expect(JSON.parse(String((await callTool($, { tool: 'mcp__trafficctl__send', session_id: 'cx-1', message: 'More.' })).result)))
    .toEqual({ ok: false, error: 'deleted', message: 'Session deleted' })

  // Archived live, then unarchived: the mark comes and goes.
  emit([{ type: 'session.marked', session_id: 'cx-2', thread_id: 'thr-2', mark: 'archived' }])
  await clock.advance(1000)
  expect(node('c:thr-2')?.mark).toBe('archived')
  await ui.press({ key: 'c:thr-2' })
  expect(await rows(ui, /^Codex$/)).toEqual(['Codex        Archived in Codex; codex unarchive thr-2 brings it back'])
  emit([{ type: 'session.marked', session_id: 'cx-2', thread_id: 'thr-2', mark: null }])
  await clock.advance(1000)
  expect(node('c:thr-2')?.mark).toBeUndefined()
  await ui.unmount()
})

test('a resume under a new session id: the sessions that start, status and wait results name go to the bridge, from before the rename too', async ($, on) => {
  const transcripts = {
    main: [said(
      codex('mcp__codex-swarm__start', { ok: true, session: { session_id: 'cx-1', thread_id: 'thr-old', owner: 'main', name: 'old', state: 'running' } }),
      codex('mcp__swarm__status', { ok: true, sessions: [{ session_id: 'cx-1', thread_id: 'thr-old', state: 'completed', final_message: 'Old done.' }] }),
      agent('a1', { description: 'Manager' }, { status: 'completed' }),
    )],
    a1: [said(
      codex('mcp__trafficctl__start', { ok: true, session: { session_id: 'cx-2', thread_id: 'thr-new', owner: 'a1', state: 'running' } }),
      codex('mcp__trafficctl__start', { ok: false, error: 'limit', message: 'too many' }), codex('Bash', { ok: true, session: { thread_id: 'not-codex' } }),
    )],
  }
  const { w } = await boot($, on, { transcripts })

  expect(w.runs).toEqual(['codex --version', 'launch'])
  const posted = w.fetches.filter((f) => f.startsWith('POST /restore ')).map((f) => JSON.parse(f.slice('POST /restore '.length)) as unknown)
  expect(posted).toEqual([{ sessions: [
    { session_id: 'cx-1', thread_id: 'thr-old', owner: 'main', name: 'old', state: 'completed', final_message: 'Old done.' },
    { session_id: 'cx-2', thread_id: 'thr-new', owner: 'a1', state: 'running' },
  ] }])
})

test('nothing saved and no history: no bridge is launched', async ($, on) => {
  const { w } = await boot($, on, { transcripts: { main: [{ role: 'user', text: 'Hello.', toolUses: [] }] } })

  expect([w.runs, w.fetches]).toEqual([['codex --version'], ['GET /health']])
})

test('with the Codex CLI missing the tools are not listed, and the saved sessions still come back, marked unavailable', async ($, on) => {
  const sessions = [{ ...SAVED[1], mark: 'unavailable' }]
  const { w, node } = await boot($, on, { saved: true, codex: false, sessions })

  expect([w.tools, w.runs]).toEqual([[], ['codex --version', 'launch']])
  expect([node('c:thr-2')?.mark, w.writes.at(-1)?.codex]).toEqual(['unavailable', 'unavailable'])
  const ui = await $.ui.mount({ plugin: 'trafficctl', surface: 'desktop', component: 'Pane', requestId: 'swarm', props: PANE })
  await ui.press({ key: 'c:thr-2' })
  expect(await rows(ui, /^Codex$/)).toEqual(['Codex        Codex unavailable; restored from the saved summary'])
  await ui.unmount()
})

test('a background agent whose end its parent\'s rows do not show is judged from its own transcript: hand-back or a last reply is done, cut off mid-call stopped', async ($, on) => {
  // As in a real run: the planner's and a manager's notifications came mid-turn, as rows this read does not get.
  const launched = (id: string, description: string) => agent(id, { description }, { status: 'async_launched' })
  const brief = { role: 'user' as const, text: 'You manage one workstream.', toolUses: [] }
  const transcripts = {
    main: [said(launched('aplan', 'Plan three workstreams'), launched('aroman', 'Workstream C: roman numerals'), launched('aquiet', 'Answer once'),
      launched('acut', 'Cut off'), launched('anoted', 'Noted'))],
    aplan: [brief, said({ tool_use_id: 'h1', tool: 'SubagentHandback', input: { message: '# Plan: three independent workstreams' }, text: '{"success":true}' })],
    aroman: [brief, said(codex('mcp__trafficctl__stop', { ok: true })), said({ tool_use_id: 'h2', tool: 'SubagentHandback', input: { message: 'Status: done.' } })],
    aquiet: [brief, { role: 'assistant' as const, text: 'All three pass.', toolUses: [] }],
    acut: [brief, said({ tool_use_id: 'b1', tool: 'Bash', input: { command: 'npm test' } })],
    anoted: [brief, said({ tool_use_id: 'b2', tool: 'Bash', input: { command: 'npm test' } })],
  }
  transcripts.main.push(notice('anoted', 'completed')) // a notification the read does see still decides
  const { w } = await boot($, on, { transcripts })

  expect(w.writes.at(-1)?.nodes.slice(1).map((n) => [n.id, n.status])).toEqual([
    ['a:aplan', 'done'], ['a:aroman', 'done'], ['a:aquiet', 'done'], ['a:acut', 'stopped'], ['a:anoted', 'done'],
  ])
})

test('a reload judges stopped agents again from their own transcripts, past an older version\'s judgement; one the list shows running is left', async ($, on) => {
  const launched = (id: string) => agent(id, { description: id }, { status: 'async_launched' })
  const brief = { role: 'user' as const, text: 'You manage one workstream.', toolUses: [] }
  const transcripts: Record<string, SessionMessage[]> = { main: [said(launched('aplan'), launched('acut'), launched('alive'))], aplan: [brief], acut: [brief], alive: [brief] }
  const w0: Boot = { transcripts }
  const { w, clock } = await boot($, on, w0)
  expect(w.writes.at(-1)?.nodes.slice(1).map((n) => n.status)).toEqual(['stopped', 'stopped', 'stopped'])

  // Since then the planner handed back and a later look sees it; the list shows one agent running again.
  transcripts.aplan!.push(said({ tool_use_id: 'h1', tool: 'SubagentHandback', input: { message: 'Plan.' } }))
  transcripts.alive!.push({ role: 'assistant', text: 'Done.', toolUses: [] })
  transcripts.acut!.push(said({ tool_use_id: 'b1', tool: 'Bash', input: { command: 'npm test' } }))
  w0.listed = [{ id: 'alive', status: 'running', description: 'alive', label: 'alive', type: 'general-purpose', startTime: 0 }]
  await $.session.start({ cwd: '/home/u/repo', surface: 'desktop', isInteractive: true })
  await clock.settle()
  await clock.advance(1000)
  expect(w.writes.at(-1)?.nodes.slice(1).map((n) => [n.id, n.status])).toEqual([['a:aplan', 'done'], ['a:acut', 'stopped'], ['a:alive', 'stopped']])
})

test('clear hides finished subtrees only: a finished node over live work stays, as does one with an approval open', () => {
  const n = (id: string, parentId: string | undefined, status: GraphNode['status']): GraphNode =>
    ({ id, parentId, kind: id === 'main' ? 'main' : id.startsWith('c:') ? 'codex' : 'claude', label: id, status, startedAt: 0, approvals: 0 })
  const nodes = [n('main', undefined, 'idle'), n('a:1', 'main', 'done'), n('c:1', 'a:1', 'working'), n('a:2', 'main', 'failed'), n('a:3', 'a:2', 'done'), n('c:2', 'main', 'stopped')]
  const g: Graph = { nodes, codex: 'ready', seq: 0, approvals: [{ id: 'ap-1', nodeId: 'c:2' }] }
  expect(shownGraph(g, nodes.map((x) => x.id)).nodes.map((x) => x.id)).toEqual(['main', 'a:1', 'c:1', 'c:2'])
  expect(shownGraph(g, ['a:2']).nodes.length).toBe(6) // its child was not cleared, so it stays
})

test('cleared nodes stay hidden after a reload and after a restart of the session, though the restore puts them back in the graph', async ($, on) => {
  const transcripts = { main: [said(agent('a1', { description: 'Plan' }, { status: 'completed' }), agent('a2', { description: 'Dates' }, { status: 'completed' }))] }
  const { w, clock } = await boot($, on, { saved: true, transcripts, sessions: SAVED })
  const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
  const clear = async () => (await $.command.run({ command: COMMAND, args: 'clear', ...TYPED })).text
  const shown = async () => {
    const ui = await $.ui.mount({ plugin: 'trafficctl', surface: 'desktop', component: 'Pane', requestId: 'swarm', props: PANE })
    const seen = [(await ui.findAll({ type: 'Box' })).map((b) => b.key).filter((key) => key?.startsWith('card:')), (await ui.find({ type: 'Text', text: /^Swarm/ }))?.text]
    await ui.unmount()
    return seen
  }
  const again = async () => {
    await $.session.start({ cwd: '/home/u/repo', surface: 'desktop', isInteractive: true })
    await clock.settle()
    await clock.advance(1000)
  }

  expect(await clear()).toBe('Cleared 4 finished nodes from the pane. The history and the bridge keep them.')
  expect(await shown()).toEqual([['card:main'], 'Swarm  0 working · 0 approvals · 0 done · 4 cleared'])
  expect([JSON.parse(w.files[`${STATE}/cleared.json`] ?? '[]'), w.runs.at(-1)]).toEqual([['a:a1', 'c:thr-1', 'a:a2', 'c:thr-2'],
    `mkdir -p -m 700 /home/u/.local/state/claude-trafficctl ${STATE}`])
  await again() // a reload
  expect([await shown(), await clear()]).toEqual([[['card:main'], 'Swarm  0 working · 0 approvals · 0 done · 4 cleared'], 'Nothing to clear: no finished node is shown.'])
  // A restart or resume of the session: the graph starts from main, the history and the bridge's snapshot put the nodes back, and the file hides them.
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: { id: SESSION } })
  await again()
  expect(w.writes.at(-1)?.nodes.map((x) => x.id)).toEqual(['main', 'a:a1', 'a:a2', 'c:thr-1', 'c:thr-2'])
  expect(await shown()).toEqual([['card:main'], 'Swarm  0 working · 0 approvals · 0 done · 4 cleared'])
})
