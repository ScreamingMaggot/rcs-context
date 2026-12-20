// v1.10.90: compact [Tgroup] wire v2 — derived fields omitted, content bound by feed_sha256,
// skeleton hash binds compact events; v1 lines stay readable. Pure contract + index roundtrip.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as tg from '../web/tgroup.mjs'
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const rt = await import(pathToFileURL(join(ROOT, 'web', 'tgroup-runtime.mjs')).href)
const P2 = 'TGROUP-P2-SKELETON'
const sha = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const b64 = (hex) => Buffer.from(hex, 'hex').toString('base64url')
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
function nonCanonicalB64(s) {
  const i = ALPHABET.indexOf(s.slice(-1))
  assert.ok(i >= 0)
  return s.slice(0, -1) + ALPHABET[(i + 1) % 64]
}
function makeEvents(callCount = 8) {
  const ev = [{ kind: 'user', seq: 10, text: '请检查目录并修复问题' }]
  for (let i = 0; i < callCount; i++) {
    const seq = 11 + i * 3
    const callId = i === 0 ? 'call_abcdef0123456789abcdef00' : 'call_' + String(i).padStart(4, '0') + 'abcdef0123456789'
    const tool = i % 2 === 0 ? 'pwsh' : 'read'
    ev.push({ kind: 'assistant', seq, text: 'step ' + i })
    ev.push({ kind: 'tool-call', seq, callId, tool, args: JSON.stringify({ i, path: 'D:/tmp/file-' + i + '.txt' }) })
    if (i === 0) {
      ev.push({ kind: 'tool-result', seq: seq + 1, callId, tool, text: 'failure body ' + 'x'.repeat(40), status: 'FAIL', exit: 1, errCode: 'E_ONE', errText: 'boom\nline2' })
    } else if (i === 1) {
      ev.push({ kind: 'tool-result', seq: seq + 1, callId, tool, text: 'read body\n' + 'y'.repeat(30), status: 'OK', exit: 0 })
    } else {
      ev.push({ kind: 'tool-result', seq: seq + 1, callId, tool, text: 'ok body ' + i + ' ' + 'z'.repeat(20), status: 'OK' })
    }
  }
  ev.push({ kind: 'assistant', seq: 11 + callCount * 3, text: 'done' })
  return ev
}
function makeBuilt(callCount = 8) {
  const b = tg.buildTgroupSkeleton({ round: 5, events: makeEvents(callCount) })
  assert.equal(b.ok, true, b.error)
  return b
}
function makeAnalysis(text = '已检查目录并修复问题，结果仍需复核。') {
  const a = tg.createTgroupAnalysis({ text, provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
  assert.equal(a.ok, true, a.error)
  return a.analysis
}
function v2Line(b, text) {
  const f = tg.formatTgroupLine(b, makeAnalysis(text), { wireVersion: 2 })
  assert.equal(f.ok, true, f.error)
  assert.equal(f.wireVersion, 2)
  return f.line
}
const parseWire = (line) => JSON.parse(line.slice(tg.TGROUP_PREFIX.length))

test('v2 compact wire: only non-derivable fields survive; derived g/turn/raw/tools/errors and redundant analysis fixed fields are gone', () => {
  const b = makeBuilt(10)
  const f1 = tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 1 })
  const f2 = tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 2 })
  assert.equal(f1.ok, true); assert.equal(f2.ok, true)
  const l1 = f1.line, l2 = f2.line
  const o1 = parseWire(l1), o2 = parseWire(l2)
  assert.deepEqual(Object.keys(o1), tg.TGROUP_KEYS)
  assert.deepEqual(Object.keys(o2), tg.TGROUP_V2_KEYS)
  assert.equal(o2.v, 2)
  assert.deepEqual(Object.keys(o2.analysis), tg.TGROUP_V2_ANALYSIS_KEYS)
  for (const k of ['g', 'turn', 'raw', 'tools', 'errors']) assert.equal(Object.prototype.hasOwnProperty.call(o2, k), false, k + ' must be derivable and omitted')
  for (const k of ['kind', 'prompt_sha256', 'text_sha256']) assert.equal(Object.prototype.hasOwnProperty.call(o2.analysis, k), false, 'analysis.' + k + ' is derived')
  assert.ok(l2.length < l1.length * 0.55, 'compact wire must remove the dominant repeated-hash/call-id overhead: ' + l2.length + ' vs ' + l1.length)
  // calls table: one digest per callId + tool index into sorted tool-name table.
  const evs = makeEvents(10)
  const calls = evs.filter((e) => e.kind === 'tool-call')
  const tn = [...new Set(calls.map((c) => c.tool))].sort()
  assert.deepEqual(o2.tn, tn)
  assert.equal(o2.calls.length, calls.length)
  for (let i = 0; i < calls.length; i++) {
    assert.equal(o2.calls[i][0], b64(sha(calls[i].callId).slice(0, 16)), 'callId digest is 8 bytes base64url')
    assert.equal(o2.calls[i][1], tn.indexOf(calls[i].tool))
  }
  // event tuples carry no per-event content hashes; feed_sha256 binds them once.
  assert.deepEqual(o2.ev[0], [0, 10])
  assert.deepEqual(o2.ev[1], [1, 11])
  assert.deepEqual(o2.ev[2], [2, 11, 0])
  assert.deepEqual(o2.ev[3], [3, 12, 0, 1, 1, 'E_ONE', b64(sha('boom\nline2').slice(0, 16))], 'extended R tuple only when exit/errCode/errSha present')
  const okNoExit = o2.ev.find((e) => e[0] === 3 && e[1] === 18)
  assert.deepEqual(okNoExit, [3, 18, 2, 0], 'successful result without exit/error uses minimal R tuple')
  const okExitZero = o2.ev.find((e) => e[0] === 3 && e[1] === 15)
  assert.deepEqual(okExitZero, [3, 15, 1, 0, 0, null, null], 'explicit exit=0 is preserved (extended tuple)')
  // full hashes are base64url on wire, hex64 in parsed values.
  assert.equal(o2.feed_sha256, b64(b.feedSha256))
  assert.equal(o2.skeleton_sha256, b64(b.v2.skeletonSha256))
  for (const c of calls) assert.equal(l2.includes(c.callId), false, 'full callId is not repeated; only its 8-byte digest')
  assert.equal(l2.includes(b.v2.skeletonSha256), false, 'skeleton hash wire form is compact base64url')
  assert.equal(l2.includes(b.feedSha256), false, 'full hex feed hash is not repeated; wire uses base64url')
});

test('v2 parse reconstructs full analysis/derived fields; validate, verify, summarize and same-group-different-analysis invariants hold', () => {
  const b = makeBuilt(8)
  const a = makeAnalysis()
  const line = v2Line(b)
  const parsed = tg.parseTgroupLine(line)
  assert.equal(parsed.ok, true, parsed.error)
  assert.equal(parsed.wireVersion, 2)
  const v = parsed.value
  assert.equal(v.v, 2)
  assert.equal(v.g, b.v2.g)
  assert.equal(v.g, 'tg1-' + b.v2.skeletonSha256.slice(0, 16))
  assert.equal(v.round, 5); assert.equal(v.turn, 10)
  assert.deepEqual(v.raw, [12, 15, 18, 21, 24, 27, 30, 33])
  assert.deepEqual(v.tools, { pwsh: 4, read: 4 })
  assert.deepEqual(v.errors, [12])
  assert.equal(v.skeleton_sha256, b.v2.skeletonSha256)
  assert.equal(v.feed_sha256, b.feedSha256)
  assert.deepEqual(v.analysis, a, 'kind/prompt_sha256/text_sha256 are reconstructed exactly')
  assert.deepEqual(Object.keys(v.analysis), tg.TGROUP_ANALYSIS_KEYS)
  assert.equal(v.analysis.text_sha256, sha(a.text))
  assert.equal(v.analysis.prompt_sha256, tg.TGROUP_PROMPT_SHA256)
  assert.deepEqual(v.ev[0], ['U', 10])
  assert.deepEqual(v.ev[2], ['C', 11, 0])
  assert.deepEqual(v.ev[3], ['R', 12, 0, 'FAIL', 1, 'E_ONE', sha('boom\nline2').slice(0, 16)])
  assert.deepEqual(v.calls[0], [sha('call_abcdef0123456789abcdef00').slice(0, 16), 'pwsh'])
  assert.equal(tg.validateTgroupObject(parseWire(line)).ok, true)
  const revalidated = tg.validateTgroupObject(v)
  assert.equal(revalidated.ok, true, revalidated.error)
  assert.deepEqual(revalidated.value, v)
  assert.equal(tg.verifyTgroupAgainstFeed(line, b).ok, true)
  assert.equal(tg.verifyTgroupAgainstFeed(line, { round: 5, events: makeEvents(8) }).ok, true)
  assert.equal(tg.verifyTgroupAgainstFeed(v, b).ok, true)
  const sum = tg.summarizeTgroup(line)
  assert.equal(sum.v, 2); assert.equal(sum.wireVersion, 2); assert.equal(sum.g, b.v2.g)
  assert.equal(sum.rawCount, 8); assert.equal(sum.errorCount, 1); assert.equal(sum.model, 'deepseek-v4.1-flash')
  // g / skeleton hash identity is independent of the analysis text; the line and summary text are not.
  const lineB = v2Line(b, '另一段不同的摘要。')
  const pB = tg.parseTgroupLine(lineB)
  assert.equal(pB.ok, true); assert.equal(pB.g, parsed.g); assert.equal(pB.skeletonSha256, parsed.skeletonSha256)
  assert.notEqual(lineB, line); assert.equal(pB.value.analysis.text, '另一段不同的摘要。')
  // explicit v1 encoding still works and verifies against the same feed.
  const l1 = tg.formatTgroupLine(b, a, { wireVersion: 1 }).line
  const p1 = tg.parseTgroupLine(l1)
  assert.equal(p1.ok, true); assert.equal(p1.wireVersion, 1); assert.equal(p1.value.v, 1); assert.equal(p1.g, b.g)
  assert.equal(tg.verifyTgroupAgainstFeed(l1, b).ok, true)
  // v1 g is derived from the v1 preimage, v2 g from the compact preimage.
  assert.notEqual(b.g, b.v2.g)
});

test('v2 skeleton hash, base64url encodings, tool table and per-call fields are deterministic and strictly checked', () => {
  const b = makeBuilt(6)
  assert.equal(b.v2.skeletonSha256, sha(P2 + '\n' + b.v2.preimageText))
  assert.equal(b.v2.preimageText, tg.canonicalJson(b.v2.preimage))
  assert.deepEqual(Object.keys(b.v2.preimage), ['v', 'round', 'ev', 'calls', 'tn', 'feed_sha256'])
  assert.equal(b.v2.g, 'tg1-' + b.v2.skeletonSha256.slice(0, 16))
  const o = parseWire(v2Line(b))
  assert.equal(o.skeleton_sha256, b64(b.v2.skeletonSha256))
  const recomputed = sha(P2 + '\n' + tg.canonicalJson({ v: 2, round: o.round, ev: o.ev, calls: o.calls, tn: o.tn, feed_sha256: o.feed_sha256 }))
  assert.equal(b64(recomputed), o.skeleton_sha256)
  const canonical = tg.parseTgroupLine(v2Line(b))
  assert.equal(canonical.ok, true)
  const clone = () => JSON.parse(JSON.stringify(o))
  const lineOf = (x) => tg.TGROUP_PREFIX + JSON.stringify(x)
  const fails = (name, x, expected) => {
    const r = tg.parseTgroupLine(lineOf(x))
    assert.equal(r.ok, false, name)
    if (expected) assert.equal(r.error, expected, name + ' actual=' + r.error)
  }
  let x = clone(); x.v = 3; fails('v2-shape bad version', x, 'bad-version')
  x = clone(); x.extra = 1; fails('extra top key', x, 'keys')
  x = clone(); delete x.calls; fails('missing calls', x, 'keys')
  x = clone(); x.feed_sha256 = 'A'.repeat(43); fails('feed hash root tamper', x, 'skeleton-hash-mismatch')
  x = clone(); x.skeleton_sha256 = 'A'.repeat(43); fails('skeleton hash root tamper', x, 'skeleton-hash-mismatch')
  x = clone(); x.feed_sha256 = nonCanonicalB64(x.feed_sha256); fails('noncanonical full-hash base64', x, 'bad-feed-sha256')
  x = clone(); x.skeleton_sha256 = nonCanonicalB64(x.skeleton_sha256); fails('noncanonical skeleton base64', x, 'bad-skeleton-sha256')
  x = clone(); x.tn = x.tn.slice().reverse(); if (x.tn.length > 1 && x.tn[0] > x.tn[1]) { fails('tool table unsorted', x, 'invalid-tn') }
  x = clone(); x.tn.push('zzz'); fails('unused tool name', x, 'tn-mismatch')
  x = clone(); x.calls[0][0] = nonCanonicalB64(x.calls[0][0]); fails('noncanonical call digest', x, 'invalid-call-id-hash')
  x = clone(); x.calls[0][1] = 99; fails('tool index out of range', x, 'invalid-tool-index')
  x = clone(); x.calls[1][0] = x.calls[0][0]; fails('duplicate call digest', x, 'duplicate-call-id')
  x = clone(); x.calls.push([b64(sha('extra-call').slice(0, 16)), 0]); fails('extra call entry', x, 'calls-mismatch')
  x = clone(); x.ev[0] = [9, 10]; fails('unknown tuple kind', x, 'invalid-tuple-kind')
  x = clone(); x.ev[0] = [0, 0]; fails('nonpositive turn anchor', x, 'invalid-turn-anchor')
  x = clone(); x.ev[0] = [1, 10]; fails('first event not user', x, 'first-event-not-user')
  x = clone(); x.ev[1] = [1, 11, 99]; fails('tuple arity', x, 'invalid-tuple-arity')
  x = clone(); x.ev[1][0] = 7; fails('unknown event code', x, 'invalid-tuple-kind')
  // Find first R tuple (minimal or extended) and corrupt status / shape.
  const ri = x.ev.findIndex((e) => e[0] === 3); x = clone(); x.ev[ri][3] = 9; fails('invalid status code', x, 'invalid-status')
  x = clone(); x.ev[ri] = [3, 12]; fails('R arity too small', x, 'invalid-tuple-arity')
  x = clone(); x.ev[ri] = [3, 12, 0, 0, null]; fails('R arity 5 invalid', x, 'invalid-tuple-arity')
  x = clone(); x.ev[ri][2] = 99; fails('R call index out of range', x, 'invalid-call-index')
  // Analysis fixed fields are compact but strictly validated/reconstructed.
  x = clone(); x.analysis.extra = 1; fails('analysis extra', x, 'analysis-keys')
  x = clone(); delete x.analysis.provider; fails('analysis missing provider', x, 'analysis-keys')
  x = clone(); x.analysis.kind = 'untrusted-derived-llm-analysis'; fails('analysis legacy kind is not allowed on wire', x, 'analysis-keys')
  x = clone(); x.analysis = { provider: x.analysis.provider, text: x.analysis.text, model: x.analysis.model, prompt: x.analysis.prompt }; fails('analysis key order', x, 'analysis-key-order')
  x = clone(); x.analysis.text = ' ' + x.analysis.text; fails('analysis not trimmed', x, 'analysis-not-trimmed')
  x = clone(); x.analysis.text = ''; fails('empty analysis', x, 'empty-analysis')
  x = clone(); x.analysis.text = 'x'.repeat(2049); fails('analysis over hard cap', x, 'analysis-too-long')
  x = clone(); x.analysis.text = 'a\u0001b'; fails('analysis control char', x, 'control-in-analysis')
  x = clone(); x.analysis.provider = ''; fails('empty provider', x, 'invalid-provider')
  x = clone(); x.analysis.model = ''; fails('empty model', x, 'invalid-model')
  x = clone(); x.analysis.prompt = 'other'; fails('unknown prompt id', x, 'invalid-prompt-id')
  x = clone(); x.analysis.prompt = 'tgroup-p1-batch'
  // Changing the prompt id is allowed syntactically (it is metadata), but analysis/prompt metadata is then a
  // different valid line; group/skeleton identity stays the same. Check that explicitly.
  const p = tg.parseTgroupLine(lineOf(x)); assert.equal(p.ok, true); assert.equal(p.g, canonical.g); assert.equal(p.value.analysis.prompt, 'tgroup-p1-batch')
});

test('v2 content binding: feed_sha256 binds all projected text/args once; any content change fails cross-verification', () => {
  const b = makeBuilt(4)
  const line = v2Line(b)
  const events = makeEvents(4)
  assert.equal(tg.verifyTgroupAgainstFeed(line, b).ok, true)
  const variants = [
    ['user text', events.map((e) => e.kind === 'user' ? { ...e, text: e.text + ' changed' } : e), true],
    ['assistant text', events.map((e) => e.kind === 'assistant' && e.seq === 11 ? { ...e, text: e.text + ' changed' } : e), true],
    ['tool args', events.map((e) => e.kind === 'tool-call' && e.seq === 11 ? { ...e, args: e.args + ' ' } : e), true],
    ['tool result text', events.map((e) => e.kind === 'tool-result' && e.seq === 12 ? { ...e, text: e.text + ' changed' } : e), true],
    ['callId', events.map((e) => (e.kind === 'tool-call' || e.kind === 'tool-result') && e.seq <= 12 ? { ...e, callId: e.callId + 'x' } : e), false],
  ]
  for (const [name, evs, changesFeed] of variants) {
    const b2 = tg.buildTgroupSkeleton({ round: 5, events: evs })
    assert.equal(b2.ok, true, name + ': ' + b2.error)
    if (changesFeed) assert.notEqual(b2.feedSha256, b.feedSha256, name + ' must change feed_sha256')
    else assert.equal(b2.feedSha256, b.feedSha256, 'callId is not part of the content manifest; its digest binds the skeleton')
    assert.notEqual(b2.v2.skeletonSha256, b.v2.skeletonSha256, name + ' must change v2 skeleton hash')
    const cross = tg.verifyTgroupAgainstFeed(line, b2)
    assert.equal(cross.ok, false, name + ' must fail cross verification')
    assert.equal(tg.verifyTgroupAgainstFeed(v2Line(b2), b).ok, false, name + ' reverse cross verification')
    assert.equal(tg.verifyTgroupAgainstFeed(v2Line(b2), b2).ok, true, name + ' own verification')
  }
});

test('v2 group index stores no analysis and binds the compact line; readTgroupIndex validates against last-fold.full', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rcs-tgroup-v2-index-'))
  try {
    const sid = 'compact-v2-sid'
    const b = makeBuilt(3)
    const line = v2Line(b)
    const lastFold = '[ROUND] 5\n[U] 请检查目录并修复问题\n' + line + '\n'
    const wr = rt.writeTgroupIndex(join(dir, 'tgroup-index'), sid, { g: b.v2.g, round: b.round, turn: b.turn, raw: b.raw, skeleton_sha256: b.v2.skeletonSha256, feed_sha256: b.feedSha256, line })
    assert.equal(wr.ok, true, JSON.stringify(wr))
    const idxBody = readFileSync(wr.file, 'utf8')
    assert.equal(idxBody.includes('analysis'), false)
    assert.equal(idxBody.includes('is a test'), false)
    assert.equal(idxBody.includes('\"ev\"'), false)
    const rd = rt.readTgroupIndex(join(dir, 'tgroup-index'), sid, b.v2.g, { lastFoldFull: lastFold })
    assert.equal(rd.ok, true, JSON.stringify(rd))
    assert.equal(rd.g, b.v2.g); assert.equal(rd.round, 5); assert.equal(rd.turn, 10); assert.deepEqual(rd.raw, b.raw); assert.equal(rd.line, line)
    const stale = rt.readTgroupIndex(join(dir, 'tgroup-index'), sid, b.v2.g, { lastFoldFull: '[ROUND] 5\n[U] replaced\n' })
    assert.equal(stale.ok, false); assert.equal(stale.error, 'group-index-stale')
    // A v2 line's g differs from the v1 g for the same feed; the v1 index path must not resolve it.
    assert.equal(rt.readTgroupIndex(join(dir, 'tgroup-index'), sid, b.g, { lastFoldFull: lastFold }).ok, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
});

test('v2 format option validation and unsafe analysis/line guards', () => {
  const b = makeBuilt(2)
  assert.equal(tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 3 }).ok, false)
  assert.equal(tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 3 }).error, 'invalid-wire-version')
  assert.equal(tg.formatTgroupLine(b, makeAnalysis(), { nope: 1 }).ok, false)
  assert.equal(tg.formatTgroupLine(b, makeAnalysis(), null).ok, true)
  // Same analysis bytes, different wire version, both one physical line.
  const l1 = tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 1 }).line
  const l2 = tg.formatTgroupLine(b, makeAnalysis(), { wireVersion: 2 }).line
  for (const l of [l1, l2]) assert.equal(l.split('\n').length, 1)
  assert.notEqual(l1, l2)
  // U+2028/U+2029 inside analysis must be JSON-escaped, never emitted raw.
  const tricky = 'a' + String.fromCharCode(0x2028) + 'b' + String.fromCharCode(0x2029) + 'c'
  const ft = tg.formatTgroupLine(b, makeAnalysis(tricky), { wireVersion: 2 })
  assert.equal(ft.ok, true, ft.error)
  assert.equal(ft.line.includes(String.fromCharCode(0x2028)), false)
  assert.equal(ft.line.includes(String.fromCharCode(0x2029)), false)
  assert.equal(tg.parseTgroupLine(ft.line).value.analysis.text, tricky)
});
