import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { register } from './register'

test('the engine admits the plugin with its hooks module', async ($, on) => {
  const admitted: string[] = []
  on('plugin.register', (_, e) => {
    admitted.push(`${e.name} ${e.provides.modules.map(m => m.path).join(',')}`)
    return { allow: true }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(admitted).toContain('trafficctl hooks/register.tsx')
})

test('register runs with the default settings and adds the bridge, tool, agent, command, graph, band and pane hooks', () => {
  const added: string[] = []
  const on = ((event: string) => {
    added.push(event)
  }) as unknown as On

  register(on, { approvalSeconds: 120, maxRunningSessions: 4, minFreeGb: 5 })

  expect(added).toEqual(['session.start', 'session.end', ...Array(4).fill('tool.run'), 'tool.call', 'tool.call', 'tool.offer', 'agent.spawn', 'agent.report', 'command.run',
    'turn.start', 'turn.complete', 'turn.step', 'ui.message', 'ui.render', 'tool.call', 'ui.render', 'ui.render'])
})
