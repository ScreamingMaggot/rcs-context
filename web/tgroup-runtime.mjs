// web/tgroup-runtime.mjs — [Tgroup] Phase-1 runtime orchestration for CONTEXTinjector.
// Pure-ish module: no network/LLM I/O; callers inject the one-attempt model call.
// Contract: research/results/tgroup-phase1-contract.md. Default off; any uncertainty returns baseline unchanged.
import fs from 'node:fs'
import path from 'node:path'
import * as Tg from './tgroup.mjs'

const RAW_TOOL_MAX_CHARS = 1000000
const SKIP_REASON_CAP = 12

function blocks(m) { return Array.isArray(m?.content) ? m.content : [] }
function blockTextOf(c) {
  // EXACT mirror of contextinjector.mjs blockTextOf/rawMessageText: unknown blocks (e.g. image
  // metadata JSON) stringify, arrays recurse and join '', objects with .content recurse.
  // transcript_expand's legacy/multi members use rawMessageText, so R text_sha16/full feed and
  // expanded member text must be byte-identical for every raw tool shape.
  if (c === null || c === undefined) return ''
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(blockTextOf).join('')
  if (typeof c === 'object') {
    if (typeof c.text === 'string') return c.text
    if (c.content !== undefined) return blockTextOf(c.content)
    try { return JSON.stringify(c) } catch { return '' }
  }
  return String(c)
}
export function visibleTextOf(m) {
  return blocks(m).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).filter(Boolean).join('\n')
}
const inlineText = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim()
export function rawProjectionText(m) {
  const parts = []
  for (const b of blocks(m)) {
    if (b?.type === 'text') parts.push(b.text ?? '')
    else if (b?.type === 'tool-result') parts.push(blockTextOf(b.content))
    else if (b?.type === 'tool-call') parts.push('[tool-call ' + (b.name ?? '?') + '] ' + (b.arguments ?? ''))
  }
  if (!parts.length) parts.push(blockTextOf(m?.content))
  return parts.filter(Boolean).join('\n')
}
export function isRawToolMessage(m) {
  return !!(m && (m.role === 'tool' || m?.source?.kind === 'tool' || blocks(m).some((b) => b?.type === 'tool-result')))
}
export function isHumanRawUser(m) {
  return !!m && m.role === 'user' && m?.source?.kind === 'user' && visibleTextOf(m).trim().length > 0
}
function normSid(sid) { return String(sid ?? '').replace(/^session-?/i, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown' }
function safeSid(sid) { return String(sid ?? '').replace(/^session-?/i, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown' }

// ---------- raw archive loading (strict, per-call) ----------
export function loadRawRows(rawDir, sid) {
  const s = safeSid(sid)
  const candidates = [path.join(rawDir, 'session-' + s + '.jsonl'), path.join(rawDir, s + '.jsonl')]
  const file = candidates.find((f) => fs.existsSync(f))
  if (!file) return { ok: false, error: 'no-raw-file', rows: [], bySeq: new Map() }
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return { ok: false, error: 'raw-read-failed', rows: [], bySeq: new Map() } }
  const rows = []
  const bySeq = new Map()
  let badLines = 0
  let duplicates = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let r
    try { r = JSON.parse(line) } catch { badLines += 1; continue }
    const seq = Number(r?.seq)
    if (!Number.isSafeInteger(seq) || seq < 0 || !r?.msg || typeof r.msg !== 'object') { badLines += 1; continue }
    if (bySeq.has(seq)) duplicates += 1
    const rec = { ...r, seq }
    bySeq.set(seq, rec)
    rows.push(rec)
  }
  rows.sort((a, b) => a.seq - b.seq)
  if (badLines > 0 || duplicates > 0) {
    return { ok: false, error: badLines > 0 ? 'raw-parse-error' : 'raw-duplicate-seq', rows, bySeq, file, badLines, duplicates }
  }
  return { ok: true, rows, bySeq, file, badLines: 0, duplicates: 0 }
}

// ---------- deterministic verdict projection (mirrors the transcriber's business/exit rules) ----------
const BIZ_FAIL_RE = /"ok"\s*:\s*false|\{\s*"error"\s*:|^error:/i
const BIZ_CODE_RE = /"error"\s*:\s*"([^"\n]{1,64})"/
const RETRYABLE_CODES = new Set(['seq-not-in-raw'])
function verdictTag(isErr, text) {
  if (isErr) return 'ERR'
  const t = String(text ?? '')
  if (!t || !BIZ_FAIL_RE.test(t)) return 'OK'
  const m = t.match(BIZ_CODE_RE)
  const code = m ? m[1].replace(/[\s|]+/g, '-').slice(0, 40) : ''
  if (code && RETRYABLE_CODES.has(code)) return 'PENDING'
  return code ? 'FAIL(' + code + ')' : 'FAIL'
}
function codePoints(s, n) { return Array.from(String(s ?? '')).slice(0, n).join('') }
function firstLine(text) {
  const t = String(text ?? '').trim()
  if (!t) return ''
  const line = t.split(/\r?\n/).map((x) => x.trim()).find(Boolean) || ''
  return codePoints(line, 160)
}
// Returns {ok:true,status,exit?,errCode?,errText?} or {ok:false,error}
export function projectToolVerdict(isError, text) {
  const tag = verdictTag(isError === true, text)
  if (tag === 'PENDING') return { ok: false, error: 'pending-status' }
  const exit = Tg.extractTgroupExit(text)
  let status = 'OK'
  let code = null
  if (tag === 'OK') status = 'OK'
  else if (tag === 'ERR') status = 'FAIL'
  else if (tag === 'FAIL') status = 'FAIL'
  else if (tag.startsWith('FAIL(')) { status = 'FAIL'; code = tag.slice(5, -1) }
  else return { ok: false, error: 'unknown-status' }
  if (Number.isSafeInteger(exit) && exit !== 0) status = 'FAIL'
  if (status === 'OK') return { ok: true, status }
  const fl = firstLine(text)
  const errCode = code || fl || (Number.isSafeInteger(exit) && exit !== 0 ? 'exit-' + exit : 'ERR')
  const errText = fl || errCode
  return { ok: true, status, ...(Number.isSafeInteger(exit) ? { exit } : {}), errCode: codePoints(errCode, 160), errText }
}

// ---------- transcript round scan ----------
function scanRounds(text) {
  const lines = String(text ?? '').split('\n')
  const map = new Map()
  let round = 0
  const get = (n) => {
    if (!map.has(n)) map.set(n, { round: n, tRows: [], uLines: [], hasTgroup: false, hasTgroupLike: false })
    return map.get(n)
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const rm = /^\[ROUND\]\s+(\d+)\s*$/.exec(line)
    if (rm) { round = Number(rm[1]); get(round); continue }
    if (round <= 0) continue
    if (line.startsWith('[Tgroup] ')) { get(round).hasTgroup = true; continue }
    if (line.startsWith('[Tgroup]') || line === '[Tgroup]') { get(round).hasTgroup = true; get(round).hasTgroupLike = true; continue }
    if (line.startsWith('[U] ')) { get(round).uLines.push(line.slice(4)); continue }
    if (line.startsWith('[T] ')) get(round).tRows.push({ lineIndex: i, line })
  }
  return { lines, map }
}

function rawSeqOfLine(line, row, lineIndex, parseTranscriptRow, rawSeqResolver) {
  let seq = null
  if (typeof parseTranscriptRow === 'function') {
    try {
      const p = parseTranscriptRow(line)
      const rv = p?.fields?.raw
      if (typeof rv === 'string' && /^\d+$/.test(rv)) seq = Number(rv)
    } catch { /* ignore */ }
  }
  if (seq === null) {
    const m = /(?:^|\|)\s*raw=(\d+)\s*(?:\||$)/.exec(line)
    if (m) seq = Number(m[1])
  }
  if (seq === null && typeof rawSeqResolver === 'function') {
    try {
      const a = rawSeqResolver(row, lineIndex)
      if (a !== undefined && a !== null && /^\d+$/.test(String(a))) seq = Number(a)
    } catch { /* ignore */ }
  }
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : null
}

// Build ordered pre-projected events for raw interval [startSeq, nextSeq).
// Returns {ok:true,events} or {ok:false,error}.
export function buildEventsForInterval(rawRows, startSeq, nextSeq) {
  const rows = rawRows.filter((r) => r.seq >= startSeq && r.seq < nextSeq)
  const events = []
  const callNames = new Map()
  const resultSeen = new Map()
  for (const r of rows) {
    const m = r.msg
    const seq = r.seq
    if (!m || typeof m !== 'object') return { ok: false, error: 'raw-bad-message' }
    if (isRawToolMessage(m)) {
      let callId = ''
      let text = ''
      const tb = blocks(m).find((b) => b?.type === 'tool-result')
      if (tb) {
        callId = String(tb.toolCallId ?? tb.callId ?? m.toolCallId ?? m.callId ?? m.source?.callId ?? '')
        text = rawProjectionText(m)
      } else {
        callId = String(m.toolCallId ?? m.callId ?? m.source?.callId ?? '')
        text = rawProjectionText(m)
      }
      if (!callId) return { ok: false, error: 'tool-result-missing-call-id' }
      const tool = callNames.get(callId)
      if (!tool) return { ok: false, error: 'tool-result-without-call' }
      if (resultSeen.has(callId)) return { ok: false, error: 'duplicate-tool-result' }
      if (typeof text !== 'string' || text.length > RAW_TOOL_MAX_CHARS) return { ok: false, error: 'tool-result-too-large' }
      const isErr = (tb && tb.isError !== undefined ? tb.isError === true : m.isError === true)
      const v = projectToolVerdict(isErr, text)
      if (!v.ok) return { ok: false, error: v.error }
      resultSeen.set(callId, true)
      events.push({ kind: 'tool-result', seq, callId, tool, text, status: v.status, ...(v.exit !== undefined ? { exit: v.exit } : {}), ...(v.errCode ? { errCode: v.errCode } : {}), ...(v.errText ? { errText: v.errText } : {}) })
      continue
    }
    if (m.role === 'assistant') {
      for (const b of blocks(m)) {
        if (b?.type === 'text') {
          const t = typeof b.text === 'string' ? b.text : ''
          if (!t.trim()) continue
          if (t.length > RAW_TOOL_MAX_CHARS) return { ok: false, error: 'assistant-text-too-large' }
          events.push({ kind: 'assistant', seq, text: t })
        } else if (b?.type === 'tool-call') {
          const callId = String(b.id ?? b.toolCallId ?? b.callId ?? '')
          const tool = String(b.name ?? b.toolName ?? '')
          const args = b.arguments
          if (!callId || !tool || typeof args !== 'string') return { ok: false, error: 'malformed-tool-call' }
          if (callNames.has(callId)) return { ok: false, error: 'duplicate-call-id' }
          if (args.length > RAW_TOOL_MAX_CHARS) return { ok: false, error: 'tool-args-too-large' }
          callNames.set(callId, tool)
          events.push({ kind: 'tool-call', seq, callId, tool, args })
        }
      }
      continue
    }
    if (isHumanRawUser(m)) {
      const t = visibleTextOf(m)
      if (t.length > RAW_TOOL_MAX_CHARS) return { ok: false, error: 'user-text-too-large' }
      events.push({ kind: 'user', seq, text: t })
      continue
    }
    // Injected user contexts, system/developer prompts, notices, snapshots: not fed / not part of ev.
  }
  if (events.length === 0) return { ok: false, error: 'empty-events' }
  if (events[0].kind !== 'user') return { ok: false, error: 'first-event-not-user' }
  return { ok: true, events }
}

// ---------- derived group index (never authority; validated against its stored canonical line) ----------
export function tgroupIndexPath(indexDir, sid, g) {
  return path.join(indexDir, safeSid(sid), String(g) + '.json')
}
export function writeTgroupIndex(indexDir, sid, entry) {
  try {
    if (!entry || !/^tg1-[0-9a-f]{16}$/.test(String(entry.g || '')) || typeof entry.line !== 'string') return { ok: false, error: 'bad-entry' }
    const parsed = Tg.parseTgroupLine(entry.line)
    if (!parsed.ok) return { ok: false, error: parsed.error || 'bad-line' }
    const val = parsed.value
    if (val.g !== entry.g || !Array.isArray(entry.raw) || !Array.isArray(val.raw)) return { ok: false, error: 'entry-mismatch' }
    if (JSON.stringify(val.raw) !== JSON.stringify(entry.raw)) return { ok: false, error: 'raw-mismatch' }
    if (val.round !== entry.round || val.turn !== entry.turn || val.skeleton_sha256 !== entry.skeleton_sha256 || val.feed_sha256 !== entry.feed_sha256) return { ok: false, error: 'entry-mismatch' }
    const dir = path.join(indexDir, safeSid(sid))
    fs.mkdirSync(dir, { recursive: true })
    const fp = tgroupIndexPath(indexDir, sid, entry.g)
    const body = JSON.stringify({ v: 1, kind: 'rcs-tgroup-index/v1', sessionId: normSid(sid), g: val.g, round: val.round, turn: val.turn, raw: val.raw, skeleton_sha256: val.skeleton_sha256, feed_sha256: val.feed_sha256, line_sha256: Tg.sha256Hex(entry.line), writtenAt: new Date().toISOString() })
    const tmp = fp + '.tmp-' + process.pid + '-' + Date.now()
    fs.writeFileSync(tmp, body, 'utf8')
    fs.renameSync(tmp, fp)
    return { ok: true, file: fp }
  } catch (err) { return { ok: false, error: String(err?.message ?? err) } }
}
export function readTgroupIndex(indexDir, sid, g, opts = {}) {
  try {
    if (!/^tg1-[0-9a-f]{16}$/.test(String(g || ''))) return { ok: false, error: 'bad-group' }
    const fp = tgroupIndexPath(indexDir, sid, g)
    if (!fs.existsSync(fp)) return { ok: false, error: 'group-not-indexed' }
    const e = JSON.parse(fs.readFileSync(fp, 'utf8'))
    if (!e || e.v !== 1 || e.kind !== 'rcs-tgroup-index/v1' || e.g !== g || !Array.isArray(e.raw) || typeof e.line_sha256 !== 'string') return { ok: false, error: 'group-index-invalid' }
    // The index is only a derived lookup helper. Authority for membership is the canonical [Tgroup]
    // line in the committed current last-fold.full; verify exact line hash + skeleton/raw binding.
    const full = typeof opts?.lastFoldFull === 'string' ? opts.lastFoldFull : ''
    if (!full) return { ok: false, error: 'group-not-indexed' }
    const lines = full.split('\n').filter((line) => line.startsWith('[Tgroup] '))
    const matches = []
    for (const line of lines) {
      let p
      try { p = Tg.parseTgroupLine(line) } catch { p = { ok: false } }
      if (p?.ok && p.value.g === g) matches.push({ line, value: p.value })
    }
    if (matches.length === 0) return { ok: false, error: 'group-index-stale' }
    if (matches.length > 1) return { ok: false, error: 'group-index-conflict' }
    const { line, value: v } = matches[0]
    if (Tg.sha256Hex(line) !== e.line_sha256) return { ok: false, error: 'group-index-stale' }
    if (v.g !== g || v.round !== e.round || v.turn !== e.turn || v.skeleton_sha256 !== e.skeleton_sha256 || v.feed_sha256 !== e.feed_sha256 || JSON.stringify(v.raw) !== JSON.stringify(e.raw)) return { ok: false, error: 'group-index-stale' }
    return { ok: true, raw: v.raw.slice(), g: v.g, round: v.round, turn: v.turn, line }
  } catch { return { ok: false, error: 'group-index-invalid' } }
}

function safeUsage(u) {
  if (!u || typeof u !== 'object') return null
  const out = {}
  for (const k of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'totalTokens', 'reasoningTokens']) {
    if (Number.isFinite(u[k])) out[k] = Math.max(0, Math.floor(u[k]))
  }
  return Object.keys(out).length ? out : null
}

// ---------- stage ----------
// Returns {applied, text, report, group?}. Never throws for Tgroup-domain failures.
export async function runTgroupStage(args) {
  const {
    sid, baselineText, baselineReport, budgetBytes, currentRound, keepRounds = 2,
    tgroupRaw, sessionGate, rawDir, callModel, route, parseTranscriptRow, rawSeqResolver, env, log,
  } = args || {}
  const baseAfter = Number.isFinite(baselineReport?.afterBytes) ? baselineReport.afterBytes : Tg.utf8Bytes(baselineText)
  let v
  try { v = Tg.validateTgroupConfig(tgroupRaw) } catch (err) { v = { ok: false, present: tgroupRaw !== undefined, enabled: false, reason: 'invalid' } }
  if (!v || !v.present) return { applied: false, text: baselineText, report: null }
  if (!v.ok || !v.enabled) return { applied: false, text: baselineText, report: { enabled: false, gate: false, status: 'disabled', reason: 'config:' + (v.reason || 'invalid') } }
  const cfg = v.config
  let gr
  const kill = env && typeof env === 'object' ? env.DSH_CONTEXTINJECTOR_TGROUP_KILL : env
  try { gr = Tg.tgroupGate({ tgroup: cfg, sid: normSid(sid), sessionGate, env: kill === '1' ? { [Tg.TGROUP_KILL_ENV]: '1' } : undefined }) } catch (err) { gr = { enabled: false, reason: 'gate-error', config: cfg } }
  if (!gr.enabled) return { applied: false, text: baselineText, report: { enabled: true, gate: false, status: 'skipped', reason: 'gate:' + (gr.reason || 'off'), baselineAfterBytes: baseAfter, finalAfterBytes: baseAfter, tgroupSavedBytes: 0 } }
  const baseReport = {
    enabled: true, gate: true, status: 'skipped', reason: '',
    baselineAfterBytes: baseAfter, finalAfterBytes: baseAfter, tgroupSavedBytes: 0,
    call: { attempted: false },
  }
  const done = (report) => ({ applied: false, text: baselineText, report })
  if (!(Number.isFinite(budgetBytes) && budgetBytes > 0)) return done({ ...baseReport, reason: 'budget-disabled' })
  if (!(baseAfter > budgetBytes)) return done({ ...baseReport, reason: 'baseline-met' })
  if (typeof callModel !== 'function') return done({ ...baseReport, status: 'fallback', reason: 'model-call-unavailable' })
  if (!rawDir) return done({ ...baseReport, status: 'fallback', reason: 'raw-dir-missing' })
  let raw
  try { raw = loadRawRows(rawDir, sid) } catch (err) { raw = { ok: false, error: 'raw-load-failed', rows: [], bySeq: new Map() } }
  if (!raw.ok) return done({ ...baseReport, reason: 'raw:' + raw.error })
  if (!raw.rows.length) return done({ ...baseReport, reason: 'raw:empty' })

  let scan
  try { scan = scanRounds(baselineText) } catch { return done({ ...baseReport, reason: 'scan-failed' }) }
  const maxRound = Number.isFinite(currentRound) ? currentRound : Math.max(0, ...scan.map.keys())
  const cutoff = maxRound - keepRounds
  const anchors = raw.rows.filter((r) => isHumanRawUser(r.msg)).map((r) => ({ seq: r.seq, row: r }))
  const anchorIndexFor = (seq) => {
    let lo = 0, hi = anchors.length - 1, idx = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (anchors[mid].seq <= seq) { idx = mid; lo = mid + 1 } else hi = mid - 1
    }
    return idx
  }
  const claims = new Map() // raw human anchor seq -> Set(logical rounds with known pointers in that interval)
  const disputedRounds = new Set()
  const skips = []
  const pushSkip = (round, reason, extra) => { if (skips.length < SKIP_REASON_CAP) skips.push({ round, reason, ...(extra || {}) }) }
  const mapped = []
  for (const entry of scan.map.values()) {
    const round = entry.round
    if (!(round > 0)) continue
    if (entry.tRows.length === 0) continue
    if (entry.hasTgroup || entry.hasTgroupLike) { pushSkip(round, 'already-has-tgroup'); continue }
    if (!(round <= cutoff && round < maxRound)) continue
    if (entry.tRows.some((t) => /^\[T\] subagent\b/.test(t.line))) { pushSkip(round, 'synthetic-tool-row'); continue }
    const seqs = []
    let known = 0
    let bad = false
    for (const t of entry.tRows) {
      const seq = rawSeqOfLine(t.line, { line: t.line, index: t.lineIndex }, t.lineIndex, parseTranscriptRow, rawSeqResolver)
      seqs.push(seq)
      if (seq !== null) known += 1
    }
    if (known === 0) { pushSkip(round, 'no-raw-anchor'); continue }
    const knownList = seqs.filter((s) => s !== null)
    for (const s of knownList) { const rec = raw.bySeq.get(s); if (!rec || !isRawToolMessage(rec.msg)) { bad = true; break } }
    if (bad) { pushSkip(round, 'raw-pointer-not-tool'); continue }
    for (const s of knownList) {
      const ci = anchorIndexFor(s)
      if (ci < 0) continue
      const key = anchors[ci].seq
      if (!claims.has(key)) claims.set(key, new Set())
      claims.get(key).add(round)
    }
    const minKnown = Math.min(...knownList)
    const maxKnown = Math.max(...knownList)
    const ai = anchorIndexFor(minKnown)
    if (ai < 0) { pushSkip(round, 'no-human-anchor'); continue }
    const anchorSeq = anchors[ai].seq
    const nextSeq = ai + 1 < anchors.length ? anchors[ai + 1].seq : Infinity
    if (maxKnown >= nextSeq) { pushSkip(round, 'spans-human-intervals'); continue }
    // Ownership proof MUST include the human question text: pointers alone can point into a
    // different raw round (wrong-round forward/reverse, missing anchor using a later human, or a
    // multi-text-block user message that the transcriber split into several [ROUND]/[U] rows).
    const anchorRec = raw.bySeq.get(anchorSeq)
    const anchorTextNorm = inlineText(visibleTextOf(anchorRec?.msg))
    const uLines = Array.isArray(entry.uLines) ? entry.uLines : []
    if (uLines.length !== 1 || inlineText(uLines[0]) !== anchorTextNorm) {
      pushSkip(round, 'raw-anchor-text-mismatch', { anchorSeq, uLines: uLines.length })
      continue
    }
    const intervalTools = raw.rows.filter((r) => r.seq >= anchorSeq && r.seq < nextSeq && isRawToolMessage(r.msg))
    if (intervalTools.length !== entry.tRows.length) { pushSkip(round, 'raw-tool-count-mismatch', { tRows: entry.tRows.length, rawTools: intervalTools.length }); continue }
    let mismatch = false
    for (let j = 0; j < seqs.length; j++) if (seqs[j] !== null && seqs[j] !== intervalTools[j].seq) { mismatch = true; break }
    if (mismatch) { pushSkip(round, 'raw-order-mismatch'); continue }
    mapped.push({ round, anchorSeq, nextSeq, seqs: intervalTools.map((r) => r.seq), tRows: entry.tRows })
  }
  // Two baseline rounds claiming the same raw human interval is ambiguous -> both ineligible.
  const byAnchor = new Map()
  for (const m of mapped) { if (!byAnchor.has(m.anchorSeq)) byAnchor.set(m.anchorSeq, []); byAnchor.get(m.anchorSeq).push(m) }
  for (const [anchorSeq, list] of byAnchor) if (list.length > 1) { for (const m of list) m.conflict = true; pushSkip(list[0].round, 'raw-interval-conflict', { anchorSeq }) }
  // Any two [ROUND]s with known pointers in the same raw human interval are ambiguous even when
  // one of them already failed a count/order check: neither may be used as an authoritative round.
  for (const [anchorSeq, set] of claims) {
    if (set.size <= 1) continue
    for (const r of set) disputedRounds.add(r)
    pushSkip(Math.min(...set), 'raw-interval-multi-round', { anchorSeq, rounds: [...set].slice(0, 8) })
  }
  for (const m of mapped) if (disputedRounds.has(m.round)) m.conflict = true
  // Logical round numbers and raw human intervals must advance together. A decreasing anchor
  // for a later logical round means raw pointers were mixed across rounds -> fail both closed.
  {
    const byRound = mapped.slice().sort((a, b) => a.round - b.round)
    for (let i = 1; i < byRound.length; i++) {
      if (byRound[i].anchorSeq <= byRound[i - 1].anchorSeq) {
        byRound[i].conflict = true
        byRound[i - 1].conflict = true
        pushSkip(byRound[i].round, 'raw-interval-order-conflict', { anchorSeq: byRound[i].anchorSeq, previousRound: byRound[i - 1].round, previousAnchorSeq: byRound[i - 1].anchorSeq })
      }
    }
  }
  const ordered = mapped.filter((m) => !m.conflict).sort((a, b) => a.round - b.round)

  const ready = []
  for (const m of ordered) {
    const builtEvents = buildEventsForInterval(raw.rows, m.anchorSeq, m.nextSeq)
    if (!builtEvents.ok) { pushSkip(m.round, 'events:' + builtEvents.error); continue }
    let built
    try { built = Tg.buildTgroupSkeleton({ round: m.round, turn: m.anchorSeq, events: builtEvents.events }) } catch (err) { built = { ok: false, error: 'builder-exception' } }
    if (!built?.ok) { pushSkip(m.round, 'skeleton:' + (built?.error || 'invalid')); continue }
    // Complete membership: every raw tool result in the interval must be in the skeleton raw list.
    if (!Array.isArray(built.raw) || built.raw.length !== m.seqs.length || JSON.stringify(built.raw) !== JSON.stringify(m.seqs)) { pushSkip(m.round, 'raw-membership-mismatch'); continue }
    let prompt
    try { prompt = Tg.buildTgroupPrompt(built) } catch (err) { prompt = { ok: false, error: 'prompt-exception' } }
    if (!prompt?.ok) { pushSkip(m.round, 'prompt:' + (prompt?.error || 'failed')); continue }
    if (!(Number.isFinite(prompt.inputUtf8Bytes) && prompt.inputUtf8Bytes <= cfg.maxInputUtf8Bytes)) { pushSkip(m.round, 'input-too-large', { bytes: prompt.inputUtf8Bytes, max: cfg.maxInputUtf8Bytes }); continue }
    ready.push({ ...m, built, prompt })
  }
  if (!ready.length) return done({ ...baseReport, reason: 'no-eligible-round', skipped: skips })

  // v1.10.88 small-round pooling: Tgroups stay one-per-round, but the model request and net-saving
  // gate are combined. Walk eligible rounds from oldest to newest; a round with fewer than 12 [T]
  // rows is not sent alone when another eligible round exists. After a second round is added, stop
  // once total [T] rows > 10 * included rounds. If the eligible list ends sooner, the accumulated
  // bundle is still considered. Hard cap 8 rounds protects response size. Over-cap or provably
  // unprofitable bundles drop their oldest round and retry from the next ready round, so an old
  // small round cannot starve later profitable rounds (a large-but-cold round may pay for itself
  // alone even when it cannot also absorb its older neighbour).
  let bundle = null
  let activePrompt = null
  let sawNotProfitable = false
  let start = 0
  const routeOk = !!(route && typeof route.provider === 'string' && typeof route.model === 'string' && route.provider && route.model)
  while (start < ready.length) {
    const picked = []
    let totalTRows = 0
    for (let i = start; i < ready.length; i++) {
      picked.push(ready[i])
      totalTRows += ready[i].tRows.length
      const n = picked.length
      if (n >= Tg.TGROUP_BATCH_MAX_ROUNDS) break
      if (n === 1) { if (totalTRows >= 12) break }
      else if (totalTRows > 10 * n) break
    }
    if (picked.length <= 1) {
      bundle = picked
      activePrompt = picked[0].prompt
    } else {
      let bp
      try { bp = Tg.buildTgroupBatchPrompt(picked.map((x) => x.built)) } catch { bp = { ok: false, error: 'batch-prompt-exception' } }
      if (!bp?.ok) {
        pushSkip(picked[0].round, 'batch-prompt:' + (bp?.error || 'failed'), { rounds: picked.map((x) => x.round) })
        start += 1
        continue
      }
      if (!(Number.isFinite(bp.inputUtf8Bytes) && bp.inputUtf8Bytes <= cfg.maxInputUtf8Bytes)) {
        pushSkip(picked[0].round, 'batch-input-too-large', { bytes: bp.inputUtf8Bytes, max: cfg.maxInputUtf8Bytes, rounds: picked.map((x) => x.round) })
        start += 1
        continue
      }
      bundle = picked
      activePrompt = bp
    }
    if (!routeOk) break
    // Before spending a model call, compare replaceable [T] row bytes with the smallest valid
    // Tgroup line(s) (one-character analysis). If even that upper bound cannot meet the pooled
    // threshold, skip without a call and retry from the next ready round (drop the oldest).
    let minimalLineBytes = 0, minOk = true
    const candidatePromptId = bundle.length > 1 ? Tg.TGROUP_BATCH_PROMPT_ID : Tg.TGROUP_PROMPT_ID
    for (const c of bundle) {
      let minA, minL
      try { minA = Tg.createTgroupAnalysis({ text: 'x', provider: route.provider, model: route.model, promptId: candidatePromptId }) } catch { minA = { ok: false } }
      if (!minA?.ok) { minOk = false; break }
      try { minL = Tg.formatTgroupLine(c.built, minA.analysis, { wireVersion: 2 }) } catch { minL = { ok: false } }
      if (!minL?.ok || typeof minL.line !== 'string') { minOk = false; break }
      minimalLineBytes += Tg.utf8Bytes(minL.line)
    }
    if (minOk) {
      const tRowBytes = bundle.reduce((n, c) => n + c.tRows.reduce((m, t) => m + Tg.utf8Bytes(t.line), 0), 0)
      // Newline bytes removed with extra T rows are ignored: this stays a conservative upper bound.
      const maxPossibleSaving = tRowBytes - minimalLineBytes
      if (maxPossibleSaving <= 0 || maxPossibleSaving < cfg.minNetSavingBytes) {
        sawNotProfitable = true
        pushSkip(bundle[0].round, 'not-profitable', {
          rounds: bundle.map((x) => x.round), maxPossibleSavingBytes: maxPossibleSaving,
          minimalGroupLineBytes: minimalLineBytes, baselineTRowBytes: tRowBytes,
        })
        bundle = null
        activePrompt = null
        start += 1
        continue
      }
    }
    break
  }
  if (!bundle) return done({ ...baseReport, reason: sawNotProfitable ? 'not-profitable' : 'no-eligible-round', skipped: skips })
  const isBatch = bundle.length > 1
  const rounds = bundle.map((x) => x.round)
  const itemReport = (c) => ({
    round: c.round, turn: c.anchorSeq, g: c.built.v2.g,
    skeleton_sha256: c.built.v2.skeletonSha256, feed_sha256: c.built.feedSha256,
    memberCount: c.built.raw.length, rawSeqs: c.built.raw.slice(),
  })
  const totalMembers = bundle.reduce((n, c) => n + c.built.raw.length, 0)
  const candInfo = isBatch
    ? { rounds: rounds.slice(), roundCount: rounds.length, memberCount: totalMembers, items: bundle.map(itemReport) }
    : { round: bundle[0].round, turn: bundle[0].anchorSeq, g: bundle[0].built.v2.g, skeleton_sha256: bundle[0].built.v2.skeletonSha256, feed_sha256: bundle[0].built.feedSha256, memberCount: bundle[0].built.raw.length, rawSeqs: bundle[0].built.raw.slice() }
  if (!routeOk) {
    return done({ ...baseReport, status: 'fallback', reason: 'route-missing', ...candInfo, skipped: skips })
  }
  const routeInfo = { provider: route.provider, model: route.model, via: route.via || 'session' }
  let cr
  const t0 = Date.now()
  try {
    cr = await callModel({ route, system: activePrompt.system, user: activePrompt.user, maxTokens: cfg.maxOutputTokens, maxWallMs: cfg.maxWallMs, sessionId: normSid(sid) })
  } catch (err) { cr = { ok: false, attempts: 1, error: 'call-exception', errorCode: 'CALL_EXCEPTION', wallMs: Date.now() - t0 } }
  const callInfo = {
    attempted: true, route: routeInfo,
    attempts: Number.isFinite(cr?.attempts) ? cr.attempts : 1,
    wallMs: Number.isFinite(cr?.wallMs) ? cr.wallMs : Date.now() - t0,
    finish: cr?.finish && typeof cr.finish === 'object' ? { kind: cr.finish.kind ?? null, ...(cr?.finish?.code ? { code: String(cr.finish.code).slice(0, 80) } : {}) } : (typeof cr?.finish === 'string' ? { kind: cr.finish.slice(0, 40) } : null),
    usage: safeUsage(cr?.usage),
    ...(cr?.ok ? {} : { error: String(cr?.errorCode || cr?.error || 'call-failed').slice(0, 120) }),
  }
  const promptInfo = isBatch
    ? { id: Tg.TGROUP_BATCH_PROMPT_ID, sha256: activePrompt.promptSha256, inputUtf8Bytes: activePrompt.inputUtf8Bytes, rounds: rounds.slice(), feedSha256s: bundle.map((c) => c.built.feedSha256) }
    : { id: Tg.TGROUP_PROMPT_ID, sha256: activePrompt.promptSha256, inputUtf8Bytes: activePrompt.inputUtf8Bytes, feedSha256: bundle[0].built.feedSha256 }
  const failAfterCall = (reason, extra = {}) => done({ ...baseReport, status: 'fallback', reason, ...candInfo, call: callInfo, prompt: promptInfo, skipped: skips, ...extra })
  if (!cr?.ok) return failAfterCall('call:' + String(cr?.errorCode || cr?.error || 'failed'))
  let parsedItems
  if (isBatch) {
    let resp
    try { resp = Tg.parseTgroupBatchModelResponse(cr.text, rounds) } catch { resp = { ok: false, error: 'response-parse-exception' } }
    if (!resp?.ok) return failAfterCall('response:' + (resp?.error || 'invalid'))
    parsedItems = resp.items
  } else {
    let resp
    try { resp = Tg.parseTgroupModelResponse(cr.text, bundle[0].round) } catch { resp = { ok: false, error: 'response-parse-exception' } }
    if (!resp?.ok) return failAfterCall('response:' + (resp?.error || 'invalid'))
    parsedItems = [{ round: resp.round, analysis: resp.analysis }]
  }
  const groupLines = []
  for (let i = 0; i < bundle.length; i++) {
    const c = bundle[i]
    const item = parsedItems[i]
    if (!item || item.round !== c.round) return failAfterCall('response:round-mismatch', { failedRound: c.round })
    let analysis
    try {
      analysis = Tg.createTgroupAnalysis({ text: item.analysis, provider: route.provider, model: route.model, ...(isBatch ? { promptId: Tg.TGROUP_BATCH_PROMPT_ID } : {}) })
    } catch { analysis = { ok: false, error: 'analysis-build-exception' } }
    if (!analysis?.ok) return failAfterCall('analysis:' + (analysis?.error || 'invalid'), { failedRound: c.round })
    let lineRes
    try { lineRes = Tg.formatTgroupLine(c.built, analysis.analysis, { wireVersion: 2 }) } catch { lineRes = { ok: false, error: 'format-exception' } }
    if (!lineRes?.ok || typeof lineRes.line !== 'string') return failAfterCall('line:' + (lineRes?.error || 'format-failed'), { failedRound: c.round })
    // Independent verification against the exact feed/skeleton that the model was shown for this round.
    let verified
    try { verified = Tg.verifyTgroupAgainstFeed(lineRes.line, c.built) } catch { verified = { ok: false, error: 'verify-exception' } }
    if (!verified?.ok) return failAfterCall('verify:' + (verified?.error || 'invalid'), { failedRound: c.round })
    groupLines.push(lineRes.line)
  }
  // Baseline rows may have lacked raw= but were proven positionally; add pointers only to rows that
  // will be removed so placement's raw-count check sees the proven membership. Output is unaffected.
  const augLines = scan.lines.slice()
  for (const c of bundle) {
    for (let j = 0; j < c.tRows.length; j++) {
      const t = c.tRows[j]
      const line = augLines[t.lineIndex]
      const hasRaw = /(?:^|\|)\s*raw=\d+\s*(?:\||$)/.test(line)
      if (hasRaw) continue
      const eol = line.endsWith('\r') ? '\r' : ''
      const base = eol ? line.slice(0, -1) : line
      augLines[t.lineIndex] = base + '|raw=' + c.seqs[j] + eol
    }
  }
  let placedText = augLines.join('\n')
  // Each group is placed in its own round. Small rounds may temporarily grow their byte count;
  // allowNegativeSaving is safe ONLY because the aggregate baseAfter -> final gate below is mandatory
  // and still runs before returning applied.
  for (let i = 0; i < bundle.length; i++) {
    const c = bundle[i]
    let placed
    try { placed = Tg.placeTgroupInTranscript(placedText, c.round, groupLines[i], { minNetSavingBytes: 0, allowNegativeSaving: true }) } catch { placed = { ok: false, error: 'placement-exception' } }
    if (!placed?.ok || typeof placed.text !== 'string') return failAfterCall('placement:' + (placed?.error || 'failed'), { failedRound: c.round })
    placedText = placed.text
  }
  const finalBytes = Tg.utf8Bytes(placedText)
  const delta = baseAfter - finalBytes
  if (!(delta > 0) || delta < cfg.minNetSavingBytes) {
    return failAfterCall('insufficient-net-saving', { savedBytes: delta })
  }
  // Final placement invariants: exactly one added group line per included round; each included round
  // has exactly one valid group and zero remaining T rows; no group marker split.
  const groupCountBefore = (String(baselineText).match(/^\[Tgroup\] /gm) || []).length
  const groupCountAfter = (placedText.match(/^\[Tgroup\] /gm) || []).length
  if (groupCountAfter !== groupCountBefore + bundle.length) return failAfterCall('placement:group-count')
  const finalScan = scanRounds(placedText)
  for (const c of bundle) {
    const rAfter = finalScan.map.get(c.round)
    if (!rAfter || !rAfter.hasTgroup || rAfter.hasTgroupLike || rAfter.tRows.length !== 0) return failAfterCall('placement:round-not-replaced', { failedRound: c.round })
  }
  const appliedItems = bundle.map((c, i) => ({ ...itemReport(c), tgroupLineBytes: Tg.utf8Bytes(groupLines[i]) }))
  const legacyFields = isBatch ? {} : {
    round: bundle[0].round, turn: bundle[0].anchorSeq, g: bundle[0].built.v2.g,
    skeleton_sha256: bundle[0].built.v2.skeletonSha256, feed_sha256: bundle[0].built.feedSha256,
    rawSeqs: bundle[0].built.raw.slice(),
  }
  const report = {
    enabled: true, gate: true, status: 'applied', reason: 'applied',
    ...legacyFields,
    rounds: rounds.slice(), roundCount: rounds.length, memberCount: totalMembers, items: appliedItems,
    baselineAfterBytes: baseAfter, finalAfterBytes: finalBytes, tgroupSavedBytes: delta,
    call: callInfo, prompt: promptInfo, skipped: skips,
  }
  const groups = bundle.map((c, i) => ({
    g: c.built.v2.g, round: c.round, turn: c.anchorSeq, raw: c.built.raw.slice(),
    skeleton_sha256: c.built.v2.skeletonSha256, feed_sha256: c.built.feedSha256, line: groupLines[i],
  }))
  return {
    applied: true, text: placedText, report, groups,
    ...(groups.length === 1 ? { group: groups[0] } : {}),
  }
}
