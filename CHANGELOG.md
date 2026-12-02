# Changelog

## 0.2.2

- Desktop: a clicked card keeps its size. The selected card is outlined in the text colour instead of a double outline, which was thicker and pulled the tree lines out of place.

## 0.2.1

- Desktop: the tree is drawn with thin lines, like a file tree, instead of nested boxes. A card's label and status line pick it, with the hotkey its list row had, and the card lights under the pointer; the list is no longer drawn on desktop. From 100 columns the details and transcript sit to the right of the tree, and cards keep a set width.
- A Claude agent's transcript in the pane opens with its brief and ends with its final report in full, with its tool calls between.
- A Codex session's transcript shows what Codex said and did in order, its subagents' lines marked, then the final message and files. Codex's progress notes are kept up to 500 characters (new sessions only).
- After a restart, a background agent whose end notice arrived mid-turn is judged from its own transcript, so a finished one no longer comes back as stopped.

## 0.2.0

- Renamed. The plugin `codex-swarm` is now `trafficctl`, also called swarm, and the repo and its marketplace are now `claude-trafficctl` (https://github.com/SuskeDevs/claude-trafficctl), in place of `claudecode-codex-swarm`. The README now leads with the view of the swarm, with the Codex tunnel as a part of it.
- Breaking, so a reinstall is needed: uninstall `codex-swarm@claudecode-codex-swarm`, remove the old marketplace and install `trafficctl@claude-trafficctl` (README, "Moving from codex-swarm"). Saved `/swarm default` values and changed settings do not carry over, so set them again. The tools are now `mcp__trafficctl__<tool>`, so allow rules need the new names. The skills are `trafficctl:codex` and `trafficctl:codex-brief`, and the agent type is `trafficctl:workstream-manager`.
- The command is now `/trafficctl`, with `/swarm` kept as an alias that does exactly the same.
- "use trafficctl" or "use swarm" in a prompt brings the plugin in: both names are in the descriptions of the `trafficctl:codex` skill, the `trafficctl:workstream-manager` agent type and the `start` tool.
- The bridge's socket and log folders are named `claude-trafficctl`, and Codex is told it works through the trafficctl plugin.
- After a restart or resume the view is rebuilt. Claude agents come back from the session's history, finished. Codex sessions come back from a summary the bridge now saves for each one (`summary.json`: tokens, last message, files changed, command count, start and end times), or from the start, status and wait results in the history when the session id changed, and `send` continues one by reattaching its thread. A session deleted in Codex keeps its summary but shows "Session deleted" and refuses `send` and `stop`; an archived one is marked and refuses `send` until it is unarchived in Codex; without the Codex CLI they are marked unavailable. A new bridge numbers new sessions past every folder an earlier one left.
- Includes the 0.1.1 fixes below.

## 0.1.1

- Desktop app: the graph is drawn as cards made of the app's own text and borders instead of one picture, so it no longer flickers while agents work, and labels are full size and wrap. Children sit indented under their parent. VS Code and mobile keep the picture.
- A Claude agent that has reported back stays finished in the graph. Before, a finished background agent could show as running or idle again, since Claude Code keeps it listed so it can be resumed. It shows as running again only when it starts a new turn.
- View transcript: a refusal now says why in a toast, the button uses the agent's id in Claude Code's agent list, and it is hidden for agents that have left that list. It is on the terminal only, since the desktop app has no main view to switch to an agent.
- Show transcript, on every surface: a Claude agent's details can show its last 40 messages in the pane, its text, each tool call on one line and the start of each result, read again every few seconds while it works. A refused View transcript shows it there too. For a Codex session the same button shows what the bridge kept: the full final message, the commands with their exit codes and the files changed.
- Model names read as words everywhere, with the effort after: "GPT 6.2 Sol Low", "Opus 5.5 High", "Fable 5.2 XHigh". Efforts are Low, Med, High, XHigh, Max and Ultra.
- Boxes, cards and widget rows show a short label: the agent's name, else the part of its task after the first colon ("Workstream B: title case" shows "title case"), else the task cut at a word. The list and the details keep the full task.

## 0.1.0

- First release.
