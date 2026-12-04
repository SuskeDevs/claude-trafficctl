import type { On, ProcessRunResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import { VERSION_TOAST } from './bridge-client'
import { CORE } from './fake-bridge'

// The test hooks stand for the machine: a pretend bridge answers $.http.fetch
// on its socket and a pretend launcher answers $.process.run. The plugin's own
// session.start, session.end and status tool hooks make every call, so the kit
// lets these hooks answer them.

const SESSION = '0123456789abcdef-test'
const SOCKET = '/run/user/1001/claude-trafficctl/0123456789ab.sock'
const STATE_DIR = '/home/u/.local/state/claude-trafficctl/0123456789abcdef-test'
const START = { cwd: '/home/u/repo', surface: 'terminal', isInteractive: true } as const
const END = { reason: 'prompt_input_exit', sessionId: SESSION, resume: { id: SESSION } } as const
const LAUNCH_FAILED = 'the trafficctl bridge did not start (code 1). Last lines of bridge.log:\nError: app-server would not start'

type Held = { path: string; answer: (reply: object) => void; fail: () => void }

function machine(on: On, clock: MockClock) {
  const w = {
    env: { HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1001' } as Record<string, string>,
    alive: false, pid: 4242, version: '0.1.0', launchOk: true, launchDelayMs: 0, seq: 3, codex: { state: 'ready' } as object,
    sessions: [] as object[], approvals: [] as object[], agents: [] as object[],
    runs: [] as { argv: string; timeoutMs?: number }[], fetches: [] as string[], held: [] as Held[],
    logs: [] as string[], debug: [] as string[], toasts: [] as string[], cursors: [] as number[], availability: [] as unknown[],
  }
  const out = (stdout: string, exitCode = 0, stderr = ''): ProcessRunResult => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: SESSION }))
  on('env.get', (_, e) => ({ value: w.env[e.name] }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('/.claude-plugin/plugin.json') ? '{ "version": "0.1.0" }' : '' }))
  on('ui.toast', (_, e) => ((w.toasts.push(e.text)), { value: undefined }))
  on('ui.log', (_, e) => ((e.to === 'debug' ? w.debug : w.logs).push(e.text), { value: undefined }))
  on('state.set', (_, e, next) => {
    const { value } = e.value as { value: unknown }
    if (e.key === 'events') w.cursors.push((value as { seq: number }).seq)
    if (e.key === 'availability') w.availability.push(value)
    return next(e)
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__trafficctl__${e.name}` } }))
  on('agent.spawn', () => ({ model: 'm', agentId: 'a1' }))
  on('process.run', async (_, e) => {
    if (e.argv[0] === 'codex') return { value: out('codex-cli 0.172.0\n') } // session.start's check
    w.runs.push({ argv: e.argv.join(' '), timeoutMs: e.init?.timeoutMs })
    if (w.launchDelayMs > 0) await clock.sleep(w.launchDelayMs)
    if (!w.launchOk) return { value: out('', 1, LAUNCH_FAILED) }
    Object.assign(w, { alive: true, pid: 4242, version: '0.1.0', agents: [] }) // this plugin's bridge, with no agent tree yet
    return { value: out(`${JSON.stringify({ pid: w.pid, socket: SOCKET, version: w.version })}\n`) }
  })
  on('http.fetch', (_, e) => {
    const url = new URL(e.url)
    const path = `${url.pathname}${url.search}`
    w.fetches.push(`${e.init?.method ?? 'GET'} ${path}${e.init?.body ? ` ${String(e.init.body)}` : ''}`)
    if (!w.alive || e.init?.socketPath !== SOCKET) throw new Error(`connect ENOENT ${e.init?.socketPath}`)
    const reply = (body: object) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...body }) } })
    if (url.pathname === '/health') return reply({ version: w.version, pid: w.pid, codex: w.codex, running: 0 })
    if (url.pathname === '/snapshot') return reply({ version: w.version, pid: w.pid, codex: w.codex, seq: w.seq, sessions: [], agents: w.agents })
    if (url.pathname === '/status') return reply({ codex: w.codex, sessions: w.sessions, approvals: w.approvals })
    if (url.pathname === '/agents') return ((w.agents = (JSON.parse(String(e.init?.body)) as { agents: object[] }).agents), reply({}))
    if (url.pathname === '/shutdown') return ((w.alive = false), reply({}))
    // /events is held until the test answers it, as a long-poll is.
    return new Promise((resolve, reject) => w.held.push({ path, answer: (body) => resolve(reply(body)), fail: () => reject(new Error('socket closed')) }))
  })
  return w
}

// A first tool call: status reaches the bridge, launching it when none answers, and follows its events.
async function status($: Engine, w: { logs: string[] }): Promise<void> {
  w.logs.push(String((await $.tool.call({ tool: 'mcp__trafficctl__status' })).result))
}

test('the first call launches the bridge once and follows its events', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)

  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()

  expect(w.runs.map((run) => run.timeoutMs)).toEqual([10000])
  expect(w.runs[0]!.argv).toMatch(new RegExp(`^node /\\S+/bridge/dist/src/launch\\.js --socket ${SOCKET} --session ${SESSION} --state-dir ${STATE_DIR}$`))
  expect(w.logs).toEqual([expect.stringContaining('"ok":true')])
  expect(w.fetches).toEqual(['GET /health', 'GET /health', 'GET /health', 'GET /status?owner=main', 'GET /snapshot', 'GET /events?after=3&timeout=25'])
  expect(w.availability).toEqual([{ state: 'ready', reason: null, retryAfter: null }])
})

test('first calls made at once share one launch', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  w.launchDelayMs = 500

  await $.session.start(START)
  await clock.settle()
  const calls = Promise.all([status($, w), status($, w)])
  await clock.settle()
  await clock.advance(500)
  await calls

  expect(w.runs.length).toBe(1)
  expect(w.logs).toEqual([expect.stringContaining('"ok":true'), expect.stringContaining('"ok":true')])
})

test('a dead socket relaunches once, then reports bridge_failed with the launcher output', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()

  // The bridge dies: its socket stops answering and the launcher cannot start another.
  w.alive = false
  w.launchOk = false
  for (const poll of w.held.splice(0)) poll.fail()
  await clock.settle()
  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()

  expect(w.runs.length).toBe(2)
  expect(JSON.parse(w.logs[1]!)).toEqual({ ok: false, error: 'bridge_failed', message: LAUNCH_FAILED })
  // The /events loop backs off and never launches by itself.
  await clock.advance(60_000)
  expect(w.runs.length).toBe(2)
})

test('a bridge of another version found idle is replaced at once on the same state folder, and the loop follows the new one', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  Object.assign(w, { alive: true, pid: 1111, version: '0.0.9' }) // left running by the plugin before an update

  await $.session.start(START)
  await clock.settle()

  expect(w.fetches).toEqual([
    'GET /health', 'GET /status?all=true', 'POST /shutdown {"interrupt":false}', 'GET /snapshot', 'GET /health', 'GET /snapshot', 'GET /events?after=3&timeout=25',
  ])
  expect([w.runs.length, w.runs[0]?.argv.endsWith(`--state-dir ${STATE_DIR}`), w.pid, w.toasts]).toEqual([1, true, 4242, []])
})

test('session.end posts /shutdown and stops the loop', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()

  await $.session.end(END)
  w.held.splice(0).forEach((poll) => poll.answer({ events: [], next: 9 }))
  await clock.advance(60_000)

  expect(w.fetches.slice(-1)).toEqual(['POST /shutdown {"interrupt":true}'])
  expect(w.cursors).toEqual([3])
})

test('a reload reads /snapshot, follows on, and stops the old loop', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()
  const [old] = w.held.splice(0)

  // The reloaded module: register and session.start run again, with no launch.
  w.seq = 7
  await $.session.start(START)
  await clock.settle()
  old!.answer({ events: [{ seq: 4, at: 'now', type: 'turn.started' }], next: 4 })
  await clock.settle()

  expect(w.runs.length).toBe(1)
  expect(w.fetches.slice(-3)).toEqual(['GET /health', 'GET /snapshot', 'GET /events?after=7&timeout=25'])
  expect(w.cursors).toEqual([3, 7])
  expect(w.debug.filter((line) => line.includes('turn.started'))).toEqual([])
  expect(w.held.map((poll) => poll.path)).toEqual(['/events?after=7&timeout=25'])
})

test('the loop passes events through with a rising after and tracks availability', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  await $.session.start(START)
  await clock.settle()
  await status($, w)
  await clock.settle()

  const unavailable = { type: 'codex.state', state: 'unavailable', reason: 'usage limit reached', resetsAt: '2030-01-01T00:00:00Z' }
  w.held.shift()!.answer({ events: [{ seq: 4, at: 'now', ...unavailable }, { seq: 5, at: 'now', type: 'session.started' }], next: 5 })
  await clock.settle()
  w.held.shift()!.answer({ events: [{ seq: 6, at: 'now', type: 'turn.completed' }], next: 6 })
  await clock.settle()

  expect(w.fetches.filter((f) => f.startsWith('GET /events'))).toEqual([
    'GET /events?after=3&timeout=25', 'GET /events?after=5&timeout=25', 'GET /events?after=6&timeout=25',
  ])
  expect(w.debug.filter((line) => line.includes('bridge events'))).toEqual([
    'bridge events 4 codex.state, 5 session.started', 'bridge events 6 turn.completed',
  ])
  expect(w.availability.at(-1)).toEqual({ state: 'unavailable', reason: 'usage limit reached', retryAfter: '2030-01-01T00:00:00Z' })
})

// Last in the file, as the agent it spawns stays in this file's copy of the agent tree.
test('a bridge of another version with a Codex turn running is kept with one toast, then replaced once Codex is idle, and the agent tree posted again', async ($, on) => {
  const clock = mock.clock(on)
  const w = machine(on, clock)
  Object.assign(w, { alive: true, pid: 1111, version: '0.0.9', sessions: [{ session_id: 'cx-1', state: 'running', subagents: [] }] })
  await $.session.start(START)
  await clock.settle()
  await $.agent.spawn({ tool_use_id: 't', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: CORE, parentModel: 'm', background: false, fork: false })
  // A reload while the turn still runs: the same bridge, and no second toast.
  await $.session.start(START)
  await clock.settle()
  expect([w.runs.length, w.pid, w.toasts]).toEqual([0, 1111, [VERSION_TOAST]])
  expect(VERSION_TOAST).toBe('The trafficctl plugin was updated while Codex is working. Its bridge moves to the new version once no Codex turn runs and no approval waits.')

  // The turn ends: at that event the old bridge exits, the new one restores the sessions, and the tree goes to it.
  w.sessions = [{ session_id: 'cx-1', state: 'completed', subagents: [{ state: 'completed' }] }]
  const from = w.fetches.length
  w.held.at(-1)!.answer({ events: [{ seq: 4, at: 'now', type: 'turn.completed' }], next: 4 })
  await clock.settle()
  expect(w.fetches.slice(from)).toEqual([
    'GET /health', 'GET /status?all=true', 'POST /shutdown {"interrupt":false}', 'GET /snapshot', 'GET /health', 'GET /snapshot',
    'POST /agents {"agents":[{"id":"a1","parentId":null}]}', 'GET /events?after=3&timeout=25',
  ])
  expect([w.runs.length, w.pid, w.toasts.length, w.fetches.filter((f) => f.startsWith('POST /agents')).length]).toEqual([1, 4242, 1, 2])
})
