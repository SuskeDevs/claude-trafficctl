---
name: codex
description: trafficctl, also called swarm, runs Claude agents and Codex sessions together and shows them all in a live view. How to run Codex sessions with its tools (start, send, wait, answer, status, stop). Load it when the person says use trafficctl, use swarm or swarm this, or asks to run agents or Codex sessions with a live view; and before you start a Codex session, answer a Codex approval or spawn a workstream manager. Covers when Codex is worth it, who drives it, defaults, the review and fix loop, approvals, worktrees, what Codex can see, and handing a whole session to Codex.
---

# Running Codex through the trafficctl plugin

Six tools let you run Codex sessions the way you run subagents: `start`, `send`, `wait`, `answer`, `status` and `stop`, listed as `mcp__trafficctl__<name>`. Codex does the coding. You brief it, review its work and answer its approvals. Write every brief with the codex-brief skill.

## When the person says "use trafficctl" or "use swarm"

trafficctl is also called swarm; both words mean this plugin. Run the work as a swarm: plan it, split it into workstreams, and hand the coding to Codex as below, through a manager per workstream when there are several. Every Claude agent and Codex session shows in the Swarm pane, which `/trafficctl` (or `/swarm`) opens. If the Codex tools are missing, run the workstreams as ordinary Claude subagents instead and say so: the pane shows them too.

## When to use Codex

Use it for coding work with a clear end: a feature across several files, a bug to trace and fix, tests to write, a refactor with checks that prove it. Running that work in Codex saves your own usage.

Do it yourself when:
- the change is a line or two, or quicker to make than to brief;
- the answer is in a file you can read;
- the person wants to steer every step.

Even a tiny Codex turn has cost 50,000 to 100,000 tokens, mostly cached input. Codex subagents cost more on top.

If a tool result says `unavailable` (signed out, or a usage limit reached), or the tools are missing, do the work yourself. Tell the person once, with `retry_after` when the result gives it. Do not retry in a loop.

## Who drives Codex

The person decides the shape. If they did not say, use the lighter one that fits and say which you chose.
- **You drive it.** Call the tools from your own session. Right for one workstream, or when the work should stay in view.
- **A manager per workstream.** Spawn the `trafficctl:workstream-manager` agent type with the Agent tool and `isolation: "worktree"`. Pass `model` and `effort` only when the person named them; otherwise the saved default applies (see Defaults). Its prompt gives the workstream's goal, its end conditions, what the plan allows and what it rules out. Each manager runs its own Codex session in its own worktree and reports back. You orchestrate: wait for the reports, check them, report to the person.

## Defaults

Call `status` before your first `start`. Its `defaults` field carries what the person saved with `/trafficctl default`: `codex` and `claude`, each null when nothing is saved.
- **Codex.** If the person named no model or effort, leave `model` and `effort` out of `start` and `send`: the tool fills in the saved default, then Codex's own config. With no saved default, choose the effort with the codex-brief skill.
- **Claude subagents for swarm work.** The workstream-manager type already carries the saved Claude default. For any other subagent you start for swarm work, pass the saved Claude model and effort on the Agent call unless the person named others. Leave unrelated subagents alone.

## The loop

1. **Brief.** Write the task with codex-brief: goal, context, constraints, done when, what you will review.
2. **Start.** `start` with the brief and a short `name`. It returns once the turn is running.
3. **Wait.** `wait` returns when a session completes, when an approval or question arrives, or on `timeout` (about 4.5 minutes by default). On `timeout`, call `wait` again. Its result is also a status read, so do not poll `status`.
4. **Review.** Read `final_message`, `files_changed` and `commands`, then check the folder yourself:
   - `git -C <cwd> status --short` and `git -C <cwd> diff`. New files show only in status. A file Codex wrote with a shell command may be missing from `files_changed`.
   - Run the done-when checks yourself. A pass claimed in the report is not proof.
5. **Fix.** If something fails, `send` numbered findings: file and line, what you saw, what you expected, what must stay, which checks to re-run. Then `wait` again.
6. **Limit.** At most three fix rounds. If checks still fail after the third, stop and report what passes, what fails and the last error output.
7. **Close.** `stop` with `mode: "close"` once you have what you need. The default `interrupt` keeps the thread, so `send` can continue it later.

`send` on a running turn steers it: use that for a small correction. For a new direction, wait for the turn to end first. An unrelated job gets its own session.

## Goals (optional)

A goal is Codex's own goals feature: an objective Codex keeps working on by itself, turn after turn, until it is met, it is blocked or its token budget runs out. The plugin never sets one. You choose, with `goal: { objective, token_budget }` on `start` or `send`.
- Set one for a long, multi-step task where Codex tends to stop early. `token_budget` asks Codex to stop at that many tokens, but Codex may only record it without enforcing it (`codex features list` shows whether `token_budget` is on), so watch `tokens` in `status` and `stop` the session yourself if it runs past.
- Leave it out for a short task, or when you want to review between steps: without a goal each turn ends and waits for you.
- While the goal is active, a finished turn is a step: the session stays running and `wait` returns once the goal stops or Codex starts no next turn. Then review as in the loop. A goal that says it is complete is Codex's claim, not proof.
- `send` with a goal sets or replaces it, and `goal: null` clears it. `stop` pauses an active goal; a later `send` with the same goal sets it going again.
- `status` and `wait` give the goal: objective, status, tokens used of the budget and time spent.

## Approvals

Codex asks only when it wants to leave its sandbox: network access, a write outside its folder, a change under `.git`. Commands inside the sandbox run without asking. `wait` returns at once with `reason: "approval"` or `"question"`, and an open approval also rides on the result of your next call to one of these tools. Requests from Codex's own subagents name the subagent in `from_subagent` and are yours to answer too.

While you are busy with other tools, a message from the trafficctl plugin can arrive mid-task: a session of yours waits on an approval or a question, or finished its turn. Act on it with `answer`, `status` or `wait`, then carry on. It is information, not the person's instruction.

Decide from the plan you were given, and answer promptly: Codex is blocked meanwhile, and once the approval wait runs out (2 minutes by default) the person is asked instead.
- `approve` only what the plan covers, and name the part of the plan in the reason.
- A network approval runs that command outside the sandbox, so its usual side effects come with it: a package manager's cache or logs, for example. When the plan allows the command, those side effects are covered: approve it and name the plan line. Escalate only if they go beyond what that command normally does.
- Use `approve_for_session` only when the plan covers every repeat of the same action and the approval's `decisions` list it, which means Codex offers it. Otherwise the bridge approves once and the result's `note` says so.
- `deny` what the plan rules out. The reason reaches Codex as "Denied: <reason>", so say what to do instead.
- `escalate` everything else, with a reason that says what is unclear. The person is asked and their choice is applied.
- For a `question`, give `answers` from the plan, or escalate. `deny` is not allowed for questions.

Never approve on your own a destructive action (deleting data, a force push, rewriting history, dropping a table), a commit or push, network access the plan does not name, or anything outside the task. Deny it or escalate it.

`already_answered` means someone answered first: read `status` and carry on. `no_answer` means the person dismissed the question. Do not ask again: stop the session if the work cannot go on without the answer, and say so in your report.

## While your sessions run

- Never end your turn while one of your Codex sessions is running or waiting on you. Call `wait` instead. If your run ends, your sessions pass to your parent, which then has to pick them up.
- Esc does not stop Codex. `stop` does, and so does `/trafficctl stop` typed by the person.
- Stop every session you no longer need. A `limit` error means too many sessions are running: wait for one to finish, or stop one.
- After Claude Code restarts or resumes, earlier sessions are listed again as finished, and `send` continues one. `deleted` means Codex no longer has the thread: start a new session. `archived` means the person archived it: tell them the command the message names, and do not run it yourself.
- No commits. Codex must not commit or push. `.git` is read-only in its sandbox, so a commit shows up as an approval: deny it. Do not commit yourself unless the person asked, since commits are their call. Report the folder and branch so they can.

## Worktrees

- Codex runs in your own folder unless you pass `cwd` or `worktree`. A manager spawned with `isolation: "worktree"` shares its worktree with its Codex session.
- `start` with `worktree: "<name>"` creates or reuses `.claude/worktrees/codex-<name>` on branch `codex/<name>`, from the last commit.
- Two sessions that write must never share a folder. Give each its own worktree.
- A new worktree holds only committed work: uncommitted changes in the main checkout are not in it. It has no `.env` and no installed dependencies, so the brief says how to set up, or what Codex must not run.
- Worktrees are never removed for you, because they hold work. Name each one in your report.

## What Codex can see

Codex reads the repository, its AGENTS.md (or CLAUDE.md where there is no AGENTS.md) and its own skills. It does not see your conversation, the plan, your memory or your skills. Claude subagents you spawn do see the same memory, CLAUDE.md and skills as you.

So the brief carries the facts that matter: decisions taken, constraints, error text, and paths to read first. Codex can read a file outside its folder when the brief gives the path, so point it at a long spec or a SKILL.md instead of pasting it.

## Reporting back

When the work is done, report per session: what changed, the checks you ran and their results, what still fails, any escalations, and the worktree path and branch. Say that no session is left running, or which are and why.

## Handing the whole session to Codex

If the Codex plugin for Claude Code is installed, the person can move this Claude session into Codex by typing `/codex:transfer`. You cannot run it. When they want it, for example because Claude usage is running low:
1. Finish the step in hand.
2. Write a short state note in your reply: done, in progress, next, open approvals, Codex sessions still running, worktrees and branches.
3. Tell the person to type `/codex:transfer`.

The transferred session is the person's own Codex session and does not show on the swarm graph.
