import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { InitializeParams } from '../src/protocol/InitializeParams.d.ts'
import type { ServerNotificationEnvelope } from '../src/protocol/ServerNotificationEnvelope.d.ts'
import type { ServerRequest } from '../src/protocol/ServerRequest.d.ts'
import { createClient, RpcError } from '../src/rpc.ts'
import type { Client, ClientOptions, ExitInfo } from '../src/rpc.ts'

// Compiled, this file is bridge/dist/test/rpc.spec.js and the fake sits beside it.
const fake = fileURLToPath(new URL('./fake-app-server.js', import.meta.url))

type Run = { client: Client; logs: string[]; notifications: ServerNotificationEnvelope[]; exits: ExitInfo[] }

// Starts a client on the fake app-server and closes it when the test ends.
function start(t: TestContext, flags: string[] = [], extra: Partial<ClientOptions> = {}): Run {
  const run: Run = { logs: [], notifications: [], exits: [], client: undefined as unknown as Client }
  run.client = createClient({
    argv: [process.execPath, fake, ...flags],
    log: (line) => run.logs.push(line),
    onNotification: (notification) => run.notifications.push(notification),
    onExit: (info) => run.exits.push(info),
    ...extra,
  })
  t.after(() => run.client.close(200))
  return run
}

function rejectsWith(kind: RpcError['kind']): (error: unknown) => boolean {
  return (error) => error instanceof RpcError && error.kind === kind
}

test('the handshake sends clientInfo and the delta opt-outs, then initialized; close ends it by stdin', async (t) => {
  const { client, logs } = start(t)
  const info = await client.initialize('1.2.3')
  assert.deepEqual(info, { userAgent: 'fake/0.0.0', codexHome: '/fake/codex-home', platformFamily: 'unix', platformOs: 'linux' })
  const { messages } = await client.request<{ messages: { params?: InitializeParams }[] }>('fake/received')
  const [init, initialized] = messages
  assert.deepEqual(init?.params?.clientInfo, { name: 'codex_swarm', title: 'claude-trafficctl', version: '1.2.3' })
  const { experimentalApi, optOutNotificationMethods } = init?.params?.capabilities ?? {}
  assert.equal(experimentalApi, false)
  assert.ok(optOutNotificationMethods?.includes('item/agentMessage/delta'))
  assert.deepEqual(initialized, { method: 'initialized' })
  assert.ok(messages.every((message) => !('jsonrpc' in message)))
  const exit = await client.close(2000)
  assert.deepEqual([exit.code, exit.signal], [0, null])
  assert.ok(!logs.some((line) => line.includes('sending SIG')))
})

test('replies are matched to requests by id, in any order and across split lines', async (t) => {
  const { client, notifications } = start(t)
  const order: string[] = []
  const echo = (value: string, delayMs: number, split = false) =>
    client.request<{ value: string }>('fake/echo', { value, delayMs, split }).then(({ value: got }) => {
      order.push(got)
      return got
    })
  assert.deepEqual(await Promise.all([echo('a', 150), echo('b', 0, true), echo('c', 60)]), ['a', 'b', 'c'])
  assert.deepEqual(order, ['b', 'c', 'a'])
  await client.request('fake/notify', { method: 'thread/closed', params: { threadId: 't1' } })
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]?.method, 'thread/closed')
  assert.deepEqual(notifications[0]?.params, { threadId: 't1' })
  assert.equal(typeof notifications[0]?.emittedAtMs, 'number')
})

test('an error reply rejects as server, a late reply as timeout', async (t) => {
  const { client, logs } = start(t)
  await assert.rejects(client.request('no/such/method'), (error) => rejectsWith('server')(error) && (error as RpcError).code === -32600)
  await assert.rejects(client.request('fake/echo', { value: 'late', delayMs: 300 }, 50), rejectsWith('timeout'))
  await client.request('fake/echo', { value: 'after', delayMs: 400 })
  assert.ok(logs.some((line) => line.includes('matches no open request') && line.includes('late')))
})

test('a server request reaches onServerRequest and respond answers it', async (t) => {
  const requests: ServerRequest[] = []
  const run = start(t, [], {
    onServerRequest: (request) => {
      requests.push(request)
      if (request.method === 'item/fileChange/requestApproval') {
        run.client.respondError(request.id, -32000, 'not now')
      } else {
        run.client.respond(request.id, { decision: 'accept' })
      }
    },
  })
  const approval = { threadId: 't1', turnId: 'u1', itemId: 'i1' }
  const accepted = await run.client.request('fake/serverRequest', { method: 'item/commandExecution/requestApproval', params: approval })
  assert.deepEqual(accepted, { answer: { id: 'srv-1', result: { decision: 'accept' } } })
  const refused = await run.client.request('fake/serverRequest', { method: 'item/fileChange/requestApproval', params: approval })
  assert.deepEqual(refused, { answer: { id: 'srv-2', error: { code: -32000, message: 'not now' } } })
  assert.deepEqual(requests[0], { id: 'srv-1', method: 'item/commandExecution/requestApproval', params: approval })
})

test('with no onServerRequest, a server request is refused with -32601', async (t) => {
  const { client } = start(t)
  const reply = await client.request<{ answer: { error: { code: number } } }>('fake/serverRequest', { method: 'item/tool/requestUserInput', params: {} })
  assert.equal(reply.answer.error.code, -32601)
})

test('an unparsable line is skipped and logged, and the client carries on', async (t) => {
  const { client, logs } = start(t)
  await client.request('fake/garbage')
  assert.ok(logs.some((line) => line.includes('unparsable') && line.includes('this is not json')))
  assert.deepEqual(await client.request('fake/echo', { value: 'still here' }), { value: 'still here' })
})

test('a command that cannot start reports the spawn error and rejects requests', async (t) => {
  const { client, exits } = start(t, [], { argv: ['/nonexistent/codex', 'app-server'] })
  await assert.rejects(client.request('initialize', {}), rejectsWith('exited'))
  assert.match(exits[0]?.error ?? '', /ENOENT/)
})

test('the app-server exiting rejects every open request and reports the exit', async (t) => {
  const { client, exits } = start(t)
  const slow = client.request('fake/echo', { value: 'never', delayMs: 5000 })
  const dying = client.request('fake/exit', { code: 3 })
  await assert.rejects(slow, rejectsWith('exited'))
  await assert.rejects(dying, rejectsWith('exited'))
  assert.equal(exits.length, 1)
  assert.equal(exits[0]?.code, 3)
  await assert.rejects(client.request('fake/echo', { value: 'too late' }), rejectsWith('exited'))
})

for (const [flags, signal] of [[['--ignore-eof'], 'SIGTERM'], [['--ignore-eof', '--ignore-sigterm'], 'SIGKILL']] as const) {
  test(`close falls back to ${signal} by PID when ${flags.join(' ')}`, async (t) => {
    const { client } = start(t, [...flags])
    await client.initialize('0.0.0')
    const info = await client.close(200)
    assert.equal(info.signal, signal)
    const { pid } = client
    assert.ok(pid !== undefined)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  })
}
