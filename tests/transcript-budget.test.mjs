import test from 'node:test'
import assert from 'node:assert/strict'
import {
  planTranscriptBudget, projectColdRow, parseTranscriptRow,
  extractHardTokens, hasBusinessFailure, utf8Bytes,
} from '../web/transcript-budget.mjs'
import { foldOne } from '../toolfold/toolfold.mjs'

const transcript = [
  '[ROUND] 1',
  '[U] keep this exactly 中文 😀',
  '[V] 36|tool|pwsh|-|err|"evidence"',
  '[T] shell|pwsh|C:/work/a.ps1|OK|P2|cmd=Get-ChildItem|exit=0|out_n=20|head="A\\|B"|tail="中文"|raw=10|ref=V36|tee=REQUIRED|trunc=mid',
  '[A] summary',
  '[ROUND] 2',
  '[T] shell|pwsh|C:/work/b.ps1|OK|P2|cmd=Get-Content|exit=0|out_n=9|head="new"|raw=11',
].join('\n')
const raw = (seq) => seq === '10'
  ? { ok: true, text: 'A|B\n中文', role: 'tool', truncated: false }
  : { ok: true, text: 'new', role: 'tool', truncated: false }

test('disabled budget is byte-identical no-op', () => {
  const out = planTranscriptBudget({ text: transcript, budgetBytes: 0 })
  assert.equal(out.text, transcript)
  assert.equal(out.report.status, 'disabled')
  assert.equal(out.report.monotonic, 'unchanged')
})

test('safe cold row projection keeps fields, ref, escaped pipe and hot rounds', () => {
  const source = transcript.split('\n')
  source[3] = '[T] shell|pwsh|C:/work/a.ps1|OK|P2|cmd=Get-ChildItem|exit=0|out_n=20|head="A\\|B 中文中文中文中文中文中文中文中文"|tail="中文"|raw=10|ref=V36|tee=REQUIRED|trunc=mid'
  const text = source.join('\n')
  const out = planTranscriptBudget({ text, currentRound: 3, budgetBytes: 1, keepRounds: 1, rawReader: (seq) => seq === '10' ? { ok: true, text: 'A|B 中文中文中文中文中文中文中文中文\n中文', role: 'tool', truncated: false } : raw(seq) })
  assert.equal(out.report.degradedRows.length, 1)
  assert.equal(out.report.degradedRows[0].line, 4)
  const parsed = parseTranscriptRow(out.text.split('\n')[3])
  assert.equal(parsed.fields.ref, 'V36')
  assert.equal(parsed.fields.tee, 'REQUIRED')
  assert.equal(parsed.fields.trunc, 'mid')
  assert.equal(parsed.fields.raw, '10')
  assert.equal(parsed.fields.head, undefined)
  assert.ok(!out.text.split('\n')[3].includes('|head='))
  assert.ok(out.text.split('\n').includes('[T] shell|pwsh|C:/work/b.ps1|OK|P2|cmd=Get-Content|exit=0|out_n=9|head="new"|raw=11'))
  assert.equal(out.report.status, 'safe-partial')
  assert.equal(out.text.split('\n').length, transcript.split('\n').length)
})

test('current round is protected even with keepRounds zero', () => {
  const text = '[ROUND] 7\n' + transcript.split('\n')[3]
  const out = planTranscriptBudget({ text, currentRound: 7, keepRounds: 0, budgetBytes: 1, rawReader: raw })
  assert.equal(out.text, text)
  assert.equal(out.report.status, 'blocked-over-budget')
})

test('no raw, missing raw, oversized raw and business failure fail closed', () => {
  const base = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|cmd=x|head="Traceback (most recent call last)"|raw=10'
  for (const reader of [() => null, () => ({ ok: false, error: 'seq-not-in-raw' }), () => ({ ok: true, text: 'x'.repeat(4001) }), () => ({ ok: true, text: 'Traceback (most recent call last)' })]) {
    const out = planTranscriptBudget({ text: base, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: reader })
    assert.equal(out.text, base)
    assert.equal(out.report.degradedRows.length, 0)
  }
})

test('wrong role, explicit truncation and raw-only failure fail closed', () => {
  const base = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|raw=10\n[ROUND] 2'
  for (const result of [
    { ok: true, text: 'abcdefghijklmnopqrstuvwxyz', role: 'user' },
    { ok: true, text: 'abcdefghijklmnopqrstuvwxyz', truncated: true },
    { ok: true, text: 'abcdefghijklmnopqrstuvwxyz\nTraceback (most recent call last)' },
  ]) {
    const out = planTranscriptBudget({ text: base, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => result })
    assert.equal(out.text, base)
  }
})

test('unknown k=v fields are never silently dropped', () => {
  const text = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|raw=10|future=important\n[ROUND] 2'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: 'abcdefghijklmnopqrstuvwxyz' }) })
  assert.equal(out.text, text)
  assert.ok(out.report.blocked.some((b) => b.reason === 'unknown-field'))
})

test('dangling ref and unknown fields are protected', () => {
  const dangling = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abc"|raw=10|ref=V99'
  assert.equal(planTranscriptBudget({ text: dangling, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: raw }).text, dangling)
  const unknown = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|raw=10|future=important'
  assert.equal(planTranscriptBudget({ text: unknown, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: raw }).text, unknown)
})

test('raw must cover removed preview, not merely parse', () => {
  const row = parseTranscriptRow('[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|tail="xyz"|raw=10')
  assert.equal(projectColdRow(row, 'abc'), null)
  assert.ok(projectColdRow(row, 'abcdefghijklmnopqrstuvwxyz\nxyz'))
})

test('budget uses UTF-8 bytes, reports shortfall and oldest-first ordering', () => {
  const text = '[ROUND] 1\n[T] read|read|a|OK|P1|head="中文中文中文中文中文中文中文中文中文中文中文中文"|raw=1\n[ROUND] 2\n[T] read|read|b|OK|P1|head="later later later later later later later later"|raw=2\n[ROUND] 3\n[U] now'
  const out = planTranscriptBudget({ text, currentRound: 3, keepRounds: 1, budgetBytes: 1, rawReader: (seq) => ({ ok: true, text: seq === '1' ? '中文中文中文中文中文中文中文中文中文中文中文中文' : 'later later later later later later later later' }) })
  assert.equal(out.report.degradedRows[0].raw, '1')
  assert.ok(out.report.shortfall > 0)
  assert.equal(out.report.status, 'safe-partial')
  assert.equal(out.report.savedBytes, utf8Bytes(text) - utf8Bytes(out.text))
})

test('second plan is idempotent', () => {
  const opts = { currentRound: 3, keepRounds: 1, budgetBytes: 1, rawReader: raw }
  const once = planTranscriptBudget({ text: transcript, ...opts })
  const twice = planTranscriptBudget({ text: once.text, ...opts })
  assert.equal(twice.text, once.text)
  assert.equal(twice.report.savedBytes, 0)
  assert.equal(twice.report.degradedRows.length, 0)
})

test('planner starts from current protected floor, not a fixed pre-budget snapshot', () => {
  const text = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz"|raw=10\n[ROUND] 2\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz"|raw=11\n[ROUND] 3\n[U] now'
  const reader = () => ({ ok: true, text: 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz' })
  const first = planTranscriptBudget({ text, currentRound: 3, keepRounds: 0, budgetBytes: 1, rawReader: reader })
  assert.equal(first.report.degradedRows.length, 2)
  assert.ok(first.text.includes('|cold=1|'))
  assert.equal(first.report.status, 'safe-partial')
})

test('typed tokens and business failure helpers', () => {
  const tokens = extractHardTokens('C:/work/a.ps1 https://example.com v1.2.3 123e4567-e89b-12d3-a456-426614174000 PORT=8787')
  for (const type of ['path', 'url', 'version', 'uuid', 'metric']) assert.ok(tokens.some((t) => t.type === type), type)
  assert.ok(extractHardTokens('MATLAB R2024b / toolbox 24.1').some((t) => t.type === 'two-part-version' && t.value === '24.1'))
  assert.equal(hasBusinessFailure('normal output'), false)
  assert.equal(hasBusinessFailure('[exit code: 1]'), true)
  assert.equal(hasBusinessFailure('MISSING font'), true)
  assert.equal(hasBusinessFailure("{'ok': false, 'error': 'boom'}"), true)
})

test('invalid options throw rather than silently disabling', () => {
  assert.throws(() => planTranscriptBudget({ text: '', budgetBytes: -1 }))
  assert.throws(() => planTranscriptBudget({ text: '', budgetBytes: 1, keepRounds: -1 }))
})

test('budget gate admits exact boundary and rejects only results above ceiling', () => {
  const text = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz"|raw=10\n[ROUND] 2\n[U] protected'
  const reader = () => ({ ok: true, text: 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz' })
  const unconstrained = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: reader })
  assert.equal(unconstrained.report.degradedRows.length, 1)
  assert.equal(unconstrained.report.status, 'safe-partial')
  const after = utf8Bytes(unconstrained.text)
  const exact = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: after, rawReader: reader })
  assert.equal(exact.report.degradedRows.length, 1)
  assert.equal(exact.report.status, 'met')
  const oneLess = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: after - 1, rawReader: reader })
  assert.equal(oneLess.report.degradedRows.length, 1)
  assert.equal(oneLess.report.status, 'safe-partial')
  assert.equal(oneLess.report.shortfall, 1)
})

test('escaped newlines and Windows separators in previews match raw evidence', () => {
  const row = parseTranscriptRow('[T] fs|read|"C:\\work\\a.txt"|OK|P1|head="line1\\nline2 and a long tail"|raw=10')
  assert.ok(projectColdRow(row, 'line1\nline2 and a long tail'))
  assert.equal(projectColdRow(row, 'unrelated'), null)
})

test('CRLF rows remain single-line and preserve raw pointer', () => {
  const text = '[ROUND] 1\r\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|raw=10\r\n[ROUND] 2\r\n[U] now\r\n'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: 'abcdefghijklmnopqrstuvwxyz' }) })
  assert.equal(out.report.degradedRows.length, 1)
  assert.ok(out.text.includes('|raw=10'))
  assert.equal(out.text.split('\n').length, text.split('\n').length)
  assert.ok(out.text.split('\n')[1].endsWith('\r'))
})

test('raw Windows path backslashes are not stripped during coverage', () => {
  const row = parseTranscriptRow('[T] fs|read|"C:\\work\\a.ps1"|OK|P1|head="prefix C:\\work\\a.ps1 suffix and enough text"|raw=10')
  assert.ok(projectColdRow(row, 'prefix C:\\work\\a.ps1 suffix and enough text'))
})

test('literal Windows backslash-r/backslash-n separators are not double-decoded', () => {
  const bs = String.fromCharCode(92)
  const preview = 'A ' + bs + 'research' + bs + 'nodejs' + bs + 'npm file with enough trailing text'
  const escaped = preview.split(bs).join(bs + bs)
  const row = parseTranscriptRow('[T] fs|read|a|OK|P1|head="' + escaped + '"|raw=10')
  assert.equal(row.fields.head, preview)
  const projected = projectColdRow(row, preview)
  assert.ok(projected, 'raw must match the once-decoded preview')
  assert.ok(projected.text.includes('|cold=1|'))
})

test('extractive keep_tokens retains payload identifiers in the visible row', () => {
  const payload = 'result 123e4567-e89b-12d3-a456-426614174000 and enough surrounding text '.repeat(4)
  const text = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="' + payload + '"|raw=10\n[ROUND] 2'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: payload }) })
  assert.equal(out.report.degradedRows.length, 1)
  assert.ok(out.text.includes('keep_tokens='))
  assert.ok(out.text.includes('123e4567-e89b-12d3-a456-426614174000'))
})

test('keep_tokens is blocked when preserving tokens would erase the saving', () => {
  const text = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="123e4567-e89b-12d3-a456-426614174000"|raw=10\n[ROUND] 2'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: '123e4567-e89b-12d3-a456-426614174000' }) })
  assert.equal(out.text, text)
  assert.equal(out.report.degradedRows.length, 0)
})

test('keep_tokens stays before the CRLF terminator', () => {
  const payload = 'result 123e4567-e89b-12d3-a456-426614174000 and enough surrounding text '.repeat(4)
  const text = '[ROUND] 1\r\n[T] shell|pwsh|-|OK|P2|head="' + payload + '"|raw=10\r\n[ROUND] 2\r\n'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: payload }) })
  assert.equal(out.report.degradedRows.length, 1)
  assert.ok(out.text.split('\n')[1].endsWith('\r'))
  assert.ok(out.text.split('\n')[1].includes('|keep_tokens='))
})

test('search pattern is preserved verbatim by producer, projection and planner', () => {
  const bs = String.fromCharCode(92)
  const pattern = 'src' + bs + '|core=1 "quoted"' + bs + 'd+' + '\n' + '中文'
  const payload = 'alpha beta\ngamma delta'
  const { t } = foldOne({ action: 'grep', args: { pattern }, text: payload, isError: false, tool: 'fs-search' })
  const before = parseTranscriptRow(t)
  assert.equal(before.fields.pattern, pattern)
  const rawPattern = before.tokens.find((token) => token.value.startsWith('pattern=')).raw
  const line = t + '|raw=10'
  const text = '[ROUND] 1\n' + line + '\n[ROUND] 2'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: payload, role: 'tool', truncated: false }) })
  assert.equal(out.report.degradedRows.length, 1)
  assert.equal(out.report.blockedCounts['unknown-field'], undefined)
  const afterLine = out.text.split('\n')[1]
  const after = parseTranscriptRow(afterLine)
  assert.equal(after.fields.pattern, pattern)
  assert.ok(afterLine.includes(rawPattern), 'must retain exact quoted/escaped token')
  assert.equal(after.fields.matches, undefined)
  assert.equal(after.fields.count, '2')
  assert.equal(after.fields.raw, '10')
  assert.equal(after.fields.cold, '1')
})

test('unknown fields still fail closed; unbounded preserved pattern never forces a lossy cut', () => {
  const unknown = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|head="abcdefghijklmnopqrstuvwxyz"|raw=10|q=ask-user-secret\n[ROUND] 2'
  const blocked = planTranscriptBudget({ text: unknown, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: 'abcdefghijklmnopqrstuvwxyz' }) })
  assert.equal(blocked.text, unknown)
  assert.ok(blocked.report.blocked.some((b) => b.reason === 'unknown-field' && b.fields.includes('q')))

  const pattern = 'needle' + 'x'.repeat(400)
  const payload = 'alpha beta'
  const row = '[T] fs-search|grep|-|OK|P2|pattern=' + pattern + '|count=1|matches="' + payload.replace('\n', bsN()) + '"|raw=10'
  const text = '[ROUND] 1\n' + row + '\n[ROUND] 2'
  const out = planTranscriptBudget({ text, currentRound: 2, keepRounds: 0, budgetBytes: 1, rawReader: () => ({ ok: true, text: payload }) })
  assert.equal(out.text, text)
  assert.equal(out.report.degradedRows.length, 0)
  assert.equal(out.report.blockedCounts['no-saving'], 1)
})

function bsN() { return String.fromCharCode(92) + 'n' }
