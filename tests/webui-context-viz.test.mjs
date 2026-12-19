// Focused regression tests for WebUI context composition + trend visualization (host pure logic/cache/status + client render).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Isolate the host module against a temp state directory before importing it (STATE_DIR is module-level).
const root = mkdtempSync(join(tmpdir(), 'rcs-webui-viz-'))
const state = join(root, 'state')
const inj = join(state, '.ctxinjector')
mkdirSync(join(inj, 'last-fold'), { recursive: true })
mkdirSync(join(inj, 'fold-index'), { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
process.env.DSH_HOME = root
process.env.DSH_MEMORY_DB = join(root, 'memory.sqlite')
const mod = await import(pathToFileURL(join(ROOT, 'contextinjector-webui', 'lib', 'index.mjs')).href + '?viztest=' + Date.now())
const { classifyTranscript, buildContextViz, parseFoldIndex, createContextVizReader } = mod

const synthetic = [
  '[ROUND] 1',
  '[U] hello',
  'second line',
  '[A] answer',
  '[R] why',
  '[T] ok|value',
  '[C] catalog',
  '[N] notice',
  '[V] relay',
  '[Z] unknown',
].join('\n')

test('classifyTranscript: synthetic rows, continuation inheritance and exact totals', () => {
  assert.equal(synthetic.length, 108)
  const c = classifyTranscript(synthetic)
  assert.equal(c.totalBytes, synthetic.length)
  assert.deepEqual(c.categories, { user: 22, assistant: 19, tools: 13, injected: 33, other: 21 })
  assert.deepEqual(c.rows, { user: 1, assistant: 2, tools: 1, injected: 3, other: 2 })
  assert.deepEqual(c.lines, { user: 2, assistant: 2, tools: 1, injected: 3, other: 2 })
  assert.equal(c.rowCount, 9)
  assert.equal(c.lineCount, 10)
  // Every UTF-16 code unit (including newline separators) is assigned exactly once.
  assert.equal(Object.values(c.categories).reduce((a, n) => a + n, 0), synthetic.length)
  assert.deepEqual(c.rounds.map((r) => r.round), [1])
  assert.equal(c.rounds[0].bytes, 108)
  assert.equal(c.rounds[0].cumulativeBytes, 108)
})

test('classifyTranscript: per-round increments and cumulative stacks sum to final transcript', () => {
  const text = '[ROUND] 1\n[U] hi\n[ROUND] 2\n[A] yo\n[T] z'
  const c = classifyTranscript(text)
  assert.equal(c.totalBytes, 39)
  assert.deepEqual(c.categories, { user: 7, assistant: 7, tools: 5, injected: 0, other: 20 })
  assert.equal(c.rounds.length, 2)
  assert.deepEqual(c.rounds[0], { round: 1, bytes: 17, categories: { user: 7, assistant: 0, tools: 0, injected: 0, other: 10 }, cumulativeBytes: 17, cumulative: { user: 7, assistant: 0, tools: 0, injected: 0, other: 10 } })
  assert.deepEqual(c.rounds[1], { round: 2, bytes: 22, categories: { user: 0, assistant: 7, tools: 5, injected: 0, other: 10 }, cumulativeBytes: 39, cumulative: { user: 7, assistant: 7, tools: 5, injected: 0, other: 20 } })
  const finalStack = Object.values(c.rounds[1].cumulative).reduce((a, n) => a + n, 0)
  assert.equal(finalStack, c.totalBytes)
  // Empty and no-ROUND legacy snippets never throw and stay exact.
  assert.deepEqual(classifyTranscript(''), { totalBytes: 0, categories: { user: 0, assistant: 0, tools: 0, injected: 0, other: 0 }, rows: { user: 0, assistant: 0, tools: 0, injected: 0, other: 0 }, lines: { user: 0, assistant: 0, tools: 0, injected: 0, other: 0 }, rounds: [], rowCount: 0, lineCount: 0 })
  const legacy = classifyTranscript('[U] old no round')
  assert.equal(legacy.totalBytes, 16)
  assert.equal(legacy.rounds[0].round, null)
  assert.equal(legacy.rounds[0].cumulativeBytes, 16)
})

const blockedBudget = {
  status: 'blocked-over-budget', budgetBytes: 400000, keepRounds: 2, beforeBytes: 532667, afterBytes: 532667,
  savedBytes: 0, shortfall: 132667, degraded: 0, degradedRows: [],
  blocked: [{ line: 4, round: 1, reason: 'raw-unavailable', error: 'bad-seq' }, { line: 6, round: 1, reason: 'already-cold' }],
  blockedCounts: { 'raw-unavailable': 617, 'already-cold': 158, 'raw-truncated': 123, 'business-failure': 37, 'raw-coverage:outline': 6, 'non-ok': 41 },
  monotonic: 'controlled-rewrite',
}
const fullFold = {
  t: 123456789, round: 34, liveBytes: 515283, transcriptBytes: synthetic.length, transcriptBudget: blockedBudget,
  afterNodes: [
    { role: 'system', src: 'system-prompt', bytes: 24586 },
    { role: 'user', src: 'compact-checkpoint', bytes: synthetic.length + 10 },
    { role: 'user', src: 'plugin:MEMORY', bytes: 9999 }, // not system/head and not in transcript classification
  ],
  full: synthetic,
}

test('buildContextViz: categories + system/head, percentages, budget and blocked aggregates', () => {
  const viz = buildContextViz(fullFold, '', { sessionId: 'session-abc' })
  assert.equal(viz.available, true)
  assert.equal(viz.scopeLabel, '上次折叠后')
  assert.equal(viz.sessionId, 'abc')
  assert.equal(viz.composition.label, '上次折叠后')
  assert.equal(viz.composition.transcriptBytes, 108)
  assert.equal(viz.composition.systemBytes, 24586)
  assert.equal(viz.composition.systemPromptNodes, 1)
  assert.equal(viz.composition.totalBytes, 24694)
  const by = Object.fromEntries(viz.composition.categories.map((c) => [c.key, c]))
  assert.deepEqual(Object.keys(by), ['user', 'assistant', 'tools', 'injected', 'other', 'system'])
  assert.equal(by.user.bytes, 22); assert.equal(by.assistant.bytes, 19); assert.equal(by.tools.bytes, 13); assert.equal(by.injected.bytes, 33); assert.equal(by.other.bytes, 21); assert.equal(by.system.bytes, 24586)
  assert.deepEqual(by.user, { key: 'user', label: '用户 [U]', bytes: 22, percent: Number((100 * 22 / 24694).toFixed(2)) })
  const pctSum = viz.composition.categories.reduce((a, c) => a + c.percent, 0)
  assert.ok(Math.abs(pctSum - 100) < 0.03, 'rounded percentages sum to ~100: ' + pctSum)
  assert.equal(viz.composition.categories.reduce((a, c) => a + c.bytes, 0), viz.composition.totalBytes)
  assert.equal(viz.rounds[0].cumulativeBytes, synthetic.length)
  assert.equal(viz.budgetSource, 'last-fold')
  assert.equal(viz.budget.status, 'blocked-over-budget')
  assert.equal(viz.budget.budgetBytes, 400000)
  assert.equal(viz.budget.savedBytes, 0)
  assert.equal(viz.budget.shortfall, 132667)
  assert.equal(viz.budget.degradedCount, 0)
  assert.equal(viz.budget.blockedRowsStored, 2)
  assert.equal(viz.budget.blockedHitTotal, 982)
  assert.equal(viz.budget.blockedTop[0].reason, 'raw-unavailable')
  assert.equal(viz.budget.blockedTop[0].count, 617)
  assert.equal(viz.budget.blockedTop[1].reason, 'already-cold')
})

test('buildContextViz: safe-partial degraded counts/top rounds and afterNodes fallbacks', () => {
  const safe = {
    ...fullFold,
    transcriptBudget: {
      status: 'safe-partial', budgetBytes: 400000, beforeBytes: 420000, afterBytes: 399500, savedBytes: 20500, shortfall: 500,
      degraded: 3, degradedRows: [{ round: 2, savedBytes: 100 }, { round: 1, savedBytes: 30 }, { round: 1, savedBytes: 20 }],
      blocked: [{ reason: 'non-ok' }, { reason: 'raw-truncated' }, { reason: 'non-ok' }], blockedCounts: { 'non-ok': 2, 'raw-truncated': 1 },
    },
    afterNodes: [{ src: 'system-prompt', bytes: 500 }, { role: 'system', bytes: 100 }, { role: 'user', src: 'compact-checkpoint', bytes: 99999 }],
  }
  const viz = buildContextViz(safe, '')
  assert.equal(viz.composition.systemBytes, 600)
  assert.equal(viz.budget.status, 'safe-partial')
  assert.equal(viz.budget.degradedCount, 3)
  assert.equal(viz.budget.degradedSavedBytes, 150)
  assert.deepEqual(viz.budget.degradedTopRounds, [{ round: 2, count: 1, savedBytes: 100 }, { round: 1, count: 2, savedBytes: 50 }])
  assert.equal(viz.budget.blockedRowsStored, 3)
  assert.equal(viz.budget.blockedHitTotal, 3)
  assert.equal(viz.budget.blockedTop[0].count, 2)
  const noAfter = buildContextViz({ ...fullFold, afterNodes: null }, '')
  assert.equal(noAfter.composition.systemBytes, 0)
  assert.equal(noAfter.composition.totalBytes, synthetic.length)
})

test('buildContextViz: empty, missing-full, legacy and malformed inputs degrade safely', () => {
  const none = buildContextViz(null, '')
  assert.equal(none.available, false); assert.equal(none.reason, 'no-last-fold'); assert.equal(none.composition, null); assert.deepEqual(none.rounds, []); assert.deepEqual(none.foldHistory, []); assert.equal(none.budget, null)
  const invalid = buildContextViz(null, '', { lastFoldState: 'invalid' })
  assert.equal(invalid.reason, 'invalid-last-fold')
  const noFull = buildContextViz({ t: 1, round: 2, preview: '[U] only preview' }, '')
  assert.equal(noFull.available, false); assert.equal(noFull.reason, 'missing-full'); assert.equal(noFull.composition, null)
  const legacy = buildContextViz({ t: 1, round: 2, full: '[U] old no round' }, '')
  assert.equal(legacy.available, true); assert.equal(legacy.budget, null); assert.equal(legacy.composition.systemBytes, 0); assert.equal(legacy.composition.totalBytes, 16)
  assert.equal(buildContextViz('garbage', '').available, false)
})

const histLines = [
  JSON.stringify({ t: 1000, foldSeq: 10, raw: 100, appended: 20, bytes: { shadowed: 100, transcript: 20 }, live: 40, budget: { status: 'met', budgetBytes: 400000, beforeBytes: 20, afterBytes: 20, savedBytes: 0, shortfall: 0, degradedRows: [], blocked: [] } }),
  'not-json-line',
  JSON.stringify({ t: 2000, foldSeq: 30, raw: 500, appended: 50, bytes: { shadowed: 500, transcript: 70 }, live: 120, trigger: 'turn-end', budget: { status: 'safe-partial', budgetBytes: 400000, beforeBytes: 500000, afterBytes: 479500, savedBytes: 20500, shortfall: 79500, degradedRows: [{ round: 1, savedBytes: 100 }, { round: 1, savedBytes: 50 }, { round: 2, savedBytes: 200 }], blocked: [{ reason: 'raw-truncated' }], blockedCounts: { 'raw-truncated': 3, 'non-ok': 1 } } }),
  JSON.stringify({ t: 3000, foldSeq: 50, raw: 400, appended: 40, bytes: { shadowed: 400, transcript: 80 }, live: 130 }),
]

test('parseFoldIndex: valid JSONL normalized, invalid lines ignored, missing budget stays null', () => {
  const h = parseFoldIndex(histLines.join('\n'))
  assert.equal(h.length, 3)
  assert.deepEqual(h.map((r) => r.i), [1, 2, 3])
  assert.deepEqual(h.map((r) => r.foldSeq), [10, 30, 50])
  assert.deepEqual(h.map((r) => r.transcriptBytes), [20, 70, 80])
  assert.deepEqual(h.map((r) => r.liveBytes), [40, 120, 130])
  assert.deepEqual(h.map((r) => r.rawBytes), [100, 500, 400])
  assert.deepEqual(h.map((r) => r.savedBytes), [0, 20500, null])
  assert.deepEqual(h.map((r) => r.budgetStatus), ['met', 'safe-partial', null])
  assert.equal(h[1].trigger, 'turn-end')
  assert.equal(h[1].budget.degradedCount, 3)
  assert.equal(h[1].budget.degradedTopRounds[0].round, 2)
  assert.equal(h[1].budget.blockedHitTotal, 4)
  assert.equal(h[2].budget, null)
  assert.deepEqual(parseFoldIndex(''), [])
  assert.deepEqual(parseFoldIndex(null), [])
})

test('buildContextViz: budget falls back to latest known fold-index budget when last-fold has no budget field', () => {
  const lf = { t: 3000, round: 3, full: synthetic }
  const viz = buildContextViz(lf, histLines.slice(0, 3).join('\n'))
  assert.equal(viz.budgetSource, 'fold-index')
  assert.equal(viz.budget.status, 'safe-partial')
  assert.equal(viz.budget.savedBytes, 20500)
  assert.equal(viz.foldHistory.length, 2)
  const none = buildContextViz(lf, histLines.join('\n'))
  // A legacy final row without budget does not hide the latest known budget from earlier rows.
  assert.equal(none.budget.status, 'safe-partial')
  assert.equal(none.foldHistory.length, 3)
  const legacyOnly = JSON.stringify({ t: 3000, foldSeq: 50, raw: 400, appended: 40, bytes: { shadowed: 400, transcript: 80 }, live: 130 })
  const allLegacy = buildContextViz(lf, legacyOnly)
  assert.equal(allLegacy.budget, null)
})

test('createContextVizReader: mtime/size-keyed cache hit, content change invalidation, mtime-only invalidation, fold-index invalidation', () => {
  const dir = join(root, 'cache-state')
  const lfDir = join(dir, '.ctxinjector', 'last-fold'), fiDir = join(dir, '.ctxinjector', 'fold-index')
  mkdirSync(lfDir, { recursive: true }); mkdirSync(fiDir, { recursive: true })
  const lfPath = join(lfDir, 'abc.json'), fiPath = join(fiDir, 'abc.jsonl')
  writeFileSync(lfPath, JSON.stringify(fullFold), 'utf8')
  writeFileSync(fiPath, histLines[0] + '\n', 'utf8')
  const reader = createContextVizReader({ stateDir: dir })
  const a = reader.read('session-abc')
  assert.equal(a.available, true); assert.equal(a.foldHistory.length, 1)
  let s = reader.stats()
  assert.deepEqual([s.hits, s.misses, s.lastFoldParses, s.foldIndexParses], [0, 1, 1, 1])
  const b = reader.read('abc') // normalization maps to same session/cache key
  assert.equal(b, a)
  s = reader.stats()
  assert.deepEqual([s.hits, s.misses, s.lastFoldParses, s.foldIndexParses], [1, 1, 1, 1])

  // size change invalidates last-fold cache and reparses bounds.
  writeFileSync(lfPath, JSON.stringify({ ...fullFold, round: 35, preview: 'changed' }), 'utf8')
  const c = reader.read('abc')
  assert.notEqual(c, a); assert.equal(c.source.round, 35)
  s = reader.stats()
  assert.deepEqual([s.hits, s.misses, s.lastFoldParses, s.foldIndexParses], [1, 2, 2, 2])

  // mtime-only change with identical bytes/size still invalidates (key includes mtimeMs).
  const mt = new Date(Date.now() + 60000)
  utimesSync(lfPath, mt, mt)
  const d = reader.read('abc')
  assert.notEqual(d, c)
  s = reader.stats()
  assert.deepEqual([s.hits, s.misses, s.lastFoldParses, s.foldIndexParses], [1, 3, 3, 3])

  // fold-index-only append must refresh history too.
  appendFileSync(fiPath, histLines[2] + '\n', 'utf8')
  const e = reader.read('abc')
  assert.equal(e.foldHistory.length, 2)
  s = reader.stats()
  assert.deepEqual([s.hits, s.misses, s.lastFoldParses, s.foldIndexParses], [1, 4, 4, 4])

  // Missing session is safely unavailable and does not parse anything.
  const miss = reader.read('no-such-session')
  assert.equal(miss.available, false); assert.equal(miss.reason, 'no-last-fold')
  s = reader.stats()
  assert.equal(s.lastFoldParses, 4)
  assert.equal(s.misses, 5)
  assert.equal(s.hits, 1)
})

test('GET /api/context-inject/status: additive contextViz/foldHistory fields and legacy API compatibility', async () => {
  const bare = 'statusfixture'
  writeFileSync(join(inj, 'last-fold', bare + '.json'), JSON.stringify({ ...fullFold, plugin: 'v1.10.78 test', mode: 'off', trigger: 'turn-end' }), 'utf8')
  writeFileSync(join(inj, 'fold-index', bare + '.jsonl'), histLines.join('\n') + '\n', 'utf8')
  writeFileSync(join(state, 'control.json'), JSON.stringify({ enabled: true, sessions: ['session-' + bare], sessionModes: { ['session-' + bare]: 'off' }, transcriptBudgetBytes: 400000, segments: false }), 'utf8')
  const routes = []
  mod.default.apply({ webServer: { register(h) { routes.push(h); return () => {} } }, effect(fn) { fn() } })
  const route = routes.find((r) => r.path === '/api/context-inject/status')
  assert.ok(route, 'status route registered')
  const call = (url) => new Promise((resolve) => {
    const req = Readable.from([])
    req.method = 'GET'; req.url = url; req.headers = { host: '127.0.0.1:8080' }
    const res = { code: 0, writeHead(c) { this.code = c }, end(buf) { resolve({ code: this.code, body: JSON.parse(String(buf)) }) } }
    route.handler(req, res)
  })
  const r1 = await call('/api/context-inject/status?sessionId=session-' + bare)
  assert.equal(r1.code, 200)
  assert.equal(r1.body.control.enabled, true)
  assert.equal(r1.body.lastFoldPerSession, true)
  assert.equal(r1.body.lastFold.round, 34)
  assert.equal(r1.body.lastFold.full, synthetic)
  assert.equal(r1.body.ivr, null)
  assert.equal(r1.body.contextViz.available, true)
  assert.equal(r1.body.contextViz.composition.totalBytes, 24694)
  assert.equal(r1.body.contextViz.budget.status, 'blocked-over-budget')
  assert.equal(r1.body.contextViz.budget.blockedTop[0].reason, 'raw-unavailable')
  assert.equal(r1.body.contextViz.foldHistory.length, 3)
  assert.equal(r1.body.foldHistory.length, 3)
  assert.deepEqual(r1.body.foldHistory.map((x) => x.budgetStatus), ['met', 'safe-partial', null])
  assert.equal(r1.body.foldHistory[1].rawBytes, 500)
  assert.equal(r1.body.foldHistory[1].savedBytes, 20500)
  // second poll: same serialized additive view (served from cache), old fields intact.
  const r2 = await call('/api/context-inject/status?sessionId=' + bare)
  assert.deepEqual(r2.body.contextViz, r1.body.contextViz)
  assert.deepEqual(r2.body.foldHistory, r1.body.foldHistory)
  // global/no-sid call must not expose a per-session composition from the global fallback.
  const rg = await call('/api/context-inject/status')
  assert.equal(rg.code, 200); assert.equal(rg.body.contextViz, null); assert.equal(rg.body.foldHistory, null)
  // unknown session is unavailable, not an exception.
  const rx = await call('/api/context-inject/status?sessionId=session-ghost')
  assert.equal(rx.body.contextViz.available, false); assert.equal(rx.body.contextViz.reason, 'no-last-fold')
  // missing per-sid last-fold still preserves old compatibility: fallback global marker + lastFoldPerSession false.
  writeFileSync(join(state, 'last-fold.json'), JSON.stringify({ round: 9, full: '[U] global fallback', trigger: 'turn-end' }), 'utf8')
  const rf = await call('/api/context-inject/status?sessionId=session-ghost')
  assert.equal(rf.body.lastFoldPerSession, false)
  assert.equal(rf.body.lastFold.round, 9)
  assert.equal(rf.body.contextViz.available, false)
})

// ===== Client render tests with a minimal deterministic fake React (same style as memory-webui-render.test.mjs) =====
let seed = [], hook = 0
const fakeReact = {
  Component: class Component { constructor(props) { this.props = props || {}; this.state = {} } setState(s) { this.state = { ...this.state, ...s } } },
  useState(init) { const i = hook++; if (!(i in seed)) seed[i] = typeof init === 'function' ? init() : init; return [seed[i], (v) => { seed[i] = typeof v === 'function' ? v(seed[i]) : v }] },
  useEffect() {}, useRef(v) { return { current: v } },
  createElement(type, props) { const children = Array.prototype.slice.call(arguments, 2).flat(Infinity); return { type, props: props || {}, children } },
}
let client = null
globalThis.window = { __ModuleLoader__: { load({ factory }) { client = factory((name) => (name === 'react' ? fakeReact : undefined)) } } }
await import(pathToFileURL(join(ROOT, 'contextinjector-webui', 'lib', 'client.js')).href + '?viz-render-test=' + Date.now())
const T = client.__test
function walk(n, out = []) { if (n === null || n === undefined || typeof n === 'boolean') return out; if (typeof n === 'string' || typeof n === 'number') { out.push(String(n)); return out } if (Array.isArray(n)) { for (const x of n) walk(x, out); return out } if (n.children) walk(n.children, out); return out }
function nodes(n, pred, out = []) { if (!n || typeof n !== 'object') return out; if (Array.isArray(n)) { for (const x of n) nodes(x, pred, out); return out } if (pred(n)) out.push(n); if (n.children) nodes(n.children, pred, out); return out }
function renderViz(props) { seed = []; hook = 0; return T.ContextVizSection(props) }

const renderedViz = buildContextViz(fullFold, histLines.join('\n'), { sessionId: 'session-abc' })
// Make last history status blocked so marker for latest fold is visible in client fixture.
renderedViz.foldHistory[2].budgetStatus = 'blocked-over-budget'
renderedViz.foldHistory[2].budgetBytes = 400000
renderedViz.foldHistory[1].budgetStatus = 'safe-partial'

test('client ContextVizSection: composition bar, legend, totals, blocked pill and round trend render', () => {
  const tree = renderViz({ viz: renderedViz })
  const text = walk(tree).join(' ').replace(/\s+/g, ' ')
  assert.ok(text.includes('上下文构成'))
  assert.ok(text.includes('上次折叠后'))
  assert.ok(text.includes('构成合计 24,694 B'))
  assert.ok(text.includes('转录 108 B'))
  assert.ok(text.includes('预算 400,000 B'))
  assert.ok(text.includes('blocked-over-budget'))
  assert.ok(text.includes('blocked 2 行 / 命中 982 次'))
  assert.ok(text.includes('raw-unavailable ×617'))
  assert.ok(text.includes('already-cold ×158'))
  assert.ok(text.includes('降级 0 行'))
  assert.ok(text.includes('系统提示 / 头部'))
  assert.ok(text.includes('目录 / 通知 / 回传 [C]/[N]/[V]'))
  const pills = nodes(tree, (n) => String(n.props.className || '').includes('ci-vpill ci-vpill-blocked-over-budget'))
  assert.equal(pills.length, 1)
  const segs = nodes(tree, (n) => String(n.props.className || '').includes('ci-vizseg'))
  assert.equal(segs.length, 6)
  const widthSum = segs.reduce((a, n) => a + parseFloat(n.props.style.width), 0)
  assert.ok(Math.abs(widthSum - 100) < 0.02, 'segments widths sum to 100: ' + widthSum)
  const legend = nodes(tree, (n) => String(n.props.className || '') === 'ci-vrow')
  assert.equal(legend.length, 6)
	const legendText = walk(legend).join(' ')
	assert.ok(legendText.includes('助手 / 推理 [A]/[R]'))
	assert.ok(legendText.includes('工具结果 / 工具组 [T]/[Tgroup]')) // Tgroup shares the existing tools hue; legend names both row kinds.
	assert.ok(legendText.includes('99.6%')) // system prompt 24586 / 24694 ≈ 99.6% dominates the tiny synthetic transcript
  assert.ok(legendText.includes('0.1%')) // user 22 / 24694 rounds to 0.1%
  const tabs = nodes(tree, (n) => n.type === 'button' && String(n.props.role || '') === 'tab')
  assert.deepEqual(tabs.map((b) => walk(b).join('')), ['按轮次', '按折叠'])
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[1].props['aria-selected'], false)
  const cols = nodes(tree, (n) => String(n.props.className || '') === 'ci-vcol')
  assert.equal(cols.length, 1) // synthetic transcript has one ROUND
  assert.equal(nodes(cols[0], (n) => String(n.props.className || '').includes('ci-vseg')).length, 5)
  assert.ok(walk(cols[0]).join(' ').includes('1'))
})

test('client ContextVizSection: fold trend shows transcript/live/raw/saved, budget line and status markers', () => {
  const tree = renderViz({ viz: renderedViz, initialMode: 'folds' })
  const text = walk(tree).join(' ').replace(/\s+/g, ' ')
  assert.ok(text.includes('按折叠'))
  assert.ok(text.includes('fold-index 共 3 折'))
  assert.ok(text.includes('transcript 转录'))
  assert.ok(text.includes('live 实占'))
  assert.ok(text.includes('raw 原始输入'))
  assert.ok(text.includes('saved 预算节省'))
  assert.ok(text.includes('预算 390.6KB'))
  assert.ok(text.includes('● met'))
  assert.ok(text.includes('◐ safe-partial'))
  assert.ok(text.includes('■ blocked'))
  const line = nodes(tree, (n) => String(n.props.className || '') === 'ci-vbudline')
  assert.equal(line.length, 1)
  assert.ok(parseFloat(line[0].props.style.bottom) > 0)
  const groups = nodes(tree, (n) => String(n.props.className || '') === 'ci-vfgroup')
  assert.equal(groups.length, 3)
  assert.ok(groups[2].props.title.includes('预算状态 blocked-over-budget'))
  const bars = nodes(tree, (n) => String(n.props.className || '').includes('ci-vfbar'))
  assert.ok(bars.length > 0)
  assert.ok(nodes(tree, (n) => String(n.props.className || '').includes('ci-vmark-blocked-over-budget')).length === 1)
  const tabs = nodes(tree, (n) => n.type === 'button' && String(n.props.role || '') === 'tab')
  assert.equal(tabs[1].props['aria-selected'], true)
})

test('client ContextVizSection: empty/legacy/missing-data states never throw and label fallback clearly', () => {
  const noProp = renderViz({})
  assert.ok(walk(noProp).join(' ').includes('尚无上下文构成数据'))
  const none = renderViz({ viz: buildContextViz(null, '') })
  assert.ok(walk(none).join(' ').includes('本会话尚无折叠记录'))
  const missingFull = renderViz({ viz: buildContextViz({ t: 1, round: 1, preview: 'old only' }, '') })
  assert.ok(walk(missingFull).join(' ').includes('旧记录缺少完整转录 full'))
  const legacy = renderViz({ viz: renderVizLegacy() })
  const lt = walk(legacy).join(' ').replace(/\s+/g, ' ')
  assert.ok(lt.includes('预算未记录'))
  assert.ok(lt.includes('旧折叠记录没有预算字段'))
  assert.ok(lt.includes('用户 [U]')) // only categories with bytes >0 appear in the legend
  // Empty fold history in folds mode shows an empty-state note.
  const noHist = renderViz({ viz: { ...renderedViz, foldHistory: [] }, initialMode: 'folds' })
  assert.ok(walk(noHist).join(' ').includes('暂无 fold-index 折叠历史'))
})
function renderVizLegacy() { return buildContextViz({ t: 5, round: 1, full: '[U] old' }, '') }

after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
