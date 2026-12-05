# claude-trafficctl

A live view of your Claude Code swarm: every agent and what it is doing, as one graph beside the chat. It shows in the desktop app's side panel, in a pane in the terminal, and as a one-line band above the prompt. Pick an agent to read its transcript in the pane.

It also has a Codex tunnel. Any Claude agent can hand coding work to Codex sessions through six tools, the way it runs subagents: Claude plans, briefs and reviews, and Codex writes the code, so coding moves off your Claude usage. When Codex asks for an approval, the agent that owns the session answers from its plan or escalates to you. Codex sessions and their own subagents appear in the same view.

The plugin is called `trafficctl`, also known as swarm: say "use trafficctl" or "use swarm" in a prompt and Claude runs the work through it. The view works without Codex installed.

<p align="center">
  <img src="docs/pane-desktop.png" width="49%" alt="The Swarm pane in the desktop app's side panel: main, a workstream manager with its Codex session under it, and two more Codex sessions, all done; each card reads icon, status mark, label, then status and model">
  <img src="docs/pane-terminal.png" width="49%" alt="The Swarm pane in a terminal: the same shape in box drawing, then the numbered list of nodes and the picked node's details">
</p>

*Left, the desktop app's side panel; right, a pane in the terminal. Both are from short test runs on a small repo: two Codex sessions run by the main session, and a workstream manager running a third.*

![The graph drawn as a picture: the main session, a planner, two managers, two Codex sessions and three Codex subagents, with one approval waiting](docs/pane-desktop-dark.png)

*The picture drawing, which VS Code and mobile use. Captured at 0.1.0: labels now read "Opus 5.5 XHigh", and the desktop app draws the same graph as cards.*

The pane docked in a terminal (a test run with a stand-in Codex):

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
Install the trafficctl Claude Code plugin from https://github.com/SuskeDevs/claude-trafficctl. Follow the Requirements and Install sections of its README, using the shell commands, and tell me about any requirement that is missing. If the older codex-swarm plugin is installed, follow "Moving from codex-swarm" instead. Then check it: `claude plugin list` should show trafficctl@claude-trafficctl enabled, and I will type /trafficctl default in a new Claude Code session.
```

## Requirements

- Claude Code 2.1.332 or newer, the version it was built on.
- Linux, macOS or WSL. Native Windows is not supported: the bridge uses a Unix socket and POSIX process groups.
- For the Codex tunnel only:
  - The Codex CLI, installed and signed in (`codex login`). `codex --version` must run in the shell Claude Code starts from.
  - Node 22 or newer, for the bridge. Its JavaScript is committed, so nothing is built at install.
  - git, for Codex worktrees.

Without the Codex CLI, the view works in full for Claude agents: the pane, the band, in-pane transcripts and `/trafficctl`. The six Codex tools are not listed, so nothing can be handed to Codex.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install trafficctl --marketplace SuskeDevs/claude-trafficctl
```

Answer `y` to add the marketplace, then press Enter for the user scope. The settings screen that follows can stay at its defaults. From a shell, the same:

```
claude plugin install trafficctl --marketplace SuskeDevs/claude-trafficctl
```

Or in two steps: `/plugin marketplace add SuskeDevs/claude-trafficctl`, then `/plugin install trafficctl@claude-trafficctl`.

In the desktop app, where `/plugin` does not run, click + next to the prompt box, then Plugins, Add marketplace with `SuskeDevs/claude-trafficctl`, then Add plugin. A plugin installed from a terminal at the user scope loads in the desktop app's local sessions too.

Start a new Claude Code session and type `/trafficctl default`. Two lines about saved defaults mean the plugin is loaded.

**Update.** Updates arrive with a new version number:

```
claude plugin marketplace update claude-trafficctl
claude plugin update trafficctl@claude-trafficctl
```

Then start a new session. `claude plugin update` alone does not fetch the marketplace, so it reports the old version as the latest.

**From a clone.** To run a copy you can change, in place of the install above:

```
git clone https://github.com/SuskeDevs/claude-trafficctl.git
claude plugin install trafficctl --marketplace ./claude-trafficctl
```

A clone is read in place: edit it or `git pull`, then run `/reload-plugins`. No reinstall.

**Remove.** `claude plugin uninstall trafficctl@claude-trafficctl`.

## Moving from codex-swarm

Before 0.2.0 the plugin was `codex-swarm`, from the `claudecode-codex-swarm` marketplace. The rename needs a reinstall:

```
claude plugin uninstall codex-swarm@claudecode-codex-swarm
claude plugin marketplace remove claudecode-codex-swarm
claude plugin install trafficctl --marketplace SuskeDevs/claude-trafficctl
```

Then, in a new session:

- Save your defaults again with `/trafficctl default codex ...` and `/trafficctl default claude ...`, and any setting you changed with `/plugin configure trafficctl@claude-trafficctl`. Nothing carries over from the old plugin.
- Rename allow rules from `mcp__codex-swarm__<tool>` to `mcp__trafficctl__<tool>` (see Settings).
- Prompts and notes that name `codex-swarm:workstream-manager` now use `trafficctl:workstream-manager`.

## First run

Give Claude work that uses subagents. The view needs no set-up:

- **The pane** opens beside the chat when the first subagent or Codex session starts. In a terminal it opens by itself only in fullscreen mode at 144 columns or wider; otherwise type `/trafficctl`. It shows each Claude agent and Codex session, Codex's own subagents included, with status, model, effort and any approval waiting. Pick a node with Tab, the arrows or its hotkey for its details. Show transcript lists a Claude agent's last 40 messages in the pane; on the terminal, View transcript opens it in the main view. For a Codex session the pane shows what the bridge kept of it and `codex resume <thread id>`. When an approval is open, an Approvals section at the top answers it as you; nothing else in the pane sends to an agent.
- **The band** above the prompt: `swarm: 2 Claude, 3 Codex working, 1 approval waiting`.

To use the Codex tunnel, save defaults first, so tasks need not name a model. Both are optional, kept across sessions and used in every project:

| Typed | Does |
|---|---|
| `/trafficctl default codex <model> [effort] [tier]` | The Codex model, effort and service tier for sessions whose agent names none. Checked against Codex's model list, which names the valid values when one does not fit |
| `/trafficctl default claude <model> [effort]` | The model and effort of the workstream-manager subagents. Models `fable`, `opus`, `sonnet`, `haiku` or a full id; efforts `low` to `max` |
| `/trafficctl default` | Shows both |
| `/trafficctl default reset [codex\|claude]` | Clears one, or both |

With nothing saved, Codex uses its own config and Claude Code picks the subagents' model. Then give Claude a task. For example:

```
Use swarm. Plan this with a planner subagent. Then spawn one workstream manager per
workstream, each in its own worktree. Each manager has Codex write the code, reviews the
diff, runs the tests and reports back. Workstream A: add retries to the HTTP client.
Workstream B: fix the flaky date tests. Codex may use the network only for npm install.
Do not commit.
```

- **Approvals.** The owning agent answers most of them. A subagent or teammate busy with other tools gets a short message from the plugin when its session waits on one or finishes a turn, unless `nudgeManagers` is off; main never does. One it escalates, or one left unanswered for 2 minutes, comes to you as a question: Approve, Approve for session (only when Codex offers it) or Deny.
- **Permission prompts** for `start`, `send`, `answer` and `stop`, until you add the allow rule under Settings.

Esc stops the Claude turn but not Codex. `/trafficctl stop` interrupts every running Codex session. An interrupted session can be continued with `codex resume <thread id>`.

## Commands

| Typed | Does |
|---|---|
| `/trafficctl` | Opens the pane |
| `/trafficctl stop` | Interrupts every running Codex session of this Claude session |
| `/trafficctl doctor` | Checks the setup, one line per check with the fix when it fails: the Codex CLI and its sign-in, Node 22 or newer, git, the state and socket folders, free disk, the bridge's version and Codex usage left. It never starts the bridge |
| `/trafficctl clear` | Hides finished nodes from the pane, and says how many. A finished node over live work stays. History and the bridge keep them, and they stay hidden after a reload, restart or resume of the session |
| `/trafficctl approvals` | Lists open Codex approvals and opens the pane on them, where Approve, Approve for session (only when Codex offers it) and Deny answer as you |
| `/trafficctl default ...` | Shows or sets the saved defaults, as under First run |

`/swarm` is an alias: `/swarm doctor`, `/swarm stop` and the rest do exactly the same.

## How it works

**The view.** The graph comes from Claude Code's own agent events and a poll of its agent list while an agent runs, so every Claude subagent and workflow agent shows whether or not Codex is used. Codex sessions and their subagents join it from the bridge's events. The terminal draws it with box-drawing characters (a text tree when narrow), the desktop app as cards, and VS Code and mobile as a picture. On the desktop the status mark of a node that works or waits on an approval or an answer pulses, and stays still under reduced motion; a click on a card's text lines picks the node. Finished nodes stay until the session ends, or until `/trafficctl clear` hides them. Past 60 shown nodes, the finished branches that ended longest ago fold into one "+N finished" node under their parent until 60 or fewer show; live work, open approvals and the picked node never fold, and Show all in the header unfolds them.

**Six Codex tools.** Every Claude agent gets these, named `mcp__trafficctl__<tool>`:

| Tool | Does |
|---|---|
| `start` | Starts a Codex session on a brief, in the caller's folder, a given `cwd` or a named git worktree. Returns once the first turn runs |
| `send` | Steers the running turn, or starts a new one |
| `wait` | Returns when a session finishes or needs an answer, or after about 4.5 minutes; the agent then calls it again |
| `answer` | Approves, approves for the session, denies or escalates a Codex approval or question |
| `status` | Sessions, final messages, files changed, commands, tokens, open approvals and saved defaults. Never waits |
| `stop` | Interrupts a turn and keeps the session, or closes it |

`start` and `send` also take an optional `goal`, Codex's goals feature, under which Codex keeps starting turns by itself until the objective is met, it is blocked or its token budget runs out; the plugin never sets one, the owning agent chooses.

The agent whose call started a session owns it. The owner and the agents above it can send to it, answer for it and stop it. When an owner ends with sessions still running, they pass to its parent.

Two skills teach the agents: `trafficctl:codex` (when Codex is worth it, the review and fix loop, approvals, worktrees) and `trafficctl:codex-brief` (how to write a brief Codex can act on). The `trafficctl:workstream-manager` agent type runs one workstream: it briefs Codex, reviews each result, sends at most three rounds of fixes, answers approvals from its plan and reports back.

**The bridge.** One small Node process per Claude session, started on the first Codex tool call. The plugin talks to it over a Unix socket under `$XDG_RUNTIME_DIR/claude-trafficctl` (else the temp folder). The bridge runs its own `codex app-server` and writes `bridge.log` under `$XDG_STATE_HOME/claude-trafficctl/<session id>` (`~/.local/state` when unset). When the Claude session ends, the bridge interrupts every turn and exits. After a plugin update and a reload, an open session's bridge is replaced by the new version's once no Codex turn runs and no approval waits; its sessions come back from what it saved. Codex runs with your own Codex config, hooks included.

**Approvals.** Codex runs sandboxed: it writes only in its folder, `.git` is read-only and the network is off unless `start` turns it on. It asks only to step outside that: network access, a write outside its folder, a change under `.git`. The request goes to the owning agent: its `wait` returns at once, or the request rides on its next tool result. Requests from Codex's own subagents go to the same owner.

- The owner approves what its plan covers, denies what the plan rules out (Codex gets the reason) and escalates the rest to you.
- Anything unanswered for 2 minutes comes to you. If you dismiss the question, the approval stays open and the band keeps counting it. Nothing is ever approved or denied on a timer.
- "Approve for session" is sent only when Codex offers it. Otherwise it approves once and says so. It never saves a permanent Codex rule.
- Codex does not commit: its instructions say so and a commit would need an approval, which the agents are told to deny. Commits stay yours.

**Worktrees.** Codex works in the calling agent's folder unless told otherwise, so a manager spawned with `isolation: "worktree"` shares its worktree with its Codex session. `start` with `worktree: "<name>"` creates or reuses `.claude/worktrees/codex-<name>` on branch `codex/<name>` from the last commit. A new worktree holds only committed work: no uncommitted changes, no `.env`, no installed dependencies. No worktree is made while free disk is under `minFreeGb`. Worktrees are never removed for you.

**What Codex can see.** The repository, its `AGENTS.md` (or its `CLAUDE.md` where there is no `AGENTS.md`) and Codex's own skills. It does not see the Claude conversation, the plan, Claude's memory or Claude's skills, so the brief carries what matters. Codex can read a file outside its folder when the brief names the path. Claude subagents see what the main session sees.

**Defaults.** A model or effort that you or the calling agent name wins, then the `/trafficctl default` value, then Codex's own config or Claude Code's choice.

**When Codex is unavailable.** If `codex --version` fails at session start, the tools are not listed and the view shows Claude agents alone. If Codex is signed out or at a usage limit, the tools answer `unavailable` (with `retry_after` when Codex gives a reset time) and the agents do the work themselves.

## After a restart or resume

When Claude Code restarts a session, or resumes it with `--resume` or `--continue`, or the desktop app reopens it, the view is rebuilt:

- Claude agents come back from the session's history as finished nodes, with their model, title and how they ended. Their transcripts still show in the pane.
- Codex sessions come back from the summary the bridge saved for each one as it ran: model, effort, tokens, last message, files changed and commands, under `$XDG_STATE_HOME/claude-trafficctl/<session id>`. If the resume brings a new session id, they are found from the start results in the history instead, sessions from before the rename included. `send` continues one: the bridge reattaches its Codex thread.
- A Codex session you deleted in Codex keeps its saved summary in the detail, but its transcript shows only "Session deleted", and `send` and `stop` on it are refused.
- An archived one is marked archived. Its transcript stays readable, and `send` is refused until `codex unarchive <thread id>` brings it back. The plugin never archives, unarchives or deletes a Codex thread.
- Without the Codex CLI the sessions still come back from their summaries, marked unavailable.

With nothing saved and none named in the history, no bridge is started.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `approvalSeconds` | 120 | How long an approval waits for its owning agent before you are asked (10 to 3600) |
| `maxRunningSessions` | 4 | The most Codex sessions running at once in one Claude session (1 to 16) |
| `minFreeGb` | 5 | No new worktree while the disk has less free space than this (0 to 1000) |
| `nudgeManagers` | true | Sends a busy subagent or teammate a short message when its Codex session waits on an approval or finishes a turn. Off, it learns of them only at its next trafficctl call |

Left unset, the defaults apply. Change them with `/plugin configure trafficctl@claude-trafficctl`, or at install with `--config approvalSeconds=180`.

`wait` and `status` never prompt. `start`, `send`, `answer` and `stop` change things, so they go through Claude Code's normal permission check. To let them run without a prompt, add them to `permissions.allow` in your Claude Code settings:

```json
{
  "permissions": {
    "allow": [
      "mcp__trafficctl__start",
      "mcp__trafficctl__send",
      "mcp__trafficctl__answer",
      "mcp__trafficctl__stop"
    ]
  }
}
```

## Limits and known gaps

- **Early-access plugin API.** The plugin uses Claude Code's plugin hooks API, which is early access. A Claude Code update can break it. `claude plugin validate` and `claude plugin test` in a clone show whether it still loads.
- **Platforms.** Native Windows is not supported: use WSL. The plugin was built and run on Linux under WSL, in the terminal and the desktop app. macOS and VS Code have not been tried.
- **Pane width.** The docked pane asks for 64 columns, or 96 on a terminal of 160 columns or more, at most 45% of the terminal. A width you dragged the dock to, this session or an earlier one, wins.
- **Codex trust entries.** Codex itself adds a `trust_level = "trusted"` entry to `~/.codex/config.toml` for each new repo it starts in. Remove them there if you do not want them.
- **Codex token cost.** Even a tiny Codex turn has used 50,000 to 100,000 tokens, mostly cached input. Codex subagents add more. Each Claude session that uses Codex runs one bridge and one `codex app-server`.
- **Read-only pane.** It cannot answer approvals or message agents. The picture drawing takes no clicks: pick nodes in the list under it.
- **Not built yet.** Removing worktrees, rebuilding sessions after a bridge crash (Codex threads stay resumable with `codex resume`), and answering MCP elicitation requests from Codex (they are declined).

## Extending: Claude skills and memories for Codex

Claude subagents in the swarm already see everything the main session does: your memory index, CLAUDE.md, every skill (including ones you add later) and all tools. Codex sessions do not. Codex reads `AGENTS.md` (and, through this plugin, a repo's `CLAUDE.md`), loads skills from `.agents/skills` in the repo and `~/.agents/skills`, and keeps its own memories, which are off. For now the brief carries what a Codex session needs. When more should reach Codex without being put in each brief, extend it this way, in files rather than plugin code:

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
