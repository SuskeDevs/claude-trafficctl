import type { AgentInfo, On, ProcessRunResult, RegisteredToolSpec } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { callTool } from './fake-bridge'

// The test hooks stand for the machine: `codex --version`, git, df and the
// bridge launcher answer $.process.run, a pretend bridge answers $.http.fetch,
// and one subagent, a1, works in a worktree of its own. The plugin's own
// session.start and tool hooks make every call.

const REPO = '/home/u/repo'
const MANAGER = `${REPO}/.claude/worktrees/manager`
const ALPHA = `${REPO}/.claude/worktrees/codex-alpha`
const UNAVAILABLE = { ok: false, error: 'unavailable', message: 'usage limit reached', retry_after: '2030-01-01T00:00:00Z' }
const NAMES = ['start', 'send', 'wait', 'answer', 'status', 'stop'] as const
const PROVIDER = { plugin: 'trafficctl', tier: 'user' } as const
const tool = (name: string) => `mcp__trafficctl__${name}` as const
const row = (n: number, owner: string, state = 'running', sandbox = 'workspace-write') => ({ session_id: `cx-${n}`, owner, cwd: REPO, sandbox, state })

function machine(on: On) {
  const w = {
    codexRuns: true, launchOk: true, alive: false, codex: { state: 'ready' } as object, fail: {} as Record<string, object>,
    sessions: [] as ReturnType<typeof row>[], registered: [] as RegisteredToolSpec[], runs: [] as string[], fetches: [] as string[],
    held: [] as (() => void)[], debug: [] as string[],
  }
  const out = (stdout: string, exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } as ProcessRunResult })
  const env: Record<string, string> = { HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000', CODEX_SWARM_DEBUG_LAUNCH: '1' }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'feedc0ffee00-tools' }))
  on('session.cwd', () => ({ value: REPO }))
  on('agent.list', () => ({ value: [{ id: 'a1', cwd: MANAGER }] as unknown as AgentInfo[] }))
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('fs.read', () => ({ value: '{ "version": "0.1.0" }' }))
  on('fs.exists', () => ({ value: false }))
  on('ui.log', (_, e) => (w.debug.push(e.text), { value: undefined }))
  on('tool.register', (_, e) => (w.registered.push(e), { value: { tool: tool(e.name) } }))
  on('tool.offer', () => ({ isOffered: true }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    w.runs.push(argv)
    if (argv === 'codex --version' && !w.codexRuns) throw new Error('Executable not found in $PATH: "codex"')
    if (argv === 'codex --version') return out('codex-cli 0.172.0\n')
    if (argv.includes('--git-common-dir')) return out(`${REPO}/.git\n${REPO}\n`)
    if (argv.endsWith('worktree list --porcelain')) return out(`worktree ${REPO}\nHEAD 1111\nbranch refs/heads/main\n`)
    if (argv.startsWith('df ')) return out('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdc 900000000 1000 99999999 2% /\n')
    if (argv.includes('rev-parse --verify')) return out('', 1)
    if (argv.startsWith('git ')) return out('') // check-ignore (already ignored) and worktree add
    if (!w.launchOk) return out('', 1, 'the trafficctl bridge did not start (code 1)')
    w.alive = true
    return out(`${JSON.stringify({ pid: 7, socket: 'unused', version: '0.1.0' })}\n`)
  })
  on('http.fetch', (_, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const body = JSON.parse(String(e.init?.body ?? '{}')) as Record<string, string>
    w.fetches.push(`${method} ${url.pathname}${url.search}${e.init?.body ? ` ${String(e.init.body)}` : ''}`)
    if (!w.alive) throw new Error('connect ENOENT')
    const route = `${method} ${url.pathname.replace(/cx-\d+/, ':id')}`
    const reply = (r: object) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...r }) } })
    const owner = url.searchParams.get('owner')
    if (w.fail[route] !== undefined) return reply(w.fail[route])
    if (route === 'GET /health' || route === 'GET /snapshot') return reply({ version: '0.1.0', pid: 7, codex: w.codex, seq: 0, sessions: [] })
    if (route === 'GET /status') return reply({ codex: w.codex, sessions: w.sessions.filter((s) => owner === null || s.owner === owner), approvals: [] })
    if (route === 'POST /sessions/:id/send') return reply({ delivered: 'steered', turnId: 't-2' })
    if (route === 'POST /sessions/:id/stop') return reply({ state: body.mode === 'close' ? 'closed' : 'interrupted' })
    if (route === 'POST /sessions') {
      w.sessions.push({ ...row(w.sessions.length + 1, body.owner!, 'running', body.sandbox), cwd: body.cwd! })
      return reply({ session: w.sessions.at(-1) })
    }
    // /events is held until the test answers it, as a long-poll is.
    return new Promise((resolve) => w.held.push(() => resolve(reply({ events: [], next: 0 }))))
  })
  return w
}

/** A session started on the machine, its clock mocked; `set` changes the machine first. */
async function boot($: Engine, on: On, set?: (w: ReturnType<typeof machine>) => void) {
  const clock = mock.clock(on)
  const w = machine(on)
  set?.(w)
  await $.session.start({ cwd: REPO, surface: 'terminal', isInteractive: true })
  await clock.settle()
  return { clock, w }
}

/** One tool call as a loop makes it, `main`'s unless an agent id is given; its JSON result. */
async function use($: Engine, name: string, input: object = {}, agentId?: string): Promise<Record<string, any>> {
  const done = await callTool($, { tool: tool(name), ...input, ...(agentId === undefined ? {} : { agentId }) })
  if (done.deny !== undefined) throw new Error(`refused: ${done.deny}`)
  return JSON.parse(String(done.result)) as Record<string, any>
}

const posts = (w: { fetches: string[] }, path: string) => w.fetches.filter((f) => f.startsWith(`POST ${path} `)).map((f) => JSON.parse(f.slice(f.indexOf('{'))))

test('the six tools are listed at session start, in the prompt, and the debug launch is gone', async ($, on) => {
  const { w } = await boot($, on)

  expect(w.registered.map((t) => [t.name, t.isDeferred])).toEqual(NAMES.map((name) => [name, false]))
  for (const t of w.registered) {
    expect(t.description.split(/\s+/).length).toBeLessThan(60)
    expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
  }
  expect(w.registered[0]!.description).toContain('trafficctl:codex-brief')
  expect(w.registered.map((t) => t.inputSchema.required)).toEqual([['task'], ['session_id', 'message'], undefined, ['approval_id', 'decision', 'reason'], undefined, undefined])
  // With CODEX_SWARM_DEBUG_LAUNCH=1 set, a session start still launches nothing.
  expect(w.runs).toEqual(['codex --version'])
  expect(w.fetches).toEqual(['GET /health'])
  expect(await $.tool.offer({ tool: tool('start'), for: 'list', provider: PROVIDER } as never)).toEqual({ isOffered: true })
})

test('no tools are listed when codex --version fails', async ($, on) => {
  const { w } = await boot($, on, (w) => (w.codexRuns = false))

  expect(w.registered).toEqual([])
  expect(w.debug).toContainEqual(expect.stringContaining('codex --version failed'))
})

test('each tool checks its input before it reaches the bridge', async ($, on) => {
  const { w } = await boot($, on)
  const bad: [string, object, string][] = [
    ['start', {}, 'task is required'], ['start', { task: '' }, 'task must be'], ['start', { task: 'x', name: 'Big Name' }, 'name must be'],
    ['start', { task: 'x', effort: 'huge' }, 'effort must be one of'], ['start', { task: 'x', network: 'yes' }, 'network must be true or false'],
    ['start', { task: 'x', colour: 'red' }, 'colour is not a field'], ['start', { task: 'x', cwd: 'repo' }, 'absolute'],
    ['start', { task: 'x', cwd: REPO, worktree: 'alpha' }, 'cwd or worktree, not both'],
    ['send', { session_id: 'cx-1' }, 'message is required'], ['send', { session_id: 'cx-1', message: 'x', mode: 'later' }, 'mode must be'],
    ['status', { all: 'yes' }, 'all must be'], ['stop', {}, 'one of the two'], ['stop', { session_id: 'cx-1', all_mine: true }, 'one of the two'],
    ['stop', { session_id: 'cx-1', mode: 'kill' }, 'mode must be'],
    ['start', { task: 'x', goal: { objective: '' } }, 'goal must be { objective'], ['start', { task: 'x', goal: null }, 'goal must be'],
    ['start', { task: 'x', goal: { objective: 'y', due: 'friday' } }, 'goal must be'],
    ['send', { session_id: 'cx-1', message: 'x', goal: { objective: 'y', token_budget: 0 } }, 'or null to clear it'],
  ]
  for (const [name, input, why] of bad) expect(await use($, name, input)).toEqual({ ok: false, error: 'bad_input', message: expect.stringContaining(why) })
  expect(w.fetches).toEqual(['GET /health'])
})

test('start runs as its caller, in the caller\'s folder, and warns of a second writer there', async ($, on) => {
  const { w } = await boot($, on)

  const first = await use($, 'start', { task: 'fix the parser' })
  const sub = await use($, 'start', { task: 'review', sandbox: 'read-only', effort: 'high' }, 'a1')
  const second = await use($, 'start', { task: 'add tests', name: 'tests' })

  expect(first).toEqual({ ok: true, session: expect.objectContaining({ session_id: 'cx-1', owner: 'main', cwd: REPO }), worktree: null, warnings: [] })
  expect(sub).toEqual({ ok: true, session: expect.objectContaining({ owner: 'a1', cwd: MANAGER }), worktree: null, warnings: [] })
  expect(second.warnings).toEqual(['another running Codex session, cx-1, writes in this folder'])
  expect(posts(w, '/sessions')).toEqual([
    { owner: 'main', task: 'fix the parser', cwd: REPO, sandbox: 'workspace-write' },
    { owner: 'a1', task: 'review', effort: 'high', cwd: MANAGER, sandbox: 'read-only' },
    { owner: 'main', task: 'add tests', name: 'tests', cwd: REPO, sandbox: 'workspace-write' },
  ])
})

test('start with a worktree makes it from the caller\'s folder and runs Codex there', async ($, on) => {
  const { w } = await boot($, on)

  expect(await use($, 'start', { task: 'x', worktree: 'alpha' }))
    .toEqual({ ok: true, session: expect.objectContaining({ cwd: ALPHA }), worktree: { path: ALPHA, branch: 'codex/alpha', created: true }, warnings: [] })
  expect(w.runs).toContain(`git -C ${REPO} worktree add -b codex/alpha ${ALPHA} HEAD`)
  expect(posts(w, '/sessions')).toEqual([{ owner: 'main', task: 'x', name: 'alpha', cwd: ALPHA, sandbox: 'workspace-write', worktree: 'alpha' }])
})

test('start refuses with limit once maxRunningSessions are running', { options: { maxRunningSessions: 2 } }, async ($, on) => {
  const { w } = await boot($, on, (w) => (w.sessions = [row(1, 'a1'), row(2, 'main', 'needs_approval'), row(3, 'main', 'completed')]))

  expect(await use($, 'start', { task: 'x', worktree: 'alpha' })).toEqual({ ok: false, error: 'limit', message: expect.stringContaining('maxRunningSessions') })
  expect(posts(w, '/sessions')).toEqual([])
  expect(w.runs.filter((r) => r.startsWith('git'))).toEqual([])
})

test('an unavailable Codex gives unavailable with retry_after and hides the tools from new loops', async ($, on) => {
  const { w } = await boot($, on, (w) => (w.codex = { state: 'unavailable', reason: 'usage limit reached', resetsAt: '2030-01-01T00:00:00Z' }))

  // Before the reset time the plugin says so itself, and makes no worktree.
  expect(await use($, 'start', { task: 'x', worktree: 'alpha' })).toEqual(UNAVAILABLE)
  expect(w.runs.filter((r) => r.startsWith('git'))).toEqual([])
  // With no reset time known the bridge checks again, and its answer passes through.
  w.codex = { state: 'unavailable', reason: 'usage limit reached' }
  w.fail['POST /sessions'] = UNAVAILABLE
  expect(await use($, 'start', { task: 'x' })).toEqual(UNAVAILABLE)
  for (const name of NAMES) {
    expect(await $.tool.offer({ tool: tool(name), for: 'list', provider: PROVIDER } as never)).toEqual({ isOffered: false })
    expect(await $.tool.offer({ tool: tool(name), for: 'list', provider: PROVIDER, agentId: 'a1' } as never)).toEqual({ isOffered: false })
    // A loop that was shown the tool earlier still calls it, and reads `unavailable`.
    expect(await $.tool.offer({ tool: tool(name), for: 'call', provider: PROVIDER } as never)).toEqual({ isOffered: true })
  }
  expect(await $.tool.offer({ tool: 'Bash', for: 'list', provider: { plugin: 'engine', tier: 'core' } } as never)).toEqual({ isOffered: true })
})

test('status reads the caller\'s sessions, or all, or one by id', async ($, on) => {
  const { w } = await boot($, on, (w) => (w.sessions = [row(1, 'a1'), row(2, 'main'), row(3, 'main', 'completed')]))

  const codex = { state: 'ready', reason: null, used_percent: null, resets_at: null, plan: null }
  const defaults = { codex: null, claude: null }
  expect(await use($, 'status')).toEqual({ ok: true, codex, sessions: [row(2, 'main'), row(3, 'main', 'completed')], approvals: [], defaults })
  expect((await use($, 'status', { all: true })).sessions).toHaveLength(3)
  expect((await use($, 'status', { session_id: 'cx-1' })).sessions).toEqual([row(1, 'a1')])
  expect(await use($, 'status', { session_id: 'cx-9' })).toEqual({ ok: false, error: 'not_found', message: 'no Codex session cx-9' })
  expect(w.fetches.filter((f) => f.startsWith('GET /status'))).toEqual(['GET /status?owner=main', ...Array(3).fill('GET /status?all=true')])
})

test('a bridge that will not start gives bridge_failed with what the launcher said', async ($, on) => {
  await boot($, on, (w) => (w.launchOk = false))

  expect(await use($, 'status')).toEqual({ ok: false, error: 'bridge_failed', message: 'the trafficctl bridge did not start (code 1)' })
})

test('goal is optional on start and send, the owner\'s choice, and goes to the bridge as given, null too', async ($, on) => {
  const { w } = await boot($, on, (w) => (w.sessions = [row(1, 'main')]))
  const [start, send] = w.registered.map((t) => (t.inputSchema.properties as Record<string, Record<string, unknown>>).goal)
  expect(start).toMatchObject({ type: 'object', required: ['objective'], additionalProperties: false, description: expect.stringContaining('the owner\'s choice') })
  expect(send).toMatchObject({ type: ['object', 'null'], description: expect.stringContaining('null clears it') })
  const goal = { objective: 'All tests green', token_budget: 50_000 }
  await use($, 'start', { task: 'fix', goal })
  await use($, 'send', { session_id: 'cx-1', message: 'next', goal: null })
  expect(posts(w, '/sessions')).toEqual([expect.objectContaining({ task: 'fix', goal })])
  expect(posts(w, '/sessions/cx-1/send')).toEqual([{ caller: 'main', message: 'next', goal: null }])
})

test('send and stop pass the caller and their input to the bridge, and its refusals back', async ($, on) => {
  const { w } = await boot($, on, (w) => (w.sessions = [row(1, 'a1'), row(2, 'main'), row(3, 'main', 'completed')]))

  expect(await use($, 'send', { session_id: 'cx-1', message: 'also run the tests', mode: 'steer' }, 'a1'))
    .toEqual({ ok: true, session_id: 'cx-1', delivered: 'steered', turn_id: 't-2' })
  expect(posts(w, '/sessions/cx-1/send')).toEqual([{ caller: 'a1', message: 'also run the tests', mode: 'steer' }])
  expect(await use($, 'stop', { session_id: 'cx-1' }, 'a1')).toEqual({ ok: true, stopped: [{ session_id: 'cx-1', state: 'interrupted' }] })
  expect(await use($, 'stop', { all_mine: true, mode: 'close' })).toEqual({ ok: true, stopped: [{ session_id: 'cx-2', state: 'closed' }, { session_id: 'cx-3', state: 'closed' }] })
  expect([...posts(w, '/sessions/cx-1/stop'), ...posts(w, '/sessions/cx-2/stop')]).toEqual([{ caller: 'a1', mode: 'interrupt' }, { caller: 'main', mode: 'close' }])
  w.fail['POST /sessions/:id/stop'] = { ok: false, error: 'not_owner', message: 'cx-1 is not owned by a2 or an agent above it' }
  expect(await use($, 'stop', { session_id: 'cx-1' }, 'a2')).toEqual({ ...w.fail['POST /sessions/:id/stop'], stopped: [] })
})

test('the /events loop a tool starts keeps polling after the tool has returned', async ($, on) => {
  const { clock, w } = await boot($, on)
  const polls = () => w.fetches.filter((f) => f.startsWith('GET /events')).length

  await use($, 'status')
  await clock.settle()
  expect(polls()).toBe(1)
  w.held.shift()!()
  await clock.settle()
  expect(polls()).toBe(2)
  // A second tool call starts no second loop.
  await use($, 'status')
  await clock.settle()
  expect(polls()).toBe(2)
})
