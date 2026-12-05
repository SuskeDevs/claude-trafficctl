// The $.state contract: every value the hooks module keeps in $.state,
// declared under the plugin's name. A value kept as Shaped carries a tag, so
// a later version that changes its fields reads an older value as absent.

/** Whether Codex can take work now, from the bridge's /health `codex` field (plan 13). */
export type Availability = {
  state: 'unknown' | 'ready' | 'unavailable'
  reason: string | null
  /** When Codex's usage resets (ISO time), when that is why it is unavailable. */
  retryAfter: string | null
}

/** The bridge this Claude session last reached (plan 7.1). */
export type BridgeRecord = { sessionId: string; socketPath: string; pid: number; version: string }

/** How far the /events loop has read: which bridge, by pid, and its last sequence number. */
export type EventCursor = { pid: number; seq: number }

/** 'fold' is drawn only: the pane's stand-in for finished branches it folded (hooks/fold.ts), never kept in the graph. */
export type NodeKind = 'main' | 'claude' | 'workflow' | 'codex' | 'codex-sub' | 'fold'
export type NodeStatus = 'queued' | 'working' | 'waiting' | 'needs-approval' | 'needs-answer' | 'idle' | 'done' | 'failed' | 'stopped'

/** One node of the swarm graph (plan 10): 'main', a Claude agent 'a:<agentId>', or a Codex thread 'c:<threadId>'. */
export type GraphNode = {
  id: string
  /** Absent for main. */
  parentId?: string
  kind: NodeKind
  /** The agent's name or description; the Codex session's name or the subagent's nickname. */
  label: string
  /** A Claude agent's task: the Agent call's description in full. */
  task?: string
  /** The subagent type, or the Codex agent role. */
  role?: string
  status: NodeStatus
  model?: string
  effort?: string
  tokens?: number
  contextWindow?: number
  cwd?: string
  startedAt: number
  endedAt?: number
  /**
   * When a Claude agent's report gave its end status. Until the agent starts a
   * new turn, the agent list cannot change that status: a finished background
   * agent stays listed (it can be resumed) as running or idle.
   */
  reportedAt?: number
  /** One line: the latest progress summary or the running item. */
  activity?: string
  /** 'cx-N', on a Codex root. */
  sessionId?: string
  /** Who owns a Codex root, 'main' or an agent id. The root hangs under that agent's node, or main until it is there. */
  owner?: string
  /** Open approvals on this node. */
  approvals: number
  /** A restored Codex root whose thread Codex deleted or archived, or that could not be checked because Codex would not start (finding 18). */
  mark?: 'deleted' | 'archived' | 'unavailable'
}

/** The swarm graph, written at most every 200 ms while shown, twice a second otherwise. Finished nodes stay until the session ends. */
export type Graph = {
  nodes: GraphNode[]
  codex: 'ready' | 'unavailable' | 'unused'
  /** Codex's most used rate-limit window, in percent, for the pane header. */
  usedPercent?: number
  /** The last bridge event folded in. */
  seq: number
  /** The open approvals, each with the node it waits on. */
  approvals: { id: string; nodeId: string }[]
}

declare module 'claude-code' {
  interface PluginState {
    trafficctl: {
      /** Raised at every session.start (a reload too) and session.end; a loop of an older one stops. */
      generation: number
      bridge: Shaped<BridgeRecord | null>
      events: Shaped<EventCursor>
      availability: Shaped<Availability>
      /** The pid of the bridge whose version mismatch was shown, so the toast shows once. */
      versionWarnedPid: number
      /** The bridge this session last launched and the plugin version that launched it, as "<pid> <version>": that bridge is never replaced for its version. */
      launchedBy: string
      graph: Shaped<Graph>
      /** The node picked in the Swarm pane's list, by id; main until one is picked. */
      selected: string
      /** The node whose transcript the pane's detail shows in place, by id; '' for none. */
      transcript: string
      /** Whether the Swarm pane has opened by itself this session, at the first subagent or Codex session. */
      paneAutoOpened: boolean
      /** Node ids /trafficctl clear hid from the pane; also kept in cleared.json in the session's state folder. */
      cleared: string[]
      /** Whether the person pressed Show all, so a graph past 60 nodes is drawn unfolded; false at each session's start. */
      unfolded: boolean
    }
  }
}
