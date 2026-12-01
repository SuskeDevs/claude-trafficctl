import type { Register } from 'claude-code'
import { addAgentHooks, forgetBridge } from './agents'
import { newGeneration, resume, shutdown } from './bridge-client'
import { addToolHooks, onBridgeEvents, registerTools } from './tools'

// The plugin's one hooks module. Later slices wire the pane, the band and
// /swarm from here.

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    // A new generation stops the /events loop of the module this one replaces.
    await newGeneration($)
    // Awaited, so the tools are listed by turn one; none when Codex will not run.
    await registerTools($)
    // Off the hook, so a slow /health does not hold the session's start. The
    // first tool call launches the bridge; this only takes up one already running.
    $.clock.after(0, async () => {
      try {
        await resume($, onBridgeEvents($))
      } catch (err) {
        $.ui.log(`finding the bridge failed: ${String(err)}`, { to: 'debug' })
      }
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await shutdown($)
    forgetBridge()
    return next(e)
  })

  addToolHooks(on, options)
  addAgentHooks(on)
}
