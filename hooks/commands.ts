// The /swarm command (plan 11.6). It answers the `default` forms of 11.7 for
// now; slice 12 adds /swarm and /swarm stop to the same command.

import type { EngineInterface, On } from 'claude-code'
import type { Defaults } from './defaults'
import { getDefaults, resetDefaults, setDefault } from './defaults'

export const USAGE = 'Usage: /swarm default, /swarm default codex <model> [effort] [tier], /swarm default claude <model> [effort], /swarm default reset [codex|claude]'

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

/** One /swarm run: everything after the name in, the output text back. */
export async function runSwarm($: EngineInterface, args: string): Promise<string> {
  const [verb, which, ...rest] = args.split(/\s+/).filter(Boolean)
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
  await $.command.register({ name: 'swarm', description: 'Show or set the saved Codex and Claude defaults for Codex swarm work', argumentHint: 'default [codex|claude|reset] ...', immediate: true })
    .catch((err: unknown) => $.ui.log(`registering /swarm failed: ${String(err)}`, { to: 'debug' }))
}

export function addCommandHooks(on: On): void {
  on('command.run', { command: 'swarm' }, async ($, e) => ({
    text: await runSwarm($, e.args).catch((err: unknown) => `/swarm failed: ${err instanceof Error ? err.message : String(err)}`),
  }))
}
