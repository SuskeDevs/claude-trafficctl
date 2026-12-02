import type { Register } from 'claude-code'
import { addAgentHooks, forgetBridge } from './agents'
import { addBandHook } from './band'
import { newGeneration, resume, shutdown } from './bridge-client'
import { addCommandHooks, registerSwarmCommand } from './commands'
import { applyClaudeDefault } from './defaults'
import { addGraphHooks, resetGraph, resumeGraph } from './graph'
import { addPaneHooks, resetPane } from './pane'
import { addToolHooks, onBridgeEvents, onBridgeSnapshot, registerTools } from './tools'

// The plugin's one hooks module.

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    // A new generation stops the /events loop of the module this one replaces.
    await newGeneration($)
    // Awaited, so the tools are listed by turn one; none when Codex will not run.
    await registerTools($)
    // /trafficctl (alias /swarm), and the manager agent type with the saved Claude default; failures go to the debug log.
    await registerSwarmCommand($)
    await applyClaudeDefault($)
    // After a reload the graph is still in state; its agent-list poll starts again.
    await resumeGraph($)
    // Off the hook, so a slow /health does not hold the session's start. The
    // first tool call launches the bridge; this only takes up one already running.
    $.clock.after(0, async () => {
      try {
        await resume($, onBridgeEvents($), onBridgeSnapshot($))
      } catch (err) {
        $.ui.log(`finding the bridge failed: ${String(err)}`, { to: 'debug' })
      }
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await shutdown($)
    forgetBridge()
    await resetGraph($)
    await resetPane($)
    return next(e)
  })

  addToolHooks(on, options)
  addAgentHooks(on)
  addCommandHooks(on)
  addGraphHooks(on)
  // The pane's band-row hook only notes the terminal's size and passes on, so it goes before the band's, which answers without passing on.
  addPaneHooks(on)
  addBandHook(on)
}
