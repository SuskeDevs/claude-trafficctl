// /trafficctl doctor (finding 20): one line per check of the setup, each with a
// mark, and the fix when it fails. It runs version and status commands, looks at
// the folders and the disk, and reads what the bridge says when one runs; it
// never launches one. Without the Codex CLI the view still works, so the lines
// say that only the Codex tunnel is off.

import type { EngineInterface } from 'claude-code'
import { bridgeFolders, bridgeNow, ownVersion } from './bridge-client'
import { freeGb } from './worktree'

/** ok: true passes, false fails, undefined is a note. */
type Check = { ok: boolean | undefined; what: string; fix?: string }
const pass = (what: string): Check => ({ ok: true, what })
const note = (what: string): Check => ({ ok: undefined, what })

async function run($: EngineInterface, argv: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await $.process.run(argv, { timeoutMs: 10_000 }).catch((err: unknown) => ({ exitCode: -1, stdout: '', stderr: String(err) }))
  return { ok: r.exitCode === 0, out: (r.stdout.trim() || r.stderr.trim()).split('\n')[0] ?? '' }
}

/** Whether a folder can be written, or, when it is not there yet, the nearest folder above it that is. */
async function writable($: EngineInterface, dir: string): Promise<boolean> {
  let at = dir
  while (at !== '/' && !(await $.fs.exists(at).catch(() => false))) at = at.slice(0, at.lastIndexOf('/')) || '/'
  return (await run($, ['test', '-w', at])).ok
}

/** Codex's usage as the bridge last read it: the share left of the busiest window, and when it resets. */
function usageCheck(codex: unknown): Check {
  const { state, reason, usedPercent, windowMins, resetsAt } = (codex ?? {}) as Record<string, unknown>
  if (state === 'unavailable') return { ok: false, what: `Codex usage: ${String(reason)}`, fix: 'wait for the reset, or sign in again with codex login' }
  if (typeof usedPercent !== 'number') return note('Codex usage: not read yet; the bridge reads it on the first Codex tool call')
  const mins = Number(windowMins)
  const window = mins >= 1440 ? ` of the ${Math.round(mins / 1440)}-day window` : mins > 0 ? ` of the ${Math.round(mins / 60)}-hour window` : ''
  return pass(`Codex usage: ${Math.max(0, 100 - Math.round(usedPercent))}% left${window}${typeof resetsAt === 'string' ? `, resets ${resetsAt}` : ''}`)
}

export async function doctor($: EngineInterface, minFreeGb: number): Promise<string> {
  const checks: Check[] = []
  const codex = await run($, ['codex', '--version'])
  if (codex.ok) {
    checks.push(pass(`Codex CLI: ${codex.out}`))
    const login = await run($, ['codex', 'login', 'status'])
    checks.push(login.ok ? pass(`Codex sign-in: ${login.out}`) : { ok: false, what: `Codex sign-in: ${login.out || 'not signed in'}`, fix: 'run codex login' })
  } else {
    checks.push({ ok: false, what: 'Codex CLI: codex --version does not run', fix: 'install the Codex CLI so that it runs in the shell Claude Code starts from, then start a new session. Until then the view works and only the Codex tunnel is off' })
    checks.push(note('Codex sign-in: not checked without the Codex CLI'))
  }
  const node = await run($, ['node', '--version'])
  const major = Number(/^v(\d+)/.exec(node.out)?.[1] ?? 0)
  checks.push(major >= 22 ? pass(`Node: ${node.out}`) : { ok: false, what: `Node: ${node.ok ? node.out : 'not found'}`, fix: 'install Node 22 or newer, which the bridge runs on' })
  const git = await run($, ['git', '--version'])
  checks.push(git.ok ? pass(`git: ${git.out}`) : { ok: false, what: 'git: not found', fix: 'install git, which Codex worktrees need' })
  const { stateDir, socketDir } = await bridgeFolders($)
  for (const [name, dir] of [['State folder', stateDir], ['Socket folder', socketDir]] as const) {
    checks.push((await writable($, dir)) ? pass(`${name}: ${dir} can be written`) : { ok: false, what: `${name}: ${dir} cannot be written`, fix: 'make it, or the folder above it, writable' })
  }
  const free = await freeGb($, await $.session.cwd())
  checks.push(typeof free === 'string' ? note(`Free disk: ${free}`) : free >= minFreeGb ? pass(`Free disk: ${free.toFixed(1)} GB, minFreeGb is ${minFreeGb}`)
    : { ok: false, what: `Free disk: ${free.toFixed(1)} GB, under minFreeGb ${minFreeGb}`, fix: 'free some space or lower minFreeGb in the plugin settings; until then no new worktree is made' })
  const bridge = await bridgeNow($)
  if (bridge === undefined) checks.push(note('Bridge: not running; it starts on the first Codex tool call'))
  else {
    const plugin = await ownVersion($).catch(() => 'unknown')
    checks.push(bridge.outdated
      ? { ok: false, what: `Bridge: pid ${bridge.pid} runs version ${bridge.version}, the plugin is ${plugin}`, fix: bridge.pending
        ? 'a relaunch is pending: it moves to the new version once no Codex turn runs and no approval waits'
        : 'it moves to the new version at the next reload or Codex tool call while no Codex turn runs' }
      : pass(`Bridge: pid ${bridge.pid}, version ${bridge.version}, the plugin's own`))
    checks.push(usageCheck(bridge.codex))
  }
  const mark = (c: Check): string => (c.ok === true ? '✓' : c.ok === false ? '✗' : '·')
  return checks.map((c) => `${mark(c)} ${c.what}${c.fix === undefined ? '' : `. Fix: ${c.fix}.`}`).join('\n')
}
