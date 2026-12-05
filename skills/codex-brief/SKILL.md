---
name: codex-brief
description: How to write the brief for a Codex session before calling the trafficctl plugin's start tool, and the follow-up message for send. Covers the parts of a brief, choosing the effort level, asking for Codex subagents, fix rounds and what to leave out.
---

# Briefing Codex

Codex knows only what the brief, the repository and the files you point to tell it. You see only its final message. Write the brief so both ends work.

## The brief

Write it as you would hand work to a colleague who knows the project: plain prose under a few labels. Give the result you want, not a list of steps. The template is in references/brief-template.md, and two worked examples are in references/examples.md.

- **Goal.** The outcome in one or two sentences.
- **Context.** The files and folders that matter, the failing command and its error text, decisions already taken. Add the facts from your memory, CLAUDE.md or the plan that bear on the task: Codex cannot see them. Give the paths of files to read first, such as a spec or a SKILL.md; Codex can read a file outside its folder when given the path. Put long pasted material (a log, a diff) inside one XML tag each, such as `<error_log>`, so its start and end are clear.
- **Constraints.** What must not change, what callers rely on, and conventions the code does not show. Leave routine choices to Codex.
- **Done when.** Checks that prove the work: each command and the result it must give. Say where you want it to be exhaustive.
- **I will review.** What you will look at when it comes back, for example "the diff stays inside src/auth" or "every public function keeps its signature".
- **Working rules.** The template's lines on assumptions, tests, the shared machine, subagents and the final check.

The plugin already tells every Codex session to change files only inside its folder, not to commit, to edit with apply_patch, that the network is off unless the brief allows it, that approvals pause it, and how to write its final report. Do not repeat those. If the task needs the network, pass `network: true` to `start` and name the host and purpose in the brief. For review or diagnosis with no edits, pass `sandbox: "read-only"`.

One coherent outcome per session. An unrelated second job goes to a second session.

If you set a goal (optional, see the trafficctl:codex skill), make its objective the "Done when" in a sentence or two; the brief still carries everything else.

## What Codex models do by default

These held for the models this skill was written against. If a model behaves otherwise, go by what you see.
- Answers are short and direct. Do not add "be concise"; ask for the report shape you need.
- With an unclear ask the model may propose a next step and wait. The working rules tell it to make reversible assumptions, list them and keep going.
- It skips new tests unless asked. Name what tests must cover, or say not to add any.
- It reuses existing code and avoids new helpers and abstractions. Name the code to reuse if you know it.

## Effort

Use the effort the person named, else the saved `/trafficctl default codex` effort: leave `effort` out and `start` fills it in. With neither, set it by how deep the work goes, not by how long the answer is.

| Work | Effort |
|---|---|
| A small, well-scoped edit, or a quick survey of the code | `low` or `medium` |
| A normal bug, a change across a few files, tracing one cause through the system | `high` |
| Long agentic work, a whole feature with tests, several causes that may interact | `xhigh` |
| One very hard problem where depth matters more than time and usage | `max` |
| Ambitious work that splits cleanly into independent parts, where Codex should decide on subagents itself | `ultra` |

Higher effort also helps Codex stay with a long task through the final checks. Most tasks need neither `max` nor `ultra`. If a result is thin, fix the brief first (done when, review points), then raise the effort. Not every model offers every level; `start` checks.

## Subagents

Codex uses its own subagents only when told, except at `ultra`.
- For parts that can move independently, write "use subagents as needed", and say how to split the work, whether to wait for all of them, and what each returns.
- Use them for reading, searching, test runs and triage. Keep edits in one agent, or give each its own files: parallel edits to the same files conflict.
- They cost more tokens than one agent. They take the parent's model, effort, sandbox and approval settings unless the brief names a model or effort for them.
- If you do not want them, write "Do not use subagents."

## Follow-ups with send

- Send only what changed. Do not restate the brief.
- For a fix round: numbered findings, each with file and line, what you saw and what you expected. Then what must stay as it is, and which checks to re-run.
- Steer a running turn only for a small correction. Wait for the turn to end before a new direction.
- A new, unrelated job gets a new session.

## Avoid

- "Think hard", "be very careful", "be concise". None of them changes what done means.
- A done-when that cannot be checked ("works well", "clean code").
- Step-by-step instructions where the result would do.
- Repeating durable project rules in every brief. They belong in the repository's AGENTS.md, kept short.
- Two sessions writing the same files. Give each its own worktree.
- Asking for a plan when you want the work. If you want a plan first, ask only for the plan and say to stop there.
- Wrapping every sentence in XML tags. Tags are for pasted material.

<!-- Changed from an Apache-2.0 licensed original. See THIRD_PARTY_NOTICES.md. -->
