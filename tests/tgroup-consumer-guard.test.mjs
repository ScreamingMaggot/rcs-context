// v1.10.81：任何持久化 [Tgroup] 出现时，legacy 位置 raw 回填必须失败关闭（返回 null）；
// 不能把可能代表多条工具结果的工具组当成一条 [T] 继续做 1:1 位置假设。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-guard-'))
const state = join(root, 'state'); mkdirSync(state, { recursive: true })
for (const d of ['web', 'condense', 'toolfold']) mkdirSync(join(root, 'code', d), { recursive: true })
copyFileSync(join(SRC, 'web', 'contextinjector.mjs'), join(root, 'code', 'web', 'contextinjector.mjs'))
copyFileSync(join(SRC, 'web', 'transcript-budget.mjs'), join(root, 'code', 'web', 'transcript-budget.mjs'))
for (const f of ['chunk.mjs', 'ivr.mjs']) copyFileSync(join(SRC, 'condense', f), join(root, 'code', 'condense', f))
copyFileSync(join(SRC, 'toolfold', 'toolfold.mjs'), join(root, 'code', 'toolfold', 'toolfold.mjs'))
delete process.env.DSH_CONTEXTINJECTOR_TEST_ROUND; delete process.env.DSH_CONTEXTINJECTOR_ENABLED
process.env.DSH_HOME = root; process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
const mod = await import(pathToFileURL(join(root, 'code', 'web', 'contextinjector.mjs')).href)
const rawDir = join(root, 'raw'); mkdirSync(rawDir, { recursive: true })
const sid = 'tgroup-guard-session'
writeFileSync(join(rawDir, sid + '.jsonl'), [1,2].map((n) => JSON.stringify({ t: n, seq: n, msg: { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'RAW_TOOL_TEXT_' + n }] } })).join('\n') + '\n', 'utf8')
const baseTranscript = '[ROUND] 1\n[T] shell|pwsh|-|OK|P2|cmd=a|exit=0|out_n=20|head="one"|raw=1\n[T] shell|pwsh|-|OK|P2|cmd=b|exit=0|out_n=20|head="two"'
const resolver = mod.rawBackfillResolver(rawDir, sid, baseTranscript, {})
assert.equal(typeof resolver, 'function', 'baseline positional proof should produce a resolver')
assert.equal(resolver(null, 2), 2, 'baseline maps the unpointed second tool row to raw seq 2')
const withGroup = baseTranscript + '\n[Tgroup] {"v":1,"g":"tg-1","analysis":{"kind":"untrusted-derived-llm-analysis","text":"summary"}}'
assert.equal(mod.rawBackfillResolver(rawDir, sid, withGroup, {}), null, 'any persisted Tgroup row disables legacy positional backfill')
const withGroupInMiddle = '[ROUND] 1\n[Tgroup] plain-unparsed\n' + baseTranscript
assert.equal(mod.rawBackfillResolver(rawDir, sid, withGroupInMiddle, {}), null, 'plain/unknown Tgroup also fails closed')
// 仅相似但非严格前缀不触发（不误伤普通文本）；但这类行本身也不是 [T] 工具行，不参与位置证明。
const lookalike = baseTranscript + '\n[TgroupX] not-a-group tag'
assert.equal(typeof mod.rawBackfillResolver(rawDir, sid, lookalike, {}), 'function')
after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
