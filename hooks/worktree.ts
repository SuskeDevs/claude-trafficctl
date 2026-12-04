// The git worktree a Codex session runs in when `start` names one (section 12
// of the build plan, decisions 23 and 26). Git and df run through
// `$.process.run` by argv, with no shell; the one file it writes, the git
// dir's info/exclude, goes through `$.fs`. It never deletes anything: a folder
// or branch that is in the way is reported, not cleared.

import type { ProcessRunInit, ProcessRunResult } from 'claude-code'

/** The part of `$` this module uses. A hook's `$` fits it as it is. */
export type WorktreeHost = {
  process: { run: (argv: readonly string[], init?: ProcessRunInit) => Promise<ProcessRunResult> }
  fs: {
    exists: (path: string) => Promise<boolean>
    read: (path: string) => Promise<string>
    write: (path: string, text: string) => Promise<void>
  }
}

export type WorktreeInput = {
  /** A folder inside the repository the caller works in. */
  from: string
  /** The worktree's short name: it lands in `.claude/worktrees/codex-<name>` on branch `codex/<name>`. */
  name: string
  /** No new worktree is made with less free disk than this, in GB (the `minFreeGb` setting). */
  minFreeGb: number
}

export type WorktreeError = { ok: false; error: 'worktree_failed' | 'bad_input'; message: string }

export type WorktreeResult =
  | {
      ok: true
      path: string
      branch: string
      /** False when the worktree was already there and is reused as it stands. */
      created: boolean
      /** Set when the worktree does not hold a fresh branch from the caller's HEAD. */
      note?: string
    }
  | WorktreeError

/** Lowercase letters, digits and hyphens, 1 to 32 long, not starting with a hyphen. */
export const WORKTREE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/

const WORKTREES = '.claude/worktrees/'
const EXCLUDE_TEXT = `# Codex worktrees made by the trafficctl plugin\n${WORKTREES}\n`
const KIB_PER_GB = 1024 * 1024
/** A checkout of a large repository can take a while; ten minutes is the most `$.process.run` allows. */
const ADD_TIMEOUT_MS = 10 * 60 * 1000

const failed = (message: string): WorktreeError => ({ ok: false, error: 'worktree_failed', message })
const badInput = (message: string): WorktreeError => ({ ok: false, error: 'bad_input', message })

/** Runs a command, turning a command that could not start or timed out into a failed result. */
async function run($: WorktreeHost, argv: readonly string[], init?: ProcessRunInit): Promise<ProcessRunResult> {
  try {
    return await $.process.run(argv, init)
  } catch (err) {
    const stderr = `${argv[0]} could not run: ${err instanceof Error ? err.message : String(err)}`
    return { exitCode: -1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false }
  }
}

/** What a failed command said: its standard error, else its output, else its exit code. */
function said(r: ProcessRunResult): string {
  return r.stderr.trim() || r.stdout.trim() || `exit code ${r.exitCode}`
}

type Listed = { path: string; branch?: string; head?: string; isPrunable: boolean }

/** Reads `git worktree list --porcelain`: one block per worktree, blank lines between. */
function parseWorktrees(porcelain: string): Listed[] {
  return porcelain.split(/\n\s*\n/).flatMap(block => {
    const lines = block.split('\n')
    const value = (key: string) => lines.find(l => l.startsWith(`${key} `))?.slice(key.length + 1)
    const path = value('worktree')
    if (path === undefined) return []
    const isPrunable = lines.some(l => l === 'prunable' || l.startsWith('prunable '))
    return [{ path, branch: value('branch')?.replace(/^refs\/heads\//, ''), head: value('HEAD'), isPrunable }]
  })
}

/** Free space under `top` in GB, from `df -Pk`, or what went wrong. */
export async function freeGb($: WorktreeHost, top: string): Promise<number | string> {
  const df = await run($, ['df', '-Pk', top])
  if (df.exitCode !== 0) return `df failed: ${said(df)}`
  // Size, used, available and capacity sit between the file system's name and
  // the mount point, either of which may hold spaces.
  const available = df.stdout.split('\n')[1]?.match(/\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s/)?.[3]
  return available === undefined ? `df printed no free space: ${df.stdout.trim()}` : Number(available) / KIB_PER_GB
}

/** Adds `.claude/worktrees/` to the git dir's info/exclude unless git already ignores it. */
async function excludeWorktrees($: WorktreeHost, top: string): Promise<string | undefined> {
  const checked = await run($, ['git', '-C', top, 'check-ignore', '-q', WORKTREES])
  if (checked.exitCode === 0) return undefined
  if (checked.exitCode !== 1) return `git check-ignore failed: ${said(checked)}`
  const where = await run($, ['git', '-C', top, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'])
  if (where.exitCode !== 0) return `could not find the git dir's info/exclude: ${said(where)}`
  const file = where.stdout.trim()
  try {
    const before = (await $.fs.exists(file)) ? await $.fs.read(file) : ''
    const gap = before === '' || before.endsWith('\n') ? '' : '\n'
    await $.fs.write(file, `${before}${gap}${EXCLUDE_TEXT}`)
    return undefined
  } catch (err) {
    return `could not add ${WORKTREES} to ${file}: ${err instanceof Error ? err.message : String(err)}`
  }
}

/**
 * Makes `<main checkout>/.claude/worktrees/codex-<name>` on branch
 * `codex/<name>` from the HEAD of `from`, or reuses it when git already lists
 * it there. A branch
 * `codex/<name>` that exists with no worktree is checked out as it stands,
 * never moved or reset, and the result's `note` says so.
 */
export async function ensureWorktree($: WorktreeHost, input: WorktreeInput): Promise<WorktreeResult> {
  const { from, name, minFreeGb } = input
  if (typeof from !== 'string' || from.trim() === '') return badInput('from must name a folder inside a git repository')
  if (typeof name !== 'string' || !WORKTREE_NAME.test(name))
    return badInput(`worktree name "${String(name)}" must be 1 to 32 lowercase letters, digits or hyphens, not starting with a hyphen`)
  if (typeof minFreeGb !== 'number' || !Number.isFinite(minFreeGb) || minFreeGb < 0)
    return badInput('minFreeGb must be a number of 0 or more')

  // Worktrees go in the main checkout, also when the caller sits in a linked
  // worktree (a manager spawned with isolation "worktree"): the shared git dir
  // is then <main>/.git. Any other layout (a bare repository, a submodule)
  // keeps the caller's own top folder.
  const shown = await run($, ['git', '-C', from, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'])
  if (shown.exitCode !== 0) return failed(`${from} is not inside a git repository: ${said(shown)}`)
  const [common = '', ownTop = ''] = shown.stdout.trim().split('\n')
  const top = common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : ownTop
  const path = `${top}/${WORKTREES}codex-${name}`
  const branch = `codex/${name}`
  const git = (args: string[], init?: ProcessRunInit) => run($, ['git', '-C', top, ...args], init)

  const listed = await git(['worktree', 'list', '--porcelain'])
  if (listed.exitCode !== 0) return failed(`git worktree list failed: ${said(listed)}`)
  const found = parseWorktrees(listed.stdout).find(w => w.path === path)
  if (found?.isPrunable)
    return failed(`git lists ${path} as a worktree but its folder is gone. Nothing was changed; \`git worktree prune\` in ${top} clears the record`)
  if (found) {
    const on = found.branch ?? `a detached HEAD at ${(found.head ?? '').slice(0, 12)}`
    const note = found.branch === branch ? undefined : `the reused worktree is on ${on}, not ${branch}`
    return { ok: true, path, branch: found.branch ?? 'HEAD', created: false, ...(note ? { note } : {}) }
  }
  // git worktree add -b makes the branch before it finds the folder in the
  // way, which would leave a stray branch behind, so look first.
  if (await $.fs.exists(path).catch(() => false))
    return failed(`${path} is there but git does not list it as a worktree. Nothing was changed; move it away or pick another name`)

  // Decision 26 is about new worktrees, so only this path checks the disk.
  const free = await freeGb($, top)
  if (typeof free === 'string') return failed(`could not read the free disk space under ${top}: ${free}`)
  if (free < minFreeGb)
    return failed(
      `only ${free.toFixed(1)} GB is free on the disk holding ${top}, and a new worktree needs ${minFreeGb} GB (the minFreeGb setting). ` +
        'Free some space, or start in an existing folder with cwd',
    )

  const excluded = await excludeWorktrees($, top)
  if (excluded !== undefined) return failed(excluded)

  const known = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  if (known.exitCode !== 0 && known.exitCode !== 1) return failed(`could not look up branch ${branch}: ${said(known)}`)
  const hasBranch = known.exitCode === 0
  const args = hasBranch ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, 'HEAD']
  // Run in `from`, so HEAD is the caller's own, a linked worktree's included.
  const added = await run($, ['git', '-C', from, ...args], { timeoutMs: ADD_TIMEOUT_MS })
  if (added.exitCode !== 0) return failed(`git worktree add failed: ${said(added)}`)
  const note = hasBranch ? `branch ${branch} already existed, so the worktree checks it out as it stands, not from your HEAD` : undefined
  return { ok: true, path, branch, created: true, ...(note ? { note } : {}) }
}

/** `start` runs Codex in a folder as given (`cwd`) or in a named worktree, never both. */
export function validateStartPlace(input: { cwd?: string | null; worktree?: string | null }): { ok: true } | WorktreeError {
  if (input.cwd != null && input.worktree != null)
    return badInput('give cwd or worktree, not both: cwd runs Codex in that folder as it is, worktree makes or reuses .claude/worktrees/codex-<name>')
  return { ok: true }
}
