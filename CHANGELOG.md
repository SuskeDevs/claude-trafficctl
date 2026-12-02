# Changelog

## 0.1.1

- Desktop app: the graph is drawn as cards made of the app's own text and borders instead of one picture, so it no longer flickers while agents work, and labels are full size and wrap. Children sit indented under their parent. VS Code and mobile keep the picture.
- A Claude agent that has reported back stays finished in the graph. Before, a finished background agent could show as running or idle again, since Claude Code keeps it listed so it can be resumed. It shows as running again only when it starts a new turn.
- View transcript: a refusal now says why in a toast, the button uses the agent's id in Claude Code's agent list, and it is hidden for agents that have left that list.
- Model names read as words everywhere, with the effort after: "GPT 6.2 Sol Low", "Opus 5.5 High", "Fable 5.2 XHigh". Efforts are Low, Med, High, XHigh, Max and Ultra.
- Boxes, cards and widget rows show a short label: the agent's name, else the part of its task after the first colon ("Workstream B: title case" shows "title case"), else the task cut at a word. The list and the details keep the full task.

## 0.1.0

- First release.
