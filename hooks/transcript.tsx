// The transcript the pane's detail can show in place, for where the main view
// cannot switch to an agent (the desktop app has no main view to switch). For
// a Claude agent: its brief (its first message, read whole once), then its
// last 40 messages from $.session.messages, the assistant's text as Markdown,
// each tool call on one line with a short summary of its input and the first
// lines of its result, and its report in full at the end: the hand-back's
// message, else its last reply. For a Codex session: what Codex said and did
// (its notes, commands and edits from the bridge's activity events, a
// subagent's marked with its name), the full final message (the file the
// report names, else the report's own copy) and the files it changed; the
// commands with their exit codes when no activity was kept. Both are read
// again at most every 3 s, and drawn again every 3 s while the agent works.

import type { BoxProps, ElementConstructor, EngineInterface, MarkdownProps, RenderElement, SessionMessage, TextProps, ToolUseSummary } from 'claude-code'
import { callIfUp } from './bridge-client'
import { oneLine } from './draw-text'

export type TranscriptLine = { kind: 'heading' | 'prompt' | 'text' | 'call' | 'result' | 'note'; text: string; isError?: boolean }
export type TranscriptElements = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Markdown: ElementConstructor<MarkdownProps> }
/** A Codex session's report as GET /status gives it, the parts shown here. */
export type CodexReport = {
  thread_id: string; final_message: string | null; final_message_truncated?: boolean; log_path: string | null
  commands?: { command: string; exit_code: number | null }[]; files_changed?: { path: string; kind: string; added: number; removed: number }[]
  goal?: { objective: string; status: string; token_budget: number | null; tokens_used: number } | null
}
/** One line of what Codex said or did, from the bridge's /activity: `from` names the Codex subagent, null for the session's own thread. */
export type Activity = { text: string; from: string | null }

/** How many of an agent's newest messages are read. */
export const READ_MOST = 40
/** The least time between two reads of one agent's messages, and between redraws while it works. */
export const REFRESH_MS = 3000
const TEXT_MOST = 1500
const BRIEF_MOST = 4000
const FINAL_MOST = 20_000
/** How many of a Codex session's newest activity lines are read. */
export const ACTIVITY_MOST = 60
const LINE_MOST = 120
// Tool inputs that say best what a call does, in order of preference.
const SUMMARY_KEYS = ['command', 'file_path', 'pattern', 'path', 'url', 'query', 'description', 'prompt', 'skill', 'name']

/** Text a Text or Markdown takes: no control character but tab and newline. */
const clean = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
const cut = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most - 1)}…`)
/** The first `most` lines that hold anything, each cut to LINE_MOST characters. */
const firstLines = (text: string, most: number): string =>
  clean(text).split('\n').filter((line) => line.trim() !== '').slice(0, most).map((line) => cut(line.trimEnd(), LINE_MOST)).join('\n')

/** A tool call on one line: its name and the input that says most, `Bash(npm test)`. */
export function callLine(use: Pick<ToolUseSummary, 'tool' | 'input'>): string {
  const named = SUMMARY_KEYS.map((key) => use.input[key]).find((value) => typeof value === 'string' && value.trim() !== '')
  const any = named ?? Object.values(use.input).find((value) => typeof value === 'string' && value.trim() !== '')
  return typeof any === 'string' ? `${use.tool}(${cut(oneLine(clean(any)), 100)})` : use.tool
}

/**
 * An agent's messages as lines, oldest first, under its brief; a result shows under its call, so a user message
 * gives only its own words. The report goes last in full: the hand-back's message, else a last reply that calls nothing.
 */
export function agentLines(messages: readonly SessionMessage[], brief = ''): TranscriptLine[] {
  const lines: TranscriptLine[] = brief.trim() === '' ? [] : [{ kind: 'heading', text: 'Brief' }, { kind: 'text', text: cut(clean(brief), BRIEF_MOST) }]
  const last = messages.findLast((m) => m.role === 'assistant')
  let report: string | undefined
  for (const m of messages) {
    if (m.role === 'user') {
      if (m.text.trim() !== '' && m.text !== brief) lines.push({ kind: 'prompt', text: firstLines(m.text, 2) })
      continue
    }
    if (m === last && m.toolUses.length === 0 && m.text.trim() !== '') report = m.text
    else if (m.text.trim() !== '') lines.push({ kind: 'text', text: cut(clean(m.text), TEXT_MOST) })
    for (const use of m.toolUses) {
      const handback = use.tool === 'SubagentHandback' && typeof use.input.message === 'string' ? use.input.message : undefined
      if (handback !== undefined) {
        report = handback
        continue
      }
      lines.push({ kind: 'call', text: callLine(use) })
      const result = use.text === undefined ? '' : firstLines(use.text, 2)
      if (result !== '') lines.push({ kind: 'result', text: result, ...(use.isError === true ? { isError: true } : {}) })
    }
  }
  return report === undefined ? lines : [...lines, { kind: 'heading', text: 'Report' }, { kind: 'text', text: cut(clean(report), FINAL_MOST) }]
}

/** What the bridge kept of a Codex session as lines; `full` is the final message read from the report's file, `said` its activity. */
export function codexLines(report: CodexReport, full?: string, said: readonly Activity[] = []): TranscriptLine[] {
  const message = clean(full ?? report.final_message ?? '')
  const lines: TranscriptLine[] = said.length === 0 ? [] : [{ kind: 'heading', text: 'What Codex said and did' }]
  for (const { text, from } of said) {
    const who = from === null ? '' : `[${from}] `
    lines.push(/^(running|editing|subagents): /.test(text) ? { kind: 'call', text: `${who}${cut(oneLine(clean(text)), 140)}` } : { kind: 'text', text: `${who}${clean(text)}` })
  }
  lines.push({ kind: 'heading', text: 'Final message' })
  if (message.trim() === '') lines.push({ kind: 'note', text: 'None yet.' })
  else lines.push({ kind: 'text', text: cut(message, FINAL_MOST) })
  if (full === undefined && report.final_message_truncated === true) lines.push({ kind: 'note', text: 'The bridge kept only the start of this message.' })
  const commands = said.length === 0 ? report.commands ?? [] : [] // the activity names them, in order
  if (commands.length > 0) lines.push({ kind: 'heading', text: 'Commands' })
  for (const { command, exit_code: code } of commands) {
    const end = code === null ? 'running' : `exit ${code}`
    lines.push({ kind: 'call', text: `${cut(oneLine(clean(command)), 100)} · ${end}`, ...(code !== null && code !== 0 ? { isError: true } : {}) })
  }
  const files = report.files_changed ?? []
  if (files.length > 0) lines.push({ kind: 'heading', text: 'Files changed' })
  for (const f of files) lines.push({ kind: 'call', text: `${f.kind} ${cut(clean(f.path), 100)} +${f.added} -${f.removed}` })
  return lines
}

let cached: { agentId: string; at: number; lines: TranscriptLine[] } | undefined
let said: { sessionId: string; at: number; lines: Activity[] } | undefined
let redrawing = false
const finals = new Map<string, string>()
/** Each agent's brief, its first message: read whole once, since it never changes. */
const briefs = new Map<string, string>()

/**
 * The agent's transcript lines, read again only once REFRESH_MS has passed;
 * while `isLive`, the pane is drawn again after REFRESH_MS, so a working
 * agent's new messages show without anything else changing.
 */
export async function agentTranscript($: EngineInterface, agentId: string, isLive: boolean): Promise<TranscriptLine[]> {
  const now = await $.clock.now()
  if (cached === undefined || cached.agentId !== agentId || now - cached.at >= REFRESH_MS) {
    cached = { agentId, at: now, lines: await readAgent($, agentId) }
  }
  redrawWhile($, isLive)
  return cached.lines
}

function redrawWhile($: EngineInterface, isLive: boolean): void {
  if (isLive && !redrawing) {
    redrawing = true
    $.clock.after(REFRESH_MS, () => {
      redrawing = false
      try {
        $.ui.invalidate('ui.render')
      } catch (err) {
        $.ui.log(`redrawing the transcript failed: ${String(err)}`, { to: 'debug' })
      }
    })
  }
}

async function readAgent($: EngineInterface, agentId: string): Promise<TranscriptLine[]> {
  try {
    const read = await $.session.messages({ agentId, last: READ_MOST })
    if (!Array.isArray(read)) return [{ kind: 'note', text: `No transcript to show: ${read.deny}` }]
    if (!briefs.has(agentId)) {
      // The window holds the brief while it is short; past that the whole transcript is read, this once.
      const whole = read.length < READ_MOST ? read : await $.session.messages({ agentId })
      const brief = Array.isArray(whole) ? whole.find((m) => m.role === 'user' && m.text.trim() !== '')?.text : undefined
      if (brief !== undefined) briefs.set(agentId, brief)
    }
    const lines = agentLines(read, briefs.get(agentId))
    return lines.length === 0 ? [{ kind: 'note', text: 'No messages yet.' }] : lines
  } catch (err) {
    $.ui.log(`reading the transcript of agent ${agentId} failed: ${String(err)}`, { to: 'debug' })
    return [{ kind: 'note', text: 'The transcript could not be read.' }]
  }
}

/**
 * What the bridge kept of a Codex session; the final message from the
 * report's file, read once, else the report's copy. `isUp`: whether the bridge
 * answered, so a missing report can say why.
 */
export async function codexTranscript(
  $: EngineInterface, report: CodexReport | undefined, isUp: boolean, sessionId?: string, isLive = false,
): Promise<TranscriptLine[]> {
  if (!isUp) return [{ kind: 'note', text: 'The bridge is not running, so what it kept cannot be shown.' }]
  if (report === undefined) return [{ kind: 'note', text: 'The bridge keeps no report for this session.' }]
  const now = await $.clock.now()
  if (sessionId !== undefined && (said === undefined || said.sessionId !== sessionId || now - said.at >= REFRESH_MS)) {
    const reply = await callIfUp($, 'GET', `/sessions/${encodeURIComponent(sessionId)}/activity?last=${ACTIVITY_MOST}`)
    said = { sessionId, at: now, lines: Array.isArray(reply?.lines) ? (reply.lines as Activity[]) : [] }
  }
  redrawWhile($, isLive)
  const path = report.log_path
  if (path !== null && !finals.has(path)) {
    try {
      finals.set(path, await $.fs.read(path))
    } catch (err) {
      $.ui.log(`reading the final message at ${path} failed: ${String(err)}`, { to: 'debug' })
    }
  }
  return codexLines(report, path === null ? undefined : finals.get(path), said?.sessionId === sessionId ? said?.lines : [])
}

/** The lines under a dim title, as the detail shows them. */
export function transcriptView(title: string, lines: readonly TranscriptLine[], { Box, Text, Markdown }: TranscriptElements): RenderElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{title}</Text>
      {lines.map((line) => {
        if (line.kind === 'heading') return <Text bold>{line.text}</Text>
        if (line.kind === 'text') return <Markdown text={line.text} />
        if (line.kind === 'prompt') return <Text dimColor wrap="wrap">{`› ${line.text}`}</Text>
        if (line.kind === 'note') return <Text dimColor wrap="wrap">{line.text}</Text>
        const tone = line.isError === true ? { color: 'error' } : line.kind === 'result' ? { dimColor: true } : {}
        const text = line.kind === 'result' ? `  ⎿ ${line.text.replace(/\n/g, '\n    ')}` : `● ${line.text}`
        return <Text wrap={line.kind === 'result' ? 'wrap' : 'truncate-end'} {...tone}>{text}</Text>
      })}
    </Box>
  )
}
