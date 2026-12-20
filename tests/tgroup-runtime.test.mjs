// v1.10.83 [Tgroup] Phase-1 runtime + single-attempt LLM helper tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as Rt from '../web/tgroup-runtime.mjs'
import * as Tg from '../web/tgroup.mjs'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-rt-'))
let caseN = 0
function fixture() {
  caseN += 1
  const dir = join(root, 'case' + caseN)
  mkdirSync(dir, { recursive: true })
  return dir
}
const pad = (n) => 'p'.repeat(n)
function rawRoundRows(start, n, { text = 'E', error = true, argsPath = 30 } = {}) {
  const rows = []
  rows.push({ seq: start, msg: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'QUESTION-' + start }] } })
  const calls = []
  for (let i = 0; i < n; i++) calls.push({ type: 'tool-call', id: 'c' + start + '_' + i, name: 'read', arguments: JSON.stringify({ file_path: pad(argsPath) + '_' + i }) })
  rows.push({ seq: start + 1, msg: { role: 'assistant', source: { kind: 'model' }, content: calls } })
  for (let i = 0; i < n; i++) rows.push({ seq: start + 2 + i, msg: { role: 'tool', toolCallId: 'c' + start + '_' + i, source: { kind: 'tool', callId: 'c' + start + '_' + i }, isError: error, content: [{ type: 'text', text }] } })
  rows.push({ seq: start + 50, msg: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'ANSWER-' + start }] } })
  return rows
}
function writeRaw(dir, sid, rows) {
  const body = rows.slice().sort((a, b) => a.seq - b.seq).map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n'
  writeFileSync(join(dir, (sid.startsWith('session-') ? '' : 'session-') + sid + '.jsonl'), body)
}
function baseTranscript(roundStarts, { skipRawAt = [] } = {}) {
  const lines = []
  roundStarts.forEach((start, idx) => {
    const r = idx + 1
    lines.push('[ROUND] ' + r)
    lines.push('[U] QUESTION-' + start)
    const n = 2
    for (let i = 0; i < n; i++) {
      const seq = start + 2 + i
      const head = '[T] read | ' + pad(700) + '_' + i + ' | ERR'
      lines.push(skipRawAt.includes(r + ':' + i) ? head : head + ' | raw=' + seq)
    }
    lines.push('[A] ANSWER-' + start)
  })
  return lines.join('\n')
}
function makeCallModel(behavior = {}) {
  const calls = []
  const fn = async (a) => {
    calls.push(a)
    if (behavior.throw) throw new Error('boom')
    const round = behavior.round ?? calls.length
    if (behavior.fail) return { ok: false, attempts: 1, wallMs: 3, error: 'finish=error', errorCode: 'UNSUPPORTED_REASONING_EFFORT', finish: { kind: 'error', code: 'UNSUPPORTED_REASONING_EFFORT' }, usage: null }
    return { ok: true, attempts: 1, wallMs: 3, finish: { kind: 'stop' }, usage: { inputTokens: 10, outputTokens: 5 }, text: JSON.stringify({ round, analysis: behavior.analysis ?? '摘要内容' }) }
  }
  fn.calls = calls
  return fn
}
const cfg = (sid, extra = {}) => ({ enabled: true, allowSessions: [sid], maxCallsPerFold: 1, maxInputUtf8Bytes: 262144, maxOutputTokens: 4096, maxWallMs: 5000, minNetSavingBytes: 48, ...extra })
function run(dir, sid, opts = {}) {
  const rawRows = opts.rawRows ?? []
  if (opts.writeRaw !== false) writeRaw(dir, sid, rawRows)
  const baselineText = opts.baselineText ?? baseTranscript(opts.starts ?? [10, 110], opts)
  return Rt.runTgroupStage({
    sid, baselineText, baselineReport: { afterBytes: Tg.utf8Bytes(baselineText), beforeBytes: Tg.utf8Bytes(baselineText) },
    budgetBytes: opts.budgetBytes ?? 10, currentRound: opts.currentRound ?? 2, keepRounds: opts.keepRounds ?? 1,
    tgroupRaw: opts.tgroupRaw === undefined ? cfg(sid, opts.cfg) : opts.tgroupRaw, sessionGate: opts.sessionGate ?? 'control',
    rawDir: opts.rawDir ?? dir, route: opts.route === undefined ? { provider: 'fake', model: 'fake-model' } : opts.route,
    parseTranscriptRow: null, rawSeqResolver: opts.rawSeqResolver ?? null, env: opts.env,
    callModel: opts.callModel,
  })
}

test('applied: guarded per-round positional backfill for missing raw=, exact replacement, one call', async () => {
  const dir = fixture(), sid = 'rt-apply'
  const rawRows = rawRoundRows(10, 2)
  const call = makeCallModel({ round: 1 })
  // Round 1 row index 1 has no raw=; known pointer row0=12 anchors interval [10,110) with tools 12,13.
  const baselineText = baseTranscript([10, 110], { skipRawAt: ['1:1'] })
  const res = await run(dir, sid, { rawRows, baselineText, starts: [10, 110], currentRound: 2, keepRounds: 1, callModel: call })
  assert.equal(res.applied, true, JSON.stringify(res.report))
  assert.equal(call.calls.length, 1)
  assert.equal(res.report.round, 1)
  assert.deepEqual(res.report.rawSeqs, [12, 13])
  assert.equal(res.report.turn, 10)
  assert.ok(res.report.tgroupSavedBytes >= 48)
  assert.equal(res.report.call.attempts, 1)
  const r1 = res.text.split('[ROUND] 1')[1].split('[ROUND] 2')[0]
  assert.equal((r1.match(/^\[T\] /gm) || []).length, 0)
  assert.equal((r1.match(/^\[Tgroup\] /gm) || []).length, 1)
  const r2 = res.text.split('[ROUND] 2')[1] || ''
  assert.equal((r2.match(/^\[T\] /gm) || []).length, 2)
  // Round 2 untouched raw pointers
  assert.match(r2, /raw=112/)
  assert.match(r2, /raw=113/)
  assert.equal(Tg.parseTgroupLine(res.report.round ? res.text.split('\n').find((l) => l.startsWith('[Tgroup] ')) : '').ok, true)
})

test('selection skips too-large earliest round without a call and picks the next eligible round', async () => {
  const dir = fixture(), sid = 'rt-skip-size'
  const rawRows = [...rawRoundRows(10, 2, { text: 'A'.repeat(5000) }), ...rawRoundRows(110, 2)]
  const call = makeCallModel({ round: 2 })
  const res = await run(dir, sid, {
    rawRows, starts: [10, 110], currentRound: 2, keepRounds: 1, callModel: call,
    cfg: { maxInputUtf8Bytes: 4096 },
  })
  // Only round 1 is eligible when currentRound=2/keepRounds=1, so it is skipped and no call happens.
  assert.equal(call.calls.length, 0)
  assert.equal(res.applied, false)
  assert.equal(res.report.reason, 'no-eligible-round')
  assert.ok(res.report.skipped.some((s) => s.round === 1 && s.reason === 'input-too-large'))
  // Now make both rounds 1 and 2 eligible: currentRound=3, add a protected round 3 line.
  const call2 = makeCallModel({ round: 2 })
  const baseline3 = baseTranscript([10, 110, 210]).split('\n').slice(0, -3).join('\n')
  const res2 = await Rt.runTgroupStage({
    sid, baselineText: baseline3, baselineReport: { afterBytes: Tg.utf8Bytes(baseline3), beforeBytes: Tg.utf8Bytes(baseline3) },
    budgetBytes: 10, currentRound: 3, keepRounds: 1, tgroupRaw: cfg(sid, { maxInputUtf8Bytes: 4096 }), sessionGate: 'control',
    rawDir: dir, route: { provider: 'fake', model: 'm' }, parseTranscriptRow: null, rawSeqResolver: null,
    callModel: call2,
  })
  assert.equal(call2.calls.length, 1)
  assert.equal(res2.applied, true, JSON.stringify(res2.report))
  assert.equal(res2.report.round, 2)
  assert.equal(res2.report.rawSeqs.includes(112), true)
  assert.ok(res2.report.skipped.some((s) => s.round === 1 && s.reason === 'input-too-large'))
})

test('PENDING verdict / synthetic relay / count mismatch / raw parse errors fail closed with zero calls', async () => {
  // PENDING status: raw tool text with business code seq-not-in-raw -> runtime marks round ineligible.
  {
    const dir = fixture(), sid = 'rt-pending'
    const rawRows = rawRoundRows(10, 2, { text: '{"ok":false,"error":"seq-not-in-raw"}', error: false })
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows, currentRound: 2, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.equal(res.applied, false)
    assert.ok(res.report.skipped.some((s) => s.reason.startsWith('events:')), JSON.stringify(res.report))
  }
  // Synthetic relay row in the round makes entire round ineligible.
  {
    const dir = fixture(), sid = 'rt-relay'
    const rawRows = rawRoundRows(10, 2)
    const baselineText = baseTranscript([10, 110]).replace('[A] ANSWER-10', '[T] subagent | agent-1 | OK\n[V] relay text\n[A] ANSWER-10')
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows, baselineText, currentRound: 2, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.equal(res.report.reason, 'no-eligible-round')
    assert.ok(res.report.skipped.some((s) => s.reason === 'synthetic-tool-row'))
  }
  // Count mismatch: baseline has 2 T rows, raw interval has 3 tools.
  {
    const dir = fixture(), sid = 'rt-count'
    const rawRows = rawRoundRows(10, 3)
    // baseline built with only 2 T rows for round 1
    const lines = ['[ROUND] 1', '[U] QUESTION-10', '[T] read | ' + pad(700) + ' | ERR | raw=12', '[T] read | ' + pad(700) + ' | ERR | raw=13', '[A] ANSWER-10', '[ROUND] 2', '[U] QUESTION-110', '[T] read | ' + pad(700) + ' | ERR | raw=112']
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows, baselineText: lines.join('\n'), currentRound: 2, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.ok(res.report.skipped.some((s) => s.round === 1 && s.reason === 'raw-tool-count-mismatch'))
  }
  // Corrupt raw line -> whole stage fails closed before selection.
  {
    const dir = fixture(), sid = 'rt-badraw'
    writeRaw(dir, sid, [rawRoundRows(10, 1)[0], '{not-json'])
    const call = makeCallModel({ round: 1 })
    const baselineText = baseTranscript([10, 110])
    const res = await Rt.runTgroupStage({
      sid, baselineText, baselineReport: { afterBytes: Tg.utf8Bytes(baselineText) }, budgetBytes: 10, currentRound: 2, keepRounds: 1,
      tgroupRaw: cfg(sid), sessionGate: 'control', rawDir: dir, route: { provider: 'fake', model: 'm' },
      parseTranscriptRow: null, callModel: call,
    })
    assert.equal(call.calls.length, 0)
    assert.equal(res.report.reason, 'raw:raw-parse-error')
    assert.equal(res.text, baselineText)
  }
  // Missing raw file
  {
    const dir = fixture(), sid = 'rt-noraw'
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows: [], rawDir: dir, writeRaw: false, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.equal(res.report.reason, 'raw:no-raw-file')
  }
})

test('config/gate/baseline-met/kill-switch/route/call exception all fall back with baseline text unchanged', async () => {
  const dir = fixture(), sid = 'rt-gates'
  const rawRows = rawRoundRows(10, 2)
  const baselineText = baseTranscript([10, 110])
  let call = makeCallModel({ round: 1 })
  let res = await run(dir, sid, { rawRows, baselineText, tgroupRaw: { enabled: true, allowSessions: [sid], unknownKey: 1 }, callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.text, baselineText); assert.equal(res.report.status, 'disabled'); assert.equal(res.report.reason, 'config:unknown-key')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText, tgroupRaw: { enabled: false, allowSessions: [sid] }, callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.report.status, 'disabled')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText, cfg: {}, tgroupRaw: cfg(sid), env: '1', callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.report.reason, 'gate:kill-switch')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText, budgetBytes: 1000000, callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.report.reason, 'baseline-met')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText, route: null, callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.report.status, 'fallback'); assert.equal(res.report.reason, 'route-missing')
  call = makeCallModel({ throw: true })
  res = await run(dir, sid, { rawRows, baselineText, callModel: call })
  assert.equal(call.calls.length, 1); assert.equal(res.text, baselineText); assert.equal(res.report.status, 'fallback'); assert.equal(res.report.reason, 'call:CALL_EXCEPTION')
  // Wrong round in otherwise valid response -> fallback, baseline unchanged
  call = makeCallModel({ round: 9 })
  res = await run(dir, sid, { rawRows, baselineText, callModel: call })
  assert.equal(call.calls.length, 1); assert.equal(res.text, baselineText); assert.equal(res.report.status, 'fallback'); assert.match(res.report.reason, /^response:/)
  // Existing Tgroup in candidate round -> skipped, not summarized again; only round 2 eligible here? use round1 line
  const groupLine = '[Tgroup] ' + JSON.stringify({ v: 1, g: 'tg1-0000000000000000' })
  const baselineWithGroup = baselineText.replace('[A] ANSWER-10', groupLine + '\n[A] ANSWER-10')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText: baselineWithGroup, callModel: call })
  assert.equal(call.calls.length, 0); assert.equal(res.report.reason, 'no-eligible-round')
  assert.ok(res.report.skipped.some((s) => s.reason === 'already-has-tgroup'))
  // v1.10.88 pre-call guard: tiny baseline where even a 1-char Tgroup cannot meet threshold -> zero-call skip.
  const tiny = ['[ROUND] 1', '[U] QUESTION-10', '[T] read | x | ERR | raw=12', '[T] read | y | ERR | raw=13', '[ROUND] 2', '[U] QUESTION-110', '[T] read | z | ERR | raw=112'].join('\n')
  call = makeCallModel({ round: 1 })
  res = await run(dir, sid, { rawRows, baselineText: tiny, callModel: call, cfg: { minNetSavingBytes: 4096 } })
  assert.equal(res.applied, false); assert.equal(res.text, tiny); assert.equal(call.calls.length, 0); assert.equal(res.report.status, 'skipped'); assert.equal(res.report.reason, 'not-profitable')
  const np = res.report.skipped.find((s) => s.round === 1 && s.reason === 'not-profitable'); assert.ok(np && np.maxPossibleSavingBytes < 4096)
})

test('tgroupModelCall: one stream attempt, explicit reasoningEffort off, no tools; stop/error/timeout/empty mapping', async () => {
  const envRoot = fixture()
  process.env.DSH_CONTEXTINJECTOR_STATE_DIR = envRoot
  const modPath = join(SRC, 'web', 'contextinjector.mjs')
  const mod = await import(pathToFileURL(modPath).href + '?t=' + Date.now())
  const baseReq = (beh) => async function* () {
    beh.reqs.push(beh.req)
    if (beh.type === 'throw') throw new Error('network down')
    if (beh.type === 'timeout') {
      await new Promise((resolve) => { const t = setTimeout(resolve, 5000); if (t.unref) t.unref() })
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (beh.type === 'empty') { yield { type: 'finish', reason: { kind: 'stop' } }; return }
    if (beh.type === 'error') {
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'no off' } } }
      return
    }
    yield { type: 'usage', usage: { inputTokens: 11, cacheReadTokens: 4, outputTokens: 9, totalTokens: 24, reasoningTokens: 2 } }
    yield { type: 'text-delta', text: '{"round":1,' }
    yield { type: 'text-delta', text: '"analysis":"ok"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const makeCtx = (beh) => ({ get: () => null, llm: { stream(req) { beh.req = req; return baseReq(beh)(req) } } })
  const route = { provider: 'fake', model: 'fake-model' }

  let beh = { type: 'stop', reqs: [] }
  let r = await mod.tgroupModelCall(makeCtx(beh), route, { system: 'SYS', user: 'USER', maxTokens: 4096, maxWallMs: 5000, sessionId: 'abc' })
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.attempts, 1); assert.equal(r.text, '{"round":1,"analysis":"ok"}')
  assert.equal(r.usage.inputTokens, 11); assert.equal(r.usage.cacheReadTokens, 4); assert.equal(r.usage.outputTokens, 9); assert.equal(r.usage.reasoningTokens, 2)
  assert.equal(beh.req.reasoningEffort, 'off'); assert.equal(beh.req.temperature, 0); assert.equal(beh.req.maxTokens, 4096)
  assert.equal(beh.req.provider, 'fake'); assert.equal(beh.req.model, 'fake-model'); assert.equal(beh.req.purpose, 'compaction')
  assert.equal(beh.req.messages.length, 1); assert.equal(beh.req.messages[0].role, 'user'); assert.equal(beh.req.messages[0].content[0].text, 'USER')
  assert.equal(beh.req.system, 'SYS'); assert.ok(!('tools' in beh.req))
  // v1.10.86: the auxiliary call must never present the live host session id to llm/stream listeners.
  assert.equal(beh.req.sessionId, 'rcs-tgroup-aux-session-abc')
  assert.notEqual(beh.req.sessionId, 'session-abc')
  assert.equal(r.finish.kind, 'stop')

  beh = { type: 'error', reqs: [] }
  r = await mod.tgroupModelCall(makeCtx(beh), route, { system: 'S', user: 'U', maxTokens: 1024, maxWallMs: 5000, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.attempts, 1); assert.equal(r.errorCode, 'UNSUPPORTED_REASONING_EFFORT'); assert.equal(beh.reqs.length, 1, 'no effort/route retry')
  assert.equal(r.usage.inputTokens, 3)

  beh = { type: 'timeout', reqs: [] }
  const t0 = Date.now()
  r = await mod.tgroupModelCall(makeCtx(beh), route, { system: 'S', user: 'U', maxTokens: 1024, maxWallMs: 30, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.errorCode, 'WALL_TIMEOUT'); assert.equal(r.attempts, 1)
  assert.ok(Date.now() - t0 < 1000, 'wall abort must not wait for the slow adapter')

  beh = { type: 'empty', reqs: [] }
  r = await mod.tgroupModelCall(makeCtx(beh), route, { system: 'S', user: 'U', maxTokens: 1024, maxWallMs: 5000, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.errorCode, 'EMPTY_OUTPUT')

  beh = { type: 'throw', reqs: [] }
  r = await mod.tgroupModelCall(makeCtx(beh), route, { system: 'S', user: 'U', maxTokens: 1024, maxWallMs: 5000, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.attempts, 1); assert.equal(r.errorCode, 'STREAM_ERROR')

  // missing llm / route -> attempts 0
  r = await mod.tgroupModelCall({ get: () => null }, route, { system: 'S', user: 'U', maxTokens: 10, maxWallMs: 1000, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.attempts, 0); assert.equal(r.errorCode, 'LLM_UNAVAILABLE')
  beh = { type: 'stop', reqs: [] }
  r = await mod.tgroupModelCall(makeCtx(beh), null, { system: 'S', user: 'U', maxTokens: 10, maxWallMs: 1000, sessionId: 'abc' })
  assert.equal(r.ok, false); assert.equal(r.attempts, 0); assert.equal(r.errorCode, 'ROUTE_MISSING')
})

const trow = (seq, verdict = 'ERR') => '[T] read | ' + pad(700) + ' | ' + verdict + ' | raw=' + seq

test('ownership proof rejects wrong-round pointers, missing anchor, later-human anchor and multi-text-block user', async () => {
  // wrongRoundForward: round1 [U] QUESTION-10 but its raw pointers belong to raw interval anchored at human 110.
  {
    const dir = fixture(), sid = 'rt-owner-fwd'
    const rawRows = [...rawRoundRows(10, 2), ...rawRoundRows(110, 2)]
    const baselineText = ['[ROUND] 1', '[U] QUESTION-10', trow(112), trow(113), '[A] ANSWER-10', '[ROUND] 2', '[U] QUESTION-110', '[A] ANSWER-110'].join('\n')
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows, baselineText, currentRound: 2, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.equal(res.applied, false)
    assert.ok(res.report.skipped.some((s) => s.round === 1 && s.reason === 'raw-anchor-text-mismatch'), JSON.stringify(res.report))
  }
  // wrongRoundReverse: round2 [U] WRONG but its pointers are raw round1 tools (anchor text QUESTION-10).
  {
    const dir = fixture(), sid = 'rt-owner-rev'
    const rawRows = [...rawRoundRows(10, 2), ...rawRoundRows(110, 2)]
    const baselineText = ['[ROUND] 1', '[U] QUESTION-10', '[A] ANSWER-10', '[ROUND] 2', '[U] WRONG-TEXT', trow(12), trow(13), '[A] ANSWER-2', '[ROUND] 3', '[U] NOW'].join('\n')
    const call = makeCallModel({ round: 2 })
    const res = await run(dir, sid, { rawRows, baselineText, currentRound: 3, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.ok(res.report.skipped.some((s) => s.round === 2 && s.reason === 'raw-anchor-text-mismatch'), JSON.stringify(res.report))
  }
  // missingAnchorUsesLaterHuman: raw has only human 110; round1 U QUESTION-10 points at seq112/113.
  {
    const dir = fixture(), sid = 'rt-owner-missing'
    const rawRows = rawRoundRows(110, 2)
    const baselineText = ['[ROUND] 1', '[U] QUESTION-10', trow(112), trow(113), '[A] ANSWER-10', '[ROUND] 2', '[U] QUESTION-110'].join('\n')
    const call = makeCallModel({ round: 1 })
    const res = await run(dir, sid, { rawRows, baselineText, currentRound: 2, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.ok(res.report.skipped.some((s) => s.round === 1 && s.reason === 'raw-anchor-text-mismatch'), JSON.stringify(res.report))
  }
  // multi-text-block human: transcriber creates two ROUND/U rows from one raw message; round2 U is LINE-TWO.
  {
    const dir = fixture(), sid = 'rt-owner-multiblock'
    const rows = [
      { seq: 10, msg: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'LINE-ONE' }, { type: 'text', text: 'LINE-TWO' }] } },
      { seq: 11, msg: { role: 'assistant', source: { kind: 'model' }, content: [
        { type: 'tool-call', id: 'm1', name: 'read', arguments: JSON.stringify({ file_path: 'a' }) },
        { type: 'tool-call', id: 'm2', name: 'read', arguments: JSON.stringify({ file_path: 'b' }) },
      ] } },
      { seq: 12, msg: { role: 'tool', toolCallId: 'm1', source: { kind: 'tool', callId: 'm1' }, isError: true, content: [{ type: 'text', text: 'E' }] } },
      { seq: 13, msg: { role: 'tool', toolCallId: 'm2', source: { kind: 'tool', callId: 'm2' }, isError: true, content: [{ type: 'text', text: 'E' }] } },
    ]
    const baselineText = ['[ROUND] 1', '[U] LINE-ONE', '[ROUND] 2', '[U] LINE-TWO', trow(12), trow(13), '[A] ANSWER-2', '[ROUND] 3', '[U] NOW'].join('\n')
    const call = makeCallModel({ round: 2 })
    const res = await run(dir, sid, { rawRows: rows, baselineText, currentRound: 3, keepRounds: 1, callModel: call })
    assert.equal(call.calls.length, 0)
    assert.ok(res.report.skipped.some((s) => s.round === 2 && s.reason === 'raw-anchor-text-mismatch'), JSON.stringify(res.report))
  }
})

test('image-only raw tool result feeds exact rawMessageText metadata JSON; R text hash matches expander projection', async () => {
  const dir = fixture(), sid = 'rt-image'
  const image = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=', source: { kind: 'tool-image' } }
  const expected = JSON.stringify(image)
  const rows = [
    { seq: 10, msg: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'line1\nline2' }] } },
    { seq: 11, msg: { role: 'assistant', source: { kind: 'model' }, content: [
      { type: 'tool-call', id: 'im1', name: 'read', arguments: JSON.stringify({ file_path: 'a' }) },
      { type: 'tool-call', id: 'im2', name: 'read', arguments: JSON.stringify({ file_path: 'b' }) },
      { type: 'tool-call', id: 'im3', name: 'read', arguments: JSON.stringify({ file_path: 'c' }) },
    ] } },
  ]
  for (const [i, id] of ['im1', 'im2', 'im3'].entries()) rows.push({ seq: 12 + i, msg: { role: 'tool', toolCallId: id, source: { kind: 'tool', callId: id }, isError: false, content: [image] } })
  assert.equal(Rt.rawProjectionText(rows[2].msg), expected, 'raw projection must equal contextinjector rawMessageText metadata JSON')
  const baselineText = ['[ROUND] 1', '[U] line1 line2', trow(12, 'OK'), trow(13, 'OK'), trow(14, 'OK'), '[A] ANSWER-1', '[ROUND] 2', '[U] CURRENT'].join('\n')
  let captured = null
  const call = async (a) => { captured = a; return { ok: true, attempts: 1, wallMs: 2, finish: { kind: 'stop' }, usage: { inputTokens: 5, outputTokens: 4 }, text: JSON.stringify({ round: 1, analysis: '图像元数据记录。' }) } }
  const res = await run(dir, sid, { rawRows: rows, baselineText, currentRound: 2, keepRounds: 1, callModel: call })
  assert.equal(res.applied, true, JSON.stringify(res.report))
  assert.deepEqual(res.report.rawSeqs, [12, 13, 14])
  assert.ok(captured.user.includes('image/png') && captured.user.includes('iVBORw0KGgo='), 'metadata JSON must be in the feed/prompt')
  const parsed = Tg.parseTgroupLine(res.group.line)
  assert.equal(parsed.ok, true)
  // v2 deliberately does not repeat per-event text hashes: feed_sha256 binds the full projected feed
  // (including this exact metadata JSON), and skeleton_sha256 binds feed_sha256 plus the compact events.
  assert.equal(parsed.wireVersion, 2)
  assert.equal(parsed.value.v, 2)
  assert.equal(parsed.value.raw.length, 3)
  assert.equal(parsed.value.calls.length, 3)
  assert.equal(parsed.value.tools.read, 3)
  assert.equal(parsed.g, res.report.g)
  assert.equal(parsed.skeletonSha256, res.report.skeleton_sha256)
  assert.equal(parsed.feedSha256, res.report.feed_sha256)
  assert.equal(JSON.parse(res.group.line.slice(Tg.TGROUP_PREFIX.length)).v, 2)
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(res.group.line.slice(Tg.TGROUP_PREFIX.length)), 'raw'), false)
  assert.equal(res.text.includes('line1 line2'), true, 'baseline [U] stays inline-normalized and is anchor-matched')
})

test.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })


test('tgroupModelCall: synthetic auxiliary session id avoids checkpoint-policy flush deadlock', async () => {
  // Regression for the real-host hang (v1.10.85 production, 3895a619): dsh-session-checkpoint-policy's
  // llm/stream waterfall awaits ctx.sessions.flush(session) before the first chunk whenever options.sessionId
  // names a live session. RCS's own session/flush handler (v1.10.83) awaits the in-flight fold, which is the
  // fold waiting for this very model call -> circular wait until maxWallMs (observed 60s/120s WALL_TIMEOUT;
  // direct provider probe with the same route/body finished in ~4.5s). Here a fake live-session map and a
  // flush gate that only opens when this model call settles reproduce that wait deterministically.
  const envRoot = fixture()
  process.env.DSH_CONTEXTINJECTOR_STATE_DIR = envRoot
  const mod = await import(pathToFileURL(join(SRC, 'web', 'contextinjector.mjs')).href + '?t=' + Date.now())
  const route = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
  const liveSessions = new Set(['session-live-uuid'])
  let callSettled
  const callDone = new Promise((resolve) => { callSettled = resolve })
  let passedCheckpoint = false
  const seen = []
  const ctx = {
    get: () => null,
    llm: {
      async *stream(req) {
        seen.push(req)
        // Exact checkpoint-policy shape: live session -> await sessions.flush(session) -> (side-effect-free gate).
        if (liveSessions.has(req.sessionId)) await callDone
        passedCheckpoint = true
        yield { type: 'text-delta', text: '{"round":1,"analysis":"ok"}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const r = await mod.tgroupModelCall(ctx, route, { system: 'S', user: 'U', maxTokens: 4096, maxWallMs: 5000, sessionId: 'live-uuid' })
  callSettled()
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(passedCheckpoint, true, 'model stream must dispatch without awaiting the in-flight fold flush')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sessionId, 'rcs-tgroup-aux-session-live-uuid')
  assert.equal(liveSessions.has(seen[0].sessionId), false, 'must not name the live host session (checkpoint-policy keys on it)')
  assert.ok(seen[0].sessionId.length > 0, 'non-empty routing id still lets pi-ai Models.applyAuth emit x-opencode-session')
})
