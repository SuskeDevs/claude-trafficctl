// The saved defaults of plan 11.7: a Codex model, effort and service tier that
// start and send fill in, and a Claude model and effort for swarm subagents.
// Kept in $.store, so they last across sessions and apply in every project.
// The Claude default reaches subagents through the workstream-manager agent
// type, registered again here with it, and through agents that read status.

import type { EngineInterface } from 'claude-code'
import { call, callIfUp } from './bridge-client'

export type CodexDefault = { model: string; effort: string | null; tier: string | null; checked: boolean }
export type ClaudeDefault = { model: string; effort: string | null }
export type Defaults = { codex: CodexDefault | null; claude: ClaudeDefault | null }
export type Saved = { ok: true; defaults: Defaults; note: string } | { ok: false; message: string }
/** What start sends, and which of model and effort came from the saved default. */
export type CodexSettings = { model?: string; effort?: string; serviceTier?: string; filled: ('model' | 'effort')[]; warning?: string }
type Model = { id: string; model: string; hidden: boolean; efforts: string[]; tiers: string[] }
type AgentSpec = Parameters<EngineInterface['agent']['register']>[0]

// The stored value carries its version; any other version reads as nothing saved.
const KEY = 'defaults'
const VERSION = 1
const NONE: Defaults = { codex: null, claude: null }
const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku']
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const list = (values: string[]): string => (values.length > 0 ? values.join(', ') : 'none')
const text = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The saved defaults; none when the store cannot be read or holds another version. */
export async function getDefaults($: EngineInterface): Promise<Defaults> {
  try {
    const stored = (await $.store.get(KEY)) as (Defaults & { version?: number }) | undefined
    return stored?.version === VERSION ? { codex: stored.codex ?? null, claude: stored.claude ?? null } : NONE
  } catch (err) {
    $.ui.log(`reading the saved defaults failed: ${text(err)}`, { to: 'debug' })
    return NONE
  }
}

async function save($: EngineInterface, defaults: Defaults): Promise<Defaults> {
  await $.store.set(KEY, { version: VERSION, ...defaults })
  return defaults
}

/** Why the values do not fit Codex's model list, naming the valid ones; undefined when they fit. Hidden models count. */
function codexProblem(models: Model[], model: string, effort: string | null, tier: string | null): string | undefined {
  const found = models.find((m) => m.id === model || m.model === model)
  const shown = models.filter((m) => !m.hidden)
  if (found === undefined) return `${model} is not a Codex model. Valid models: ${list((shown.length > 0 ? shown : models).map((m) => m.id))}.`
  if (effort !== null && !found.efforts.includes(effort)) return `${model} does not offer effort ${effort}. Valid efforts: ${list(found.efforts)}.`
  if (tier !== null && !found.tiers.includes(tier)) return `${model} does not offer service tier ${tier}. Valid tiers: ${list(found.tiers)}.`
  return undefined
}

/** Why the values are not ones the Agent tool takes, naming the valid ones; undefined when they fit. */
function claudeProblem(model: string, effort: string | null): string | undefined {
  if (!CLAUDE_MODELS.includes(model) && !/^[\w.:@-]*claude[\w.:@[\]-]*$/.test(model))
    return `${model} is not a Claude model. Valid models: ${CLAUDE_MODELS.join(', ')}, or a full model id.`
  if (effort !== null && !CLAUDE_EFFORTS.includes(effort)) return `${effort} is not a Claude effort. Valid efforts: ${CLAUDE_EFFORTS.join(', ')}.`
  return undefined
}

/** An agent file's frontmatter (`key: value` lines and `- item` lists; comments skipped) and its body. */
function agentFile(source: string): { fields: Record<string, string | string[]>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(source.replace(/\r\n/g, '\n'))
  if (match === null) throw new Error('the agent file has no frontmatter')
  const fields: Record<string, string | string[]> = {}
  let items: string[] | undefined
  for (const line of match[1]!.split('\n')) {
    const item = /^\s+-\s+(.+)$/.exec(line)
    if (item !== null && items !== undefined) {
      items.push(item[1]!.trim())
      continue
    }
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (pair === null) continue
    items = pair[2] === '' ? [] : undefined
    fields[pair[1]!] = items ?? pair[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { fields, body: match[2]!.trim() }
}

/**
 * Registers the workstream-manager agent type again from agents/workstream-manager.md,
 * the saved Claude model and effort in place of the file's; with none, the
 * file's own definition. Returns the full type name, or why it failed.
 */
export async function registerManager($: EngineInterface, saved: ClaudeDefault | null): Promise<{ agent: string } | { error: string }> {
  try {
    const { fields, body } = agentFile(await $.fs.read(`${$.plugin.root}/agents/workstream-manager.md`))
    const { model, effort, ...rest } = fields
    const spec = { ...rest, prompt: body, model: saved?.model ?? model, effort: saved?.effort ?? effort }
    return await $.agent.register(JSON.parse(JSON.stringify(spec)) as AgentSpec)
  } catch (err) {
    $.ui.log(`registering the workstream-manager agent type failed: ${text(err)}`, { to: 'debug' })
    return { error: text(err) }
  }
}

/** At session.start: the manager type takes the saved Claude default; with none, its file stands as it is. */
export async function applyClaudeDefault($: EngineInterface): Promise<void> {
  const { claude } = await getDefaults($)
  if (claude !== null) await registerManager($, claude)
}

/**
 * Saves a default once it checks out. A Claude one is checked against the
 * Agent tool's names and registers the manager type again. A Codex one is
 * checked against Codex's model list when the bridge is already up, and
 * otherwise at the next start: nothing launches the bridge for this.
 */
export async function setDefault($: EngineInterface, which: 'codex' | 'claude', model: string, effort?: string, tier?: string): Promise<Saved> {
  const now = await getDefaults($)
  if (which === 'claude') {
    const problem = tier !== undefined ? 'a service tier is for Codex only.' : claudeProblem(model, effort ?? null)
    if (problem !== undefined) return { ok: false, message: problem }
    const defaults = await save($, { ...now, claude: { model, effort: effort ?? null } })
    const registered = await registerManager($, defaults.claude)
    const note = 'agent' in registered ? `The ${registered.agent} agent type uses it from the next turn.`
      : `Registering the workstream-manager agent type again failed, so it keeps its earlier settings: ${registered.error}`
    return { ok: true, defaults, note }
  }
  const listed = await callIfUp($, 'GET', '/models')
  const problem = listed?.ok === true ? codexProblem(listed.models as Model[], model, effort ?? null, tier ?? null) : undefined
  if (problem !== undefined) return { ok: false, message: problem }
  const checked = listed?.ok === true
  const defaults = await save($, { ...now, codex: { model, effort: effort ?? null, tier: tier ?? null, checked } })
  const note = checked ? "Checked against Codex's model list."
    : listed === undefined ? "The bridge is not running, so it is checked against Codex's model list at the next start."
    : `Codex's model list could not be read (${listed.message ?? listed.error}), so it is checked at the next start.`
  return { ok: true, defaults, note }
}

/** Clears one default, or both. Clearing the Claude one registers the manager type from its file again. */
export async function resetDefaults($: EngineInterface, which?: 'codex' | 'claude'): Promise<Defaults> {
  const now = await getDefaults($)
  const defaults = await save($, { codex: which === 'claude' ? now.codex : null, claude: which === 'codex' ? now.claude : null })
  if (now.claude !== null && defaults.claude === null) await registerManager($, null)
  return defaults
}

/**
 * What start sends as model, effort and serviceTier: the call's own values,
 * else the saved Codex default. A default not yet checked is checked here
 * against Codex's model list (the bridge is up by now); one that does not fit
 * is left out, with a warning for the result.
 */
export async function codexSettings($: EngineInterface, given: { model?: string; effort?: string }): Promise<CodexSettings> {
  const saved = (await getDefaults($)).codex
  const filled = saved === null ? [] : (['model', 'effort'] as const).filter((key) => given[key] === undefined && saved[key] !== null)
  if (saved === null || (filled.length === 0 && saved.tier === null)) return { ...given, filled: [] }
  if (!saved.checked) {
    const listed = await call($, 'GET', '/models')
    const problem = listed.ok ? codexProblem(listed.models as Model[], saved.model, saved.effort, saved.tier) : undefined
    if (problem !== undefined) return { ...given, filled: [], warning: `The saved Codex default was left out: ${problem} The person can fix it with /trafficctl default codex.` }
    if (listed.ok) await save($, { ...(await getDefaults($)), codex: { ...saved, checked: true } })
  }
  return { model: given.model ?? saved.model, effort: given.effort ?? saved.effort ?? undefined, serviceTier: saved.tier ?? undefined, filled }
}
