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

declare module 'claude-code' {
  interface PluginState {
    'codex-swarm': {
      /** Raised at every session.start (a reload too) and session.end; a loop of an older one stops. */
      generation: number
      bridge: Shaped<BridgeRecord | null>
      events: Shaped<EventCursor>
      availability: Shaped<Availability>
      /** The pid of the bridge whose version mismatch was shown, so the toast shows once. */
      versionWarnedPid: number
    }
  }
}
