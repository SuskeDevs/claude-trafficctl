import { expect, test } from 'claude-code/testing'
import type { GraphNode } from '../types'
import { escapeXml, iconPaths, iconSvg, SVG_LAYOUT, SVG_MAX, SVG_WIDEST, svgAlt, svgColumns, svgLayout, svgSize, svgSource } from './draw-svg'
import type { Flow, Icons } from './draw-svg'
import { layout, roomyLayout } from './layout'

/** A small XML check, as no parser is at hand here: tags nest and close, one root, attributes quoted once each, no bare & or <. */
function xmlProblem(src: string): string | undefined {
  const tag = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*="[^"<>]*")*)\s*(\/?)>/y
  const bareAmp = /&(?!(?:amp|lt|gt|quot|apos);)/
  const stack: string[] = []
  let roots = 0
  let at = 0
  while (at < src.length) {
    const lt = src.indexOf('<', at)
    const text = src.slice(at, lt < 0 ? src.length : lt)
    if (bareAmp.test(text)) return `a bare & in ${text}`
    if (stack.length === 0 && text.trim() !== '') return 'text outside the root'
    if (lt < 0) break
    tag.lastIndex = lt
    const m = tag.exec(src)
    if (m === null) return `a bad tag: ${src.slice(lt, lt + 60)}`
    const [, close, name = '', attrs = '', self] = m
    const pairs = [...attrs.matchAll(/([\w:.-]+)="([^"]*)"/g)]
    if (pairs.some(([, , value]) => bareAmp.test(value ?? '')) || new Set(pairs.map(([, key]) => key)).size !== pairs.length) return `bad attributes in <${name}>`
    if (close === '/' && stack.pop() !== name) return `</${name}> closes the wrong element`
    if (close !== '/' && stack.length === 0) roots += 1
    if (close !== '/' && self !== '/') stack.push(name)
    at = tag.lastIndex
  }
  return stack.length > 0 ? `<${stack.at(-1)}> is not closed` : roots === 1 ? undefined : `${roots} roots`
}

const node = (id: string, parentId: string | undefined, kind: GraphNode['kind'], status: GraphNode['status'], extra: Partial<GraphNode> = {}): GraphNode =>
  ({ id, parentId, kind, label: id, status, model: 'model-x', effort: 'high', startedAt: 0, approvals: 0, ...extra })
// The mockup's 9 nodes at the step where an approval is escalated.
const MOCKUP = [
  node('main', undefined, 'main', 'waiting'), node('planner', 'main', 'claude', 'done'), node('auth', 'main', 'claude', 'working'),
  node('rate', 'main', 'claude', 'waiting'), node('cx1', 'auth', 'codex', 'needs-approval', { approvals: 2 }),
  node('map', 'cx1', 'codex-sub', 'working', { role: 'explorer' }), node('tst', 'cx1', 'codex-sub', 'failed', { role: 'worker', model: undefined }),
  node('cx2', 'rate', 'codex', 'working'), node('bench', 'cx2', 'codex-sub', 'done', { role: 'worker' }),
]
const draw = (nodes: GraphNode[], columns = 200, selected?: string, flows: Flow[] = [], icons?: Icons) =>
  svgSource(layout(nodes, columns, SVG_LAYOUT), nodes, selected, flows, icons)
const groups = (src: string) => [...src.matchAll(/<g class="(node [^"]*)"/g)].map((m) => m[1])
const count = (src: string, part: string) => src.split(part).length - 1

test('the source parses as XML and holds one group, one title and one status dot per node, and an edge per child', () => {
  const src = draw(MOCKUP)
  expect(xmlProblem(src)).toBeUndefined()
  expect([groups(src).length, count(src, '<title>'), count(src, 'class="dot"'), count(src, '<path class="edge')]).toEqual([9, 9, 9, 8])
  expect(src).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" class="swarm" viewBox="-12 -12 \d+ \d+" width="\d+" height="\d+">/)
  // Nothing the engine refuses in a drawing: no links, comments, processing instructions, backslashes or control characters.
  expect(src).not.toMatch(/href|url\(|<!|<\?|\\|[\u0000-\u001f]/)
  expect(xmlProblem('<svg><g></svg>')).toBe('</svg> closes the wrong element')
  expect(xmlProblem('<svg><text>a & b</text></svg>')).toBe('a bare & in a & b')
})

test('labels, roles and activity are escaped, and control characters dropped', () => {
  const nasty = '<script>alert("x")</script> & \'q\'\u0007\nend'
  const src = draw([node('main', undefined, 'main', 'working', { label: nasty, activity: nasty, role: nasty })])
  expect(xmlProblem(src)).toBeUndefined()
  expect(src).not.toContain('<script')
  expect(src).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &apos;q&apos; end')
  expect(escapeXml('a<b>&"\'\u0000c')).toBe('a&lt;b&gt;&amp;&quot;&apos; c')
})

test('both colour schemes are carried, and reduced motion stops the animation', () => {
  const src = draw(MOCKUP)
  const dark = src.slice(src.indexOf('@media (prefers-color-scheme: dark)'))
  for (const light of ['#D77757', '#5769F7', '#966C1E', '#2C7A39']) expect(src).toContain(light)
  for (const shade of ['--claude:#D77757', '--codex:#B1B9F9', '--amber:#FFC107', '--ok:#4EBA65']) expect(dark).toContain(shade)
  expect(src).toContain('@media (prefers-reduced-motion: reduce){.dot,.edge{animation:none}.flow{display:none}}')
})

test('open approvals are marked with an amber outline, a badge with the count and an amber edge', () => {
  const src = draw(MOCKUP)
  expect(groups(src)).toContain('node k-codex s-needs-approval appr')
  expect(src).toContain('<g class="badge" transform="translate(138 2)"><circle r="10"/><text y="4">2</text></g>')
  expect(count(src, 'class="badge"')).toBe(1)
  expect(count(src, 'class="edge k-codex live appr"')).toBe(1)
  expect(svgAlt(MOCKUP)).toBe('Swarm graph of 9 nodes, 5 running, 2 approvals waiting')
})

test('kinds and states: Codex subagents dashed, working dots and edges move, finished nodes dimmed, the selected one ringed', () => {
  const src = draw(MOCKUP, 200, 'cx2')
  expect(groups(src)).toEqual([
    'node k-main s-waiting', 'node k-claude s-done end', 'node k-claude s-working', 'node k-codex s-needs-approval appr',
    'node k-codex s-working sub', 'node k-codex s-failed sub end', 'node k-claude s-waiting', 'node k-codex s-working', 'node k-codex s-done sub end',
  ])
  expect([count(src, 'class="ring"'), count(src, 'class="edge k-claude live"'), count(src, 'class="edge k-codex live"')]).toEqual([1, 1, 2])
  expect(src).toContain('<text class="meta" x="12" y="50">failed · worker</text>')
  // A restored session's mark, as the cards and the terminal's boxes show it.
  const gpt = { model: 'gpt-6', effort: undefined }
  const marked = [node('main', undefined, 'main', 'idle'), node('c1', 'main', 'codex', 'stopped', { mark: 'deleted', ...gpt }), node('c2', 'main', 'codex', 'done', { mark: 'archived', ...gpt })]
  expect([...svgSource(roomyLayout(marked, 200, SVG_LAYOUT, SVG_WIDEST), marked).matchAll(/<text class="meta"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['model-x High', 'stopped · deleted · GPT 6', 'archived · GPT 6'])
})

test('boxes widen from 18 to 28 cells while the tree fits; the label is cut after a word and the model is in words', () => {
  const width = (columns: number) => roomyLayout(MOCKUP, columns, SVG_LAYOUT, SVG_WIDEST).boxes[0]!.w
  expect([width(200), width(90), width(40)]).toEqual([28, 21, 18])
  const named = [node('main', undefined, 'main', 'working', { label: 'Plan two Codex workstreams', model: 'claude-fable-5-2' })]
  expect(draw(named)).toContain('>Plan two…</text><text class="meta" x="12" y="50">Fable 5.2 High</text>')
  // A label that is the Agent call's description shows the words after its colon; the hover title keeps it whole.
  const described = [node('main', undefined, 'main', 'working', { label: 'Workstream B: title case', task: 'Workstream B: title case' })]
  expect(draw(described)).toMatch(/<title>Workstream B: title case, main session: working; model-x High<\/title>.*>title case<\/text>/)
})

test('a hand-off dot travels its edge, backwards when it goes up; one with no edge between its ends is left out', () => {
  const flows: Flow[] = [{ from: 'cx1', to: 'auth', tone: 'amber' }, { from: 'main', to: 'rate', tone: 'claude' }, { from: 'main', to: 'map', tone: 'ok' }]
  const src = draw(MOCKUP, 200, undefined, flows)
  expect(xmlProblem(src)).toBeUndefined()
  const dots = [...src.matchAll(/<circle class="flow (fl-\w+)" r="4.5"><animateMotion ([^>]*)\/>/g)].map((m) => [m[1], m[2]?.includes('keyPoints="1;0"')])
  expect(dots).toEqual([['fl-amber', true], ['fl-claude', false]])
})

test('the indented mode draws elbows into each child; boxes never touch', () => {
  const src = draw(MOCKUP, 40)
  expect(xmlProblem(src)).toBeUndefined()
  expect(count(src, '<path class="edge')).toBe(8)
  for (const [, d] of src.matchAll(/<path class="edge[^"]*" d="([^"]*)"/g)) expect(d).toMatch(/^M[\d.]+ [\d.]+V[\d.]+Q[\d. ]+H[\d.]+$/)
  const ys = [...src.matchAll(/transform="translate\([\d.]+ ([\d.]+)\)"><title>/g)].map((m) => Number(m[1]))
  expect(ys).toEqual(MOCKUP.map((_, i) => i * 66 + 2))
})

const big = (total: number): GraphNode[] => Array.from({ length: total }, (_, i) => node(i === 0 ? 'main' : `n${i}`, i === 0 ? undefined : i < 8 ? 'main' : `n${(i % 7) + 1}`,
  i === 0 ? 'main' : i % 3 === 0 ? 'codex-sub' : 'claude', i % 4 === 0 ? 'working' : 'done',
  { label: `<${'a long label & more '.repeat(10)}${i}>`, activity: `"${'running a long command line '.repeat(20)}"`, role: 'r'.repeat(300), approvals: i % 9 === 0 ? 1 : 0 }))

test('60 nodes with long texts stay under the cap in full; past the cap the drawing goes lean, then says what it left out', () => {
  const sixty = draw(big(60), 400)
  expect([sixty.length <= SVG_MAX, groups(sixty).length, count(sixty, 'class="meta"'), xmlProblem(sixty)]).toEqual([true, 60, 60, undefined])
  const huge = draw(big(1500), 400)
  expect([huge.length <= SVG_MAX, xmlProblem(huge), count(huge, 'class="meta"')]).toEqual([true, undefined, 0])
  const drawn = groups(huge).length
  expect(drawn).toBeGreaterThan(100)
  expect(huge).toContain(`<text class="more" x="0" y="`)
  expect(huge).toContain(`>${1500 - drawn} more not drawn; the list below has every node</text>`)
})

test('an icon file is cut to its paths with drawing attributes only, and each node draws the icon of its kind before the label', () => {
  const file = '<svg viewBox="0 0 24 24" fill-rule="evenodd" onload="a()"><title>Mark</title><script>alert(1)</script><image href="data:x"/><use href="#a"/>' +
    '<path id="a" d="M1 2l3 4z" fill="url(#g)" onclick="b()" style="fill:red" clip-rule="evenodd"/><path d=\'M0 0h1\'/>' +
    '<path fill="#D97757" d="M5 5h1z" fill-rule="nonzero"></path><path d="M9 9L&#9;"/></svg>'
  expect(iconPaths(file)).toBe('<path d="M1 2l3 4z" clip-rule="evenodd" fill-rule="evenodd"/><path fill="#D97757" d="M5 5h1z" fill-rule="nonzero"/>')
  expect(iconPaths(`<svg><path d="${'M1 1'.repeat(600)}"/></svg>`)).toBe('')
  const icons: Icons = { main: '<path d="M0 0h24v24z"/>', claude: '<path d="M1 1h22v22z" fill="#D97757"/>', codex: '<path d="M2 2h20v20z"/>' }
  const src = draw(MOCKUP, 200, undefined, [], icons)
  expect(xmlProblem(src)).toBeUndefined()
  expect([count(src, '<svg class="ic ic-main"'), count(src, '<svg class="ic ic-claude"'), count(src, '<svg class="ic ic-codex"')]).toEqual([1, 3, 5])
  expect(src).toContain('<svg class="ic ic-codex" x="10" y="11" width="17" height="17" viewBox="0 0 24 24"><path d="M2 2h20v20z"/></svg><text class="lbl" x="34" y="25">cx1</text>')
  expect(src).toContain('.ic{fill:currentColor;color:var(--fg)}.ic-main{color:var(--claude)}')
  expect(src).not.toMatch(/href|url\(/)
  expect(draw(MOCKUP)).toContain('<text class="lbl" x="12" y="25">cx1</text>')
  // A list row's icon: 16 pixels, the same paths, nothing that changes between redraws.
  expect(iconSvg(icons.codex, 'codex')).toBe(iconSvg('<path d="M2 2h20v20z"/>', 'codex'))
  expect(iconSvg(icons.codex, 'codex')).toMatch(/^<svg [^>]*viewBox="0 0 24 24" width="16" height="16"><style>.*<\/style><g class="ic ic-codex"><path d="M2 2h20v20z"\/><\/g><\/svg>$/)
  expect(iconSvg('', 'main')).toBe('')
})

test('the source holds only what is drawn: the same graph and hand-offs give the same string, tokens, activity and times change nothing', () => {
  const flows: Flow[] = [{ from: 'main', to: 'auth', tone: 'claude' }]
  const src = draw(MOCKUP, 200, 'cx1', flows)
  expect(draw(MOCKUP.map((n) => ({ ...n })), 200, 'cx1', [...flows])).toBe(src)
  const busy = MOCKUP.map((n) => ({ ...n, tokens: 12_345, contextWindow: 200_000, activity: 'running npm test', startedAt: 5, endedAt: 9, cwd: '/x' }))
  expect(draw(busy, 200, 'cx1', flows)).toBe(src)
  expect([draw(MOCKUP, 200, 'cx1') === src, draw(MOCKUP.map((n) => ({ ...n, status: 'done' as const })), 200, 'cx1', flows) === src]).toEqual([false, false])
})

test('15 px bold labels over a 12.5 px line; the size is in CSS pixels, at the drawing size, scaled down only past the pane', () => {
  const src = draw(MOCKUP)
  expect(src).toContain('.lbl{font-size:15px;font-weight:700;fill:var(--fg)}.meta,.more{font:12.5px ')
  expect(src).toMatch(/^<svg [^>]*viewBox="-12 -12 648 420" width="648" height="420">/)
  expect([svgSize(src, 200), svgSize(src, 48)]).toEqual([{ width: 648, height: 420 }, { width: 360, height: 233 }])
  // About 48 code-font cells across a 380 pixel side panel: two leaves keep the tree at full size, four go indented.
  const two = MOCKUP.slice(0, 3) // main, and planner and auth under it
  const tree = svgLayout(two, 48)
  expect([svgColumns(48), tree.mode, tree.boxes[1]?.w, svgSize(svgSource(tree, two), 48).width]).toEqual([42, 'tree', 20, 360])
  const nine = svgLayout(MOCKUP, 48) // three levels of indent leave 30 columns, so the widest boxes
  expect([nine.mode, nine.boxes[0]?.w, nine.columns, svgSize(svgSource(nine, MOCKUP), 48).width]).toEqual(['indented', 28, 40, 344])
})

// iconPaths makes the shipped files 254 (Claude Code), 1,546 (Claude) and 1,517 (OpenAI) characters long.
const sized = (length: number) => `<path d="${'0'.repeat(length - 12)}"/>`

test('with icons as long as the shipped ones, 60 nodes are all drawn under the cap: in full with short texts, lean with the longest', () => {
  const icons: Icons = { main: sized(254), claude: sized(1546), codex: sized(1517) }
  const plain = big(60).map((n) => ({ ...n, label: n.id, activity: 'running npm test in the repo', role: undefined, approvals: 0 }))
  for (const [nodes, full] of [[plain, true], [big(60), false]] as const) {
    const src = draw(nodes, 400, undefined, [], icons)
    expect([src.length <= SVG_MAX, groups(src).length, count(src, '<svg class="ic '), src.includes('class="meta"'), xmlProblem(src)]).toEqual([true, 60, 60, full, undefined])
  }
})

test('a fold node is drawn as a group: a dashed dim outline and its label, with no icon, status dot or second line', () => {
  const icons: Icons = { main: '<path d="M0 0h24v24z"/>', claude: '<path d="M1 1h22v22z"/>', codex: '<path d="M2 2h20v20z"/>' }
  const nodes = [node('main', undefined, 'main', 'working'), node('fold:main', 'main', 'fold', 'done', { label: '+12 finished', model: undefined, effort: undefined })]
  const src = draw(nodes, 200, 'fold:main', [], icons)
  expect(xmlProblem(src)).toBeUndefined()
  expect(groups(src)).toEqual(['node k-main s-working', 'node fold'])
  const fold = src.slice(src.indexOf('<g class="node fold"'))
  expect([count(fold, 'class="dot"'), count(fold, 'class="ic'), count(fold, 'class="meta"'), count(fold, 'class="ring"')]).toEqual([0, 0, 0, 1])
  expect(fold).toContain('<title>+12 finished, folded finished nodes</title>')
  expect(fold).toMatch(/<text class="lbl" x="12" y="[\d.]+">\+12 finished<\/text><\/g>/)
  expect(src).toContain('.fold .box{fill:none;stroke:var(--line);stroke-dasharray:3 3}')
})
