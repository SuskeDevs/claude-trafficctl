# cc-codex-swarm

A Claude Code plugin named `codex-swarm`. It will give every Claude agent six tools to run Codex sessions the way it runs subagents (start, send, wait, answer, status, stop) and draw every Claude agent and Codex thread as one live graph. A small Node helper, the bridge, holds the connection to `codex app-server`. Right now the plugin is an empty scaffold: it loads and does nothing. The plan is in `plans/build-plan-claude.md`.

## Requirements

Claude Code with plugin support, the Codex CLI installed and signed in (`codex login`), Node 22 or newer, and git. Linux or macOS: the bridge uses a Unix socket and POSIX process groups, so native Windows is not supported (WSL works). Nothing in the plugin is tied to one organisation, person or machine: paths come from the session, `$XDG_RUNTIME_DIR` or the temp folder, and models, efforts and tiers come from your own Codex and Claude settings or `/swarm default`.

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

## Extending: Claude skills and memories for Codex

Claude subagents in the swarm already see everything the main session does: your memory index, CLAUDE.md, every skill (including ones you add later) and all tools. Codex sessions do not. Codex reads `AGENTS.md` (and, through codex-swarm, a repo's `CLAUDE.md`), loads skills from `.agents/skills` in the repo and `~/.agents/skills`, and keeps its own memories, which are off. For now the brief carries what a Codex session needs. When more should reach Codex without being put in each brief, extend it this way, in files rather than plugin code:

- **Skills.** Link the chosen Claude skill's folder into the folder Codex reads: `~/.agents/skills/<name>` for every project, or the repo's `.agents/skills/<name>` for one. For example `ln -s ~/.claude/skills/<name> ~/.agents/skills/<name>`. Both tools use the same `SKILL.md` format, so one folder serves both. Share chosen skills only: each shared skill's description sits in every Codex session's context. Not checked yet: that Codex follows a symlinked skill folder.
- **Memories.** Point Codex at Claude's memory instead of copying it. A line in `~/.codex/AGENTS.md` (every project) or the repo's `AGENTS.md` names the memory index, `~/.claude/projects/<project>/memory/MEMORY.md`, and says to read the entries that bear on the task. One memory store stays the source; Codex's own memories stay off so the two cannot drift apart.

## Install

Not working yet: it is checked in the last build slice.

```
claude plugin install codex-swarm --marketplace /path/to/cc-codex-swarm
```

Updates need no reinstall: edit or `git pull` here, then `/reload-plugins`.
