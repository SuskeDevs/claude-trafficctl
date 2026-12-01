// The band above the prompt (plan 11.5): one row on every surface saying what
// the swarm is doing, from the graph. Nothing while main is alone, or while a
// survey holds the band. Too wide for the band, it keeps only the counts.

import type { On, ThemeKey } from 'claude-code'
import type { Graph } from '../types'
import { isLive, noteBand, readGraph } from './graph'

export type BandPart = { text: string; color: ThemeKey }

/** The row's parts, each with its theme key; undefined when nothing is drawn. */
export function bandParts(g: Graph, columns: number): BandPart[] | undefined {
  if (g.nodes.length <= 1) return undefined
  let claude = 0
  let codex = 0
  for (const n of g.nodes) {
    if (!isLive(n.status)) continue
    if (n.kind === 'claude' || n.kind === 'workflow') claude += 1
    if (n.kind === 'codex' || n.kind === 'codex-sub') codex += 1
  }
  const approvals = g.approvals.length
  if (claude + codex + approvals === 0) return [{ text: columns >= 32 ? 'swarm: all done, nothing running' : 'swarm: done', color: 'inactive' }]
  // Full: "swarm: 2 Claude, 3 Codex working, 1 approval waiting". Narrow: "2 Claude, 3 Codex, 1 approval".
  const build = (narrow: boolean): BandPart[] => {
    const parts: BandPart[] = narrow ? [] : [{ text: 'swarm: ', color: 'inactive' }]
    const add = (part: BandPart) => parts.push(...(parts.length > (narrow ? 0 : 1) ? [{ text: ', ', color: 'inactive' as const }] : []), part)
    if (claude > 0) add({ text: `${claude} Claude`, color: 'claude' })
    if (codex > 0) add({ text: `${codex} Codex`, color: 'suggestion' })
    if (claude + codex > 0 && !narrow) parts.push({ text: ' working', color: 'inactive' })
    if (approvals > 0) add({ text: `${approvals} approval${approvals === 1 ? '' : 's'}${narrow ? '' : ' waiting'}`, color: 'warning' })
    return parts
  }
  const full = build(false)
  return full.map((part) => part.text).join('').length <= columns ? full : build(true)
}

export function addBandHook(on: On): void {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const parts = e.props.hasSurvey ? undefined : bandParts(await readGraph($), e.props.bodyColumns)
    noteBand(parts !== undefined) // the agent-list poll and the graph's writes go faster while the band shows

    if (parts === undefined) {
      return next(e)
    }

    const { Text } = $.ui.resolve(e)

    return (
      <Text wrap="truncate-end">
        {parts.map((part) => (
          <Text color={part.color}>{part.text}</Text>
        ))}
      </Text>
    )
  })
}
