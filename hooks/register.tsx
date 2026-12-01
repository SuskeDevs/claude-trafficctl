import type { Register } from 'claude-code'

// The plugin's one hooks module. It registers nothing yet: later slices wire
// the bridge client, the tools, the pane, the band and /swarm from here.
export const register: Register = () => {}
