// The /swarm command (plan 11.6): /swarm opens the pane, /swarm stop interrupts
// every running Codex session of this Claude session, and the `default` forms
// show and set the saved defaults of 11.7.

import type { EngineInterface, On } from 'claude-code'
import { call, callIfUp } from './bridge-client'
import type { Defaults } from './defaults'
import { getDefaults, resetDefaults, setDefault } from './defaults'
import { openPane } from './pane'

export const USAGE = 'Usage: /swarm, /swarm stop, /swarm default, /swarm default codex <model> [effort] [tier], /swarm default claude <model> [effort], ' +
  '/swarm default reset [codex|claude]'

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
 * /swarm stop: interrupts each running Codex session as main, which may stop any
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

/** One /swarm run: everything after the name in, and the terminal's width when known; the output text back. */
export async function runSwarm($: EngineInterface, args: string, columns?: number): Promise<string> {
  const [verb, which, ...rest] = args.split(/\s+/).filter(Boolean)
  if (verb === undefined) return await openPane($, columns)
  if (verb === 'stop' && which === undefined) return await stopAll($)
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

/** At session.start. A failure is logged and leaves the session's start alone. */
export async function registerSwarmCommand($: EngineInterface): Promise<void> {
  await $.command.register({
    name: 'swarm', description: 'Open the Swarm pane, interrupt every running Codex session, or show and set the saved Codex and Claude defaults',
    argumentHint: '[stop | default [codex|claude|reset] ...]', immediate: true,
  })
    .catch((err: unknown) => $.ui.log(`registering /swarm failed: ${String(err)}`, { to: 'debug' }))
}

export function addCommandHooks(on: On): void {
  on('command.run', { command: 'swarm' }, async ($, e) => ({
    text: await runSwarm($, e.args, e.presentation.columns).catch((err: unknown) => `/swarm failed: ${err instanceof Error ? err.message : String(err)}`),
  }))
}
