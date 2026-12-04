import type { AgentSpawnInput, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { ALIAS, COMMAND, USAGE } from './commands'
import { callTool } from './fake-bridge'

// The test hooks stand for the machine: a store, a pretend bridge that answers
// only once it is up (launched, or up before the session starts), and the
// manager's agent file. The plugin's own hooks make every call.

const REPO = '/home/u/repo'
const AGENT_FILE = '---\nname: workstream-manager\ndescription: Runs one workstream.\n# A comment.\nmodel: inherit\nskills:\n  - trafficctl:codex\n' +
  '  - trafficctl:codex-brief\n---\n\nYou manage one workstream.\n'
const MODELS = [
  { id: 'model-a', model: 'model-a', hidden: false, efforts: ['low', 'high'], tiers: ['fast'] },
  { id: 'model-b', model: 'model-b', hidden: true, efforts: ['medium'], tiers: [] },
]
const MANAGER = { name: 'workstream-manager', description: 'Runs one workstream.', prompt: 'You manage one workstream.', skills: ['trafficctl:codex', 'trafficctl:codex-brief'] }
const NOT_UP = "The bridge is not running, so it is checked against Codex's model list at the next start."

async function boot($: Engine, on: On, w0: { up?: boolean; stored?: object; refuseAlias?: boolean } = {}) {
  const clock = mock.clock(on)
  const w = { up: w0.up ?? false, store: new Map<string, unknown>([['defaults', w0.stored]]), agents: [] as object[], spawns: [] as AgentSpawnInput[],
    runs: [] as string[], fetches: [] as string[], sessions: [] as { session_id: string; state: string }[], commands: [] as object[] }
  const ok = (r: object) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...r }) } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'feedc0ffee00-defaults' }))
  on('session.cwd', () => ({ value: REPO }))
  on('agent.list', () => ({ value: [] }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000' } as Record<string, string>)[e.name] }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('/agents/workstream-manager.md') ? AGENT_FILE : '{ "version": "0.1.0" }' }))
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => (w.store.set(e.key, e.value), { value: undefined }))
  on('command.register', (_, e) => {
    w.commands.push(e)
    if (w0.refuseAlias === true && e.aliases !== undefined) throw new Error(`/${e.aliases[0]} is taken`)
    return { value: { command: e.name } }
  })
  on('agent.register', (_, e) => (w.agents.push(e), { value: { agent: `trafficctl:${e.name}` } }))
  on('agent.spawn', (_, e) => (w.spawns.push(e), { model: 'm', agentId: 'a9' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__trafficctl__${e.name}` } }))
  on('tool.offer', () => ({ isOffered: true }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    w.runs.push(e.argv.join(' '))
    if (e.argv[0] !== 'codex') w.up = true // the launcher
    return { value: { exitCode: 0, stdout: e.argv[0] === 'codex' ? 'codex-cli 0.172.0\n' : '{"pid":7}\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', (_, e) => {
    const url = new URL(e.url)
    const route = `${e.init?.method ?? 'GET'} ${url.pathname.replace(/cx-\d+/, ':id')}`
    w.fetches.push(`${route}${e.init?.body ? ` ${String(e.init.body)}` : ''}`)
    if (!w.up) throw new Error('connect ENOENT')
    if (route === 'GET /health' || route === 'GET /snapshot') return ok({ version: '0.1.0', pid: 7, codex: { state: 'ready' }, seq: 0 })
    if (route === 'GET /models') return ok({ models: MODELS })
    if (route === 'GET /status') return ok({ codex: { state: 'ready' }, sessions: w.sessions, approvals: [] })
    if (route === 'POST /sessions') return (w.sessions.push({ session_id: `cx-${w.sessions.length + 1}`, state: 'running' }), ok({ session: w.sessions.at(-1) }))
    if (route === 'POST /sessions/:id/send') return ok({ delivered: 'new_turn', turnId: 't-2' })
    return route === 'GET /events' ? new Promise(() => {}) : ok({}) // /events stays held
  })
  await $.session.start({ cwd: REPO, surface: 'terminal', isInteractive: true })
  await clock.settle()
  return w
}

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const
const swarm = async ($: Engine, args: string, command: string = COMMAND) => (await $.command.run({ command, args, ...TYPED })).text
const use = async ($: Engine, name: string, input: object = {}) => JSON.parse(String((await callTool($, { tool: `mcp__trafficctl__${name}`, ...input })).result))
const bodies = (w: { fetches: string[] }, route: string) => w.fetches.filter((f) => f.startsWith(`${route} `)).map((f) => JSON.parse(f.slice(route.length + 1)))

test('/trafficctl default sets, shows and resets each default, and launches no bridge to check them', async ($, on) => {
  const w = await boot($, on)

  expect(await swarm($, 'default')).toBe("Codex: none saved, so Codex's own config applies.\nClaude subagents for swarm work: none saved, so Claude Code chooses.")
  expect(await swarm($, 'default codex model-a high fast')).toBe(`Saved the Codex default: model-a, effort high, tier fast. ${NOT_UP}`)
  expect(await swarm($, 'default claude opus xhigh'))
    .toBe('Saved the Claude default for swarm subagents: opus, effort xhigh. The trafficctl:workstream-manager agent type uses it from the next turn.')
  expect(await swarm($, 'default')).toBe("Codex: model-a, effort high, tier fast (checked against Codex's model list at the next start).\n" +
    'Claude subagents for swarm work: opus, effort xhigh.')
  expect(await swarm($, 'default reset codex')).toBe('Cleared the Codex default.')
  expect(await swarm($, 'default')).toBe("Codex: none saved, so Codex's own config applies.\nClaude subagents for swarm work: opus, effort xhigh.")
  expect(await swarm($, 'default reset')).toBe('Cleared both defaults.')
  for (const args of ['stop now', 'default codex', 'default claude opus high fast', 'default reset all', 'default other model-a'])
    expect(await swarm($, args)).toBe(USAGE)
  expect(w.store.get('defaults')).toEqual({ version: 1, codex: null, claude: null })
  expect([w.runs, w.fetches]).toEqual([['codex --version'], ['GET /health']])
})

test('bad values are refused with the valid ones; with the bridge up a Codex default is checked at once', async ($, on) => {
  const w = await boot($, on, { up: true })

  expect(await swarm($, 'default codex model-x')).toBe('Not saved: model-x is not a Codex model. Valid models: model-a.')
  expect(await swarm($, 'default codex model-a max')).toBe('Not saved: model-a does not offer effort max. Valid efforts: low, high.')
  expect(await swarm($, 'default codex model-a high slow')).toBe('Not saved: model-a does not offer service tier slow. Valid tiers: fast.')
  expect(await swarm($, 'default claude opsu')).toBe('Not saved: opsu is not a Claude model. Valid models: fable, opus, sonnet, haiku, or a full model id.')
  expect(await swarm($, 'default claude claude-model-a ultra')).toBe('Not saved: ultra is not a Claude effort. Valid efforts: low, medium, high, xhigh, max.')
  expect([w.store.get('defaults'), w.agents]).toEqual([undefined, []])
  // A hidden model is still a valid one.
  expect(await swarm($, 'default codex model-b medium')).toBe("Saved the Codex default: model-b, effort medium. Checked against Codex's model list.")
  expect(w.runs).toEqual(['codex --version'])
})

test('start and a new turn fill in the saved Codex default, checked at the first start; what the call names wins', async ($, on) => {
  const w = await boot($, on, { stored: { version: 1, codex: { model: 'model-a', effort: 'high', tier: 'fast', checked: false }, claude: null } })

  expect((await use($, 'start', { task: 'one' })).warnings).toEqual([])
  await use($, 'start', { task: 'two', model: 'model-b', effort: 'medium' })
  expect(bodies(w, 'POST /sessions')).toEqual([
    { owner: 'main', task: 'one', model: 'model-a', effort: 'high', serviceTier: 'fast', cwd: REPO, sandbox: 'workspace-write' },
    { owner: 'main', task: 'two', model: 'model-b', effort: 'medium', serviceTier: 'fast', cwd: REPO, sandbox: 'workspace-write' },
  ])
  expect(w.fetches.filter((f) => f === 'GET /models')).toHaveLength(1)
  expect((w.store.get('defaults') as { codex: object }).codex).toMatchObject({ checked: true })

  // cx-1 took model and effort from the default, cx-2 named its own; a steer takes neither.
  w.sessions.forEach((s) => (s.state = 'completed'))
  for (const [session_id, mode] of [['cx-1', 'auto'], ['cx-1', 'steer'], ['cx-2', 'new_turn']]) await use($, 'send', { session_id, message: 'next', mode })
  await use($, 'send', { session_id: 'cx-1', message: 'next', effort: 'low' })
  expect(bodies(w, 'POST /sessions/:id/send')).toEqual([
    { caller: 'main', message: 'next', mode: 'auto', model: 'model-a', effort: 'high' }, { caller: 'main', message: 'next', mode: 'steer' },
    { caller: 'main', message: 'next', mode: 'new_turn' }, { caller: 'main', message: 'next', model: 'model-a', effort: 'low' },
  ])
  // A running turn is steered in auto mode, so nothing is filled in.
  w.sessions[0]!.state = 'running'
  await use($, 'send', { session_id: 'cx-1', message: 'steer' })
  expect(bodies(w, 'POST /sessions/:id/send').at(-1)).toEqual({ caller: 'main', message: 'steer' })

  expect((await use($, 'status')).defaults).toEqual({ codex: { model: 'model-a', effort: 'high', tier: 'fast', checked: true }, claude: null })
})

test('a saved Codex default that does not fit is left out of start with a warning', async ($, on) => {
  const w = await boot($, on, { stored: { version: 1, codex: { model: 'model-x', effort: null, tier: null, checked: false }, claude: null } })

  expect((await use($, 'start', { task: 'one' })).warnings).toEqual(['The saved Codex default was left out: model-x is not a Codex model. Valid models: model-a. ' +
    'The person can fix it with /trafficctl default codex.'])
  expect(bodies(w, 'POST /sessions')).toEqual([{ owner: 'main', task: 'one', cwd: REPO, sandbox: 'workspace-write' }])
})

test('the manager agent type takes the saved Claude default at session start and after each change; other agent types are left alone', async ($, on) => {
  const w = await boot($, on, { stored: { version: 1, codex: null, claude: { model: 'sonnet', effort: 'high' } } })

  await swarm($, 'default claude claude-model-a')
  await swarm($, 'default reset codex')
  await swarm($, 'default reset claude')
  expect(w.agents).toEqual([
    { ...MANAGER, model: 'sonnet', effort: 'high' }, { ...MANAGER, model: 'claude-model-a' }, { ...MANAGER, model: 'inherit' },
  ])
  const core = { plugin: 'engine', tier: 'core' } as const
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'look around', subagentType: 'Explore', description: 'look', provider: core, parentModel: 'm', background: false, fork: false })
  expect(w.spawns.map((s) => [s.subagentType, s.model])).toEqual([['Explore', undefined]])
  expect((await use($, 'status')).defaults).toEqual({ codex: null, claude: null })
})

test('with no Claude default saved, session start leaves the agent file as it is', async ($, on) => {
  const w = await boot($, on, { stored: { version: 0, claude: { model: 'opus', effort: null } } })

  expect(w.agents).toEqual([])
  expect(await swarm($, 'default')).toContain('Claude subagents for swarm work: none saved')
})

test('/trafficctl is registered with /swarm as its alias', async ($, on) => {
  const spec = { name: COMMAND, argumentHint: '[stop | doctor | clear | approvals | default [codex|claude|reset] ...]', immediate: true }
  expect((await boot($, on)).commands).toEqual([{ ...spec, aliases: [ALIAS], description: expect.stringContaining('Also /swarm') }])
})

test('when /swarm is taken, /trafficctl is still registered, alone, and /swarm is left to the command that holds it', async ($, on) => {
  on('command.run', { command: ALIAS }, () => ({ text: 'the other /swarm' }))
  const w = await boot($, on, { refuseAlias: true })

  expect(w.commands.map((c) => [(c as { name: string }).name, (c as { aliases?: string[] }).aliases])).toEqual([[COMMAND, [ALIAS]], [COMMAND, undefined]])
  expect(await swarm($, 'default')).toContain('Claude subagents for swarm work: none saved')
  expect(await swarm($, 'default', ALIAS)).toBe('the other /swarm')
})

test('/swarm runs the same command as /trafficctl', async ($, on) => {
  await boot($, on)

  expect(await swarm($, 'default codex model-a high', ALIAS)).toBe(`Saved the Codex default: model-a, effort high. ${NOT_UP}`)
  expect(await swarm($, 'default', ALIAS)).toBe(await swarm($, 'default'))
  expect(await swarm($, 'default', ALIAS)).toContain('Codex: model-a, effort high')
  expect(await swarm($, 'nonsense', ALIAS)).toBe(USAGE)
})
