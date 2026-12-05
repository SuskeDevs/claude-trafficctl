import type { Register } from 'claude-code'
import { addAgentHooks, forgetBridge } from './agents'
import { addBandHook } from './band'
import { newGeneration, resume, shutdown } from './bridge-client'
import { loadCleared, resetCleared } from './cleared'
import { addCommandHooks, registerSwarmCommand } from './commands'
import { applyClaudeDefault } from './defaults'
import { addGraphHooks, readGraph, resetGraph, resumeGraph } from './graph'
import { resetNudges } from './nudge'
import { addPaneHooks, resetPane } from './pane'
import { recheckStopped, restoreSession } from './restore'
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
    // After a reload the graph is still in state; its agent-list poll starts again, and its stopped
    // agents are judged again. A new process, a restart or a resume, starts with main alone, and
    // the history rebuilds the rest.
    await resumeGraph($)
    await loadCleared($).catch((err: unknown) => $.ui.log(`reading the cleared nodes failed: ${String(err)}`, { to: 'debug' }))
    const isNew = (await readGraph($)).nodes.length <= 1
    // Off the hook, so a slow /health does not hold the session's start. The first tool
    // call launches the bridge; this takes up one already running, or one to restore.
    $.clock.after(0, async () => {
      try {
        const isUp = await resume($, onBridgeEvents($), onBridgeSnapshot($))
        if (isNew) await restoreSession($, isUp, onBridgeEvents($), onBridgeSnapshot($))
        else await recheckStopped($)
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
    await resetCleared($)
    resetNudges()
    return next(e)
  })

  addToolHooks(on, options)
  addAgentHooks(on)
  addCommandHooks(on, options)
  addGraphHooks(on)
  // The pane's band-row hook only notes the terminal's size and passes on, so it goes before the band's, which answers without passing on.
  addPaneHooks(on)
  addBandHook(on)
}
