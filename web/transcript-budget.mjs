// Deterministic cold-row degradation with a UTF-8 byte budget.
// Pure module: callers provide rawReader(seq); no filesystem or provider I/O.
import { createHash } from 'node:crypto'
import { parseRow } from '../toolfold/toolfold.mjs'

export const PAYLOAD_FIELDS = Object.freeze(['head', 'tail', 'out', 'matches', 'outline'])
export const PRESERVED_FIELDS = Object.freeze(['cmd', 'raw', 'call', 'ref', 'tee', 'trunc', 'size', 'lines', 'sha8', 'chars', 'chars_out', 'exit', 'out_n', 'count', 'del', 'ins', 'cd', 'cwd', 'state', 'ok', 'job_id', 'err', 'pattern', 'cold', 'cold_sha8', 'keep_tokens'])
// Budget verification reads at most one raw tool result of this size. readRawEntry in the
// injector already caps a single expand at 20k chars; keeping the cap consistent lets the
// planner verify medium-sized [T] rows without exposing unbounded raw text or memory.
export const RAW_VERIFY_MAX_CHARS = 20000
const KEEP_SET = new Set(PRESERVED_FIELDS)
const PAYLOAD_SET = new Set(PAYLOAD_FIELDS)
export const utf8Bytes = (s) => Buffer.byteLength(String(s ?? ''), 'utf8')
export const sha8 = (s) => createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 8)

// Quote-aware tokenizer retaining exact raw segments for lossless projection.
export function tokenizeTranscriptRow(line) {
  const src = String(line ?? '').replace(/\r$/, '')
  const m = /^\[T\] (.*)$/.exec(src.trim())
  if (!m) return null
  const body = m[1]
  const toks = []
  let start = 0, q = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (q && ch === '\\') { i++; continue }
    if (ch === '"') { q = !q; continue }
    if (!q && ch === '|') {
      toks.push({ raw: body.slice(start, i), start, end: i })
      start = i + 1
    }
  }
  if (q) return null
  toks.push({ raw: body.slice(start), start, end: body.length })
  const decode = (s) => {
    let out = ''
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) out += s[++i]
      else if (s[i] !== '"') out += s[i]
    }
    return out
  }
  return toks.map((t) => ({ ...t, value: decode(t.raw) }))
}

function parseFieldSegments(line) {
  const src = String(line).replace(/\r$/, '')
  const m = /^\[T\] (.*)$/.exec(src.trim())
  if (!m) return []
  const body = m[1]
  const segments = []
  let start = 0, q = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (q && ch === '\\') { i++; continue }
    if (ch === '"') { q = !q; continue }
    if (!q && ch === '|') { segments.push(body.slice(start, i)); start = i + 1 }
  }
  segments.push(body.slice(start))
  return segments
}

export function parseTranscriptRow(line) {
  const parsed = parseRow(line)
  const tokens = tokenizeTranscriptRow(line)
  if (!parsed || !tokens) return null
  const segments = parseFieldSegments(line)
  const fieldValues = {}
  for (const segment of segments.slice(5)) {
    const eq = segment.indexOf('=')
    if (eq <= 0) continue
    const key = segment.slice(0, eq)
    let value = segment.slice(eq + 1)
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    value = value.replace(/\\([\\"|rn])/g, (_, c) => ({ r: '\r', n: '\n' }[c] ?? c))
    fieldValues[key] = value
  }
  return { ...parsed, fields: { ...parsed.fields, ...fieldValues }, tokens, sourceLine: String(line ?? '') }
}

// Typed lexical tokens. This is not a semantic quality metric.
export function extractHardTokens(text) {
  const s = String(text ?? '')
  const found = new Map()
  const add = (type, value) => {
    if (!value) return
    const key = type + ':' + value
    if (!found.has(key)) found.set(key, { type, value })
  }
  const patterns = [
    ['url', /https?:\/\/[^\s<>"'|\\]+/g],
    ['uuid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
    ['hash', /\b[0-9a-f]{16,}\b/gi],
    ['version', /\bv?\d+\.\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?\b/g],
    ['error-code', /\b[A-Z][A-Z0-9_]*(?:ERROR|FAIL(?:ED|URE)?|MISSING)\b|\b(?:NameError|KeyError|ValueError|TypeError|RuntimeError|ModuleNotFoundError|FileNotFoundError)\b/g],
    ['path', /(?:[A-Za-z]:[\\/]|\/)[^\s<>"'|]+/g],
    ['env', /\b[A-Z][A-Z0-9_]*(?:_PATH|_DIR|_HOME|_TOKEN|_KEY)\b/g],
    ['two-part-version', /(?<![\w.])v?\d+\.\d+(?![\w.])/g],
  ]
  for (const [type, re] of patterns) for (const m of s.matchAll(re)) add(type, m[0])
  for (const m of s.matchAll(/\b\d+(?:\.\d+)?\b/g)) add('metric', m[0])
  return [...found.values()]
}

const BUSINESS_FAILURE = /Traceback|\[stderr\]|\b(?:NameError|KeyError|ValueError|TypeError|RuntimeError|ModuleNotFoundError|FileNotFoundError|AssertionError)\b|\bMISSING\b|\[exit code: [1-9]|\bFAILED\b|\bERROR\b|\bFAIL\b|[\"']ok[\"']\s*:\s*false/i
export function hasBusinessFailure(text) { return BUSINESS_FAILURE.test(String(text ?? '')) }

function refTargets(row) {
  return [...String(row.fields.ref ?? '').matchAll(/\b([A-Z]\d+)\b/g)].map((m) => m[1])
}
function refDefinitions(text) {
  return new Set([...String(text).matchAll(/^\[V\]\s+(\d+)(?:\||\s|$)/gm)].map((m) => 'V' + m[1]))
}

// Values in row.fields are decoded once from the line. Search-rule matches are
// joined with a literal backslash-n by the producer, while raw tool output has
// real newlines; compare them in the producer-normalized form without decoding
// any literal Windows separators a second time.
function rawCoversField(rawText, field, value) {
  const normalizedRaw = String(rawText ?? '').replace(/\r\n/g, '\n')
  const preview = String(value ?? '').replace(/\r\n/g, '\n')
  if (field === 'matches') return normalizedRaw.replace(/\n/g, '\\n').includes(preview)
  return normalizedRaw.includes(preview)
}

// Return a shorter structured row only when raw can recover every removed field.
export function projectColdRow(row, rawText) {
  if (!row || row.format !== 'structured' || row.status !== 'OK') return null
  if (!/^\d+$/.test(row.fields.raw ?? '')) return null
  const payload = PAYLOAD_FIELDS.filter((f) => row.fields[f] !== undefined)
  if (!payload.length || typeof rawText !== 'string' || !rawText) return null
  for (const f of payload) {
    if (!rawCoversField(rawText, f, row.fields[f])) return null
  }
  if (rawText.length > RAW_VERIFY_MAX_CHARS) return null
  if (hasBusinessFailure(payload.map((f) => row.fields[f]).join('\n'))) return null
  if (hasBusinessFailure(rawText)) return null
  const kept = row.tokens.slice(5).filter((t) => {
    const eq = t.value.indexOf('=')
    const key = eq > 0 ? t.value.slice(0, eq) : t.value
    return !PAYLOAD_SET.has(key)
  })
  if (row.tokens.slice(5).some((t) => t.value.indexOf('=') < 0)) return null
  const existingFields = Object.keys(row.fields)
  for (const f of existingFields) if (!PAYLOAD_SET.has(f) && !KEEP_SET.has(f)) return null
  for (const t of row.tokens.slice(5)) {
    const eq = t.value.indexOf('=')
    if (eq > 0 && !PAYLOAD_SET.has(t.value.slice(0, eq)) && !KEEP_SET.has(t.value.slice(0, eq))) return null
  }
  if (row.tokens.slice(5).some((t) => { const eq = t.value.indexOf('='); return eq < 0 })) return null
  const prefix = row.tokens.slice(0, 5).map((t) => t.raw).join('|')
  const suffix = kept.map((t) => t.raw).join('|')
  const lineEnding = /\r$/.test(row.sourceLine ?? '') ? '\r' : ''
  const body = '[T] ' + prefix + (suffix ? '|' + suffix : '') + '|cold=1|cold_sha8=' + sha8(row.tokens.map((t) => t.raw).join('|'))
  const out = body + lineEnding
  if (utf8Bytes(out) >= utf8Bytes('[T] ' + row.tokens.map((t) => t.raw).join('|'))) return null
  const evidence = extractHardTokens(payload.map((f) => row.fields[f]).join('\n'))
  // Do not use raw as a substitute for tokens in the visible downgraded row.
  // Either preserved fields retain the token, or it is copied into keep_tokens.
  // If that copy would erase the saving, fail closed instead of dropping it.
  const visibleText = decodeFieldValue(out)
  const missing = evidence.filter((t) => !visibleText.includes(t.value))
  const parsed = parseTranscriptRow(out)
  if (!parsed) return null
  if (missing.length) {
    const values = [...new Set(missing.map((t) => t.value))]
    const keep = 'keep_tokens=' + JSON.stringify(values)
    const withTokens = body + '|' + keep + lineEnding
    if (utf8Bytes(withTokens) >= utf8Bytes('[T] ' + row.tokens.map((t) => t.raw).join('|'))) return { ...parsed, blocked: 'hard-token-missing', missing }
    const tokenParsed = parseTranscriptRow(withTokens)
    if (!tokenParsed) return { ...parsed, blocked: 'hard-token-missing', missing }
    for (const f of PRESERVED_FIELDS) {
      if (row.fields[f] !== undefined && tokenParsed.fields[f] !== row.fields[f]) return { ...parsed, blocked: 'field-mismatch', field: f }
    }
    return { ...tokenParsed, text: withTokens, evidence }
  }
  for (const f of PRESERVED_FIELDS) {
    if (row.fields[f] !== undefined && parsed.fields[f] !== row.fields[f]) return null
  }
  return { ...parsed, text: out, evidence }
}

export function decodeTranscriptText(text) {
  return String(text ?? '').replace(/\\(.)/g, '$1')
}

export function decodeFieldValue(value) {
  // Decode only toolfold's own escapes, not arbitrary source-code backslashes.
  return String(value ?? '').replace(/\\([\\"|rn])/g, (_, c) => ({ r: '\r', n: '\n' }[c] ?? c))
}

export function planTranscriptBudget({ text, currentRound, budgetBytes = 0, keepRounds = 2, rawReader, rawSeqResolver } = {}) {
  const source = String(text ?? '')
  const beforeBytes = utf8Bytes(source)
  const base = {
    status: 'met', beforeBytes, afterBytes: beforeBytes, savedBytes: 0,
    budgetBytes, keepRounds, degradedRows: [], trimmedCatalogs: [], trimmedCatalogCount: 0, blocked: [], blockedCounts: {},
    shortfall: 0, monotonic: 'controlled-rewrite', idempotent: true,
  }
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 0) throw new TypeError('budgetBytes must be a non-negative safe integer')
  if (!Number.isSafeInteger(keepRounds) || keepRounds < 0) throw new TypeError('keepRounds must be a non-negative safe integer')
  if (!(budgetBytes > 0)) return { text: source, report: { ...base, status: 'disabled', monotonic: 'unchanged' } }
  if (beforeBytes <= budgetBytes) return { text: source, report: { ...base, status: 'met' } }
  if (typeof rawReader !== 'function') {
    return { text: source, report: { ...base, status: beforeBytes <= budgetBytes ? 'met' : 'blocked-over-budget', blocked: [{ reason: 'raw-reader-unavailable' }], shortfall: Math.max(0, beforeBytes - budgetBytes) } }
  }
  const lines = source.split('\n')
  let activeRound = null
  const records = lines.map((line, index) => {
    const m = /^\[ROUND\]\s+(\d+)/.exec(line)
    if (m) activeRound = Number(m[1])
    return { line, index, round: activeRound }
  })
  const rounds = [...new Set(records.map((r) => r.round).filter(Number.isFinite))].sort((a, b) => a - b)
  const maxRound = Number.isFinite(currentRound) ? currentRound : (rounds.at(-1) ?? 0)
  const coldCutoff = maxRound - keepRounds
  const defs = refDefinitions(source)
  const after = [...lines]
  const changed = []
  const candidates = records
    .filter((r) => r.line.startsWith('[T] ') && Number.isFinite(r.round) && r.round <= coldCutoff && r.round < maxRound)
    .sort((a, b) => a.round - b.round || a.index - b.index)
  let afterBytes = beforeBytes
  const counts = {}
  const block = (r, reason, detail = {}) => {
    counts[reason] = (counts[reason] || 0) + 1
    if (base.blocked.length < 200) base.blocked.push({ line: r.index + 1, round: r.round, reason, ...detail })
  }
  // Superseded complete skill catalogs are explicitly replaced by the later catalog in-
  // session. When the transcript is over budget, drop only those older snapshots (never
  // the latest catalog, and never user/assistant/tool/instruction rows). This is a
  // controlled rewrite with a tiny marker; it is idempotent and only acts while over budget.
  const isSkillCatalogLine = (line) => {
    const s = String(line ?? '')
    if (!s.startsWith('[C] ') || !s.includes('<available_skills>')) return false
    return s.includes('The following skills are available in this session:')
      || s.includes('The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:')
  }
  const trimmedCatalogs = []
  const catalogRecords = records.filter((r) => isSkillCatalogLine(r.line))
  for (let ci = 0; ci < catalogRecords.length - 1 && afterBytes > budgetBytes; ci++) {
    const r = catalogRecords[ci]
    const replacement = '[C] (older skill catalog superseded; omitted)'
    const delta = utf8Bytes(r.line) - utf8Bytes(replacement)
    if (!(delta > 0)) continue
    after[r.index] = replacement
    afterBytes -= delta
    trimmedCatalogs.push({ line: r.index + 1, round: r.round, savedBytes: delta, reason: 'superseded-skill-catalog' })
  }
  for (const r of candidates) {
    let row = parseTranscriptRow(r.line)
    if (!row) { block(r, 'unparseable'); continue }
    if (row.status !== 'OK') { block(r, 'non-ok'); continue }
    if (row.grade !== 'P0' && row.grade !== 'P1' && row.grade !== 'P2') { block(r, 'protected-grade'); continue }
    const unknownFields = Object.keys(row.fields).filter((f) => !PAYLOAD_SET.has(f) && !KEEP_SET.has(f))
    if (unknownFields.length) { block(r, 'unknown-field', { fields: unknownFields }); continue }
    if (row.fields.cold === '1') { block(r, 'already-cold'); continue }
    if (row.tokens.slice(5).some((t) => t.value.indexOf('=') < 0)) { block(r, 'bare-field'); continue }
    let rowLine = r.line
    // Optional guarded migration: old transcript rows emitted before small-result raw pointers
    // existed can carry no raw= field. The injector only supplies a resolver after proving a
    // 1:1 positional match against the append-only raw tool log; the synthetic field is
    // written only when this row is actually degraded, so no raw bytes are added otherwise.
    if (row.fields.raw === undefined && typeof rawSeqResolver === 'function') {
      let alias = null
      try { alias = rawSeqResolver(row, r.index) } catch { alias = null }
      if (alias !== undefined && alias !== null && /^\d+$/.test(String(alias))) {
        const eol = r.line.endsWith('\r') ? '\r' : ''
        const baseLine = eol ? r.line.slice(0, -1) : r.line
        const synthetic = baseLine + '|raw=' + String(alias) + eol
        const parsedSynthetic = parseTranscriptRow(synthetic)
        if (parsedSynthetic) { row = parsedSynthetic; rowLine = synthetic }
      }
    }
    const refs = refTargets(row)
  if (refs.some((ref) => !defs.has(ref))) { block(r, 'dangling-ref'); continue }
    const raw = rawReader(row.fields.raw)
    if (!raw?.ok) { block(r, 'raw-unavailable', { error: raw?.error ?? 'bad-raw' }); continue }
    if (raw.truncated === true) { block(r, 'raw-truncated'); continue }
    if (raw.role !== undefined && raw.role !== 'tool') { block(r, 'raw-wrong-role'); continue }
    if (typeof raw.text !== 'string' || raw.text.length > RAW_VERIFY_MAX_CHARS) { block(r, 'raw-over-expand-cap'); continue }
    if (hasBusinessFailure(raw.text)) { block(r, 'business-failure'); continue }
    const projected = projectColdRow(row, raw.text)
    if (!projected) {
      const failure = hasBusinessFailure(PAYLOAD_FIELDS.map((f) => row.fields[f] ?? '').join('\n'))
      const reasons = []
      if (failure || hasBusinessFailure(raw.text)) reasons.push('business-failure')
      if (!/^\d+$/.test(row.fields.raw ?? '')) reasons.push('bad-raw-seq')
      const payload = PAYLOAD_FIELDS.filter((f) => row.fields[f] !== undefined)
      if (!payload.length) reasons.push('no-payload')
      for (const f of payload) if (!rawCoversField(raw.text, f, row.fields[f])) reasons.push('raw-coverage:' + f)
      const keptFields = row.tokens.slice(5).filter((t) => { const eq = t.value.indexOf('='); const key = eq > 0 ? t.value.slice(0, eq) : t.value; return !PAYLOAD_SET.has(key) })
      for (const f of Object.keys(row.fields)) if (!PAYLOAD_SET.has(f) && !KEEP_SET.has(f)) reasons.push('unknown-field:' + f)
      for (const t of row.tokens.slice(5)) { if (t.value.indexOf('=') < 0) reasons.push('bare-field') }
      const suffix = keptFields.map((t) => t.raw).join('|')
      const prefix = row.tokens.slice(0, 5).map((t) => t.raw).join('|')
      const projectedText = '[T] ' + prefix + (suffix ? '|' + suffix : '') + '|cold=1|cold_sha8=' + sha8(row.tokens.map((t) => t.raw).join('|'))
      if (utf8Bytes(projectedText) >= utf8Bytes(r.line)) reasons.push('no-saving')
      block(r, reasons[0] ?? 'projection-blocked', { reasons })
      continue
    }
    if (projected.blocked) { block(r, projected.blocked, { missing: projected.missing }); continue }
    const delta = utf8Bytes(r.line) - utf8Bytes(projected.text)
    if (!(delta > 0)) { block(r, 'no-saving'); continue }
    after[r.index] = projected.text
    afterBytes -= delta
    changed.push({ line: r.index + 1, round: r.round, savedBytes: delta, raw: row.fields.raw, ...(rowLine !== r.line ? { rawBackfilled: true } : {}), evidence: projected.evidence })
    if (afterBytes <= budgetBytes) break
  }
  const output = after.join('\n')
  Object.assign(base, {
    afterBytes, savedBytes: beforeBytes - afterBytes,
    degradedRows: changed, trimmedCatalogs, trimmedCatalogCount: trimmedCatalogs.length,
    shortfall: Math.max(0, afterBytes - budgetBytes),
    status: afterBytes <= budgetBytes ? 'met' : ((changed.length || trimmedCatalogs.length) ? 'safe-partial' : 'blocked-over-budget'),
    blockedCounts: counts,
  })
  return { text: output, report: base }
}
