# Changelog

## 0.3.3

- Desktop: a card's status mark sits before its label, as on the terminal: icon, mark, label. Before, a finished card's ✓ ended its title line and was cut off when the label drew wider than the room counted for it, so some finished cards showed "…" or no ✓ at all. The title line's fill is now clipped instead, with no "…".

## 0.3.2

- Desktop: the hand-off dots from 0.3.1 are gone, since the app did not draw them. The pulsing status mark stays.
- Desktop: a card is picked by a click on its text lines, as before 0.3.1. The lines keep their full-width fill, but the app still takes a click on the text alone.
- Terminal: the box drawing no longer pulses its marks or moves dots. It is drawn still again, as in 0.3.0.
- A subagent or teammate no longer gets a "finished its turn" message, or an approval message, for something its own `wait` or `status` already returned to it. Before, the message could still arrive just after the wait returned, sometimes after the session was closed.

## 0.3.1

- Desktop: the moving and pulsing dots are back on the cards. Each Codex hand-off sends a dot along the tree line between its two cards (a start going down, an approval going up in amber and its answer coming back, a finished turn going up in green), and the status mark of a node that works or waits on an approval or an answer pulses. Both run on the app's own clock, so the pane still redraws only when a hand-off starts and ends; under reduced motion the mark stays still and no dot is drawn.
- Desktop: a click anywhere on a card picks it, not only on its text. The border, its padding and the icon are the only parts that do not.
- Terminal: the box drawing pulses its marks and moves the hand-off dots too, repainting only the cells that change while the window has the focus. The narrow text tree stays still.
- `/trafficctl` no longer says the pane is not drawn when the app is about to draw it.

## 0.3.0

- An update reaches open sessions. After `/reload-plugins` the bridge moves to the new version as soon as no Codex turn runs and no approval waits; while Codex is busy you get one toast and the move waits for the first quiet moment. Codex sessions and their owners carry over. A reload also judges again the Claude agents shown as stopped.
- `/trafficctl doctor` checks the setup, one line per check with the fix when one fails: the Codex CLI and its sign-in, Node 22 or newer, git, the state and socket folders, free disk, the bridge's version and the Codex usage left. It never starts the bridge.
- `/trafficctl clear` hides finished nodes from the pane and says how many went. A finished node over live work stays, and so does one with an approval open. They stay hidden after a reload, restart or resume, and the history and bridge keep them.
- `/trafficctl approvals`, and an Approvals section at the top of the pane whenever one is open: what Codex asks, who owns it and how long it has waited, with Approve, Approve for session (only when Codex offers it) and Deny, answered as you.
- A subagent or teammate busy with other tools gets a short message when its Codex session waits on an approval or a question, or finishes a turn, at most one every 30 s. Never main, and never an agent that has finished. The approval wait before you are asked is unchanged. The new `nudgeManagers` setting turns it off.
- Past 60 shown nodes, finished branches fold into one "+N finished" node under their parent, the ones that ended longest ago first. Live work, open approvals and the picked node never fold. Picking a fold lists what it holds; Show all and Fold in the header switch folding off and on.
- `start` and `send` take an optional `goal` (an objective and an optional token budget), Codex's goals feature: Codex keeps starting turns by itself until the objective is met, it is blocked or the budget runs out. The plugin never sets one; the owning agent chooses, and the codex skill says when it helps. While a goal is active a finished turn is a step, so `wait` returns once the goal stops. `stop` pauses an active goal. The pane shows the goal in a Codex session's details.
- Desktop cards cut each line to fit instead of spilling, and an open approval gets its own line. Restored Codex sessions show their elapsed time again, and the VS Code picture marks deleted and archived sessions.
- The plugin has an icon.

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
