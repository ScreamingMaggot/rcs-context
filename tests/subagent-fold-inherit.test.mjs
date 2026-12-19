// v1.10.80：子代理折叠资格默认继承已启用白名单中的祖先会话（沿 parentSession 链）；
// 显式加入白名单也允许；无父/未列入/关闭时保守不折；整个流程零 LLM 调用。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-subfold-'))
const state = join(root, 'state'); mkdirSync(state, { recursive: true })
for (const d of ['web', 'condense', 'toolfold']) mkdirSync(join(root, 'code', d), { recursive: true })
copyFileSync(join(SRC, 'web', 'contextinjector.mjs'), join(root, 'code', 'web', 'contextinjector.mjs'))
copyFileSync(join(SRC, 'web', 'transcript-budget.mjs'), join(root, 'code', 'web', 'transcript-budget.mjs'))
for (const f of ['chunk.mjs', 'ivr.mjs']) copyFileSync(join(SRC, 'condense', f), join(root, 'code', 'condense', f))
copyFileSync(join(SRC, 'toolfold', 'toolfold.mjs'), join(root, 'code', 'toolfold', 'toolfold.mjs'))
delete process.env.DSH_CONTEXTINJECTOR_TEST_ROUND; delete process.env.DSH_CONTEXTINJECTOR_ENABLED
process.env.DSH_HOME = root; process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
const mod = await import(pathToFileURL(join(root, 'code', 'web', 'contextinjector.mjs')).href)
const CONTROL = join(state, 'control.json')
const writeControl = (o) => writeFileSync(CONTROL, JSON.stringify(o), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(20) } return fn() }
function makeHost(sid, { header = null, agents = new Map() } = {}) {
  const events = [], appended = [], nodes = [], handlers = {}; let llmCalls = 0
  const llm = { listProviders: () => [], listModels: async () => [], async *stream() { llmCalls += 1; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const ctx = { on(n, h) { (handlers[n] ??= []).push(h) }, inject() {}, get(n) { return n === 'llm' ? llm : null }, agents: { get: (id) => agents.get(id) ?? null } }
  mod.default.apply(ctx)
  const session = {
    id: sid, header: header || undefined, surface: { nodes }, ownEvents: () => events, eventAt: (seq) => events[seq],
    deriveEventMessage: (ev) => ev ? (ev.__msg ?? null) : null,
    deriveMessages: () => nodes.map((s) => session.deriveEventMessage(events[s])).filter(Boolean),
    requestHeader: () => ({ config: { provider: 'fake', model: 'm' } }),
    append(type, data, meta) { const ev = { seq: 1000 + appended.length, type, data, meta }; appended.push(ev); events[ev.seq] = ev; const op = meta?.surfaceOp; if (op?.op === 'replace') { const i = nodes.findIndex((s) => s >= op.startSeq && s <= op.endSeq); if (i >= 0) { let n = 0; while (i + n < nodes.length && nodes[i + n] >= op.startSeq && nodes[i + n] <= op.endSeq) n += 1; nodes.splice(i, n, ev.seq) } else nodes.push(ev.seq) } else if (String(type).includes('message')) nodes.push(ev.seq); return { seq: ev.seq, type, data } },
  }
  return {
    session, appended,
    get llmCalls() { return llmCalls },
    fireTurnEnd(turn) { for (const h of handlers['session/event'] ?? []) h(session, { type: 'turn/end', data: { turn } }) },
    show(seq, msg) { events[seq] = { seq, __msg: msg }; nodes.push(seq) },
    end(seq, turn) { events[seq] = { seq, type: 'turn/end', data: { turn } } },
  }
}
const user = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const assistant = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] })
async function runCase(sid, header, control, agents = new Map()) {
  writeControl(control)
  const host = makeHost(sid, { header, agents })
  host.show(1, user('SUBAGENT_USER_Q: ' + '需求'.repeat(20)))
  host.show(2, assistant('SUBAGENT_ANSWER_FULL: ' + '原始答案'.repeat(80)))
  host.end(3, 1)
  host.fireTurnEnd(1)
  const cp = await waitFor(() => host.appended.find((e) => e.type === 'user/message'), 1500)
  return { cp, host, hosts: host.appended.filter((e) => e.type === 'user/message') }
}
const parent = 'session-11111111-1111-4111-8111-111111111111'
const other = 'session-99999999-9999-4999-8999-999999999999'
const base = { enabled: true, sessions: [parent], sessionModes: { [parent]: 'single' }, foldMinShadowBytes: 0 }

test('子代理：直接父会话在白名单 ⇒ 继承折叠，原文完整且零 LLM', async () => {
  const child = 'session-aaaa0001-0001-4001-8001-000000000001'
  const { cp, host } = await runCase(child, { origin: 'subagent', parentSession: parent, id: child }, base)
  assert.ok(cp, 'child should fold via inherited parent whitelist')
  const text = cp.data?.content?.[0]?.text ?? ''
  assert.match(text, /SUBAGENT_ANSWER_FULL: 原始答案/)
  assert.ok(text.includes('原始答案'.repeat(80)))
  assert.equal(host.llmCalls, 0)
})
test('子代理：嵌套祖先在白名单且 ctx.agents 可追溯 ⇒ 继承折叠', async () => {
  const mid = 'session-bbbb0001-0001-4001-8001-000000000001'
  const leaf = 'session-bbbb0002-0002-4002-8002-000000000002'
  const agents = new Map([[mid, { session: { header: { origin: 'subagent', parentSession: parent, id: mid } } }]])
  const { cp, host } = await runCase(leaf, { origin: 'subagent', parentSession: mid, id: leaf }, base, agents)
  assert.ok(cp, 'nested child should fold via ancestor chain')
  assert.equal(host.llmCalls, 0)
})
test('子代理：显式加入白名单也折叠', async () => {
  const child = 'session-cccc0001-0001-4001-8001-000000000001'
  const control = { enabled: true, sessions: [other, child], foldMinShadowBytes: 0 }
  const { cp, host } = await runCase(child, { origin: 'subagent', parentSession: other + '-x', id: child }, control)
  assert.ok(cp, 'explicit child whitelist must work')
  assert.equal(host.llmCalls, 0)
})
test('子代理：父未列入白名单 / control关闭 / 无父字段 ⇒ 保守不折', async () => {
  const cases = [
    { sid: 'session-dddd0001-0001-4001-8001-000000000001', header: { origin: 'subagent', parentSession: other }, control: base },
    { sid: 'session-dddd0002-0002-4002-8002-000000000002', header: { origin: 'subagent', parentSession: parent }, control: { ...base, enabled: false } },
    { sid: 'session-dddd0003-0003-4003-8003-000000000003', header: { origin: 'subagent' }, control: base },
  ]
  for (const c of cases) { const { cp, host } = await runCase(c.sid, c.header, c.control); assert.equal(cp, undefined, c.sid + ' must not fold'); assert.equal(host.llmCalls, 0) }
})
after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
