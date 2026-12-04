// /trafficctl clear (finding 20): finished nodes leave the pane, so only live
// work shows. Finished is done, failed or stopped with no approval open, the
// node's whole subtree with it, so an ancestor of live work stays. Nothing leaves
// the graph, the history or the bridge: the pane hides the cleared ids while they
// are finished, and one that runs again shows while it runs. The ids are kept in
// $.state, which redraws the pane and outlives a reload, and in cleared.json in
// the session's state folder, which outlives a restart or resume of the session.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { Graph, GraphNode } from '../types'
import { bridgeFolders } from './bridge-client'
import { isFinished, readGraph } from './graph'

const cleared = atom({ plugin: 'trafficctl', key: 'cleared' } as const, [] as string[])
const FILE = 'cleared.json'

const quiet = (g: Graph, n: GraphNode): boolean => n.kind !== 'main' && isFinished(n.status) && !g.approvals.some((a) => a.nodeId === n.id)

/** The ids of nodes that pass `test`, each with its whole subtree. */
function subtrees(g: Graph, test: (n: GraphNode) => boolean): Set<string> {
  const kids = new Map<string, GraphNode[]>()
  for (const n of g.nodes) if (n.parentId !== undefined) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n])
  const found = new Set<string>()
  const visit = (n: GraphNode): boolean => {
    const all = (kids.get(n.id) ?? []).map(visit).every(Boolean) // every child is visited
    if (all && test(n)) found.add(n.id)
    return found.has(n.id)
  }
  for (const n of g.nodes) if (n.parentId === undefined || !g.nodes.some((p) => p.id === n.parentId)) visit(n)
  return found
}

/** What the pane draws: the graph without the cleared nodes that are still finished, nor those with an approval open. */
export function shownGraph(g: Graph, hidden: readonly string[]): Graph {
  const ids = new Set(hidden)
  const gone = subtrees(g, (n) => ids.has(n.id) && quiet(g, n))
  return gone.size === 0 ? g : { ...g, nodes: g.nodes.filter((n) => !gone.has(n.id)) }
}

/** The ids the pane hides now, for its render hook. */
export async function clearedIds($: EngineInterface): Promise<string[]> {
  return await read($, cleared)
}

/** /trafficctl clear: hides every finished subtree, and says how many nodes went. */
export async function clearFinished($: EngineInterface): Promise<string> {
  const before = await read($, cleared)
  const g = shownGraph(await readGraph($), before)
  const now = [...subtrees(g, (n) => quiet(g, n))]
  if (now.length === 0) return 'Nothing to clear: no finished node is shown.'
  const next = [...before, ...now]
  await update($, cleared, () => next)
  const { stateDir } = await bridgeFolders($)
  // The folder is the bridge's too, which keeps it private: made here, it is made so.
  if (!(await $.fs.exists(stateDir).catch(() => false))) await $.process.run(['mkdir', '-p', '-m', '700', stateDir.slice(0, stateDir.lastIndexOf('/')), stateDir])
  await $.fs.write(`${stateDir}/${FILE}`, JSON.stringify(next))
  return `Cleared ${now.length} finished node${now.length === 1 ? '' : 's'} from the pane. The history and the bridge keep them.`
}

/** At session.start: a new process takes up what this session cleared before; a reload still has it in state. */
export async function loadCleared($: EngineInterface): Promise<void> {
  if ((await read($, cleared)).length > 0) return
  const saved: unknown = await $.fs.read(`${(await bridgeFolders($)).stateDir}/${FILE}`).then((text) => JSON.parse(text) as unknown, () => [])
  if (Array.isArray(saved) && saved.length > 0) await update($, cleared, () => saved.filter((id): id is string => typeof id === 'string'))
}

/** At session.end: the next session starts with nothing cleared. */
export async function resetCleared($: EngineInterface): Promise<void> {
  await update($, cleared, () => [])
}
