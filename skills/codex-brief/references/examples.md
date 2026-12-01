# Worked examples

Both examples use a toy notes web API: `src/routes/notes.ts` holds the routes, `src/store.ts` an in-memory store, `src/errors.ts` the shared error response, `cli/list.ts` a small command-line client, and `test/notes.test.ts` the tests, run with `make test`. Lint runs with `make lint`.

## 1. An implementation brief

The person asked for paging on the list endpoint and named no model or effort, so `start` gets the brief and a name, and the saved defaults apply.

```
start { "name": "notes-paging", "task": "<the brief below>" }
```

```
Goal: GET /notes takes `limit` and `cursor` query parameters and returns one page of notes with a `next_cursor`, so clients can page through long lists.

Context:
- Routes are in src/routes/notes.ts and the store is src/store.ts. Notes are kept in insertion order and each has a string `id`.
- Today GET /notes returns every note as a bare JSON array. Two places read that shape: cli/list.ts and test/notes.test.ts.
- Already decided: the cursor is the `id` of the last note on the page, sent as it is, with no encoding.
- Bad input answers with the error shape in src/errors.ts.

Constraints:
- The response becomes `{ "notes": [...], "next_cursor": "<id>" | null }`. Update cli/list.ts to read it and follow `next_cursor` until it is null.
- `limit` defaults to 50 and is at most 200. A `limit` outside 1 to 200, or an unknown cursor, is a 400 in the shared error shape.
- Do not change the other routes. Add no dependency.

Done when:
- `make test` passes.
- `make lint` passes.
- test/notes.test.ts covers the first page, a middle page, the last page (`next_cursor` null), limit 0, limit 201 and an unknown cursor.

I will review: the diff touches only src/routes/notes.ts, src/store.ts, cli/list.ts and test/notes.test.ts, and every 400 uses the shared error shape.

Working rules:
- Make reasonable, reversible assumptions and list them in your report. Stop only if the scope would change a lot, you are blocked, a decision is mine to make, or the next action is destructive or cannot be undone.
- Tests: add the cases listed under "Done when".
- Other agents share this machine. Run one build or test job at a time, stop any background job you start, and remove temporary files you made.
- Do not use subagents.
- Before you finish, check the result against every line under "Done when". If a check fails, fix it and check again.
```

## 2. A fix-round message

`wait` returned `completed`. The reviewer ran `git -C <cwd> status --short`, `git -C <cwd> diff` and both checks. `make test` passed, but the diff showed three problems. The message carries only the findings, not the brief again.

```
send { "session_id": "cx-1", "message": "<the message below>" }
```

```
Review of your change: three findings. Fix these only.

1. src/routes/notes.ts:41: `limit=abc` parses as NaN and returns an empty page with status 200. Expected a 400 in the shared error shape, as for limit 0.
2. src/store.ts:18: `page()` copies the whole notes array on every call. Expected it to find the cursor's index and slice from there.
3. cli/list.ts:12 still reads the response as an array, so `notes list` prints "undefined". Expected it to read `notes` and follow `next_cursor` until it is null.

Keep as it is: the response shape, the 50 and 200 limits, and the tests you added.

Add a test for finding 1, then re-run `make test` and `make lint`.
```
