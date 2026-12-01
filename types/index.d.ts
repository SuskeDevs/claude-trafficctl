// The $.state contract: every value the hooks module keeps in $.state,
// declared under the plugin's name. Empty until a later slice adds the first.
export type SwarmState = {}

declare module 'claude-code' {
  interface PluginState {
    'codex-swarm': SwarmState
  }
}
