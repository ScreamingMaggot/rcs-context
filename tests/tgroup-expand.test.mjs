// v1.10.83 [Tgroup] transcript_expand tests: legacy seq unchanged + multi-member/group paging.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-expand-'))
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = join(root, 'state')
const mod = await import(pathToFileURL(join(SRC, 'web', 'contextinjector.mjs')).href)
const Tg = await import(pathToFileURL(join(SRC, 'web', 'tgroup.mjs')).href)
const Rt = await import(pathToFileURL(join(SRC, 'web', 'tgroup-runtime.mjs')).href)

const sid = 'tg-expand-1'
const rawDir = join(root, 'raw'), indexDir = join(root, 'tgroup-index'), lastFoldDir = join(root, 'last-fold')
mkdirSync(rawDir, { recursive: true }); mkdirSync(indexDir, { recursive: true }); mkdirSync(lastFoldDir, { recursive: true })
const big = 'BIG-' + 'A'.repeat(24000) + '-中文-\nline2-\r\n-END'
const rawRows = [
  { seq: 10, msg: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'human question' }] } },
  { seq: 11, msg: { role: 'assistant', source: { kind: 'model' }, content: [
    { type: 'tool-call', id: 'c1', name: 'pwsh', arguments: '{"cmd":"one"}' },
    { type: 'tool-call', id: 'c2', name: 'pwsh', arguments: '{"cmd":"two"}' },
    { type: 'tool-call', id: 'c3', name: 'read', arguments: '{"file_path":"x"}' },
    { type: 'tool-call', id: 'c4', name: 'read', arguments: '{"file_path":"y"}' },
  ] } },
  { seq: 12, msg: { role: 'tool', toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' }, content: [{ type: 'text', text: 'small-ok' }] } },
  { seq: 13, msg: { role: 'tool', toolCallId: 'c2', source: { kind: 'tool', callId: 'c2' }, content: [{ type: 'text', text: big }] } },
  { seq: 14, msg: { role: 'tool', toolCallId: 'c3', source: { kind: 'tool', callId: 'c3' }, content: [] } },
  { seq: 15, msg: { role: 'tool', toolCallId: 'c4', source: { kind: 'tool', callId: 'c4' }, content: [{ type: 'text', text: 'tail-' + 'c'.repeat(100) }] } },
  { seq: 16, msg: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'done' }] } },
]
writeFileSync(join(rawDir, 'session-' + sid + '.jsonl'), rawRows.map((r) => JSON.stringify(r)).join('\n') + '\n')
const tool = mod.makeTranscriptExpandTool({ rawDir, indexDir, lastFoldDir })
const exec = { sessionId: sid }

test('legacy seq: unchanged response shape and prefix cap; incompatible multi args rejected', async () => {
  const r = await tool.execute({ seq: 12, sid }, exec)
  assert.equal(r.ok, true)
  assert.equal(r.text, 'small-ok')
  assert.equal(r.bytes, 8)
  assert.equal(r.truncated, false)
  assert.equal(r.seq, 12)
  const huge = await tool.execute({ seq: 13, sid }, exec)
  assert.equal(huge.ok, true)
  assert.equal(huge.truncated, true)
  assert.equal(huge.text.length, 4000)
  assert.equal(big.startsWith(huge.text), true)
  const huge2 = await tool.execute({ seq: 13, maxChars: 20000, sid }, exec)
  assert.equal(huge2.ok, true); assert.equal(huge2.truncated, true); assert.equal(huge2.text.length, 20000)
  assert.equal(big.startsWith(huge2.text), true)
  for (const bad of [{ seq: 12, seqs: [12] }, { seq: 12, cursor: 'x' }, { seq: 12, group: 'tg1-0000000000000000' }]) {
    const x = await tool.execute({ ...bad, sid }, exec)
    assert.equal(x.ok, false); assert.equal(x.error, 'bad-arguments')
  }
})

test('multi seqs validation and all-or-none raw membership errors', async () => {
  for (const bad of [
    { seqs: [] }, { seqs: [12, 12] }, { seqs: [12, 'x'] }, { seqs: Array.from({ length: 25 }, (_, i) => i) },
    { seqs: [12], group: 'tg1-0000000000000000' }, {}, { seqs: [12], maxChars: 4000 },
    { group: 'not-a-group' }, { seqs: [12], cursor: 'bad-cursor' },
  ]) {
    const r = await tool.execute({ ...bad, sid }, exec)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.ok(['bad-arguments', 'bad-group', 'bad-cursor'].includes(r.error), JSON.stringify(r))
  }
  const nonTool = await tool.execute({ seqs: [10, 12], sid }, exec)
  assert.equal(nonTool.ok, false); assert.equal(nonTool.error, 'raw-not-tool')
  const missing = await tool.execute({ seqs: [12, 999], sid }, exec)
  assert.equal(missing.ok, false); assert.equal(missing.error, 'group-membership-unavailable')
  const hugeRecord = { seq: 90, msg: { role: 'tool', toolCallId: 'cx', source: { kind: 'tool', callId: 'cx' }, content: [{ type: 'text', text: 'Z'.repeat(1000001) }] } }
  writeFileSync(join(rawDir, 'session-' + sid + '.jsonl'), rawRows.concat([hugeRecord]).map((r) => JSON.stringify(r)).join('\n') + '\n')
  const tooLarge = await tool.execute({ seqs: [90], sid }, exec)
  assert.equal(tooLarge.ok, false); assert.equal(tooLarge.error, 'member-too-large')
  // restore without huge record
  writeFileSync(join(rawDir, 'session-' + sid + '.jsonl'), rawRows.map((r) => JSON.stringify(r)).join('\n') + '\n')
})

test('multi paging: seqs sorted/unique, <=12000 chars and <=24 members per page; full >20k text recovered exactly', async () => {
  const r1 = await tool.execute({ seqs: [15, 12, 13], sid }, exec)
  assert.equal(r1.ok, true)
  assert.equal(r1.mode, 'seqs')
  assert.ok(r1.members.length >= 2)
  assert.ok(r1.pageChars <= Tg.MULTI_PAGE_MAX_CHARS)
  assert.equal(r1.members[0].seq, 12)
  assert.equal(r1.members[0].text, 'small-ok')
  // collect pages; may start with 12 then 13 big chunk; continue with cursor
  const collected = new Map()
  let page = r1, guard = 0
  while (true) {
    assert.equal(page.ok, true, JSON.stringify(page))
    assert.ok(page.pageChars <= Tg.MULTI_PAGE_MAX_CHARS)
    assert.ok(page.members.length <= Tg.MULTI_PAGE_MAX_MEMBERS)
    for (const m of page.members) {
      const full = rawTextOf(m.seq)
      assert.equal(m.sha256, Tg.sha256Hex(full), 'sha256 is over full member text: ' + m.seq)
      assert.equal(full.slice(m.offset, m.end), m.text)
      assert.equal(m.textTruncated, m.end < m.totalChars)
      collected.set(m.seq, (collected.get(m.seq) ?? '') + m.text)
    }
    if (!page.nextCursor) break
    assert.ok(++guard < 200)
    page = await tool.execute({ seqs: [13, 12, 15], cursor: page.nextCursor, sid }, exec)
  }
  assert.equal(collected.get(12), 'small-ok')
  assert.equal(collected.get(13), big)
  assert.equal(collected.get(14) ?? '', '') // not requested here
  assert.equal(collected.get(15), 'tail-' + 'c'.repeat(100))
  // empty member explicitly returned and does not break paging
  const empty = await tool.execute({ seqs: [14, 12], sid }, exec)
  assert.equal(empty.ok, true)
  assert.equal(empty.members[0].seq, 12)
  const empty2 = await tool.execute({ seqs: [14], sid }, exec)
  assert.equal(empty2.ok, true)
  assert.deepEqual(empty2.members.map((m) => [m.seq, m.offset, m.end, m.chars, m.totalChars, m.text, m.textTruncated]), [[14, 0, 0, 0, 0, '', false]])
  assert.equal(empty2.nextCursor, null)
  // cursor tamper / wrong sid / wrong selector
  const bad = await tool.execute({ seqs: [12, 13], cursor: 'x'.repeat(300), sid }, exec)
  assert.equal(bad.ok, false); assert.equal(bad.error, 'bad-cursor')
  const c = r1.nextCursor || (await tool.execute({ seqs: [12, 13], sid }, exec)).nextCursor
  if (c) {
    assert.equal((await tool.execute({ seqs: [12], cursor: c, sid }, exec)).error, 'bad-cursor')
    assert.equal((await tool.execute({ seqs: [12, 13], cursor: c, sid: 'other-session' }, exec)).error, 'bad-cursor')
  }
  // render includes per-member headers and continuation marker
  const page2 = await tool.execute({ seqs: [13], sid }, exec)
  const rendered = tool.output.render({}, page2).map((x) => x.text).join('')
  assert.match(rendered, /raw seq=13 offset=0 end=12000 totalChars=\d+ \(more pages for this member\)/)
  if (page2.nextCursor) assert.match(rendered, /nextCursor=/)
  // malformed cursor for multi
  const malformed = await tool.execute({ seqs: [12, 13], cursor: 'not-base64-$$', sid }, exec)
  assert.equal(malformed.error, 'bad-cursor')
})

function rawTextOf(seq) {
  const rec = rawRows.find((r) => r.seq === seq)
  if (!rec) return null
  return rec.msg.content.map((b) => b.text ?? '').join('\n')
}

test('group selector: index is validated against committed last-fold.full; missing/stale/tampered fail closed', async () => {
  const events = Rt.buildEventsForInterval(rawRows, 10, 999).events
  const built = Tg.buildTgroupSkeleton({ round: 1, turn: 10, events })
  assert.equal(built.ok, true, JSON.stringify(built))
  const a = Tg.createTgroupAnalysis({ text: '历史工具组摘要', provider: 'fake', model: 'm' })
  const line = Tg.formatTgroupLine(built, a.analysis, { wireVersion: 2 }).line
  const lf = { full: '[ROUND] 1\n[U] human question\n' + line + '\n[ROUND] 2\n[U] next' }
  writeFileSync(join(lastFoldDir, sid + '.json'), JSON.stringify(lf))
  assert.equal(Tg.parseTgroupLine(line).wireVersion, 2)
  const wr = Rt.writeTgroupIndex(indexDir, sid, { g: built.v2.g, round: built.round, turn: built.turn, raw: built.raw, skeleton_sha256: built.v2.skeletonSha256, feed_sha256: built.feedSha256, line })
  assert.equal(wr.ok, true, JSON.stringify(wr))
  // group page 1
  const p1 = await tool.execute({ group: built.v2.g, sid }, exec)
  assert.equal(p1.ok, true, JSON.stringify(p1))
  assert.equal(p1.mode, 'group'); assert.equal(p1.group, built.v2.g)
  assert.ok(p1.pageChars <= Tg.MULTI_PAGE_MAX_CHARS)
  // traverse all pages
  const got = new Map(); let page = p1; let guard = 0
  while (true) {
    for (const m of page.members) got.set(m.seq, (got.get(m.seq) ?? '') + m.text)
    if (!page.nextCursor) break
    assert.ok(++guard < 100)
    page = await tool.execute({ group: built.v2.g, cursor: page.nextCursor, sid }, exec)
    assert.equal(page.ok, true)
  }
  assert.deepEqual([...got.keys()].sort((x, y) => x - y), built.raw)
  for (const s of built.raw) assert.equal(got.get(s), rawTextOf(s))
  // cursor from group cannot be used with explicit seqs selector
  if (p1.nextCursor) assert.equal((await tool.execute({ seqs: [12], cursor: p1.nextCursor, sid }, exec)).error, 'bad-cursor')
  // missing index
  assert.equal((await tool.execute({ group: 'tg1-ffffffffffffffff', sid }, exec)).error, 'group-not-indexed')
  // stale: last-fold no longer contains the group line
  writeFileSync(join(lastFoldDir, sid + '.json'), JSON.stringify({ full: '[ROUND] 1\n[U] replaced' }))
  assert.equal((await tool.execute({ group: built.v2.g, sid }, exec)).error, 'group-index-stale')
  // restore; tamper index raw list -> stale/invalid
  writeFileSync(join(lastFoldDir, sid + '.json'), JSON.stringify(lf))
  const fp = Rt.tgroupIndexPath(indexDir, sid, built.v2.g)
  const ent = JSON.parse((await import('node:fs')).readFileSync(fp, 'utf8'))
  writeFileSync(fp, JSON.stringify({ ...ent, raw: ent.raw.slice(0, -1) }))
  const tampered = await tool.execute({ group: built.v2.g, sid }, exec)
  assert.equal(tampered.ok, false)
  assert.ok(['group-index-stale', 'group-index-invalid'].includes(tampered.error), tampered.error)
})

test('namespace cleanup helper is exported and no cross-session raw file access', async () => {
  assert.equal(typeof mod.makeTranscriptExpandTool, 'function')
  const none = await tool.execute({ seqs: [12], sid: 'no-such-session' }, exec)
  assert.equal(none.ok, false)
  assert.equal(none.error, 'group-membership-unavailable')
})
