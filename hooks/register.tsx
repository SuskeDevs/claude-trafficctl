import type { EngineInterface, Register } from 'claude-code'
import type { OnEvents } from './bridge-client'
import { call, newGeneration, resume, shutdown, startEventLoop } from './bridge-client'

// The plugin's one hooks module. Later slices wire the tools, the pane, the
// band and /swarm from here.

// Slice 10 reduces these into the graph; until then they go to the debug log.
const onEvents = ($: EngineInterface): OnEvents => (events) =>
  $.ui.log(`bridge events ${events.map((e) => `${e.seq} ${e.type}`).join(', ')}`, { to: 'debug' })

// Debug only, removed by slice 7, whose tools start the bridge: with
// CODEX_SWARM_DEBUG_LAUNCH=1 a session starts its bridge at once and follows it.
async function debugLaunch($: EngineInterface): Promise<void> {
  const health = await call($, 'GET', '/health')
  $.ui.log(`debug launch: ${JSON.stringify(health)}`)
  if (health.ok) await startEventLoop($, onEvents($))
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    // A new generation stops the /events loop of the module this one replaces.
    await newGeneration($)
    // Off the hook, so a slow /health does not hold the session's start.
    $.clock.after(0, async () => {
      try {
        if ((await $.env.get('CODEX_SWARM_DEBUG_LAUNCH')) === '1') await debugLaunch($)
        else await resume($, onEvents($))
      } catch (err) {
        $.ui.log(`finding the bridge failed: ${String(err)}`, { to: 'debug' })
      }
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await shutdown($)
    return next(e)
  })
}
