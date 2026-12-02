// For the wait, answer and approval tests: a session that finds its bridge
// already running, on a mocked clock. The test sets the bridge's routes, emits
// its events (held /events polls take them), and scripts the person's dialogs.

import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

type Route = (body: Record<string, unknown>, query: URLSearchParams) => object | Promise<object>
export const tool = <N extends string>(name: N) => `mcp__codex-swarm__${name}` as const
/**
 * $.tool.call for a tool named at run time. Typed loosely, so it checks with or
 * without the tools' input types an interactive session lays in
 * .claude-plugin/types/claude-code-mcp, which take each tool's exact name.
 */
export const callTool = ($: Engine, input: { tool: string; [arg: string]: unknown }) => ($.tool.call as (input: object) => ReturnType<Engine['tool']['call']>)(input)
export const CORE = { plugin: 'engine', tier: 'core' } as const
/** An icon file as read here: one path among a title, a script, a style and event handlers, which the pane must drop. */
export const iconFile = (path: string) => `<svg viewBox="0 0 24 24" fill-rule="evenodd" onload="x()"><title>${path}</title><script>x()</script>` +
  '<path d="M2 2h20v20z" style="fill:red" onclick="x()"/></svg>'

/** `snapshot` adds to what GET /snapshot answers, read as the session starts, as after a reload. */
export async function bootBridge($: Engine, on: On, snapshot: object = {}) {
  const clock = mock.clock(on)
  let seq = 0
  let agents = 0
  const b = {
    clock, routes: {} as Record<string, Route>, fetches: [] as string[], logs: [] as string[], asked: [] as string[], notified: [] as string[],
    /** Files `$.fs.read` finds, by path, beside the icons and the version files. */
    files: {} as Record<string, string>,
    /** The person's next answers, in order: an option's label, typed text, or null to dismiss. */
    person: [] as (string | null)[],
    queued: [] as object[], held: [] as (() => void)[],
    emit(events: object[]) {
      b.queued.push(...events.map((e) => ({ seq: (seq += 1), at: '', ...e })))
      b.held.shift()?.()
    },
  }
  const ok = (r: object) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...r }) } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'feedc0ffee00-wait' }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000' } as Record<string, string>)[e.name] }))
  on('fs.read', (_, e) => ({ value: b.files[e.path] ?? (e.path.endsWith('.svg') ? iconFile(e.path) : '{ "version": "0.1.0" }') }))
  on('ui.log', (_, e) => (b.logs.push(e.text), { value: undefined }))
  on('ui.notify', (_, e) => (b.notified.push(e.text), { value: { isSent: false, reason: 'no-channel' } as const }))
  on('tool.register', (_, e) => ({ value: { tool: tool(e.name) } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'codex-cli 0.172.0\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('agent.spawn', () => ({ model: 'm', agentId: `a${(agents += 1)}` }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { questions } = e as unknown as { questions: { question: string }[] }
    b.asked.push(questions[0]!.question)
    const pick = b.person.shift()
    return pick == null ? { deny: 'dismissed' } : { result: { questions, answers: { [questions[0]!.question]: pick } } as never }
  })
  on('http.fetch', async (_, e) => {
    const url = new URL(e.url)
    const route = `${e.init?.method ?? 'GET'} ${url.pathname}`
    b.fetches.push(`${route}${url.search}${e.init?.body ? ` ${String(e.init.body)}` : ''}`)
    if (route === 'GET /health' || route === 'GET /snapshot') return ok({ version: '0.1.0', pid: 7, codex: { state: 'ready' }, seq: 0, ...snapshot })
    if (route === 'GET /events') {
      if (b.queued.length === 0) await new Promise<void>((resolve) => b.held.push(resolve))
      const events = b.queued.splice(0)
      return ok({ events, next: seq })
    }
    return ok(await (b.routes[route] ?? (() => ({})))(JSON.parse(String(e.init?.body ?? '{}')) as Record<string, unknown>, url.searchParams))
  })
  await $.session.start({ cwd: '/home/u/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  return b
}

/** One tool call as a loop makes it, main's unless an agent id is given; its JSON result. */
export async function use($: Engine, name: string, input: object = {}, agentId?: string): Promise<Record<string, unknown>> {
  const done = await callTool($, { tool: tool(name), ...input, ...(agentId === undefined ? {} : { agentId }) })
  if (done.deny !== undefined) throw new Error(`refused: ${done.deny}`)
  return JSON.parse(String(done.result)) as Record<string, unknown>
}

export const posts = (b: { fetches: string[] }, path: string) =>
  b.fetches.filter((f) => f.startsWith(`POST ${path} `)).map((f) => JSON.parse(f.slice(f.indexOf('{'))) as unknown)
