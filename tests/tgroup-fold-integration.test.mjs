// v1.10.83 [Tgroup] Phase-1 fold integration tests: default-off gating, budget trigger, one-attempt
// session-model call, all-or-nothing fallback, single checkpoint commit and exact spans.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
for (const k of ['DSH_CONTEXTINJECTOR_ENABLED', 'DSH_CONTEXTINJECTOR_TEST_ROUND', 'DSH_CONTEXTINJECTOR_TRACE', 'DSH_CONTEXTINJECTOR_FOLD_AT_TURN_END', 'DSH_CONTEXTINJECTOR_FOLD_JOIN_MS', 'DSH_CONTEXTINJECTOR_NATIVE_RESET', 'DSH_CONTEXTINJECTOR_TGROUP_KILL']) delete process.env[k]
const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-fold-'))
for (const d of ['web', 'condense', 'toolfold']) mkdirSync(join(root, 'code', d), { recursive: true })
for (const f of ['web/contextinjector.mjs', 'web/transcript-budget.mjs', 'web/tgroup.mjs', 'web/tgroup-runtime.mjs', 'condense/chunk.mjs', 'condense/ivr.mjs', 'toolfold/toolfold.mjs']) copyFileSync(join(SRC, f), join(root, 'code', f))
const stateDir = join(root, 'state')
mkdirSync(stateDir, { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = stateDir
const CONTROL = join(stateDir, 'control.json')
const writeControl = (obj) => writeFileSync(CONTROL, JSON.stringify(obj), 'utf8')
const mod = await import(pathToFileURL(join(root, 'code', 'web', 'contextinjector.mjs')).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(20) } return fn() }
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const count = (text, needle) => text.split(needle).length - 1

function makeHost(sid, llm) {
  const events = []
  const appended = []
  const nodes = []
  const handlers = {}
  let seq = 1000
  const next = () => ++seq
  const ctx = {
    on(name, h) { (handlers[name] ??= []).push(h) },
    inject() {},
    get(name) { return name === 'llm' ? llm : null },
    llm,
    effect(execute) { try { const it = execute(); if (it && typeof it.next === 'function') it.next() } catch { /* ignore */ } },
  }
  mod.default.apply(ctx)
  const session = {
    id: sid,
    surface: { nodes },
    ownEvents: () => events,
    eventAt: (s) => events[s],
    deriveEventMessage: (ev) => ev?.__msg ?? null,
    deriveMessages: () => nodes.map((s) => events[s]?.__msg).filter(Boolean),
    requestHeader: () => ({ config: { provider: 'fake', model: 'fake-model' } }),
    append(type, data, meta) {
      const seqNo = next()
      if (type === 'compaction/summary') {
        const seqs = data.shadowedSeqs ?? []
        const start = nodes.indexOf(data.shadowedRange?.start)
        const end = nodes.indexOf(data.shadowedRange?.end)
        const expected = start >= 0 && end >= start ? nodes.slice(start, end + 1) : []
        if (!same(expected, seqs)) throw new Error('host-summary-span-mismatch')
        const ev = { seq: seqNo, type, data }
        events[seqNo] = ev; appended.push(ev)
        return ev
      }
      if (type === 'compaction/start' || type === 'compaction/end') {
        const ev = { seq: seqNo, type, data }
        events[seqNo] = ev; appended.push(ev)
        return ev
      }
      if (type === 'user/message') {
        const op = meta?.surfaceOp
        if (op?.op === 'replace') {
          const i = nodes.indexOf(op.startSeq)
          const j = nodes.indexOf(op.endSeq)
          if (i < 0 || j < i) throw new Error('replace-range-not-on-surface')
          const removed = nodes.slice(i, j + 1)
          const sources = meta?.sourceEventSeqs ?? []
          const missing = removed.filter((s) => !sources.includes(s))
          if (missing.length) throw new Error('replace-source-missing:' + missing.join(','))
          const ev = { seq: seqNo, type, data, meta, __msg: data }
          events[seqNo] = ev; appended.push(ev); nodes.splice(i, removed.length, seqNo)
          return ev
        }
      }
      throw new Error('unexpected-append:' + type)
    },
  }
  const addMessage = (role, text, sourceKind = role === 'assistant' ? 'model' : 'user') => {
    const s = next()
    const msg = { role, source: { kind: sourceKind }, content: [{ type: 'text', text }] }
    const ev = { seq: s, type: role + '/message', data: msg, __msg: msg, surfaceOp: 'append' }
    events[s] = ev; nodes.push(s); return s
  }
  const addAssistantTools = (calls) => {
    const s = next()
    const content = calls.map((c) => ({ type: 'tool-call', id: c.id, name: c.name, arguments: c.arguments }))
    const msg = { role: 'assistant', source: { kind: 'model' }, content }
    const ev = { seq: s, type: 'assistant/message', data: msg, __msg: msg, surfaceOp: 'append' }
    events[s] = ev; nodes.push(s); return s
  }
  const addToolResult = (callId, text, isError) => {
    const s = next()
    const msg = { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, isError: isError === true, content: [{ type: 'text', text }] }
    const ev = { seq: s, type: 'tool/result', data: msg, __msg: msg, surfaceOp: 'append' }
    events[s] = ev; nodes.push(s); return s
  }
  const fire = (type, data) => {
    const ev = { seq: next(), type, data }
    events[ev.seq] = ev
    for (const h of handlers['session/event'] ?? []) h(session, ev)
  }
  const turnEnd = (turn) => {
    const ev = { seq: next(), type: 'turn/end', data: { turn } }
    events[ev.seq] = ev
    fire('turn/end', { turn })
  }
  return { session, events, appended, nodes, addMessage, addAssistantTools, addToolResult, turnEnd }
}
const own = (host) => host.appended.filter((e) => e.type === 'user/message')
function addRound(host, turn, { n = 8, pathLen = 450 } = {}) {
  host.addMessage('user', 'QUESTION-' + turn + ' ' + 'q'.repeat(20))
  const calls = []
  for (let i = 0; i < n; i++) calls.push({ id: 'call_' + turn + '_' + i, name: 'read', arguments: JSON.stringify({ file_path: 'C:/' + 'x'.repeat(pathLen) + '_' + i }) })
  host.addAssistantTools(calls)
  for (const c of calls) host.addToolResult(c.id, 'E', true)
  host.addMessage('assistant', 'FINAL-ANSWER-' + turn)
}
function makeLlm() {
  const calls = []
  const behavior = { type: 'stop', round: 1, analysis: '早期工具调用均失败；已记录。' }
  return {
    calls, behavior,
    stream(req) {
      calls.push(req)
      const b = { ...behavior }
      return (async function* () {
        if (b.type === 'stop') {
          // v1.10.88: answer batched prompts with the strict items envelope; single prompts stay unchanged.
          const userText = String(req.messages?.[0]?.content?.[0]?.text ?? '')
          const rb = /^ROUNDS: ([0-9, ]+)$/m.exec(userText)
          let text
          if (b.badJson) text = 'not-json-at-all'
          else if (rb) text = JSON.stringify({ items: rb[1].split(',').map((x) => ({ round: Number(x.trim()), analysis: b.analysis })) })
          else text = JSON.stringify({ round: b.round, analysis: b.analysis })
          yield { type: 'text-delta', text }
          yield { type: 'usage', usage: { inputTokens: 120, cacheReadTokens: 0, outputTokens: 25, totalTokens: 145 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } else {
          yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'error', failure: { code: b.code || 'UNSUPPORTED_REASONING_EFFORT', message: 'effort not supported' } } }
        }
      })()
    },
  }
}
const baseControl = (sid, extra = {}) => ({ enabled: true, sessions: [sid], foldMinShadowBytes: 0, segments: false, standalone: false, keepInject: true, transcriptBudgetBytes: 1, transcriptKeepRounds: 1, ...extra })
const tgroupCfg = (sid, extra = {}) => ({ enabled: true, allowSessions: [sid], maxCallsPerFold: 1, maxInputUtf8Bytes: 262144, maxOutputTokens: 4096, maxWallMs: 5000, minNetSavingBytes: 48, ...extra })
const lastFoldOf = (sid) => JSON.parse(readFileSync(join(stateDir, '.ctxinjector', 'last-fold', sid + '.json'), 'utf8'))
const rawPathOf = (sid) => join(stateDir, '.ctxinjector', 'raw', sid + '.jsonl')

test('default off: no Tgroup model call and no tgroup fields even when over budget', async () => {
  const sid = 'tg-fold-off'
  const llm = makeLlm()
  writeControl(baseControl(sid))
  const host = makeHost(sid, llm)
  addRound(host, 1); host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  addRound(host, 2); host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(llm.calls.length, 0)
  const lf = lastFoldOf(sid)
  assert.equal(lf.full.includes('[Tgroup] '), false)
  assert.equal('tgroup' in lf.transcriptBudget, false)
  assert.equal('tgroup' in lf, false)
  assert.equal(count(lf.full, 'FINAL-ANSWER-1'), 1)
})

test('gate: enabled but sid not allowlisted -> skipped report, zero calls, baseline unchanged', async () => {
  const sid = 'tg-fold-gate'
  const llm = makeLlm()
  writeControl(baseControl(sid, { tgroup: tgroupCfg('some-other-session') }))
  const host = makeHost(sid, llm)
  addRound(host, 1); host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  addRound(host, 2); host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(llm.calls.length, 0)
  const lf = lastFoldOf(sid)
  assert.equal(lf.full.includes('[Tgroup] '), false)
  assert.equal(lf.transcriptBudget.tgroup.status, 'skipped')
  assert.match(lf.transcriptBudget.tgroup.reason, /gate:sid-not-allowed/)
})

test('applied: raw from prior folds -> one session-model call; exact spans; Tgroup opaque on later fold', async () => {
  const sid = 'tg-fold-apply'
  const llm = makeLlm()
  writeControl(baseControl(sid, { tgroup: tgroupCfg(sid) }))
  const host = makeHost(sid, llm)
  // Round 1: first fold has no raw yet -> no candidate/model call; raw is archived after commit.
  addRound(host, 1); host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  await waitFor(() => existsSync(rawPathOf(sid)))
  assert.equal(llm.calls.length, 0, 'first fold cannot summarize a round whose raw is not yet on disk')
  assert.ok(existsSync(rawPathOf(sid)), 'raw archive written after commit')
  const lf1 = lastFoldOf(sid)
  assert.equal(lf1.full.includes('[Tgroup] '), false)
  assert.equal(lf1.transcriptBudget.tgroup.status, 'skipped')

  // Round 2 fold: round1 is now eligible (currentRound=2, keepRounds=1) and raw is complete.
  llm.behavior.round = 1
  const beforeLen = host.events.length
  addRound(host, 2); host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(llm.calls.length, 1, 'exactly one candidate/call per fold')
  const req = llm.calls[0]
  assert.equal(req.provider, 'fake'); assert.equal(req.model, 'fake-model')
  assert.equal(req.temperature, 0)
  assert.equal(req.reasoningEffort, 'off')
  assert.equal(req.maxTokens, 4096)
  assert.match(String(req.sessionId), /^rcs-tgroup-aux-/); assert.notEqual(req.sessionId, 'session-' + sid)
  assert.ok(!('tools' in req) && !('functions' in req))
  assert.equal(req.messages.length, 1)
  const lf2 = lastFoldOf(sid)
  const tb = lf2.transcriptBudget
  assert.equal(tb.tgroup.status, 'applied')
  assert.equal(tb.tgroup.round, 1)
  assert.equal(tb.tgroup.turn > 1000, true)
  assert.deepEqual(tb.tgroup.rawSeqs.length, 8)
  assert.equal(tb.tgroup.call.attempts, 1)
  assert.equal(tb.tgroup.call.usage.inputTokens, 120)
  assert.equal(tb.tgroup.call.usage.outputTokens, 25)
  assert.equal(tb.tgroup.prompt.id, 'tgroup-p1')
  assert.ok(tb.tgroupSavedBytes >= 48)
  assert.equal(tb.afterBytes, Buffer.byteLength(lf2.full, 'utf8'))
  assert.equal(tb.savedBytes, tb.beforeBytes - tb.afterBytes)
  assert.equal(tb.shortfall, Math.max(0, tb.afterBytes - 1))
  assert.equal(lf2.full.includes('[Tgroup] '), true)
  assert.equal(count(lf2.full, '[Tgroup] '), 1)
  assert.equal(count(lf2.full, 'FINAL-ANSWER-1'), 1)
  // Round 1 [T] rows are replaced; round 2 [T] rows remain.
  const r1 = lf2.full.split('[ROUND] 1')[1].split('[ROUND] 2')[0]
  assert.equal((r1.match(/^\[T\] /gm) || []).length, 0)
  assert.equal(r1.includes('[Tgroup] '), true)
  const r2 = lf2.full.split('[ROUND] 2')[1] || ''
  assert.equal((r2.match(/^\[T\] /gm) || []).length, 8)
  // Host protocol: last commit is a normal checkpoint replace with exact current span; start/summary/replace/end contiguous.
  const comp = host.appended.filter((e) => ['compaction/start', 'compaction/summary', 'compaction/end'].includes(e.type) || (e.type === 'user/message' && e.meta?.surfaceOp?.op === 'replace'))
  const lastFour = comp.slice(-4)
  assert.deepEqual(lastFour.map((e) => e.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  assert.equal(lastFour[3].data.error, undefined)
  const sum = lastFour[1].data
  const rep = lastFour[2]
  assert.deepEqual(sum.shadowedSeqs, rep.meta.sourceEventSeqs.slice(2))
  assert.ok(rep.meta.sourceEventSeqs.includes(lastFour[0].seq) && rep.meta.sourceEventSeqs.includes(lastFour[1].seq))
  // Group index exists and validates against committed last-fold.full.
  const g = tb.tgroup.g
  const Rt = await import(pathToFileURL(join(root, 'code', 'web', 'tgroup-runtime.mjs')).href)
  const idx = Rt.readTgroupIndex(join(stateDir, '.ctxinjector', 'tgroup-index'), sid, g, { lastFoldFull: lf2.full })
  assert.equal(idx.ok, true, JSON.stringify(idx))
  assert.deepEqual(idx.raw, tb.tgroup.rawSeqs)
  const groupLine = lf2.full.split('\n').find((l) => l.startsWith('[Tgroup] '))
  assert.equal(idx.line, groupLine)
  // Later fold: existing Tgroup is opaque (not re-summarized); the next eligible round is 2.
  llm.behavior.round = 2
  addRound(host, 3); host.turnEnd(3)
  await waitFor(() => own(host).length === 3)
  assert.equal(llm.calls.length, 2)
  const prompt2 = llm.calls[1].system + '\n' + llm.calls[1].messages[0].content[0].text
  assert.match(prompt2, /ROUND: 2/)
  assert.equal(prompt2.includes('QUESTION-1'), false, 'existing Tgroup round must not be re-summarized')
  const lf3 = lastFoldOf(sid)
  assert.equal(count(lf3.full, '[Tgroup] '), 2)
  assert.equal(lf3.full.includes(groupLine), true, 'existing Tgroup line stays byte-identical')
  const r1b = lf3.full.split('[ROUND] 1')[1].split('[ROUND] 2')[0]
  assert.equal(count(r1b, '[Tgroup] '), 1)
})

test('fallback: reasoningEffort off rejection -> one attempt only, baseline commits unchanged, no Tgroup', async () => {
  const sid = 'tg-fold-fail'
  const llm = makeLlm()
  writeControl(baseControl(sid, { tgroup: tgroupCfg(sid) }))
  const host = makeHost(sid, llm)
  addRound(host, 1); host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  assert.equal(llm.calls.length, 0)
  llm.behavior.type = 'error'; llm.behavior.code = 'UNSUPPORTED_REASONING_EFFORT'
  addRound(host, 2); host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(llm.calls.length, 1, 'must not retry without off / fallback to another route')
  assert.equal(llm.calls[0].reasoningEffort, 'off')
  const lf = lastFoldOf(sid)
  assert.equal(lf.full.includes('[Tgroup] '), false)
  const tb = lf.transcriptBudget
  assert.equal(tb.tgroup.status, 'fallback')
  assert.match(tb.tgroup.reason, /call:UNSUPPORTED_REASONING_EFFORT/)
  assert.equal(tb.tgroup.call.attempts, 1)
  assert.equal(tb.tgroup.tgroupSavedBytes, 0)
  assert.equal(tb.tgroup.finalAfterBytes, tb.tgroup.baselineAfterBytes)
  // Deterministic baseline still committed: all 8 round-1 and all 8 round-2 [T] rows are present.
  assert.equal((lf.full.match(/^\[T\] /gm) || []).length, 16)
  // Invalid response also falls back baseline, no partial group.
  llm.behavior.type = 'stop'; llm.behavior.badJson = true
  addRound(host, 3); host.turnEnd(3)
  await waitFor(() => own(host).length === 3)
  assert.equal(llm.calls.length, 2)
  const lf2 = lastFoldOf(sid)
  assert.equal(lf2.full.includes('[Tgroup] '), false)
  assert.equal(lf2.transcriptBudget.tgroup.status, 'fallback')
  assert.match(lf2.transcriptBudget.tgroup.reason, /response:/)
})
test('batch applied: two eligible rounds -> one model call, two separate single-round Tgroups and indexes in one commit', async () => {
  const sid = 'tg-fold-batch'
  const llm = makeLlm()
  // First two folds only build the deterministic transcript and archive raw; Tgroup is not configured yet.
  writeControl(baseControl(sid))
  const host = makeHost(sid, llm)
  addRound(host, 1, { n: 1, pathLen: 800 }); host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  await waitFor(() => existsSync(rawPathOf(sid)))
  addRound(host, 2, { n: 20, pathLen: 800 }); host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(llm.calls.length, 0)
  // Round 1 has 1 [T] row (<12): pool it with round 2. 1+20=21 > 10*2, so round 3 is not included.
  writeControl(baseControl(sid, { tgroup: tgroupCfg(sid) }))
  addRound(host, 3, { n: 2, pathLen: 800 }); host.turnEnd(3)
  await waitFor(() => own(host).length === 3)
  await waitFor(() => lastFoldOf(sid).round === 3)
  assert.equal(llm.calls.length, 1, 'one model call for the whole pooled bundle')
  const req = llm.calls[0]
  const userText = String(req.messages?.[0]?.content?.[0]?.text ?? '')
  assert.match(userText, /^ROUNDS: 1, 2$/m)
  assert.ok(userText.includes('QUESTION-1 ') && userText.includes('QUESTION-2 '))
  assert.equal(req.reasoningEffort, 'off'); assert.equal(req.temperature, 0); assert.equal(req.maxTokens, 4096)
  assert.ok(!('tools' in req))
  const lf = lastFoldOf(sid)
  const tb = lf.transcriptBudget
  const rep = tb.tgroup
  assert.equal(rep.status, 'applied', JSON.stringify(rep, null, 2))
  assert.deepEqual(rep.rounds, [1, 2]); assert.equal(rep.roundCount, 2); assert.equal(rep.items.length, 2)
  assert.equal(rep.memberCount, 21); assert.equal(rep.items[0].memberCount, 1); assert.equal(rep.items[1].memberCount, 20)
  assert.equal(rep.prompt.id, 'tgroup-p1-batch'); assert.deepEqual(rep.prompt.rounds, [1, 2]); assert.ok(rep.prompt.inputUtf8Bytes < 262144)
  assert.equal(rep.call.attempts, 1); assert.equal(rep.call.usage.inputTokens, 120)
  assert.equal(rep.finalAfterBytes, Buffer.byteLength(lf.full, 'utf8'))
  assert.equal(rep.tgroupSavedBytes, rep.baselineAfterBytes - rep.finalAfterBytes); assert.ok(rep.tgroupSavedBytes >= 48)
  assert.equal(tb.savedBytes, tb.beforeBytes - tb.afterBytes)
  assert.equal(tb.afterBytes, Buffer.byteLength(lf.full, 'utf8'))
  assert.equal(tb.deterministicSavedBytes + tb.tgroupSavedBytes, tb.savedBytes)
  assert.equal('round' in rep, false, 'batch report must not claim one ambiguous representative round')
  assert.equal(count(lf.full, '[Tgroup] '), 2)
  const TgLocal = await import(pathToFileURL(join(root, 'code', 'web', 'tgroup.mjs')).href)
  const scan = TgLocal.scanTranscript(lf.full)
  assert.equal(scan.ok, true, JSON.stringify(scan.issues)); assert.equal(scan.tgroups.length, 2)
  assert.deepEqual(scan.tgroups.map((g) => g.round).sort((a, b) => a - b), [1, 2])
  const r1 = lf.full.split('[ROUND] 1')[1].split('[ROUND] 2')[0]
  const r2 = lf.full.split('[ROUND] 2')[1].split('[ROUND] 3')[0]
  const r3 = lf.full.split('[ROUND] 3')[1] || ''
  assert.equal((r1.match(/^\[T\] /gm) || []).length, 0); assert.equal((r1.match(/^\[Tgroup\] /gm) || []).length, 1)
  assert.equal((r2.match(/^\[T\] /gm) || []).length, 0); assert.equal((r2.match(/^\[Tgroup\] /gm) || []).length, 1)
  assert.equal((r3.match(/^\[T\] /gm) || []).length, 2); assert.equal((r3.match(/^\[Tgroup\] /gm) || []).length, 0)
  assert.ok(r1.includes('FINAL-ANSWER-1') && r2.includes('FINAL-ANSWER-2'), 'non-T rows stay in their own rounds')
  // Both group indexes are written only after commit and validate against last-fold.full + their own canonical lines.
  const Rt = await import(pathToFileURL(join(root, 'code', 'web', 'tgroup-runtime.mjs')).href)
  const indexDir = join(stateDir, '.ctxinjector', 'tgroup-index', sid)
  assert.ok(existsSync(indexDir))
  for (const item of rep.items) {
    const idx = Rt.readTgroupIndex(join(stateDir, '.ctxinjector', 'tgroup-index'), sid, item.g, { lastFoldFull: lf.full })
    assert.equal(idx.ok, true, JSON.stringify(idx)); assert.equal(idx.round, item.round); assert.deepEqual(idx.raw, item.rawSeqs)
    const matchingLine = lf.full.split('\n').find((line) => {
      if (!line.startsWith('[Tgroup] ')) return false
      const p = TgLocal.parseTgroupLine(line)
      return p.ok && p.g === item.g
    })
    assert.equal(idx.line, matchingLine)
    assert.equal(TgLocal.parseTgroupLine(idx.line).wireVersion, 2)
    const body = readFileSync(join(indexDir, item.g + '.json'), 'utf8')
    assert.equal(body.includes('analysis'), false, 'index stores lookup metadata only')
  }
})
