# claudecode-codex-swarm

`codex-swarm` is a Claude Code plugin that lets any Claude agent run Codex sessions the way it runs subagents. Claude plans, briefs and reviews; Codex writes the code, so coding work moves off your Claude usage. When Codex asks for an approval, the Claude agent that owns the session answers from its plan or passes the question to you. Every Claude agent and Codex session shows as one live graph in a pane beside the chat, in the terminal and in the desktop app.

![The Swarm pane in the Claude Code desktop app: the main session, a planner, two managers, two Codex sessions and three Codex subagents, with one approval waiting](docs/pane-desktop-dark.png)

The same pane docked in a terminal (a test run with a stand-in Codex):

```
Swarm  3 working · 1 approval · 1 done  Codex usage 2%

                                 ╭──────────────────╮
                                 │ ✻ ◦ main         │
                                 │ Opus 5.5 Med     │
                                 ╰─────────┬────────╯
                                           │
          ┌─────────────────────┬──────────┴──────────┬─────────────────────┐
╭─────────┴────────╮  ╔═════════╧════════╗  ╭─────────┴────────╮  ╭─────────┴────────╮
│ ✾ ● parser-review│  ║ ✾ ! fetch-check  ║  │ ✾ ✓ test-run     │  │ ✾ ● rate-limiter…│
│ GPT 6.2 Sol Low  │  ║ GPT 6.2 Sol Low  ║  │ GPT 6.2 Sol Low  │  │ GPT Fake Med     │
╰──────────────────╯  ╚══════════════════╝  ╰──────────────────╯  ╰──────────────────╯

1: ✻ ◦ main idle · Opus 5.5 Med
2:   ✾ ● parser-review working · GPT 6.2 Sol Low
3:   ✾ ! fetch-check working · GPT 6.2 Sol Low
4:   ✾ ✓ test-run done · GPT 6.2 Sol Low
5:   ✾ ● rate-limiter-workstream-a working · GPT Fake Med
```

## Set it up with your agent

Your coding agent can do the whole setup: point it at this repo. Paste this into Claude Code:

```
Install the codex-swarm Claude Code plugin from https://github.com/SuskeDevs/claudecode-codex-swarm. Follow the Requirements and Install sections of its README, using the shell commands, and tell me about any requirement that is missing. Then check it: `claude plugin list` should show codex-swarm@claudecode-codex-swarm enabled, and I will type /swarm default in a new Claude Code session.
```

## Requirements

- Claude Code 2.1.332 or newer, the version it was built on.
- The Codex CLI, installed and signed in (`codex login`). `codex --version` must run in the shell Claude Code starts from; without it the tools are not listed.
- Node 22 or newer. The bridge's JavaScript is committed, so nothing is built at install.
- git.
- Linux, macOS or WSL. Native Windows is not supported: the bridge uses a Unix socket and POSIX process groups.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install codex-swarm --marketplace SuskeDevs/claudecode-codex-swarm
```

Answer `y` to add the marketplace, then press Enter for the user scope. The settings screen that follows can stay at its defaults. From a shell, the same:

```
claude plugin install codex-swarm --marketplace SuskeDevs/claudecode-codex-swarm
```

Or in two steps: `/plugin marketplace add SuskeDevs/claudecode-codex-swarm`, then `/plugin install codex-swarm@claudecode-codex-swarm`.

In the desktop app, where `/plugin` does not run, click + next to the prompt box, then Plugins, Add marketplace with `SuskeDevs/claudecode-codex-swarm`, then Add plugin. A plugin installed from a terminal at the user scope loads in the desktop app's local sessions too.

Start a new Claude Code session and type `/swarm default`. Two lines about saved defaults mean the plugin is loaded.

**Update.** Updates arrive with a new version number:

```
claude plugin marketplace update claudecode-codex-swarm
claude plugin update codex-swarm@claudecode-codex-swarm
```

Then start a new session. `claude plugin update` alone does not fetch the marketplace, so it reports the old version as the latest.

**From a clone.** To run a copy you can change, in place of the install above:

```
git clone https://github.com/SuskeDevs/claudecode-codex-swarm.git
claude plugin install codex-swarm --marketplace ./claudecode-codex-swarm
```

A clone is read in place: edit it or `git pull`, then run `/reload-plugins`. No reinstall.

**Remove.** `claude plugin uninstall codex-swarm@claudecode-codex-swarm`.

## First run

Save defaults, so tasks need not name a model. Both are optional, kept across sessions and used in every project:

| Typed | Does |
|---|---|
| `/swarm default codex <model> [effort] [tier]` | The Codex model, effort and service tier for sessions whose agent names none. Checked against Codex's model list, which names the valid values when one does not fit |
| `/swarm default claude <model> [effort]` | The model and effort of the workstream-manager subagents. Models `fable`, `opus`, `sonnet`, `haiku` or a full id; efforts `low` to `max` |
| `/swarm default` | Shows both |
| `/swarm default reset [codex\|claude]` | Clears one, or both |
| `/swarm` | Opens the pane |
| `/swarm stop` | Interrupts every running Codex session of this Claude session |

With nothing saved, Codex uses its own config and Claude Code picks the subagents' model.

Then give Claude a task. For example:

```
Plan this with a planner subagent. Then spawn one codex-swarm workstream manager per
workstream, each in its own worktree. Each manager has Codex write the code, reviews the
diff, runs the tests and reports back. Workstream A: add retries to the HTTP client.
Workstream B: fix the flaky date tests. Codex may use the network only for npm install.
Do not commit.
```

What you will see:

- **The pane** opens beside the chat when the first subagent or Codex session starts. In a terminal it opens by itself only in fullscreen mode at 144 columns or wider; otherwise type `/swarm`. It shows each Claude agent and Codex session, Codex's own subagents included, with status, model, effort and any approval waiting. Pick a node with Tab, the arrows or its hotkey for its details: a Claude agent's transcript (in the main view on the terminal, or shown in the pane), or for a Codex session what the bridge kept of it and `codex resume <thread id>`. The pane is read-only.
- **The band** above the prompt: `swarm: 2 Claude, 3 Codex working, 1 approval waiting`.
- **Approvals.** The owning agent answers most of them. One it escalates, or one left unanswered for 2 minutes, comes to you as a question: Approve, Approve for session (only when Codex offers it) or Deny.
- **Permission prompts** for `start`, `send`, `answer` and `stop`, until you add the allow rule under Settings.

Esc stops the Claude turn but not Codex. `/swarm stop` interrupts every running Codex session. An interrupted session can be continued with `codex resume <thread id>`.

## How it works

**Six tools.** Every Claude agent gets these, named `mcp__codex-swarm__<tool>`:

| Tool | Does |
|---|---|
| `start` | Starts a Codex session on a brief, in the caller's folder, a given `cwd` or a named git worktree. Returns once the first turn runs |
| `send` | Steers the running turn, or starts a new one |
| `wait` | Returns when a session finishes or needs an answer, or after about 4.5 minutes; the agent then calls it again |
| `answer` | Approves, approves for the session, denies or escalates a Codex approval or question |
| `status` | Sessions, final messages, files changed, commands, tokens, open approvals and saved defaults. Never waits |
| `stop` | Interrupts a turn and keeps the session, or closes it |

The agent whose call started a session owns it. The owner and the agents above it can send to it, answer for it and stop it. When an owner ends with sessions still running, they pass to its parent.

Two skills teach the agents: `codex-swarm` (when Codex is worth it, the review and fix loop, approvals, worktrees) and `codex-brief` (how to write a brief Codex can act on). The `codex-swarm:workstream-manager` agent type runs one workstream: it briefs Codex, reviews each result, sends at most three rounds of fixes, answers approvals from its plan and reports back.

**The bridge.** One small Node process per Claude session, started on the first tool call. The plugin talks to it over a Unix socket under `$XDG_RUNTIME_DIR` (else the temp folder). The bridge runs its own `codex app-server` and writes `bridge.log` under `$XDG_STATE_HOME/codex-swarm/<session id>` (`~/.local/state` when unset). When the Claude session ends, the bridge interrupts every turn and exits. Codex runs with your own Codex config, hooks included.

**Approvals.** Codex runs sandboxed: it writes only in its folder, `.git` is read-only and the network is off unless `start` turns it on. It asks only to step outside that: network access, a write outside its folder, a change under `.git`. The request goes to the owning agent: its `wait` returns at once, or the request rides on its next tool result. Requests from Codex's own subagents go to the same owner.

- The owner approves what its plan covers, denies what the plan rules out (Codex gets the reason) and escalates the rest to you.
- Anything unanswered for 2 minutes comes to you. If you dismiss the question, the approval stays open and the band keeps counting it. Nothing is ever approved or denied on a timer.
- "Approve for session" is sent only when Codex offers it. Otherwise it approves once and says so. It never saves a permanent Codex rule.
- Codex does not commit: its instructions say so and a commit would need an approval, which the agents are told to deny. Commits stay yours.

**Worktrees.** Codex works in the calling agent's folder unless told otherwise, so a manager spawned with `isolation: "worktree"` shares its worktree with its Codex session. `start` with `worktree: "<name>"` creates or reuses `.claude/worktrees/codex-<name>` on branch `codex/<name>` from the last commit. A new worktree holds only committed work: no uncommitted changes, no `.env`, no installed dependencies. No worktree is made while free disk is under `minFreeGb`. Worktrees are never removed for you.

**What Codex can see.** The repository, its `AGENTS.md` (or its `CLAUDE.md` where there is no `AGENTS.md`) and Codex's own skills. It does not see the Claude conversation, the plan, Claude's memory or Claude's skills, so the brief carries what matters. Codex can read a file outside its folder when the brief names the path. Claude subagents see what the main session sees.

**Defaults.** A model or effort that you or the calling agent name wins, then the `/swarm default` value, then Codex's own config or Claude Code's choice.

**When Codex is unavailable.** If `codex --version` fails at session start, the tools are not listed. If Codex is signed out or at a usage limit, the tools answer `unavailable` (with `retry_after` when Codex gives a reset time) and the agents do the work themselves.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `approvalSeconds` | 120 | How long an approval waits for its owning agent before you are asked (10 to 3600) |
| `maxRunningSessions` | 4 | The most Codex sessions running at once in one Claude session (1 to 16) |
| `minFreeGb` | 5 | No new worktree while the disk has less free space than this (0 to 1000) |

Left unset, the defaults apply. Change them with `/plugin configure codex-swarm@claudecode-codex-swarm`, or at install with `--config approvalSeconds=180`.

`wait` and `status` never prompt. `start`, `send`, `answer` and `stop` change things, so they go through Claude Code's normal permission check. To let them run without a prompt, add them to `permissions.allow` in your Claude Code settings:

```json
{
  "permissions": {
    "allow": [
      "mcp__codex-swarm__start",
      "mcp__codex-swarm__send",
      "mcp__codex-swarm__answer",
      "mcp__codex-swarm__stop"
    ]
  }
}
```

## Limits and known gaps

- **Early-access plugin API.** The plugin uses Claude Code's plugin hooks API, which is early access. A Claude Code update can break it. `claude plugin validate` and `claude plugin test` in a clone show whether it still loads.
- **Platforms.** Native Windows is not supported: use WSL. The plugin was built and run on Linux under WSL, in the terminal and the desktop app. macOS and VS Code have not been tried.
- **Pane width.** The docked pane asks for 64 columns, or 96 on a terminal of 160 columns or more, at most 45% of the terminal. A width you dragged the dock to, this session or an earlier one, wins.
- **Codex trust entries.** Codex itself adds a `trust_level = "trusted"` entry to `~/.codex/config.toml` for each new repo it starts in. Remove them there if you do not want them.
- **Token cost.** Even a tiny Codex turn has used 50,000 to 100,000 tokens, mostly cached input. Codex subagents add more. Each Claude session that uses Codex runs one bridge and one `codex app-server`.
- **Read-only pane.** It cannot answer approvals or message agents. The drawing in the desktop app takes no clicks: pick nodes in the list under it.
- **Not built yet.** Removing worktrees, rebuilding sessions after a bridge crash (Codex threads stay resumable with `codex resume`), and answering MCP elicitation requests from Codex (they are declined).

## Extending: Claude skills and memories for Codex

Claude subagents in the swarm already see everything the main session does: your memory index, CLAUDE.md, every skill (including ones you add later) and all tools. Codex sessions do not. Codex reads `AGENTS.md` (and, through codex-swarm, a repo's `CLAUDE.md`), loads skills from `.agents/skills` in the repo and `~/.agents/skills`, and keeps its own memories, which are off. For now the brief carries what a Codex session needs. When more should reach Codex without being put in each brief, extend it this way, in files rather than plugin code:

- **Skills.** Link the chosen Claude skill's folder into the folder Codex reads: `~/.agents/skills/<name>` for every project, or the repo's `.agents/skills/<name>` for one. For example `ln -s ~/.claude/skills/<name> ~/.agents/skills/<name>`. Both tools use the same `SKILL.md` format, so one folder serves both. Share chosen skills only: each shared skill's description sits in every Codex session's context. Not checked yet: that Codex follows a symlinked skill folder.
- **Memories.** Point Codex at Claude's memory instead of copying it. A line in `~/.codex/AGENTS.md` (every project) or the repo's `AGENTS.md` names the memory index, `~/.claude/projects/<project>/memory/MEMORY.md`, and says to read the entries that bear on the task. One memory store stays the source; Codex's own memories stay off so the two cannot drift apart.

## Develop

```
pnpm install              # TypeScript and Node's types, dev only
pnpm build                # compiles bridge/src and bridge/test to bridge/dist
pnpm check                # type-checks the plugin side and the bridge, writes no JavaScript
pnpm test:bridge          # runs the compiled bridge tests with node --test
claude plugin validate .  # reads the manifest and hooks module as the engine will
claude plugin test .      # runs hooks/*.test.ts(x) against the engine
claude --plugin-dir .     # a session with the plugin loaded from this folder
```

- `bridge/dist/` is committed, so installing the plugin needs only Node. Run `pnpm build` before committing a bridge change.
- Bump `version` in `.claude-plugin/plugin.json` for a change to reach people who installed from GitHub.
- Bridge tests end in `.spec.ts`, because `claude plugin test` runs every `*.test.ts` in the folder.
- `pnpm check` needs Claude Code's plugin type declarations in `.claude-plugin/types/`. An interactive session that loads this folder with `--plugin-dir` lays them there. Until one has, `pnpm check` copies in the newest declarations file the plugin-authoring skill wrote under `/tmp/claude-<uid>/bundled-skills/`. The first line of `.claude-plugin/types/claude-code/index.d.ts` names the Claude Code version that wrote it; declarations older than 2.1.332 fail the check.
- Code comments cite sections and decisions of the design notes ("plan 8.5", "decision 28"). Those notes are not part of this repo; the comments say what each rule is for.
- `pnpm protocol` regenerates the Codex app-server types in `bridge/src/protocol/` from the installed Codex CLI.
- For desktop sessions, name the folder in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`, with `CLAUDE_CODE_PLUGIN_DIR_WATCH=1` to reload on save.

## Licence and trademarks

MIT (see `LICENSE`), except as noted in `THIRD_PARTY_NOTICES.md`: the Codex app-server protocol types and parts of the codex-brief skill are Apache-2.0, and the product icons are from `@lobehub/icons` (MIT).

Claude, Claude Code, Codex and OpenAI names and logos are trademarks of their owners, used only to identify those tools. This project is not affiliated with or endorsed by Anthropic or OpenAI.
