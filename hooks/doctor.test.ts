import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { COMMAND } from './commands'

// The test hooks stand for the machine: the commands doctor runs, the folders,
// and a bridge of an older version when one runs. The plugin's own hooks make every call.

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const DF = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdc 1000000000 500000000 20971520 70% /\n' // 20 GB free
const OUT: Record<string, string> = {
  'codex --version': 'codex-cli 0.172.0', 'codex login status': 'Logged in using an API key', 'node --version': 'v22.20.0', 'git --version': 'git version 2.43.0',
}

async function boot($: Engine, on: On, w0: { codex: boolean; bridge?: { version: string; busy: boolean } }) {
  const clock = mock.clock(on)
  const w = { runs: [] as string[], fetches: [] as string[], toasts: [] as string[] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'feedc0ffee00-doctor' }))
  on('session.cwd', () => ({ value: '/home/u/repo' }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000' } as Record<string, string>)[e.name] }))
  on('fs.read', () => ({ value: '{ "version": "0.3.0" }' }))
  on('fs.exists', (_, e) => ({ value: !e.path.includes('claude-trafficctl') })) // neither folder is made yet
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__trafficctl__${e.name}` } }))
  on('ui.toast', (_, e) => (w.toasts.push(e.text), { value: undefined }))
  on('process.run', (_, e) => {
    w.runs.push(e.argv.join(' '))
    if (e.argv[0] === 'codex' && !w0.codex) throw new Error('Executable not found in $PATH: "codex"')
    const stdout = OUT[e.argv.join(' ')] ?? (e.argv[0] === 'df' ? DF : '')
    return { value: { exitCode: 0, stdout: `${stdout}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', (_, e) => {
    const route = `${e.init?.method ?? 'GET'} ${new URL(e.url).pathname}`
    w.fetches.push(route)
    if (w0.bridge === undefined) throw new Error('connect ENOENT')
    if (route === 'GET /events') return new Promise(() => undefined) // a long-poll that never answers here
    const codex = { state: 'ready', usedPercent: 37, windowMins: 10080, resetsAt: '2026-12-08T00:00:00.000Z' }
    const sessions = route === 'GET /status' && w0.bridge.busy ? [{ session_id: 'cx-1', state: 'running', subagents: [] }] : []
    const body = { ok: true, version: w0.bridge.version, pid: 41, codex, seq: 0, sessions, approvals: [], agents: [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  await $.session.start({ cwd: '/home/u/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  return w
}
const doctor = async ($: Engine) => (await $.command.run({ command: COMMAND, args: 'doctor', ...TYPED })).text

test('doctor without the Codex CLI: the fix says the view still works, the rest is checked, and no bridge is launched', async ($, on) => {
  const w = await boot($, on, { codex: false })

  expect((await doctor($))?.split('\n')).toEqual([
    '✗ Codex CLI: codex --version does not run. Fix: install the Codex CLI so that it runs in the shell Claude Code starts from, then start a new session. ' +
      'Until then the view works and only the Codex tunnel is off.',
    '· Codex sign-in: not checked without the Codex CLI',
    '✓ Node: v22.20.0',
    '✓ git: git version 2.43.0',
    '✓ State folder: /home/u/.local/state/claude-trafficctl/feedc0ffee00-doctor can be written',
    '✓ Socket folder: /run/user/1000/claude-trafficctl can be written',
    '✓ Free disk: 20.0 GB, minFreeGb is 5',
    '· Bridge: not running; it starts on the first Codex tool call',
  ])
  // A folder not made yet is judged by the nearest one above it; nothing launches a bridge.
  expect(w.runs.filter((run) => run.startsWith('test '))).toEqual(['test -w /home/u/.local/state', 'test -w /run/user/1000'])
  expect([w.runs.some((run) => run.includes('launch.js')), w.fetches]).toEqual([false, ['GET /health', 'GET /snapshot']])
})

test('doctor with an older bridge kept while Codex works: its version, the pending relaunch and the usage left', async ($, on) => {
  const w = await boot($, on, { codex: true, bridge: { version: '0.2.2', busy: true } })
  const lines = (await doctor($))?.split('\n') ?? []

  expect(lines.slice(0, 2)).toEqual(['✓ Codex CLI: codex-cli 0.172.0', '✓ Codex sign-in: Logged in using an API key'])
  expect(lines.slice(-2)).toEqual([
    '✗ Bridge: pid 41 runs version 0.2.2, the plugin is 0.3.0. Fix: a relaunch is pending: it moves to the new version once no Codex turn runs and no approval waits.',
    '✓ Codex usage: 63% left of the 7-day window, resets 2026-12-08T00:00:00.000Z',
  ])
  expect([w.toasts.length, w.runs.some((run) => run.includes('launch.js')), w.fetches.includes('POST /shutdown')]).toEqual([1, false, false])
})
