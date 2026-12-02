import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// Compiled, this file is bridge/dist/test/main.spec.js and main is in ../src.
// Bridge tests end in .spec.ts: claude plugin test runs every *.test.ts.
const main = fileURLToPath(new URL('../src/main.js', import.meta.url))
const packageJson = new URL('../../../package.json', import.meta.url)

test('main --version prints its name and the package version, then exits', () => {
  const { version } = JSON.parse(readFileSync(packageJson, 'utf8')) as { version: string }
  const out = execFileSync(process.execPath, [main, '--version'], { encoding: 'utf8', timeout: 10_000 })
  assert.deepEqual(JSON.parse(out), { name: 'claude-trafficctl-bridge', version })
})
