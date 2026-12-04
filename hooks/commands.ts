// The /trafficctl command (plan 11.6), also run as /swarm: bare it opens the
// pane, stop interrupts every running Codex session of this Claude session, the
// `default` forms show and set the saved defaults of 11.7, and doctor, clear and
// approvals (finding 20) check the setup, hide finished nodes and list what waits.

import type { EngineInterface, On, PluginOptions } from 'claude-code'
import type { Approval } from './approvals'
import { describe } from './approvals'
import { call, callIfUp } from './bridge-client'
import { clearFinished } from './cleared'
import type { Defaults } from './defaults'
import { getDefaults, resetDefaults, setDefault } from './defaults'
import { doctor } from './doctor'
import { openPane } from './pane'

export const COMMAND = 'trafficctl'
export const ALIAS = 'swarm'
export const USAGE = 'Usage: /trafficctl, /trafficctl stop, /trafficctl doctor, /trafficctl clear, /trafficctl approvals, /trafficctl default, ' +
  '/trafficctl default codex <model> [effort] [tier], /trafficctl default claude <model> [effort], /trafficctl default reset [codex|claude]. /swarm works the same.'
const SPEC = {
  name: COMMAND, description: 'Open the Swarm pane, interrupt every running Codex session, check the setup, clear finished nodes, list open approvals, ' +
    'or show and set the saved Codex and Claude defaults. Also /swarm',
  argumentHint: '[stop | doctor | clear | approvals | default [codex|claude|reset] ...]', immediate: true,
} as const

/** Whether /swarm is this plugin's alias; false once the engine refused it because another command holds it. */
let aliasHeld = false

const settings = (model: string, effort: string | null, tier: string | null = null): string =>
  [model, effort === null ? '' : `effort ${effort}`, tier === null ? '' : `tier ${tier}`].filter(Boolean).join(', ')

/** The saved defaults, a line each. */
export function describeDefaults({ codex, claude }: Defaults): string {
  const unchecked = codex?.checked === false ? " (checked against Codex's model list at the next start)" : ''
  return [
    `Codex: ${codex === null ? "none saved, so Codex's own config applies" : settings(codex.model, codex.effort, codex.tier) + unchecked}.`,
    `Claude subagents for swarm work: ${claude === null ? 'none saved, so Claude Code chooses' : settings(claude.model, claude.effort)}.`,
  ].join('\n')
}

/**
 * /trafficctl stop: interrupts each running Codex session as main, which may stop any
 * of them. Reads the list only from a bridge already up, so it never launches one.
 */
async function stopAll($: EngineInterface): Promise<string> {
  const listed = await callIfUp($, 'GET', '/status?all=true')
  const sessions = (Array.isArray(listed?.sessions) ? listed.sessions : []) as { session_id: string; state: string }[]
  const running = sessions.filter((s) => s.state === 'running' || s.state.startsWith('needs_'))
  if (running.length === 0) return 'No Codex session is running.'
  const failed: string[] = []
  for (const s of running) {
    const reply = await call($, 'POST', `/sessions/${encodeURIComponent(s.session_id)}/stop`, { caller: 'main', mode: 'interrupt' })
    if (!reply.ok) failed.push(`${s.session_id} (${reply.message ?? reply.error})`)
  }
  const n = running.length - failed.length
  return `Interrupted ${n} Codex session${n === 1 ? '' : 's'}.${failed.length > 0 ? ` Not interrupted: ${failed.join(', ')}.` : ''}`
}

/** /trafficctl approvals: the pane opened on its Approvals section, and on the terminal the list as text too. Never launches a bridge. */
async function listApprovals($: EngineInterface, columns?: number): Promise<string> {
  const open = ((await callIfUp($, 'GET', '/status?all=true'))?.approvals ?? []) as Approval[]
  if (open.length === 0) return 'No Codex approval is open.'
  const opened = await openPane($, columns)
  const head = `${open.length} Codex approval${open.length === 1 ? '' : 's'} open, at the top of the Swarm pane, where its buttons answer as you.`
  if (!(await $.session.surfaces()).includes('terminal')) return head
  return [head, ...open.map((a) => `- ${a.approval_id}, owner ${a.owner}, waiting ${a.age_s} s: ${describe(a)}`), opened].join('\n')
}

/** One /trafficctl or /swarm run: everything after the name in, and the terminal's width when known; the output text back. */
export async function runSwarm($: EngineInterface, args: string, columns?: number, minFreeGb = 5): Promise<string> {
  const [verb, which, ...rest] = args.split(/\s+/).filter(Boolean)
  if (verb === undefined) return await openPane($, columns)
  if (which === undefined && verb === 'stop') return await stopAll($)
  if (which === undefined && verb === 'doctor') return await doctor($, minFreeGb)
  if (which === undefined && verb === 'clear') return await clearFinished($)
  if (which === undefined && verb === 'approvals') return await listApprovals($, columns)
  if (verb !== 'default') return USAGE
  if (which === undefined) return describeDefaults(await getDefaults($))
  if (which === 'reset' && rest.length <= 1 && [undefined, 'codex', 'claude'].includes(rest[0])) {
    await resetDefaults($, rest[0] as 'codex' | 'claude' | undefined)
    return rest[0] === undefined ? 'Cleared both defaults.' : `Cleared the ${rest[0] === 'codex' ? 'Codex' : 'Claude'} default.`
  }
  const most = which === 'codex' ? 3 : which === 'claude' ? 2 : 0
  if (rest.length === 0 || rest.length > most) return USAGE
  const saved = await setDefault($, which as 'codex' | 'claude', rest[0]!, rest[1], rest[2])
  if (!saved.ok) return `Not saved: ${saved.message}`
  const { codex, claude } = saved.defaults
  const what = which === 'codex' ? `Codex default: ${settings(codex!.model, codex!.effort, codex!.tier)}` : `Claude default for swarm subagents: ${settings(claude!.model, claude!.effort)}`
  return `Saved the ${what}. ${saved.note}`
}

/**
 * At session.start: /trafficctl with /swarm as its alias. An alias another
 * command holds refuses the whole registration, so /trafficctl is then
 * registered alone. A failure is logged and leaves the session's start alone.
 */
export async function registerSwarmCommand($: EngineInterface): Promise<void> {
  try {
    await $.command.register({ ...SPEC, aliases: [ALIAS] })
    aliasHeld = true
  } catch (err) {
    aliasHeld = false
    $.ui.log(`registering /${COMMAND} with the /${ALIAS} alias failed, so it is registered alone: ${String(err)}`, { to: 'debug' })
    await $.command.register(SPEC).catch((again: unknown) => $.ui.log(`registering /${COMMAND} failed: ${String(again)}`, { to: 'debug' }))
  }
}

// A session hands an alias's runs to the hook under the main name. The alias is
// matched too, for a host that passes it as typed (the test kit does), unless
// another command holds /swarm: its runs are then left to that command.
export function addCommandHooks(on: On, options: PluginOptions): void {
  const minFreeGb = typeof options.minFreeGb === 'number' && Number.isFinite(options.minFreeGb) ? options.minFreeGb : 5
  on('command.run', { command: [COMMAND, ALIAS] }, async ($, e, next) => {
    if (e.command === ALIAS && !aliasHeld) return next(e)
    return {
      text: await runSwarm($, e.args, e.presentation.columns, minFreeGb).catch((err: unknown) => `/${COMMAND} failed: ${err instanceof Error ? err.message : String(err)}`),
    }
  })
}
