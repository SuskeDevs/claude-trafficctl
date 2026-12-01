import type { Register } from 'claude-code'
import { addAgentHooks, forgetBridge } from './agents'
import { addBandHook } from './band'
import { newGeneration, resume, shutdown } from './bridge-client'
import { addCommandHooks, registerSwarmCommand } from './commands'
import { applyClaudeDefault } from './defaults'
import { addGraphHooks, resetGraph, resumeGraph } from './graph'
import { addToolHooks, onBridgeEvents, onBridgeSnapshot, registerTools } from './tools'

// The plugin's one hooks module. Later slices wire the pane from here, and add
// /swarm and /swarm stop to the /swarm command.

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    // A new generation stops the /events loop of the module this one replaces.
    await newGeneration($)
    // Awaited, so the tools are listed by turn one; none when Codex will not run.
    await registerTools($)
    // /swarm, and the manager agent type with the saved Claude default; failures go to the debug log.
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
    return next(e)
  })

  addToolHooks(on, options)
  addAgentHooks(on)
  addCommandHooks(on)
  addGraphHooks(on)
  addBandHook(on)
}
