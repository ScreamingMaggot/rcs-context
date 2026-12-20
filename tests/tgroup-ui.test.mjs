// task-34: [Tgroup] WebUI/consumer compatibility. Host composition keeps the existing tools bucket/hue;
// client parses a dedicated neutral tool-group block (never AI text, never a colored [T] result).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(join(tmpdir(), 'rcs-tgroup-ui-'))
const state = join(tmp, 'state')
mkdirSync(join(state, '.ctxinjector', 'last-fold'), { recursive: true })
mkdirSync(join(state, '.ctxinjector', 'fold-index'), { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
process.env.DSH_HOME = tmp
process.env.DSH_MEMORY_DB = join(tmp, 'memory.sqlite')
const host = await import(pathToFileURL(join(ROOT, 'contextinjector-webui', 'lib', 'index.mjs')).href + '?tgroup-ui=' + Date.now())
const { classifyTranscript, buildContextViz, CONTEXT_VIZ_CATEGORIES } = host

// Minimal fake React for client component trees (same pattern as webui-context-viz.test.mjs).
let seed = [], hook = 0
const fakeReact = {
  Component: class Component { constructor(props) { this.props = props || {}; this.state = {} } setState(s) { this.state = { ...this.state, ...s } } },
  useState(init) { const i = hook++; if (!(i in seed)) seed[i] = typeof init === 'function' ? init() : init; return [seed[i], (v) => { seed[i] = typeof v === 'function' ? v(seed[i]) : v }] },
  useEffect() {}, useRef(v) { return { current: v } },
  createElement(type, props) { const children = Array.prototype.slice.call(arguments, 2).flat(Infinity); return { type, props: props || {}, children } },
}
let client = null
globalThis.window = { __ModuleLoader__: { load({ factory }) { client = factory((name) => (name === 'react' ? fakeReact : undefined)) } } }
const clientPath = join(ROOT, 'contextinjector-webui', 'lib', 'client.js')
await import(pathToFileURL(clientPath).href + '?tgroup-ui=' + Date.now())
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
function renderViz(props) { seed = []; hook = 0; return T.ContextVizSection(props) }
function classNames(tree) { return nodes(tree, (n) => typeof n.props.className === 'string').map((n) => n.props.className) }
function anyDangerous(tree) { return nodes(tree, (n) => Object.prototype.hasOwnProperty.call(n.props, 'dangerouslySetInnerHTML')).length > 0 }

const sha = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const h16 = (s) => sha(s).slice(0, 16)

// One realistic canonical-format Tgroup (v1, ordered tuples, full skeleton hash, clearly-derived analysis).
// Its digest deliberately contains HTML-ish text and a literal tag-like token: the UI must keep both as strings
// in one neutral block, never render HTML or invent a transcript line.
const digest = '工具组摘要：已读取 <img src=x onerror="globalThis.__tgroupXss=1">；[Tgroup] 字面量仅是数据。第二段仍是同一逻辑行。'
const preimage = {
  v: 1, round: 13, turn: 700,
  ev: [
    ['U', 700, h16('user-hello')],
    ['C', 701, 'call_1', 'pwsh', h16('{"cmd":"echo hi"}')],
    ['R', 703, 'call_1', 'pwsh', 'FAIL', 1, 'EXIT_1', h16('\n[exit code: 1]'), h16('partial output')],
  ],
  raw: [703], tools: { pwsh: 1 }, errors: [703], feed_sha256: sha('feed-fixture'),
}
const skeletonSha = sha('TGROUP-P1-SKELETON\n' + JSON.stringify(preimage))
const validObj = {
  v: 1, g: 'tg1-' + skeletonSha.slice(0, 16), round: 13, turn: 700, ev: preimage.ev, raw: preimage.raw,
  tools: preimage.tools, errors: preimage.errors, feed_sha256: preimage.feed_sha256, skeleton_sha256: skeletonSha,
  analysis: { kind: 'untrusted-derived-llm-analysis', text: digest, provider: 'spark', model: 'spark-x2.6', prompt: 'tgroup-p1', prompt_sha256: sha('prompt-fixture'), text_sha256: sha(digest) },
}
const validPayload = JSON.stringify(validObj)
const validLine = '[Tgroup] ' + validPayload
assert.ok(!validLine.includes('\n') && !validLine.includes('\r'))

test('host classifyTranscript: only exact [Tgroup] + space joins the existing tools category; lookalikes stay other', () => {
  const oldTool = '[T] read|file.txt|OK|P1|size=3'
  const plain = '[Tgroup] legacy plain payload, not JSON'
  const malformed = '[Tgroup] {"v":1,"analysis":'
  const lookalikes = [
    '[Tgroup]',                 // missing required separating space
    '[Tgroup]x trailing',       // prefix lookalike, no space after tag
    '[tgroup] lower-case tag',  // wrong case
    '[TgroupX] other tag',      // different tag
    '[Tgroup]\tpayload',       // tab is not the canonical ASCII space
  ]
  const lines = ['[ROUND] 1', validLine, '[A] reply', oldTool, plain, malformed, ...lookalikes, '[Z] unknown']
  const text = lines.join('\n')
  const c = classifyTranscript(text)
  assert.equal(c.totalBytes, text.length)
  assert.deepEqual(c.rows, { user: 0, assistant: 1, tools: 4, injected: 0, other: 7 })
  const toolsExpected = [validLine, oldTool, plain, malformed].reduce((n, line) => n + line.length + 1, 0) // every one is followed by newline
  const assistantExpected = '[A] reply'.length + 1
  assert.equal(c.categories.tools, toolsExpected)
  assert.equal(c.categories.assistant, assistantExpected)
  assert.equal(c.categories.other, text.length - toolsExpected - assistantExpected)
  assert.equal(c.categories.user, 0); assert.equal(c.categories.injected, 0)
  assert.equal(Object.values(c.categories).reduce((a, n) => a + n, 0), text.length)
  assert.deepEqual(c.rounds.map((r) => r.round), [1])
  assert.equal(c.rounds[0].categories.tools, toolsExpected)
  assert.equal(c.rounds[0].cumulative.tools, toolsExpected)
  // No unknown row or tag prefix accidentally entered tools: only the four strict rows did.
  assert.equal(c.rows.tools, 4)
})

test('host context-viz: same five category keys/hue, updated combined tool legend, zero values stay explicit', () => {
  assert.deepEqual(CONTEXT_VIZ_CATEGORIES.map((c) => c.key), ['user', 'assistant', 'tools', 'injected', 'other'])
  const toolsCat = CONTEXT_VIZ_CATEGORIES.find((c) => c.key === 'tools')
  assert.equal(toolsCat.label, '工具结果 / 工具组 [T]/[Tgroup]')
  const full = '[ROUND] 1\n' + validLine + '\n[Tgroup] plain legacy payload\n[Tgroup] {broken-json'
  const toolsBytes = full.slice('[ROUND] 1\n'.length).length
  const viz = buildContextViz({ t: 123, round: 1, full, afterNodes: [] }, '')
  assert.equal(viz.available, true)
  assert.equal(viz.composition.transcriptBytes, full.length)
  assert.deepEqual(viz.composition.categories.map((c) => c.key), ['user', 'assistant', 'tools', 'injected', 'other', 'system'])
  const by = Object.fromEntries(viz.composition.categories.map((c) => [c.key, c]))
  assert.equal(by.tools.bytes, toolsBytes) // canonical + plain + malformed all count as tools, never other
  assert.equal(by.tools.label, '工具结果 / 工具组 [T]/[Tgroup]')
  assert.equal(by.tools.percent, Number((100 * toolsBytes / full.length).toFixed(2)))
  assert.equal(by.user.bytes, 0); assert.equal(by.assistant.bytes, 0); assert.equal(by.injected.bytes, 0); assert.equal(by.system.bytes, 0)
  assert.equal(by.other.bytes, full.length - toolsBytes) // only the [ROUND] header remains other
  assert.equal(viz.composition.categories.reduce((a, c) => a + c.bytes, 0), full.length)
  assert.equal(viz.rounds[0].categories.tools, toolsBytes)
  assert.equal(viz.rounds[0].cumulativeBytes, full.length)

  const tree = renderViz({ viz })
  const segs = nodes(tree, (n) => String(n.props.className || '').includes('ci-vizseg'))
  const toolSeg = segs.filter((n) => n.props.className === 'ci-vizseg ci-cat-tools')
  assert.equal(toolSeg.length, 1)
  assert.equal(toolSeg[0].props.title, '工具结果 / 工具组 [T]/[Tgroup] · ' + toolsBytes + ' B · ' + (100 * toolsBytes / full.length).toFixed(1) + '%')
  assert.equal(nodes(tree, (n) => String(n.props.className || '').includes('ci-cat-injected')).length, 0)
  const legend = nodes(tree, (n) => String(n.props.className || '') === 'ci-vrow')
  const legendText = walk(legend).join(' ').replace(/\s+/g, ' ')
  assert.ok(legendText.includes('工具结果 / 工具组 [T]/[Tgroup]'))
  assert.ok(legendText.includes(T.fmtB(toolsBytes)))
  assert.ok(!legendText.includes('目录 / 通知 / 回传 [C]/[N]/[V]')) // zero-valued category omitted from legend, still present in host categories above
  assert.ok(nodes(tree, (n) => n.props.className === 'ci-swatch ci-cat-tools').length === 1)
  // The stylesheet still gives tools its pre-existing amber hue in dark and light themes (no new category key).
  const src = readFileSync(clientPath, 'utf8')
  assert.ok(src.includes('.ci-cat-tools{background:#e7a13a}'))
  assert.ok(src.includes('@media (prefers-color-scheme:light)') && src.includes('.ci-cat-tools{background:#c47a0c}'))
})

test('client parseTranscript: [Tgroup] is dedicated kind g for valid/plain/malformed payloads; old kinds unchanged', () => {
  const transcript = [
    '[ROUND] 1',
    '[Tgroup] ' + validPayload,
    '[Tgroup] plain legacy payload',
    '[Tgroup] {broken-json',
    '[T] read|file.txt|OK|P1|head="OK"',
    '[A] assistant visible reply',
    '[R] reasoning brief',
    '[U] user message',
  ].join('\n')
  const rounds = T.parseTranscript(transcript)
  assert.equal(rounds.length, 1)
  assert.equal(rounds[0].n, 1)
  assert.deepEqual(rounds[0].blocks.map((b) => b.k), ['g', 'g', 'g', 't', 'a', 'r', 'u'])
  assert.equal(rounds[0].blocks[0].t, validPayload)
  assert.equal(rounds[0].blocks[1].t, 'plain legacy payload')
  assert.equal(rounds[0].blocks[2].t, '{broken-json')
  assert.equal(rounds[0].blocks[3].t, 'read|file.txt|OK|P1|head="OK"')
  assert.equal(rounds[0].blocks[4].t, 'assistant visible reply')
  assert.equal(rounds[0].blocks.filter((b) => b.k === 'a').length, 1, 'only the real assistant line is kind a')
  assert.equal(rounds[0].blocks.filter((b) => b.k === 't').length, 1, 'ordinary [T] stays the sole tool-result block')
  // Bare/wrong-case tags retain the old conservative parser behavior (not mistaken for canonical [Tgroup]).
  const look = T.parseTranscript('[ROUND] 1\n[Tgroup]\n[tgroup] lower\n[TgroupX] other')
  assert.deepEqual(look[0].blocks.map((b) => b.k), ['a', 'a', 'a'])
})

test('client TgroupBlock(valid canonical): neutral 工具组 tree, derived analysis/counts/bytes, click/keyboard, no AI or OK/FAIL styling', () => {
  globalThis.__tgroupXss = 0
  let toggles = 0
  const tree = T.TgroupBlock({ payload: validPayload, open: false, onToggle: () => { toggles += 1 } })
  assert.equal(tree.type, 'div')
  assert.equal(tree.props.className, 'ci-g')
  assert.equal(tree.props['data-kind'], 'tgroup')
  assert.equal(tree.props['data-shape'], 'derived')
  const text = walk(tree).join(' ').replace(/\s+/g, ' ')
  assert.ok(text.includes('工具组'))
  assert.ok(text.includes('模型摘要 · 非原始工具结果'))
  assert.ok(text.includes('轮次 13'))
  assert.ok(text.includes('原始成员 1 项'))
  assert.ok(text.includes('工具调用 1 次'))
  assert.ok(text.includes('错误记录 1 项'))
  assert.ok(text.includes('摘要模型 spark/spark-x2.6'))
  assert.ok(/原文 [0-9.]+(?:B|KB|MB)/.test(text))
  // The HTML-ish payload is literal text in exactly one React text child, never parsed/marked up.
  assert.ok(text.includes('<img src=x onerror="globalThis.__tgroupXss=1">'))
  assert.ok(text.includes('[Tgroup] 字面量仅是数据'))
  assert.ok(text.includes('第二段仍是同一逻辑行'))
  assert.equal(globalThis.__tgroupXss, 0)
  assert.equal(anyDangerous(tree), false)
  const cns = classNames(tree)
  assert.ok(cns.includes('ci-g'))
  assert.ok(cns.includes('ci-gtag'))
  assert.ok(cns.includes('ci-gtext ci-clamp'))
  assert.ok(!cns.some((c) => /(^| )(ci-msg|ci-a|ci-t|ci-t-ok|ci-t-err)( |$)/.test(c)), 'neutral group must not reuse AI/tool/status classes: ' + cns.join('|'))
  const body = nodes(tree, (n) => String(n.props.className || '').startsWith('ci-gtext'))[0]
  assert.deepEqual(body.children, [validObj.analysis.text])
  assert.equal(body.props['aria-expanded'], false)
  body.props.onClick(); assert.equal(toggles, 1)
  let prevented = false
  body.props.onKeyDown({ key: 'Enter', preventDefault: () => { prevented = true } }); assert.equal(toggles, 2); assert.equal(prevented, true)
  const openTree = T.TgroupBlock({ payload: validPayload, open: true })
  const openBody = nodes(openTree, (n) => String(n.props.className || '').startsWith('ci-gtext'))[0]
  assert.equal(openBody.props.className, 'ci-gtext')
  assert.equal(openBody.props['aria-expanded'], true)
  delete globalThis.__tgroupXss

  // Static stylesheet contract: dedicated neutral block built from existing DSW semantic tokens, not green/red [T] classes.
  const src = readFileSync(clientPath, 'utf8')
  const start = src.indexOf('".ci-g{')
  const end = src.indexOf('".ci-role{', start)
  assert.ok(start > 0 && end > start)
  const cssBlock = src.slice(start, end)
  for (const token of ['var(--dsw-alias-border-l2', 'var(--dsw-alias-label-primary', 'var(--dsw-alias-label-secondary', 'var(--ds-font-family-code']) assert.ok(cssBlock.includes(token), 'missing semantic token ' + token)
  assert.ok(!cssBlock.includes('ci-t-ok') && !cssBlock.includes('ci-t-err') && !cssBlock.includes('#58c46b') && !cssBlock.includes('#ff6b6b'))
})

test('client plain/malformed payloads: neutral raw fallback, explicit empty placeholder, clipping and arbitrary text never crash', () => {
  const xssPlain = 'legacy plain <script>globalThis.__tgroupXss=9</script> & "quoted" [Tgroup] data'
  globalThis.__tgroupXss = 0
  const cases = [
    xssPlain,
    '{broken-json',
    'null',
    '[]',
    '123',
    '{"v":1,"analysis":null}',
    JSON.stringify({ v: 1, analysis: { kind: 'not-untrusted', text: 'must fall back' } }),
    JSON.stringify({ v: 1, analysis: { kind: 'untrusted-derived-llm-analysis', text: '   ' } }),
    JSON.stringify({ v: 2, analysis: { kind: 'untrusted-derived-llm-analysis', text: 'future' } }),
  ]
  for (const payload of cases) {
    const info = T.parseTgroupDisplay(payload)
    assert.equal(info.shape, 'raw', 'must fall back raw: ' + payload.slice(0, 40))
    assert.equal(info.meta.length, 0)
    const tree = T.TgroupBlock({ payload })
    assert.equal(tree.props.className, 'ci-g')
    assert.equal(tree.props['data-shape'], 'raw')
    const text = walk(tree).join(' ')
    assert.ok(text.includes('工具组'))
    assert.ok(text.includes('原文显示 · 非标准或无法解析结构'))
    assert.ok(!classNames(tree).some((c) => c === 'ci-a' || c === 'ci-msg'))
    assert.equal(anyDangerous(tree), false)
    assert.ok(text.includes(payload.startsWith('{') || payload === 'null' || payload === '[]' || payload === '123' ? payload.slice(0, Math.min(10, payload.length)) : payload))
  }
  assert.equal(globalThis.__tgroupXss, 0)
  const emptyInfo = T.parseTgroupDisplay('')
  assert.equal(emptyInfo.shape, 'raw'); assert.equal(emptyInfo.text, '（空载荷）'); assert.equal(emptyInfo.rawBytes, 0)
  const nonString = T.parseTgroupDisplay(null); assert.equal(nonString.shape, 'raw'); assert.equal(nonString.text, '（空载荷）')
  // Plain or well-shaped-but-huge payload is bounded to the neutral preview, with an explicit truncation note.
  const hugePlain = 'x'.repeat(2600)
  const hugeInfo = T.parseTgroupDisplay(hugePlain)
  assert.equal(hugeInfo.shape, 'raw'); assert.equal(hugeInfo.clipped, true)
  assert.ok(hugeInfo.text.startsWith('x'.repeat(2000))) // exactly 2000 leading x
  assert.ok(hugeInfo.text.includes('仅显示前 2000 字符'))
  const hugeTree = T.TgroupBlock({ payload: hugePlain })
  assert.ok(walk(hugeTree).join(' ').includes('仅显示前 2000 字符'))
  const hugeValidPayload = JSON.stringify({ ...validObj, analysis: { ...validObj.analysis, text: '摘'.repeat(2600) } })
  const hugeValid = T.TgroupBlock({ payload: hugeValidPayload })
  assert.equal(hugeValid.props['data-shape'], 'derived')
  assert.ok(walk(hugeValid).join(' ').includes('仅显示前 2000 字符'))
  delete globalThis.__tgroupXss
})

test('client logical row: escaped multi-line digest/plain payload remains exactly one group block and one tree', () => {
  const multiPayload = JSON.stringify({ ...validObj, analysis: { ...validObj.analysis, text: '第一行\n第二行\n[Tgroup] not-a-new-row' } })
  assert.ok(!multiPayload.includes('\n') && !multiPayload.includes('\r'), 'JSON.stringify keeps physical payload one line')
  for (const payload of [multiPayload, 'plain line1\\nplain line2', 'plain literal newline replaced']) {
    assert.ok(!payload.includes('\n') && !payload.includes('\r'))
    const rounds = T.parseTranscript('[ROUND] 7\n[Tgroup] ' + payload)
    assert.equal(rounds.length, 1)
    assert.equal(rounds[0].blocks.length, 1)
    assert.equal(rounds[0].blocks[0].k, 'g')
    const tree = T.TgroupBlock({ payload })
    assert.equal(tree.props.className, 'ci-g')
    assert.equal(nodes(tree, (n) => n.props['data-kind'] === 'tgroup').length, 1)
    const rendered = walk(tree).join(' ')
    assert.ok(rendered.includes('[Tgroup] not-a-new-row') || rendered.includes('plain line1') || rendered.includes('plain literal newline'))
  }
})

test('client TgroupBlock(compact v2): derives member/call/error counts from ev, keeps analysis as literal text, malformed shapes fall back raw', () => {
  const v2obj = {
    v: 2, round: 13,
    ev: [[0, 700], [2, 701, 0], [3, 703, 0, 1, 1, 'EXIT_1', 'AbCdEfGhIjK'], [2, 704, 1], [3, 705, 1, 0]],
    calls: [['AAAAAAAAAAA', 0], ['BBBBBBBBBBB', 0]], tn: ['pwsh'],
    feed_sha256: 'A'.repeat(43), skeleton_sha256: 'B'.repeat(43),
    analysis: { text: digest + ' 第二段', provider: 'spark', model: 'spark-x2.6', prompt: 'tgroup-p1' },
  }
  const payload = JSON.stringify(v2obj)
  const info = T.parseTgroupDisplay(payload)
  assert.equal(info.shape, 'derived')
  assert.equal(info.clipped, false)
  assert.equal(info.rawBytes, Buffer.byteLength(payload, 'utf8'))
  assert.ok(info.text.includes('<img src=x onerror="globalThis.__tgroupXss=1">'))
  assert.deepEqual(info.meta, ['轮次 13', '原始成员 2 项', '工具调用 2 次', '错误记录 1 项', '摘要模型 spark/spark-x2.6'])
  globalThis.__tgroupXss = 0
  const tree = T.TgroupBlock({ payload })
  assert.equal(tree.props.className, 'ci-g')
  assert.equal(tree.props['data-kind'], 'tgroup')
  assert.equal(tree.props['data-shape'], 'derived')
  const text = walk(tree).join(' ').replace(/\s+/g, ' ')
  assert.ok(text.includes('工具组'))
  assert.ok(text.includes('模型摘要 · 非原始工具结果'))
  assert.ok(text.includes('原始成员 2 项'))
  assert.ok(text.includes('错误记录 1 项'))
  assert.equal(anyDangerous(tree), false)
  assert.equal(globalThis.__tgroupXss, 0)
  // Unrecognized/missing v2 structure must not be presented as a derived summary.
  for (const bad of [
    JSON.stringify({ ...v2obj, analysis: { ...v2obj.analysis, text: '   ' } }),
    JSON.stringify({ ...v2obj, analysis: { ...v2obj.analysis, model: '' } }),
    JSON.stringify({ ...v2obj, ev: [[0, 700], [3, 703, 0, 9]] }),
    JSON.stringify({ ...v2obj, ev: 'not-array' }),
    JSON.stringify({ ...v2obj, calls: undefined }),
  ]) {
    const badInfo = T.parseTgroupDisplay(bad)
    assert.equal(badInfo.shape, 'raw', bad.slice(0, 80))
    assert.equal(badInfo.meta.length, 0)
    const badTree = T.TgroupBlock({ payload: bad })
    assert.equal(badTree.props['data-shape'], 'raw')
    assert.equal(anyDangerous(badTree), false)
  }
  delete globalThis.__tgroupXss
})

after(() => { try { rmSync(tmp, { recursive: true, force: true }) } catch {} })
