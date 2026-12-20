// v1.10.85: redesigned Inject panel — plain-language diagnostics, tooltips for internal terms,
// visible request errors, and host-exposed persisted fold errors. Pure helpers + rendered tree checks.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-inj-redesign-'))
const state = join(root, 'state')
mkdirSync(join(state, '.ctxinjector', 'fold-errors'), { recursive: true })
process.env.DSH_HOME = root
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state

const SID = 'session-aaaa1111-1111-4111-8111-111111111111'
const BARE = SID.replace(/^session-/, '')
const errFile = join(state, '.ctxinjector', 'fold-errors', BARE + '.jsonl')
const lines = [
  JSON.stringify({ t: 100, trigger: 'turn-end', step: 1, err: 'first old error' }),
  '{broken json',
  JSON.stringify({ t: 300, kind: 'foldtext-drift', trigger: 'turn-end', step: 3, ownBytes: 9000, foldBytes: 8800 }),
  JSON.stringify({ t: 400, trigger: 'turn-end', step: 4, err: 'x'.repeat(900) }),
  JSON.stringify({ t: 450 }),
  JSON.stringify({ t: 500, trigger: 'turn-end', step: 5, err: 'latest failure' }),
]
writeFileSync(errFile, lines.join('\n') + '\n', 'utf8')

const hostMod = await import(pathToFileURL(join(SRC, 'contextinjector-webui', 'lib', 'index.mjs')).href + '?redesign=' + Date.now())
const routes = []
hostMod.default.apply({ webServer: { register(h) { routes.push(h); return () => {} } }, effect(fn) { fn() } })
const call = (path) => new Promise((resolve) => {
  const req = Readable.from([])
  req.method = 'GET'; req.url = path; req.headers = { host: '127.0.0.1:8080' }
  const res = { code: 0, writeHead(c) { this.code = c }, end(buf) { let b = null; try { b = JSON.parse(String(buf)) } catch {} resolve({ code: this.code, body: b }) } }
  routes.find((r) => r.path === '/api/context-inject/status').handler(req, res)
})

test('status API exposes bounded, truncated fold errors for the requested session only', async () => {
  const r = await call('/api/context-inject/status?sessionId=' + encodeURIComponent(SID))
  assert.equal(r.code, 200)
  assert.ok(Array.isArray(r.body.foldErrors))
  assert.equal(r.body.foldErrors.length, 3) // last 4 lines included one ignored record; malformed line fell out of window
  assert.equal(r.body.foldErrors[0].kind, 'foldtext-drift')
  assert.equal(r.body.foldErrors[0].ownBytes, 9000)
  assert.equal(r.body.foldErrors[0].foldBytes, 8800)
  assert.equal(r.body.foldErrors[1].err.length, 600)
  assert.equal(r.body.foldErrors[1].err.startsWith('xxx'), true)
  assert.equal(r.body.foldErrors[2].err, 'latest failure')
  assert.equal(r.body.foldErrors[2].step, 5)
  const other = await call('/api/context-inject/status?sessionId=session-bbbb2222-2222-4222-8222-222222222222')
  assert.deepEqual(other.body.foldErrors, [])
  const global = await call('/api/context-inject/status')
  assert.deepEqual(global.body.foldErrors, [])
})

// ===== client bundle with deterministic fake React =====
let seed = [], hook = 0
const fakeReact = {
  Component: class Component { constructor(props) { this.props = props || {}; this.state = {} } setState(s) { this.state = { ...this.state, ...s } } },
  useState(init) { const i = hook++; if (!(i in seed)) seed[i] = typeof init === 'function' ? init() : init; return [seed[i], (v) => { seed[i] = typeof v === 'function' ? v(seed[i]) : v }] },
  useEffect() {}, useRef(v) { return { current: v } },
  createElement(type, props) { const children = Array.prototype.slice.call(arguments, 2).flat(Infinity); return { type, props: props || {}, children } },
}
let client = null
let capturedCss = ''
globalThis.window = { innerWidth: 1400, innerHeight: 900, __ModuleLoader__: { load({ factory }) { client = factory((name) => (name === 'react' ? fakeReact : undefined)) } } }
globalThis.document = {
  querySelector() { return null },
  createElement() { return { dataset: {}, textContent: '' } },
  head: { appendChild(tag) { capturedCss = tag.textContent || '' } },
}
await import(pathToFileURL(join(SRC, 'contextinjector-webui', 'lib', 'client.js')).href + '?redesign=' + Date.now())
const T = client.__test

function walk(n, out = []) {
  if (n === null || n === undefined || typeof n === 'boolean') return out
  if (typeof n === 'string' || typeof n === 'number') { out.push(String(n)); return out }
  if (Array.isArray(n)) { for (const x of n) walk(x, out); return out }
  if (n.children) walk(n.children, out)
  return out
}
function nodes(n, pred, out = []) {
  if (!n || typeof n !== 'object') return out
  if (Array.isArray(n)) { for (const x of n) nodes(x, pred, out); return out }
  if (pred(n)) out.push(n)
  if (n.children) nodes(n.children, pred, out)
  return out
}
function walkSkip(n, skip, out = []) {
  if (n === null || n === undefined || typeof n === 'boolean') return out
  if (typeof n === 'string' || typeof n === 'number') { out.push(String(n)); return out }
  if (Array.isArray(n)) { for (const x of n) walkSkip(x, skip, out); return out }
  if (!n || typeof n !== 'object') return out
  if (skip(n)) return out
  if (n.children) walkSkip(n.children, skip, out)
  return out
}
const isTech = (n) => String(n.props && n.props.className || '').includes('inj-tech-details')
const visibleText = (tree) => walkSkip(tree, isTech).join(' ').replace(/\s+/g, ' ')
const classes = (n, part) => nodes(n, (x) => String(x.props && x.props.className || '').includes(part))

test('client design stylesheet is captured and keeps both theme palettes + legacy tool hue', () => {
  assert.ok(capturedCss.includes('.inj-hero{'))
  assert.ok(capturedCss.includes('.inj-card{'))
  assert.ok(capturedCss.includes('.inj-layout{'))
  assert.ok(capturedCss.includes('prefers-color-scheme:light'))
  assert.ok(capturedCss.includes('--ci-ink-on-accent:#fff'))
  // old shared selectors remain for the compatibility tests / memory panel
  assert.ok(capturedCss.includes('.ci-cat-tools{background:#e7a13a}'))
  assert.ok(capturedCss.includes('.ci-cat-tools{background:#c47a0c}'))
})

test('injReadApi turns transport/body failures into readable Errors', async () => {
  assert.deepEqual(await T.injReadApi({ ok: true, json: async () => ({ ok: true, x: 1 }) }), { ok: true, x: 1 })
  await assert.rejects(() => T.injReadApi({ ok: false, status: 500, json: async () => ({ ok: false, error: 'disk-full' }) }), /HTTP 500 · disk-full/)
  await assert.rejects(() => T.injReadApi({ ok: false, status: 502, json: async () => { throw new Error('not json') } }), /响应不是有效 JSON（HTTP 502）/)
  await assert.rejects(() => T.injReadApi(null), /没有响应/)
})

test('plain-language mappings cover budget and Tgroup outcomes', () => {
  assert.equal(T.injBudgetStatusLabel('met'), '预算内')
  assert.equal(T.injBudgetStatusLabel('safe-partial'), '已改写，但仍超预算')
  assert.equal(T.injBudgetStatusLabel('blocked-over-budget'), '超出预算')
  assert.equal(T.injBudgetStatusLabel('disabled'), '未启用预算')
  assert.equal(T.injBudgetStatusLabel('unrecorded'), '预算未记录')
  assert.equal(T.injBudgetStatusLabel('weird'), '状态未知')
  const base = T.injTgroupReason('baseline-met')
  assert.equal(base.label, '预算还够用，无需调用模型')
  assert.equal(base.tone, 'info')
  assert.equal(T.injTgroupReason('call:UNSUPPORTED_REASONING_EFFORT').label, '模型调用失败，已保持原样')
  assert.equal(T.injTgroupReason('raw:no-raw-file').label, '该会话没有原始记录文件，跳过')
  assert.equal(T.injTgroupReason('input-too-large').tone, 'info')
  assert.equal(T.injTgroupReason('gate:sid-not-allowed').label, '当前会话未纳入自动整理名单')
})

const baseReport = (extra = {}) => ({ enabled: true, gate: true, status: 'skipped', reason: 'baseline-met', baselineAfterBytes: 174159, finalAfterBytes: 174159, tgroupSavedBytes: 0, call: { attempted: false }, ...extra })
function dataFor(tg, extra = {}) {
  const control = { enabled: true, sessions: [SID], toolfoldStructured: true, transcriptBudgetBytes: 400000, transcriptKeepRounds: 2, tgroup: { enabled: true, allowSessions: [BARE], maxInputUtf8Bytes: 262144, minNetSavingBytes: 128 }, ...(extra.control || {}) }
  return {
    control,
    lastFold: { t: 1000, plugin: 'v1.10.85', round: 12, step: 3, trigger: 'turn-end', mode: 'off', gate: 'control', full: '[ROUND] 1\n[U] hi\n[A] hello', transcriptBudget: { status: 'met', budgetBytes: 400000, beforeBytes: 180000, afterBytes: 174159, savedBytes: 5841, ...(tg ? { tgroup: tg } : {}) }, ...(extra.lastFold || {}) },
    lastFoldPerSession: true,
    foldErrors: extra.foldErrors || [],
    sessions: extra.sessions || [], ivr: extra.ivr || { cumIn: 0, cumOut: 0, cumRatio: 0, rounds: [] },
    logcompiler: { mounted: true, control: { enabled: true, logsDir: null, sessions: {} }, files: [], logsDir: '', single: false },
  }
}

test('injTgroupDiagnostic: expected states and plain-language status detail', () => {
  const off = T.injTgroupDiagnostic({ control: { enabled: true, tgroup: { enabled: false } } }, SID)
  assert.equal(off.key, 'off'); assert.equal(off.label, '未开启')
  const masterOff = T.injTgroupDiagnostic(dataFor(baseReport(), { control: { enabled: false } }), SID)
  assert.equal(masterOff.key, 'standby'); assert.equal(masterOff.label, '总开关已关闭')
  const notAllowed = T.injTgroupDiagnostic(dataFor(baseReport(), { control: { tgroup: { enabled: true, allowSessions: ['someone-else'] } } }), SID)
  assert.equal(notAllowed.key, 'blocked'); assert.equal(notAllowed.tone, 'warn'); assert.match(notAllowed.label, /未纳入/)
  const waiting = T.injTgroupDiagnostic(dataFor(null), SID)
  assert.equal(waiting.key, 'waiting'); assert.equal(waiting.tone, 'info')
  const baseline = T.injTgroupDiagnostic(dataFor(baseReport()), SID)
  assert.equal(baseline.key, 'skipped'); assert.equal(baseline.tone, 'info'); assert.equal(baseline.label, '预算还够用，无需调用模型')
  assert.match(baseline.detail, /174,159 B.*400,000 B.*不需要调用模型/)
  assert.equal(baseline.code, 'baseline-met')
  const applied = T.injTgroupDiagnostic(dataFor({
    ...baseReport(), status: 'applied', reason: 'applied', round: 7, turn: 88, g: 'tg1-0123456789abcdef', memberCount: 3, rawSeqs: [1, 2, 3], tgroupSavedBytes: 2048, baselineAfterBytes: 8000, finalAfterBytes: 5952,
    prompt: { id: 'tgroup-p1', sha256: 'h', inputUtf8Bytes: 123456 },
    call: { attempted: true, attempts: 1, wallMs: 3210, finish: { kind: 'stop' }, usage: { totalTokens: 777 }, route: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } },
  }), SID)
  assert.equal(applied.key, 'applied'); assert.equal(applied.tone, 'ok'); assert.equal(applied.label, '已整理第 7 轮')
  assert.match(applied.detail, /2,048 B/)
  const metrics = applied.metrics.join(' | ')
  assert.ok(metrics.includes('3 条工具结果'))
  assert.ok(metrics.includes('模型 opencode-go / deepseek-v4.1-flash'))
  assert.ok(metrics.includes('3,210 毫秒'))
  assert.ok(!metrics.includes('tg1-')) // ids live in technical details / tooltip, not in primary metrics
  assert.ok(!metrics.includes('123,456'))
  // v1.10.88: a pooled batch shows every covered round and still uses separate single-round Tgroups.
  const batched = T.injTgroupDiagnostic(dataFor({
    ...baseReport(), status: 'applied', reason: 'applied', rounds: [4, 6], roundCount: 2, memberCount: 21, tgroupSavedBytes: 4096, baselineAfterBytes: 9000, finalAfterBytes: 4904,
    items: [{ round: 4, g: 'tg1-0000000000000001', memberCount: 1 }, { round: 6, g: 'tg1-0000000000000002', memberCount: 20 }],
    prompt: { id: 'tgroup-p1-batch', sha256: 'h', inputUtf8Bytes: 12345, rounds: [4, 6] },
    call: { attempted: true, attempts: 1, wallMs: 4100, finish: { kind: 'stop' }, usage: { totalTokens: 999 }, route: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } },
  }), SID)
  assert.equal(batched.key, 'applied'); assert.equal(batched.tone, 'ok'); assert.equal(batched.label, '已整理第 4、6 轮')
  assert.deepEqual(batched.rounds, [4, 6]); assert.equal(batched.g, null, 'no single gid for a multi-group batch')
  assert.match(batched.detail, /各生成一条独立的工具组摘要/); assert.match(batched.detail, /4,096 B/); assert.ok(batched.metrics.join(' | ').includes('21 条工具结果'))
  const capSkip = T.injTgroupDiagnostic(dataFor(baseReport({ status: 'fallback', reason: 'no-eligible-round', skipped: [{ round: 1, reason: 'batch-input-too-large', bytes: 5000, max: 4096, rounds: [1, 3] }] })), SID)
  assert.match(capSkip.skipped[0].label, /合并发送超过输入上限/); assert.equal(capSkip.skipped[0].code, 'batch-input-too-large')
  const fb = T.injTgroupDiagnostic(dataFor({
    ...baseReport(), status: 'fallback', reason: 'call:UNSUPPORTED_REASONING_EFFORT',
    call: { attempted: true, attempts: 1, wallMs: 120, finish: { kind: 'error', code: 'UNSUPPORTED_REASONING_EFFORT' }, error: 'UNSUPPORTED_REASONING_EFFORT', usage: { totalTokens: 0 }, route: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } },
  }), SID)
  assert.equal(fb.key, 'fallback'); assert.equal(fb.label, '模型调用失败，已保持原样')
  assert.ok(!fb.metrics.join(' ').includes('UNSUPPORTED')) // raw error code is confined to title/technical details
  assert.match(fb.detail, /没有只改写一半/)
  const skip = T.injTgroupDiagnostic(dataFor(baseReport({ status: 'fallback', reason: 'no-eligible-round', skipped: [{ round: 4, reason: 'input-too-large', bytes: 300000, max: 262144 }, { round: 5, reason: 'synthetic-tool-row' }] })), SID)
  assert.equal(skip.skipped.length, 2); assert.equal(skip.skipped[0].label, '这一轮内容太长，超过输入上限，跳过'); assert.equal(skip.skipped[1].round, 5)
})

test('injectIssues collects visible request, fold and Tgroup problems with plain labels', () => {
  const d = dataFor({
    ...baseReport(), status: 'fallback', reason: 'call:TIMEOUT', call: { attempted: true, attempts: 1, route: { provider: 'p', model: 'm' }, wallMs: 60000, finish: { kind: 'error', code: 'TIMEOUT' }, error: 'TIMEOUT' },
  }, { foldErrors: [
    { t: 900, err: 'Cannot read properties of undefined (reading \'seq\')', trigger: 'turn-end', step: 2 },
    { t: 1200, kind: 'foldtext-drift', trigger: 'turn-end', step: 4, ownBytes: 100, foldBytes: 90 },
  ], lastFold: { t: 1000 } })
  const issues = T.injectIssues(d, SID, 'HTTP 503 · upstream', '保存失败：HTTP 500 · disk-full')
  assert.equal(issues.length, 5)
  assert.equal(issues[0].title, '无法获取最新状态')
  assert.equal(issues[0].tone, 'danger'); assert.equal(issues[0].source, '状态刷新')
  assert.equal(issues[1].title, '上一次操作没有完成')
  assert.equal(issues[2].title, '后台折叠出现异常'); assert.equal(issues[2].old, true); assert.equal(issues[2].source, '后台折叠记录')
  assert.equal(issues[3].title, '内容核对不一致，本次未折叠'); assert.equal(issues[3].old, false)
  assert.equal(issues[4].title, '旧轮自动整理未采纳，已保持原样')
  assert.match(issues[4].detail, /整轮内容没有改动/)
  assert.equal(issues[4].code, 'call:TIMEOUT') // available for hover/debug, not rendered as a raw badge
  assert.deepEqual(T.injectIssues(dataFor(baseReport()), SID, null, null), [])
  assert.equal(T.injectIssues(null, SID, null, null).length, 0)
})

// ---- rendered InjectView: seeded states match the 14 hook calls at the top of InjectView ----
function buildWss(sessions) {
  const w = {}
  for (const s of sessions) { if (!w[s.workspace]) w[s.workspace] = []; w[s.workspace].push(s) }
  for (const ww of Object.keys(w)) w[ww].sort((a, b) => (a.archived === b.archived ? 0 : a.archived ? 1 : -1) || a.id.localeCompare(b.id))
  return w
}
const sessionList = [
  { id: SID, title: '主会话标题', workspace: 'RCS', archived: false },
  { id: 'session-bbbb2222-2222-4222-8222-222222222222', title: '第二个会话', workspace: 'RCS', archived: false },
  { id: 'session-cccc3333-3333-4333-8333-333333333333', title: '另一个工作区', workspace: 'Other', archived: false },
  { id: 'session-dddd4444-4444-4444-8444-444444444444', title: '已归档会话', workspace: 'RCS', archived: true },
]
function renderInject(opts = {}) {
  seed = []; hook = 0
  const data = opts.data === undefined ? dataFor(baseReport(), { sessions: sessionList, ivr: { cumIn: 1000, cumOut: 200, cumRatio: 5, rounds: [{ inBytes: 1000, outBytes: 200, ratio: 5, cumRatio: 5 }] } }) : opts.data
  const selMap = {}; if (data) (data.control.sessions || []).forEach((x) => { selMap[x] = true })
  seed[0] = data
  seed[1] = opts.error ?? null
  seed[2] = opts.on === undefined ? !!(data && data.control.enabled) : opts.on
  seed[3] = selMap
  seed[4] = data ? buildWss(data.sessions || []) : {}
  seed[5] = { RCS: true }
  seed[6] = {}
  seed[7] = false
  seed[8] = {}
  seed[9] = false
  seed[10] = null
  seed[11] = opts.query || ''
  seed[12] = opts.statusErr ?? null
  seed[13] = 0
  return T.InjectView({ sessionId: opts.sid === undefined ? SID : opts.sid })
}

test('InjectView healthy state: friendly labels, grouped cards, explained controls and hidden raw codes', () => {
  const data = dataFor(baseReport(), { sessions: sessionList })
  data.foldErrors = []
  const tree = renderInject({ data })
  const text = visibleText(tree)
  for (const s of ['上下文注入', '当前会话', '运行诊断', '折叠增强', '最近一次折叠', '压缩收益', '参与折叠的会话', '工具结果整理', '旧轮工具组整理', '日志导出', '预算还够用，无需调用模型', '一切正常']) {
    assert.ok(text.includes(s), 'missing visible label: ' + s)
  }
  assert.ok(text.includes('主会话标题'))
  assert.ok(!text.includes('baseline-met'), 'raw state code must stay out of primary visible text (technical details excluded)')
  assert.ok(!text.includes('Tgroup Phase'), 'technical glossary lives inside collapsed technical details')
  assert.ok(walk(nodes(tree, isTech)).join(' ').includes('baseline-met'), 'raw reason is still documented inside technical details')
  assert.ok(walk(nodes(tree, isTech)).join(' ').includes('Tgroup Phase 1'))
  // raw code is still available in hover title for diagnostics
  assert.ok(nodes(tree, (n) => String(n.props.title || '').includes('baseline-met')).length >= 1)
  const switches = nodes(tree, (n) => n.type === 'button' && n.props.role === 'switch')
  const labels = switches.map((b) => String(b.props['aria-label'] || ''))
  assert.ok(labels.includes('自动折叠总开关'))
  assert.ok(labels.includes('工具结果结构化整理（实验）'))
  assert.ok(labels.includes('旧轮工具组整理 Tgroup（实验）'))
  assert.ok(labels.includes('日志导出记录开关'))
  assert.ok(switches.every((b) => typeof b.props.onClick === 'function'))
  const hero = nodes(tree, (n) => String(n.props && n.props.className || '').split(' ').includes('inj-hero'))
  assert.equal(hero.length, 1); assert.ok(String(hero[0].props.className).includes('is-on'))
  // jargon on hover: feature title, budget facts, legend category, diagnostics, Tgroup panel
  const titled = (part) => nodes(tree, (n) => String(n.props.title || '').includes(part))
  assert.ok(titled('旧轮 = 已结束且不在最近保护轮次里的对话轮次').length >= 1)
  assert.ok(titled('折叠后允许的转录体积上限').length >= 1)
  assert.ok(titled('最近一次折叠时，旧轮自动整理在本会话的结果').length >= 1)
  const tgPanel = nodes(tree, (n) => String(n.props.className || '').includes('inj-tg-panel'))[0]
  assert.ok(tgPanel.props.className.includes('is-info'))
  assert.ok(walk(tgPanel).join(' ').includes('预算还够用，无需调用模型'))
  assert.ok(!walk(tgPanel).join(' ').includes('baseline-met'))
  // diagnostics card comes before the enhancement card in the rail
  const rail = nodes(tree, (n) => n.props.className === 'inj-rail')[0]
  const railClasses = rail.children.map((c) => String((c && c.props && c.props.className) || ''))
  assert.ok(railClasses.findIndex((c) => c.includes('inj-diag-card')) < railClasses.findIndex((c) => c.includes('inj-features-card')))
  // layout avoids nested independent scroll on mobile via CSS media rule (static)
  assert.ok(capturedCss.includes('@media (max-width:1020px)'))
})

test('InjectView error state: alert banners, diagnostics list, old-error marker and no raw code in visible text', () => {
  const data = dataFor({
    ...baseReport(), status: 'fallback', reason: 'call:UNSUPPORTED_REASONING_EFFORT',
    call: { attempted: true, attempts: 1, wallMs: 300, finish: { kind: 'error', code: 'UNSUPPORTED_REASONING_EFFORT' }, error: 'UNSUPPORTED_REASONING_EFFORT', route: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, usage: { totalTokens: 0 } },
    skipped: [{ round: 3, reason: 'synthetic-tool-row' }, { round: 4, reason: 'input-too-large', bytes: 300000, max: 262144 }],
  }, {
    sessions: sessionList,
    foldErrors: [
      { t: 900, err: 'Cannot read properties of undefined (reading \'seq\')', trigger: 'turn-end', step: 2 },
      { t: 1200, kind: 'foldtext-drift', trigger: 'turn-end', step: 4, ownBytes: 100, foldBytes: 90 },
    ],
    lastFold: { t: 1000 },
  })
  const tree = renderInject({ data, statusErr: 'HTTP 503 · upstream unavailable', error: '保存折叠设置失败：HTTP 500 · disk-full' })
  const text = visibleText(tree)
  const alerts = nodes(tree, (n) => n.props.role === 'alert')
  assert.equal(alerts.length, 2)
  assert.ok(walk(alerts[0]).join(' ').includes('无法获取最新状态'))
  assert.ok(walk(alerts[0]).join(' ').includes('HTTP 503 · upstream unavailable'))
  assert.ok(walk(alerts[0]).join(' ').includes('下面仍是上一次成功获取的数据'))
  assert.ok(walk(alerts[0]).join(' ').includes('可能不是最新'))
  assert.ok(walk(alerts[1]).join(' ').includes('保存折叠设置失败：HTTP 500 · disk-full'))
  assert.ok(text.includes('状态异常'))
  assert.ok(text.includes('5 条提示'))
  const issuesEl = classes(tree, 'inj-issue is-')
  const flat = nodes(tree, (n) => /\binj-issue is-(danger|warn)\b/.test(String(n.props.className || '')))
  assert.equal(flat.length, 5)
  for (const s of ['无法获取最新状态', '上一次操作没有完成', '后台折叠出现异常', '内容核对不一致，本次未折叠', '旧轮自动整理未采纳，已保持原样', '模型调用失败，已保持原样', '较早', '状态刷新', '后台折叠记录', '旧轮自动整理']) {
    assert.ok(text.includes(s), 'missing diagnostic text: ' + s)
  }
  assert.ok(!text.includes('UNSUPPORTED_REASONING_EFFORT'), 'raw model error code should be hidden behind tooltip/technical details')
  assert.ok(!text.includes('call:TIMEOUT'))
  assert.ok(!text.includes('call:UNSUPPORTED_REASONING_EFFORT'))
  // but code remains discoverable via title/tech details
  assert.ok(nodes(tree, (n) => String(n.props.title || '').includes('call:UNSUPPORTED_REASONING_EFFORT')).length >= 1)
  assert.ok(text.includes('模型调用失败，已保持原样'))
  const diagBefore = text.indexOf('运行诊断')
  assert.ok(diagBefore > -1)
})

test('InjectView loading and toggle-off states degrade cleanly', () => {
  const loading = renderInject({ data: null })
  const lt = walk(loading).join(' ')
  assert.ok(lt.includes('正在读取当前配置和最近折叠'))
  assert.equal(classes(loading, 'inj-layout').length, 0)
  const offData = dataFor(baseReport(), { control: { enabled: false }, sessions: sessionList })
  const off = renderInject({ data: offData })
  const ot = walk(off).join(' ')
  assert.ok(ot.includes('已暂停'))
  assert.ok(ot.includes('总开关'))
  const hero = classes(off, 'inj-hero')[0]
  assert.ok(hero.props.className.includes('is-off'))
  const tg = T.injTgroupDiagnostic(offData, SID)
  assert.equal(tg.key, 'standby')
})

after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
