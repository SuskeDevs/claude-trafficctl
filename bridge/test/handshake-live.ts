// Run by hand, not by pnpm test:bridge: node bridge/dist/test/handshake-live.js <pid-file>
// Completes the handshake with the real `codex app-server` (no thread, no turn,
// no model call), prints what initialize returned, then closes the connection.
// The pid file lets a stuck run be stopped by its PID.
import { readFileSync, writeFileSync } from 'node:fs'
import { createClient } from '../src/rpc.ts'

const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
const notifications: string[] = []
const client = createClient({ argv: ['codex', 'app-server', '--listen', 'stdio://'], onNotification: (n) => notifications.push(n.method) })
writeFileSync(process.argv[2] ?? '/dev/null', String(client.pid))
const started = Date.now()
try {
  const initialize = await client.initialize(version)
  console.log(JSON.stringify({ ms: Date.now() - started, pid: client.pid, initialize }, null, 2))
} finally {
  const { code, signal } = await client.close()
  console.log(JSON.stringify({ notificationsBeforeClose: notifications, exit: { code, signal } }))
}
