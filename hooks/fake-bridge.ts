// For the wait and answer tests: a session that finds its bridge already
// running, on a mocked clock. The test sets the bridge's routes and scripts the
// person's dialogs; /events polls are held.

import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

type Route = (body: Record<string, unknown>, query: URLSearchParams) => object | Promise<object>
export const tool = (name: string) => `mcp__codex-swarm__${name}` as const

export async function bootBridge($: Engine, on: On) {
  const clock = mock.clock(on)
  const b = {
    clock, routes: {} as Record<string, Route>, fetches: [] as string[], logs: [] as string[], asked: [] as string[],
    /** The person's next answers, in order: an option's label, typed text, or null to dismiss. */
    person: [] as (string | null)[],
  }
  const ok = (r: object) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...r }) } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'feedc0ffee00-wait' }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000' } as Record<string, string>)[e.name] }))
  on('fs.read', () => ({ value: '{ "version": "0.1.0" }' }))
  on('ui.log', (_, e) => (b.logs.push(e.text), { value: undefined }))
  on('tool.register', (_, e) => ({ value: { tool: tool(e.name) } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'codex-cli 0.172.0\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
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
    if (route === 'GET /health' || route === 'GET /snapshot') return ok({ version: '0.1.0', pid: 7, codex: { state: 'ready' }, seq: 0 })
    if (route === 'GET /events') return new Promise<never>(() => undefined)
    return ok(await (b.routes[route] ?? (() => ({})))(JSON.parse(String(e.init?.body ?? '{}')) as Record<string, unknown>, url.searchParams))
  })
  await $.session.start({ cwd: '/home/u/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  return b
}

/** One tool call as a loop makes it, main's unless an agent id is given; its JSON result. */
export async function use($: Engine, name: string, input: object = {}, agentId?: string): Promise<Record<string, unknown>> {
  const done = await $.tool.call({ tool: tool(name), ...input, ...(agentId === undefined ? {} : { agentId }) })
  if (done.deny !== undefined) throw new Error(`refused: ${done.deny}`)
  return JSON.parse(String(done.result)) as Record<string, unknown>
}

export const posts = (b: { fetches: string[] }, path: string) =>
  b.fetches.filter((f) => f.startsWith(`POST ${path} `)).map((f) => JSON.parse(f.slice(f.indexOf('{'))) as unknown)
