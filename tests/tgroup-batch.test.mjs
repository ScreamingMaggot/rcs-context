// v1.10.88 batch/pooling contract tests: one model call for several rounds, one separate
// single-round [Tgroup] per round, common net-saving gate, all-or-nothing fallback on any failure.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Tg from '../web/tgroup.mjs'
import * as Rt from '../web/tgroup-runtime.mjs'

const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-batch-'))
let caseN = 0
function fixture() { caseN += 1; const dir = join(root, 'case' + caseN); mkdirSync(dir, { recursive: true }); return dir }
const pad = (n) => 'p'.repeat(n)
function rawRoundRows(start, n, { text = 'E', error = true, argsPath = 30 } = {}) {
  const rows = []
  rows.push({ seq: start, msg: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'QUESTION-' + start }] } })
  const calls = []
  for (let i = 0; i < n; i++) calls.push({ type: 'tool-call', id: 'c' + start + '_' + i, name: 'read', arguments: JSON.stringify({ file_path: pad(argsPath) + '_' + i }) })
  rows.push({ seq: start + 1, msg: { role: 'assistant', source: { kind: 'model' }, content: calls } })
  for (let i = 0; i < n; i++) rows.push({ seq: start + 2 + i, msg: { role: 'tool', toolCallId: 'c' + start + '_' + i, source: { kind: 'tool', callId: 'c' + start + '_' + i }, isError: error, content: [{ type: 'text', text }] } })
  rows.push({ seq: start + 200, msg: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'ANSWER-' + start }] } })
  return rows
}
function writeRaw(dir, sid, rows) {
  const body = rows.slice().sort((a, b) => a.seq - b.seq).map((r) => JSON.stringify(r)).join('\n') + '\n'
  writeFileSync(join(dir, 'session-' + sid + '.jsonl'), body)
}
function makeFixtures(counts, { widthFor = () => 16, skipRawAt = [] } = {}) {
  const starts = []
  let cursor = 10
  for (let i = 0; i < counts.length; i++) { starts.push(cursor); cursor += 400 }
  const rows = []
  const lines = []
  for (let idx = 0; idx < counts.length; idx++) {
    const start = starts[idx], n = counts[idx], width = typeof widthFor === 'function' ? widthFor(idx) : widthFor
    rows.push(...rawRoundRows(start, n))
    lines.push('[ROUND] ' + (idx + 1), '[U] QUESTION-' + start)
    for (let i = 0; i < n; i++) {
      const seq = start + 2 + i
      const head = '[T] read | ' + pad(width) + '_' + i + ' | ERR'
      lines.push(skipRawAt.includes((idx + 1) + ':' + i) ? head : head + ' | raw=' + seq)
    }
    lines.push('[A] ANSWER-' + start)
  }
  return { starts, rows, baselineText: lines.join('\n') }
}
const cfg = (sid, extra = {}) => ({ enabled: true, allowSessions: [sid], maxCallsPerFold: 1, maxInputUtf8Bytes: 262144, maxOutputTokens: 4096, maxWallMs: 5000, minNetSavingBytes: 48, ...extra })
function parseRequest(a) {
  const b = /^ROUNDS: ([0-9, ]+)$/m.exec(a.user)
  if (b) return { batch: true, rounds: b[1].split(',').map((x) => Number(x.trim())) }
  const m = /^ROUND: (\d+)$/m.exec(a.user)
  return { batch: false, rounds: [Number(m[1])] }
}
function makeEchoModel({ analysis = '这一轮的工具调用与结果已整理。', respond } = {}) {
  const calls = []
  const fn = async (a) => {
    calls.push(a)
    const req = parseRequest(a)
    const custom = respond ? respond(a, req, calls.length) : null
    if (custom && custom.throw) throw new Error('boom')
    if (custom && custom.ok === false) return custom
    const text = custom && typeof custom.text === 'string' ? custom.text : (req.batch
      ? JSON.stringify({ items: req.rounds.map((round) => ({ round, analysis: typeof analysis === 'function' ? analysis(round) : analysis })) })
      : JSON.stringify({ round: req.rounds[0], analysis: typeof analysis === 'function' ? analysis(req.rounds[0]) : analysis }))
    return { ok: true, attempts: 1, wallMs: 3, finish: { kind: 'stop' }, usage: { inputTokens: 10, outputTokens: 5 }, text }
  }
  fn.calls = calls
  return fn
}
function run(dir, sid, fx, opts = {}) {
  writeRaw(dir, sid, fx.rows)
  const baselineText = opts.baselineText ?? fx.baselineText
  return Rt.runTgroupStage({
    sid, baselineText, baselineReport: { afterBytes: Tg.utf8Bytes(baselineText), beforeBytes: Tg.utf8Bytes(baselineText) },
    budgetBytes: opts.budgetBytes ?? 10, currentRound: opts.currentRound ?? 4, keepRounds: opts.keepRounds ?? 1,
    tgroupRaw: opts.tgroupRaw === undefined ? cfg(sid, opts.cfg) : opts.tgroupRaw, sessionGate: 'control',
    rawDir: dir, route: opts.route === undefined ? { provider: 'fake', model: 'fake-model' } : opts.route,
    parseTranscriptRow: null, rawSeqResolver: null, env: opts.env, callModel: opts.callModel,
  })
}
function feedsForRounds(fx, n) {
  const out = []
  for (let i = 0; i < n; i++) {
    const start = fx.starts[i]
    const count = fx.rows.filter((r) => r.seq >= start && r.seq < (fx.starts[i + 1] ?? Infinity) && r.msg.role === 'tool').length
    const events = [
      { kind: 'user', seq: start, text: 'QUESTION-' + start },
      { kind: 'assistant', seq: start + 1, text: '' },
    ]
    for (let j = 0; j < count; j++) {
      events.push({ kind: 'tool-call', seq: start + 1, callId: 'c' + start + '_' + j, tool: 'read', args: JSON.stringify({ file_path: pad(30) + '_' + j }) })
    }
    for (let j = 0; j < count; j++) {
      events.push({ kind: 'tool-result', seq: start + 2 + j, callId: 'c' + start + '_' + j, tool: 'read', text: 'E', status: 'OK' })
    }
    // The empty assistant event is not valid in a skeleton; remove it and let the first user anchor the feed.
    const valid = events.filter((e) => !(e.kind === 'assistant' && e.text === ''))
    const built = Tg.buildTgroupSkeleton({ round: i + 1, turn: start, events: valid })
    assert.equal(built.ok, true, JSON.stringify(built))
    out.push(built)
  }
  return out
}
const shortLineFor = (built) => Tg.formatTgroupLine(built, Tg.createTgroupAnalysis({ text: 'x', provider: 'p', model: 'm' }).analysis).line

test('batch contract: prompt encloses each round separately; strict response requires exact ordered one-per-round items', () => {
  const fx = makeFixtures([1, 2])
  const builts = feedsForRounds(fx, 2)
  const p = Tg.buildTgroupBatchPrompt(builts)
  assert.equal(p.ok, true, JSON.stringify(p))
  assert.equal(p.prompt, Tg.TGROUP_BATCH_PROMPT_ID)
  assert.equal(p.inputUtf8Bytes, Tg.utf8Bytes(p.system) + Tg.utf8Bytes(p.user))
  assert.deepEqual(p.rounds, [1, 2])
  assert.match(p.user, /^ROUNDS: 1, 2$/m)
  assert.ok(p.user.includes('QUESTION-10') && p.user.includes('QUESTION-410'))
  assert.equal(p.system.includes('Do not merge rounds'), true)
  assert.equal(Tg.buildTgroupBatchPrompt([builts[0]]).ok, false, 'one round must use the single-round prompt')
  assert.equal(Tg.buildTgroupBatchPrompt([builts[1], builts[0]]).ok, false, 'rounds must be strictly ordered')
  const okText = JSON.stringify({ items: [{ round: 1, analysis: ' one ' }, { round: 2, analysis: 'two' }] })
  let r = Tg.parseTgroupBatchModelResponse(okText, [1, 2])
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.items, [{ round: 1, analysis: 'one' }, { round: 2, analysis: 'two' }])
  const bad = [
    '```json\n' + okText + '\n```',
    okText + ' trailing',
    JSON.stringify({ round: 1, analysis: 'one' }),
    JSON.stringify({ items: [{ round: 1, analysis: 'one' }] }),
    JSON.stringify({ items: [{ round: 2, analysis: 'two' }, { round: 1, analysis: 'one' }] }),
    JSON.stringify({ items: [{ round: 1, analysis: 'one' }, { round: 2, analysis: 'two' }, { round: 3, analysis: 'x' }] }),
    JSON.stringify({ items: [{ round: 1, analysis: 'one' }, { round: 2, analysis: 'two' }], extra: true }),
    '{"items":[{"round":1,"analysis":"a"},{"round":2,"analysis":"b","round":2}]}' 
  ]
  for (const t of bad) assert.equal(Tg.parseTgroupBatchModelResponse(t, [1, 2]).ok, false, t)
  assert.equal(Tg.parseTgroupBatchModelResponse(JSON.stringify({ items: [{ round: 1, analysis: 'a'.repeat(2049) }, { round: 2, analysis: 'b' }] }), [1, 2]).error, 'analysis-too-long')
  const a = Tg.createTgroupAnalysis({ text: 'a', provider: 'p', model: 'm', promptId: Tg.TGROUP_BATCH_PROMPT_ID })
  assert.equal(a.ok, true); assert.equal(a.analysis.prompt, Tg.TGROUP_BATCH_PROMPT_ID); assert.equal(a.analysis.prompt_sha256, Tg.TGROUP_BATCH_PROMPT_SHA256)
  const line = Tg.formatTgroupLine(builts[0], a.analysis)
  assert.equal(line.ok, true); assert.equal(Tg.parseTgroupLine(line.line).ok, true); assert.equal(Tg.verifyTgroupAgainstFeed(line.line, builts[0]).ok, true)
  assert.equal(Tg.createTgroupAnalysis({ text: 'a', provider: 'p', model: 'm', promptId: 'unknown' }).error, 'invalid-prompt-id')
})

test('placement pooled option: default still rejects a growing round; explicit pooled mode returns its negative delta', () => {
  const fx = makeFixtures([1], { widthFor: () => 10 })
  const built = feedsForRounds(fx, 1)[0]
  const line = shortLineFor(built)
  const strict = Tg.placeTgroupInTranscript(fx.baselineText, 1, line, { minNetSavingBytes: 0 })
  assert.equal(strict.ok, false); assert.equal(strict.error, 'insufficient-net-saving'); assert.ok(strict.savedBytes < 0)
  const pooled = Tg.placeTgroupInTranscript(fx.baselineText, 1, line, { minNetSavingBytes: 0, allowNegativeSaving: true })
  assert.equal(pooled.ok, true, JSON.stringify(pooled)); assert.ok(pooled.savedBytes < 0)
  assert.equal(Tg.placeTgroupInTranscript(fx.baselineText, 1, line, { allowNegativeSaving: 'yes' }).error, 'invalid-allow-negative-saving')
  assert.equal(Tg.scanTranscript(pooled.text).tgroups.length, 1)
})

test('runtime pooled accept: small round 1 hitches to round 2, one batch call yields two separate in-place Tgroups', async () => {
  const dir = fixture(), sid = 'batch-apply'
  const fx = makeFixtures([1, 20, 2], { widthFor: (idx) => idx === 1 ? 700 : 10 })
  const model = makeEchoModel()
  const res = await run(dir, sid, fx, { callModel: model })
  assert.equal(res.applied, true, JSON.stringify(res.report, null, 2))
  assert.equal(model.calls.length, 1, 'exactly one model request for the whole bundle')
  const call = model.calls[0]
  assert.match(call.user, /^ROUNDS: 1, 2$/m)
  assert.ok(call.user.includes('QUESTION-10') && call.user.includes('QUESTION-410'))
  const rep = res.report
  assert.equal(rep.status, 'applied'); assert.deepEqual(rep.rounds, [1, 2]); assert.equal(rep.items.length, 2)
  assert.equal(rep.items[0].round, 1); assert.equal(rep.items[0].memberCount, 1); assert.equal(rep.items[1].memberCount, 20)
  assert.equal(rep.prompt.id, Tg.TGROUP_BATCH_PROMPT_ID); assert.equal(rep.prompt.rounds.length, 2)
  assert.equal(rep.prompt.inputUtf8Bytes, Tg.utf8Bytes(call.system) + Tg.utf8Bytes(call.user))
  assert.equal(rep.call.attempts, 1); assert.equal(rep.finalAfterBytes, Tg.utf8Bytes(res.text))
  assert.equal(rep.tgroupSavedBytes, rep.baselineAfterBytes - rep.finalAfterBytes); assert.ok(rep.tgroupSavedBytes >= 48)
  assert.equal(res.groups.length, 2); assert.equal('group' in res, false, 'batch has no ambiguous singular group')
  // Round 1 is a genuinely growing replacement; only the pooled aggregate lets it ride along.
  const r1Strict = Tg.placeTgroupInTranscript(fx.baselineText, 1, res.groups[0].line, { minNetSavingBytes: 0 })
  assert.equal(r1Strict.error, 'insufficient-net-saving'); assert.ok(r1Strict.savedBytes < 0)
  const r1Pooled = Tg.placeTgroupInTranscript(fx.baselineText, 1, res.groups[0].line, { allowNegativeSaving: true })
  assert.ok(r1Pooled.savedBytes < 0, 'small round does not independently pay for its line')
  const scan = Tg.scanTranscript(res.text)
  assert.equal(scan.ok, true, JSON.stringify(scan.issues)); assert.equal(scan.tgroups.length, 2)
  for (const g of res.groups) {
    assert.equal(g.round === 1 || g.round === 2, true)
    const parsed = Tg.parseTgroupLine(g.line); assert.equal(parsed.ok, true); assert.equal(parsed.value.round, g.round)
  }
  const block = (text, r, end) => { const a = text.indexOf('[ROUND] ' + r + '\n'); const b = end ? text.indexOf('[ROUND] ' + end + '\n') : text.length; return text.slice(a, b < 0 ? text.length : b) }
  assert.equal((block(res.text, 1, 2).match(/^\[Tgroup\] /gm) || []).length, 1)
  assert.equal((block(res.text, 2, 3).match(/^\[Tgroup\] /gm) || []).length, 1)
  assert.equal((block(res.text, 1, 2).match(/^\[T\] /gm) || []).length, 0)
  assert.equal((block(res.text, 2, 3).match(/^\[T\] /gm) || []).length, 0)
  assert.equal(block(res.text, 3) === block(fx.baselineText, 3), true, 'round 3 remains byte-identical')
  assert.equal(block(res.text, 3).includes('QUESTION-810') && block(res.text, 3).includes('ANSWER-810'), true)
})

test('pooled reject: individually valid Tgroups whose aggregate grows bytes are all rolled back', async () => {
  const dir = fixture(), sid = 'batch-net-negative'
  // Upper bound with 1-char analyses is positive (so the pre-call guard allows the call), but the
  // model's long (still contract-valid) analyses make the aggregate grow: the whole batch must roll back.
  const fx = makeFixtures([1, 20, 2], { widthFor: (idx) => idx === 1 ? 300 : 10 })
  const model = makeEchoModel({ analysis: '长'.repeat(1000) })
  const res = await run(dir, sid, fx, { callModel: model })
  assert.equal(model.calls.length, 1)
  assert.equal(res.applied, false); assert.equal(res.text, fx.baselineText)
  assert.equal(res.report.status, 'fallback'); assert.equal(res.report.reason, 'insufficient-net-saving'); assert.ok(res.report.savedBytes < 0)
  assert.equal('group' in res, false); assert.equal('groups' in res, false)
  assert.equal(Tg.scanTranscript(res.text).tgroups.length, 0)
})

test('pre-call profitability guard: a batch whose smallest valid Tgroups cannot meet net saving is skipped with zero calls', async () => {
  const dir = fixture(), sid = 'batch-not-profitable'
  const fx = makeFixtures([1, 20, 2], { widthFor: () => 10 })
  const model = makeEchoModel()
  const res = await run(dir, sid, fx, { callModel: model })
  assert.equal(model.calls.length, 0)
  assert.equal(res.applied, false); assert.equal(res.text, fx.baselineText)
  assert.equal(res.report.status, 'skipped'); assert.equal(res.report.reason, 'not-profitable')
  // The 1+20 bundle is unprofitable; retry drops round 1 and tests round 2 alone, which is also unprofitable.
  const np = res.report.skipped.filter((s) => s.reason === 'not-profitable')
  const pair = np.find((s) => s.round === 1 && Array.isArray(s.rounds) && s.rounds.join(',') === '1,2')
  assert.ok(pair, JSON.stringify(res.report.skipped))
  assert.ok(Number.isFinite(pair.maxPossibleSavingBytes) && pair.maxPossibleSavingBytes < 48, JSON.stringify(pair))
  assert.ok(pair.minimalGroupLineBytes > 0 && pair.baselineTRowBytes > 0)
  assert.ok(np.some((s) => s.round === 2), 'retry must test the next ready round instead of starving it')
  assert.equal(res.report.call.attempted, false)
  assert.equal(Tg.scanTranscript(res.text).tgroups.length, 0)
})
test('invalid batch responses roll back every round together: malformed envelope, order, count, duplicate key, oversized second analysis', async () => {
  const dir = fixture(), sid = 'batch-response-errors'
  const fx = makeFixtures([1, 20], { widthFor: () => 700 })
  const good = [{ round: 1, analysis: 'A' }, { round: 2, analysis: 'B' }]
  const variants = [
    { label: 'envelope', text: JSON.stringify({ round: 1, analysis: 'A' }), reason: 'response:response-keys' },
    { label: 'order', text: JSON.stringify({ items: [good[1], good[0]] }), reason: 'response:round-mismatch' },
    { label: 'count', text: JSON.stringify({ items: [good[0]] }), reason: 'response:item-count-mismatch' },
    { label: 'duplicate key', text: '{"items":[{"round":1,"analysis":"A"},{"round":2,"analysis":"B","round":2}]}', reason: 'response:duplicate-key' },
    { label: 'second analysis too long', text: JSON.stringify({ items: [{ round: 1, analysis: 'A' }, { round: 2, analysis: 'B'.repeat(2049) }] }), reason: 'response:analysis-too-long' },
  ]
  for (const v of variants) {
    const model = makeEchoModel({ respond: () => ({ text: v.text }) })
    const res = await run(dir, sid, fx, { callModel: model })
    assert.equal(model.calls.length, 1, v.label)
    assert.equal(res.applied, false, v.label); assert.equal(res.text, fx.baselineText, v.label)
    assert.equal(res.report.status, 'fallback', v.label); assert.equal(res.report.reason, v.reason, v.label)
    assert.deepEqual(res.report.rounds, [1, 2], v.label)
    assert.equal(Tg.scanTranscript(res.text).tgroups.length, 0, v.label)
  }
})

test('selection rule: 12+ first round stays single; 1+2+30 pools three because 33>30; batch count capped at 8', async () => {
  {
    const dir = fixture(), sid = 'sel-single-12'
    const fx = makeFixtures([12, 20, 2], { widthFor: () => 700 })
    const model = makeEchoModel()
    const res = await run(dir, sid, fx, { callModel: model })
    assert.equal(model.calls.length, 1); assert.match(model.calls[0].user, /^ROUND: 1$/m)
    assert.equal(res.applied, true, JSON.stringify(res.report)); assert.deepEqual(res.report.rounds, [1]); assert.equal(res.report.prompt.id, Tg.TGROUP_PROMPT_ID)
  }
  {
    const dir = fixture(), sid = 'sel-three'
    const fx = makeFixtures([1, 2, 30], { widthFor: () => 1000 })
    const model = makeEchoModel()
    const res = await run(dir, sid, fx, { currentRound: 4, callModel: model })
    assert.equal(model.calls.length, 1); assert.match(model.calls[0].user, /^ROUNDS: 1, 2, 3$/m)
    assert.equal(res.applied, true, JSON.stringify(res.report)); assert.deepEqual(res.report.rounds, [1, 2, 3])
  }
  {
    const dir = fixture(), sid = 'sel-cap-eight'
    const fx = makeFixtures(Array(9).fill(1), { widthFor: () => 2500 })
    const model = makeEchoModel()
    const res = await run(dir, sid, fx, { currentRound: 10, callModel: model })
    assert.equal(model.calls.length, 1); assert.match(model.calls[0].user, /^ROUNDS: 1, 2, 3, 4, 5, 6, 7, 8$/m)
    assert.equal(res.applied, true, JSON.stringify(res.report)); assert.deepEqual(res.report.rounds, [1,2,3,4,5,6,7,8]); assert.equal(res.groups.length, 8)
    assert.equal(Tg.scanTranscript(res.text).tgroups.length, 8)
    const r9 = res.text.slice(res.text.indexOf('[ROUND] 9\n'))
    assert.equal((r9.match(/^\[T\] /gm) || []).length, 1, 'ninth eligible round remains untouched')
  }
})

test('batch input cap: oldest small round dropped and retried; huge single round skipped; later round still single', async () => {
  const dir = fixture(), sid = 'batch-cap'
  const fx = makeFixtures([1, 1, 2], { widthFor: () => 700 })
  // Make round 2's raw result alone exceed the 4096-byte prompt cap; round 1 and round 3 individually fit
  // but their combined batch does not. Longer tool-call arguments in rounds 1 and 3 create that shape.
  for (const r of fx.rows) {
    const role = r.msg.role, seq = r.seq
    if (role === 'tool' && seq >= 410 && seq < 810) r.msg.content[0].text = 'H'.repeat(10000)
    if (role === 'assistant' && Array.isArray(r.msg.content)) {
      const inR1 = seq >= 10 && seq < 410, inR3 = seq >= 810
      if (inR1 || inR3) {
        let j = 0
        for (const b of r.msg.content) if (b.type === 'tool-call') b.arguments = JSON.stringify({ file_path: pad(600) + '_' + (j++) })
      }
    }
  }
  const model = makeEchoModel()
  const res = await run(dir, sid, fx, { cfg: { maxInputUtf8Bytes: 4096 }, callModel: model })
  assert.equal(model.calls.length, 1)
  assert.match(model.calls[0].user, /^ROUND: 3$/m)
  assert.equal(res.applied, true, JSON.stringify(res.report))
  assert.deepEqual(res.report.rounds, [3])
  assert.equal(res.report.prompt.id, Tg.TGROUP_PROMPT_ID)
  const sk = res.report.skipped || []
  assert.ok(sk.some((s) => s.round === 2 && s.reason === 'input-too-large'), JSON.stringify(sk))
  assert.ok(sk.some((s) => s.round === 1 && s.reason === 'batch-input-too-large' && Array.isArray(s.rounds) && s.rounds.includes(3)), JSON.stringify(sk))
  const scan = Tg.scanTranscript(res.text); assert.equal(scan.ok, true)
  assert.equal(scan.tgroups.length, 1); assert.equal(scan.tgroups[0].round, 3)
  const r1 = res.text.slice(res.text.indexOf('[ROUND] 1\n'), res.text.indexOf('[ROUND] 2\n'))
  assert.equal(r1 === fx.baselineText.slice(fx.baselineText.indexOf('[ROUND] 1\n'), fx.baselineText.indexOf('[ROUND] 2\n')), true, 'dropped round 1 remains byte-identical')
})

test.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })