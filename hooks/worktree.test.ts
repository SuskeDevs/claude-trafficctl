import type { ProcessRunResult } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { WorktreeHost, WorktreeInput } from './worktree'
import { ensureWorktree, validateStartPlace } from './worktree'

// These tests hand ensureWorktree a stand-in for `$` rather than a hook's `$`:
// the test kit refuses `$.process.run` from a test's own hooks ("its hooks
// module does not call it"), and the plugin's hooks module calls
// ensureWorktree only once slice 7 wires it into `start`.

const TOP = '/home/u/repo'
const PATH = `${TOP}/.claude/worktrees/codex-alpha`
/** A manager's linked worktree, with a HEAD of its own. */
const LINKED = `${TOP}/.claude/worktrees/manager`
const MAIN_HEAD = '1111111111111111'
const LINKED_HEAD = '5555555555555555'
const SHOW = 'rev-parse --path-format=absolute --git-common-dir --show-toplevel'
const EXCLUDE = `${TOP}/.git/info/exclude`
const GB = 1024 * 1024
const ALPHA: WorktreeInput = { from: `${TOP}/src`, name: 'alpha', minFreeGb: 5 }
const EXCLUDE_TEXT = '# Codex worktrees made by the codex-swarm plugin\n.claude/worktrees/\n'

type Repo = {
  isRepo?: boolean
  /** Porcelain blocks of worktrees beside the main one. */
  worktrees?: string[]
  branches?: string[]
  freeKb?: number
  isIgnored?: boolean
  /** info/exclude as it stands; absent when there is no such file. */
  exclude?: string
  addError?: string
  /** Folders that are there although git does not list them. */
  folders?: string[]
  /** Set when git cannot start at all. */
  gitMissing?: boolean
  /** The shared git dir git reports; `<TOP>/.git` when not given. */
  commonDir?: string
}

const out = (stdout: string, exitCode = 0, stderr = ''): ProcessRunResult => ({
  exitCode,
  stdout,
  stderr,
  isStdoutTruncated: false,
  isStderrTruncated: false,
})

/**
 * A pretend repository at TOP, with the linked worktree LINKED: answers the
 * git and df commands the module runs and its info/exclude file, records
 * every command and write, and remembers worktrees added (with the commit
 * each started from, in `bases`) and lines excluded.
 */
function fakeRepo(repo: Repo = {}) {
  const calls: string[] = []
  const writes: string[] = []
  const bases: Record<string, string> = {}
  const worktrees = [`worktree ${TOP}\nHEAD ${MAIN_HEAD}\nbranch refs/heads/main`, ...(repo.worktrees ?? [])]
  const branches = new Set(['main', ...(repo.branches ?? [])])
  let exclude = repo.exclude
  let isIgnored = repo.isIgnored ?? false

  const answer = (argv: readonly string[]): ProcessRunResult => {
    if (argv[0] === 'df') return out(`Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdc 1055762868 1000 ${repo.freeKb ?? 50 * GB} 2% /\n`)
    if (repo.gitMissing) throw new Error('Executable not found in $PATH: "git"')
    if (repo.isRepo === false) return out('', 128, 'fatal: not a git repository (or any of the parent directories): .git\n')
    const isLinked = (argv[2] ?? '').startsWith(LINKED)
    const git = argv.slice(3).join(' ')
    const ref = git.match(/^rev-parse --verify --quiet refs\/heads\/(.+)$/)?.[1]
    const add = git.match(/^worktree add (?:-b (\S+) (\S+) HEAD|(\S+) (\S+))$/)
    if (git === SHOW) return out(`${repo.commonDir ?? `${TOP}/.git`}\n${isLinked ? LINKED : TOP}\n`)
    if (git === 'worktree list --porcelain') return out(`${worktrees.join('\n\n')}\n`)
    if (git === 'check-ignore -q .claude/worktrees/') return out('', isIgnored ? 0 : 1)
    if (git === 'rev-parse --path-format=absolute --git-path info/exclude') return out(`${EXCLUDE}\n`)
    if (ref !== undefined) return out(branches.has(ref) ? '2222222222222222\n' : '', branches.has(ref) ? 0 : 1)
    if (add) {
      if (repo.addError !== undefined) return out('', 128, repo.addError)
      const [, newBranch, newPath, path = newPath ?? '', branch = newBranch] = add
      const base = newBranch === undefined ? '2222222222222222' : isLinked ? LINKED_HEAD : MAIN_HEAD
      bases[path] = base
      branches.add(branch ?? '')
      worktrees.push(`worktree ${path}\nHEAD ${base}\nbranch refs/heads/${branch}`)
      return out('HEAD is now at 1111111 first\n', 0, `Preparing worktree (new branch '${branch}')\n`)
    }
    return out('', 129, `the fake repository has no answer for: ${argv.join(' ')}`)
  }

  const host: WorktreeHost = {
    process: {
      run: async argv => {
        calls.push(argv.join(' '))
        return answer(argv)
      },
    },
    fs: {
      exists: async path => (path === EXCLUDE && exclude !== undefined) || (repo.folders ?? []).includes(path),
      read: async path => {
        if (path !== EXCLUDE || exclude === undefined) throw new Error(`ENOENT: ${path}`)
        return exclude
      },
      write: async (path, text) => {
        writes.push(`${path}\n${text}`)
        exclude = text
        isIgnored = true
      },
    },
  }
  return { host, calls, writes, bases }
}

test('creates a worktree on a new branch from HEAD, at the top of the repo the caller is in', async () => {
  const repo = fakeRepo()

  expect(await ensureWorktree(repo.host, ALPHA)).toEqual({ ok: true, path: PATH, branch: 'codex/alpha', created: true })
  expect(repo.calls).toEqual([
    `git -C ${TOP}/src ${SHOW}`,
    `git -C ${TOP} worktree list --porcelain`,
    `df -Pk ${TOP}`,
    `git -C ${TOP} check-ignore -q .claude/worktrees/`,
    `git -C ${TOP} rev-parse --path-format=absolute --git-path info/exclude`,
    `git -C ${TOP} rev-parse --verify --quiet refs/heads/codex/alpha`,
    `git -C ${TOP}/src worktree add -b codex/alpha ${PATH} HEAD`,
  ])
  expect(repo.bases[PATH]).toBe(MAIN_HEAD)
})

test('from inside a linked worktree, the new one goes in the main checkout, branched from the linked HEAD', async () => {
  const manager = `worktree ${LINKED}\nHEAD ${LINKED_HEAD}\nbranch refs/heads/manager`
  const repo = fakeRepo({ worktrees: [manager] })
  const fromLinked = { ...ALPHA, from: `${LINKED}/src` }

  expect(await ensureWorktree(repo.host, fromLinked)).toEqual({ ok: true, path: PATH, branch: 'codex/alpha', created: true })
  expect(repo.bases[PATH]).toBe(LINKED_HEAD)
  expect(repo.calls).toContain(`git -C ${TOP} check-ignore -q .claude/worktrees/`)
  expect(repo.calls.at(-1)).toBe(`git -C ${LINKED}/src worktree add -b codex/alpha ${PATH} HEAD`)
  expect(await ensureWorktree(repo.host, fromLinked)).toMatchObject({ ok: true, path: PATH, created: false })
})

test('a shared git dir not named .git (a bare repository, a submodule) keeps the caller its own top folder', async () => {
  const repo = fakeRepo({ commonDir: '/srv/repo.git' })
  const own = `${LINKED}/.claude/worktrees/codex-alpha`

  expect(await ensureWorktree(repo.host, { ...ALPHA, from: `${LINKED}/src` })).toEqual({ ok: true, path: own, branch: 'codex/alpha', created: true })
  expect(repo.calls[1]).toBe(`git -C ${LINKED} worktree list --porcelain`)
})

test('reuses a worktree git already lists, with no disk check and nothing added', async () => {
  const listed = `worktree ${PATH}\nHEAD 3333333333333333\nbranch refs/heads/codex/alpha`
  const repo = fakeRepo({ worktrees: [listed], branches: ['codex/alpha'], freeKb: 1 })

  expect(await ensureWorktree(repo.host, ALPHA)).toEqual({ ok: true, path: PATH, branch: 'codex/alpha', created: false })
  expect(repo.calls).toEqual([`git -C ${TOP}/src ${SHOW}`, `git -C ${TOP} worktree list --porcelain`])
  expect(repo.writes).toEqual([])
})

test('a reused worktree on another branch, or one whose folder is gone, is said so', async () => {
  const detached = `worktree ${PATH}\nHEAD 3333333333333333\ndetached`
  const gone = `worktree ${TOP}/.claude/worktrees/codex-beta\nHEAD 4444444444444444\nbranch refs/heads/codex/beta\nprunable gitdir file points to non-existent location`
  const repo = fakeRepo({ worktrees: [detached, gone] })

  expect(await ensureWorktree(repo.host, ALPHA)).toEqual({
    ok: true,
    path: PATH,
    branch: 'HEAD',
    created: false,
    note: 'the reused worktree is on a detached HEAD at 333333333333, not codex/alpha',
  })
  expect(await ensureWorktree(repo.host, { ...ALPHA, name: 'beta' })).toMatchObject({
    ok: false,
    error: 'worktree_failed',
    message: expect.stringContaining('git worktree prune'),
  })
  expect(repo.calls.filter(c => c.includes('worktree add'))).toEqual([])
})

test('an existing branch with no worktree is checked out as it stands, not reset', async () => {
  const repo = fakeRepo({ branches: ['codex/alpha'] })

  expect(await ensureWorktree(repo.host, ALPHA)).toMatchObject({
    ok: true,
    path: PATH,
    branch: 'codex/alpha',
    created: true,
    note: expect.stringContaining('already existed'),
  })
  expect(repo.calls.at(-1)).toBe(`git -C ${TOP}/src worktree add ${PATH} codex/alpha`)
})

test('a folder outside any git repository fails with what git said', async () => {
  const repo = fakeRepo({ isRepo: false })

  expect(await ensureWorktree(repo.host, { ...ALPHA, from: '/tmp/loose' })).toEqual({
    ok: false,
    error: 'worktree_failed',
    message: '/tmp/loose is not inside a git repository: fatal: not a git repository (or any of the parent directories): .git',
  })
  expect(repo.calls).toHaveLength(1)
})

test('git that cannot start is worktree_failed, not a throw', async () => {
  expect(await ensureWorktree(fakeRepo({ gitMissing: true }).host, ALPHA)).toMatchObject({
    ok: false,
    error: 'worktree_failed',
    message: expect.stringContaining('git could not run: Executable not found'),
  })
})

test('low disk refuses a new worktree before anything is written or added', async () => {
  const repo = fakeRepo({ freeKb: Math.round(3.2 * GB) })
  const result = await ensureWorktree(repo.host, ALPHA)

  expect(result).toMatchObject({ ok: false, error: 'worktree_failed', message: expect.stringContaining('only 3.2 GB is free') })
  expect(result).toMatchObject({ message: expect.stringContaining('needs 5 GB (the minFreeGb setting)') })
  expect(repo.calls.at(-1)).toBe(`df -Pk ${TOP}`)
  expect(repo.writes).toEqual([])
})

test('info/exclude gets the worktrees line once, after what it already holds', async () => {
  const repo = fakeRepo({ exclude: '# git ls-files --others --exclude-from=.git/info/exclude\n*.log' })
  const results = [await ensureWorktree(repo.host, ALPHA), await ensureWorktree(repo.host, ALPHA), await ensureWorktree(repo.host, { ...ALPHA, name: 'beta' })]

  expect(results.map(r => r.ok && r.created)).toEqual([true, false, true])
  expect(repo.writes).toEqual([`${EXCLUDE}\n# git ls-files --others --exclude-from=.git/info/exclude\n*.log\n${EXCLUDE_TEXT}`])
})

test('info/exclude is made when the file is missing', async () => {
  const repo = fakeRepo()
  await ensureWorktree(repo.host, ALPHA)

  expect(repo.writes).toEqual([`${EXCLUDE}\n${EXCLUDE_TEXT}`])
})

test('info/exclude is left alone when git already ignores the folder', async () => {
  const repo = fakeRepo({ isIgnored: true })

  expect(await ensureWorktree(repo.host, ALPHA)).toMatchObject({ ok: true, created: true })
  expect(repo.writes).toEqual([])
  expect(repo.calls.filter(c => c.includes('info/exclude'))).toEqual([])
})

test("git's own error from worktree add is passed through", async () => {
  const addError = "fatal: 'codex/alpha' is already used by worktree at '/home/u/other'\n"
  const repo = fakeRepo({ branches: ['codex/alpha'], addError })

  expect(await ensureWorktree(repo.host, ALPHA)).toEqual({
    ok: false,
    error: 'worktree_failed',
    message: "git worktree add failed: fatal: 'codex/alpha' is already used by worktree at '/home/u/other'",
  })
})

test('a folder in the way that git does not list is refused before any branch is made', async () => {
  const repo = fakeRepo({ folders: [PATH] })

  expect(await ensureWorktree(repo.host, ALPHA)).toMatchObject({ ok: false, error: 'worktree_failed', message: expect.stringContaining('Nothing was changed') })
  expect(repo.calls).toEqual([`git -C ${TOP}/src ${SHOW}`, `git -C ${TOP} worktree list --porcelain`])
  expect(repo.writes).toEqual([])
})

test('a bad name, an empty from or a bad minFreeGb is bad_input with no command run', async () => {
  const repo = fakeRepo()
  const names = ['Alpha', '-alpha', 'a/b', 'a b', '', 'a'.repeat(33)]
  const inputs = [...names.map(name => ({ ...ALPHA, name })), { ...ALPHA, from: '' }, { ...ALPHA, minFreeGb: -1 }]
  const results = await Promise.all(inputs.map(input => ensureWorktree(repo.host, input)))

  expect(results.map(r => (r.ok ? 'ok' : r.error))).toEqual(Array(8).fill('bad_input'))
  expect(repo.calls).toEqual([])
  expect(await ensureWorktree(repo.host, { ...ALPHA, name: 'a'.repeat(32) })).toMatchObject({ ok: true, branch: `codex/${'a'.repeat(32)}` })
})

test('cwd and worktree together is bad_input; either alone or neither is fine', () => {
  expect(validateStartPlace({ cwd: TOP, worktree: 'alpha' })).toMatchObject({ ok: false, error: 'bad_input' })
  expect(validateStartPlace({ cwd: TOP })).toEqual({ ok: true })
  expect(validateStartPlace({ worktree: 'alpha' })).toEqual({ ok: true })
  expect(validateStartPlace({ cwd: null, worktree: 'alpha' })).toEqual({ ok: true })
  expect(validateStartPlace({})).toEqual({ ok: true })
})
