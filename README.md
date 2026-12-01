# cc-codex-swarm

A Claude Code plugin named `codex-swarm`. It will give every Claude agent six tools to run Codex sessions the way it runs subagents (start, send, wait, answer, status, stop) and draw every Claude agent and Codex thread as one live graph. A small Node helper, the bridge, holds the connection to `codex app-server`. Right now the plugin is an empty scaffold: it loads and does nothing. The plan is in `plans/build-plan-claude.md`.

## Develop

Run Claude Code with the plugin loaded from this folder:

```
claude --plugin-dir /path/to/cc-codex-swarm
```

For desktop sessions, name the folder in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`, with `CLAUDE_CODE_PLUGIN_DIR_WATCH=1` to reload on save.

## Build and check

```
pnpm install              # TypeScript and Node's types, dev only
pnpm build                # compiles bridge/src and bridge/test to bridge/dist
pnpm check                # type-checks the plugin side and the bridge, writes no JavaScript
pnpm test:bridge          # runs the compiled bridge tests with node --test
claude plugin validate .  # reads the manifest and hooks module as the engine will
claude plugin test .      # runs hooks/*.test.ts(x) against the engine
```

- `bridge/dist/` is committed, so installing the plugin needs only Node. Run `pnpm build` before committing a bridge change.
- Bridge tests end in `.spec.ts`, because `claude plugin test` runs every `*.test.ts` in the folder.
- `pnpm check` needs Claude Code's plugin type declarations in `.claude-plugin/types/`. An interactive session that loads this folder with `--plugin-dir` lays them there. Until one has, `pnpm check` copies in the newest declarations file the plugin-authoring skill wrote under `/tmp/claude-<uid>/bundled-skills/`.

## Install

Not working yet: it is checked in the last build slice.

```
claude plugin install codex-swarm --marketplace /path/to/cc-codex-swarm
```

Updates need no reinstall: edit or `git pull` here, then `/reload-plugins`.
