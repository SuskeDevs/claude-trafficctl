# Brief template

Fill in the angle brackets and drop lines that do not apply. The plugin already tells Codex about its folder, commits, apply_patch, the network default, approvals and the final report, so those are not here.

```
Goal: <the outcome, in one or two sentences>

Context:
- <files and folders that matter>
- <decisions already taken; facts from your memory, CLAUDE.md or the plan that bear on the task>
- <paths to read first: a spec, a SKILL.md, a note>
<error_log>
<the failing command and its output, pasted whole>
</error_log>

Constraints: <what must not change; what callers rely on; conventions the code does not show>

Done when:
- `<command>` gives <result>
- <behaviour that must hold>

I will review: <what you will check when it comes back>

Working rules:
- Make reasonable, reversible assumptions and list them in your report. Stop only if the scope would change a lot, you are blocked, a decision is mine to make, or the next action is destructive or cannot be undone.
- Tests: <add tests for ...> <or: do not add tests>.
- Other agents share this machine. Run one build or test job at a time, stop any background job you start, and remove temporary files you made.
- <Use subagents as needed for ...; keep edits in one agent.> <or: Do not use subagents.>
- Before you finish, check the result against every line under "Done when". If a check fails, fix it and check again.
```

## Add only when the task needs it

Network (also pass `network: true` to `start`):
```
- You may reach <host> for <purpose>. Nothing else.
```

Setup in a new worktree:
```
- Install dependencies with `<command>` before anything else.
- There is no .env here. Do not run <command>, which needs it.
```

Review or diagnosis, no edits (also pass `sandbox: "read-only"` to `start`):
```
- Do not change files. Ground every claim in code you read or output you saw, and label anything inferred.
- After the first plausible cause, check for second-order failures: empty states, retries, stale state, rollback paths.
- Order findings by severity, each with file and line.
```

Research:
```
- Separate observed facts, inferences and open questions. Name the source of each important claim, primary sources first.
```

User interface work:
```
- Follow the reference image at <path>. Build it, render it, and compare it with the reference at the size people will see it. If it is interactive, try the actions it is meant to support.
```

Extra report items, beyond the standard report:
```
- In your report, also give <what you need, such as timings before and after>.
```

<!-- Changed from an Apache-2.0 licensed original. See THIRD_PARTY_NOTICES.md. -->
