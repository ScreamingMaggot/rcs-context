// v1.10.80：确认 single/double [A] 压缩真正退出行为面：
// ① whitelist 缺 sessionModes、旧 single、旧 double 都照常折，且零 LLM 调用；
// ② 旧 env LOSSY 不再能触发模型；③ WebUI /config 忽略旧压缩字段，/session 旧档规范化为 off。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-nocondense-'))
const state = join(root, 'state')
mkdirSync(state, { recursive: true })
for (const d of ['web', 'condense', 'toolfold']) mkdirSync(join(root, 'code', d), { recursive: true })
copyFileSync(join(SRC, 'web', 'contextinjector.mjs'), join(root, 'code', 'web', 'contextinjector.mjs'))
copyFileSync(join(SRC, 'web', 'transcript-budget.mjs'), join(root, 'code', 'web', 'transcript-budget.mjs'))
for (const f of ['chunk.mjs', 'ivr.mjs']) copyFileSync(join(SRC, 'condense', f), join(root, 'code', 'condense', f))
copyFileSync(join(SRC, 'toolfold', 'toolfold.mjs'), join(root, 'code', 'toolfold', 'toolfold.mjs'))
process.env.DSH_HOME = root
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
process.env.DSH_MEMORY_DB = join(root, 'memory.sqlite')
process.env.DSH_CONTEXTINJECTOR_LOSSY = 'double' // 旧环境变量仍设着；必须完全惰性
process.env.DSH_CONTEXTINJECTOR_LOSSY_EFFORT = 'high'
delete process.env.DSH_CONTEXTINJECTOR_TEST_ROUND
delete process.env.DSH_CONTEXTINJECTOR_ENABLED
const mod = await import(pathToFileURL(join(root, 'code', 'web', 'contextinjector.mjs')).href)
const CONTROL = join(state, 'control.json')
const writeControl = (o) => writeFileSync(CONTROL, JSON.stringify(o), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(20) } return fn() }

function makeHost(sid) {
  const events = [], appended = [], nodes = [], handlers = {}
  let llmCalls = 0
  const llm = {
    listProviders: () => [],
    listModels: async () => [],
    async *stream() { llmCalls += 1; yield { type: 'text-delta', text: 'SHOULD-NOT-APPEAR' }; yield { type: 'finish', reason: { kind: 'stop' } } },
  }
  const ctx = { on(n, h) { (handlers[n] ??= []).push(h) }, inject() {}, get(n) { return n === 'llm' ? llm : null } }
  mod.default.apply(ctx)
  const session = {
    id: sid, surface: { nodes }, ownEvents: () => events, eventAt: (seq) => events[seq],
    deriveEventMessage: (ev) => ev ? (ev.__msg ?? null) : null,
    deriveMessages: () => nodes.map((s) => session.deriveEventMessage(events[s])).filter(Boolean),
    requestHeader: () => ({ config: { provider: 'fake', model: 'm' } }),
    append(type, data, meta) {
      const ev = { seq: 1000 + appended.length, type, data, meta }
      appended.push(ev); events[ev.seq] = ev
      const op = meta?.surfaceOp
      if (op?.op === 'replace') {
        const i = nodes.findIndex((s) => s >= op.startSeq && s <= op.endSeq)
        if (i >= 0) { let n = 0; while (i + n < nodes.length && nodes[i + n] >= op.startSeq && nodes[i + n] <= op.endSeq) n += 1; nodes.splice(i, n, ev.seq) } else nodes.push(ev.seq)
      } else if (String(type).includes('message')) nodes.push(ev.seq)
      return { seq: ev.seq, type, data }
    },
  }
  return {
    session, appended, nodes,
    get llmCalls() { return llmCalls },
    fireTurnEnd(turn) { for (const h of handlers['session/event'] ?? []) h(session, { type: 'turn/end', data: { turn } }) },
    show(seq, msg) { events[seq] = { seq, __msg: msg }; nodes.push(seq) },
    end(seq, turn) { events[seq] = { seq, type: 'turn/end', data: { turn } } },
  }
}
const user = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const assistant = (text) => ({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] })

test('旧 single/double/缺档白名单都正常无损折叠，且旧 LOSSY env 零模型调用', async () => {
  const cases = [
    { sid: 'session-aaaa1111-1111-4111-8111-111111111111', name: 'missing-sessionModes', control: { enabled: true, sessions: [], foldMinShadowBytes: 0 } },
    { sid: 'session-bbbb2222-2222-4222-8222-222222222222', name: 'legacy-single', control: { enabled: true, sessions: [], sessionModes: { 'session-bbbb2222-2222-4222-8222-222222222222': 'single' }, foldMinShadowBytes: 0 } },
    { sid: 'session-cccc3333-3333-4333-8333-333333333333', name: 'legacy-double', control: { enabled: true, sessions: [], sessionModes: { 'session-cccc3333-3333-4333-8333-333333333333': 'double' }, foldMinShadowBytes: 0 } },
  ]
  for (const c of cases) {
    c.control.sessions.push(c.sid)
    writeControl(c.control)
    const host = makeHost(c.sid)
    const longA = '这是必须逐字保留的用户可见助手原文。'.repeat(80) + ' TAIL_SENTINEL_ANSWER'
    host.show(1, user('USER_SENTINEL: ' + '需求'.repeat(20)))
    host.show(2, assistant(longA + ' CONDENSE_NEVER_CALLED'))
    host.end(3, 1)
    host.fireTurnEnd(1)
    const cp = await waitFor(() => host.appended.find((e) => e.type === 'user/message'), 2000)
    assert.ok(cp, c.name + ' must fold')
    const text = cp.data?.content?.[0]?.text ?? ''
    assert.ok(text.includes('[A] ' + longA.slice(0, 24)), c.name + ' must preserve original [A] text')
    assert.ok(text.includes('TAIL_SENTINEL_ANSWER'), c.name + ' must preserve [A] tail')
    assert.ok(!text.includes('SHOULD-NOT-APPEAR'), c.name + ' must not use condense output')
    assert.equal(host.llmCalls, 0, c.name + ' must make zero LLM calls')
    const lf = JSON.parse(readFileSync(join(state, '.ctxinjector', 'last-fold', c.sid.replace(/^session-/i, '') + '.json'), 'utf8'))
    assert.equal(lf.mode, 'off')
    assert.equal(lf.lossy, 0)
    assert.equal(lf.aCount ?? 0, 0)
    assert.equal(lf.calls ?? 0, 0)
  }
})

test('host /config 忽略旧压缩字段；/session 将 single/double 规范化为 off 且白名单启用', async () => {
  const initial = { enabled: false, sessions: [], condenseProvider: 'legacy-provider', condenseModel: 'legacy-model', condenseMaxTokens: 999, prompts: { single: 'legacy prompt' }, keepInject: true, updatedAt: 1 }
  writeFileSync(CONTROL, JSON.stringify(initial), 'utf8')
  const hostMod = await import(pathToFileURL(join(SRC, 'contextinjector-webui', 'lib', 'index.mjs')).href + '?nocondense=' + Date.now())
  const routes = []
  hostMod.default.apply({ webServer: { register(h) { routes.push(h); return () => {} } }, effect(fn) { fn() } })
  const call = (path, method, body) => new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method; req.url = path; req.headers = { host: '127.0.0.1:8080', 'content-type': 'application/json' }
    const res = { code: 0, writeHead(c) { this.code = c }, end(buf) { let b = null; try { b = JSON.parse(String(buf)) } catch {} resolve({ code: this.code, body: b }) } }
    routes.find((r) => r.path === path).handler(req, res)
  })
  const cfg = await call('/api/context-inject/config', 'POST', { condense: 'double', condenseMaxTokens: 64, condenseMinBytes: 0, prompts: { single: 'NEW' }, condenseProvider: 'p2', condenseModel: 'm2', enabled: true })
  assert.equal(cfg.code, 200); assert.equal(cfg.body.ok, true)
  const c1 = JSON.parse(readFileSync(CONTROL, 'utf8'))
  assert.equal(c1.enabled, true)
  assert.equal(c1.condenseProvider, 'legacy-provider'); assert.equal(c1.condenseModel, 'legacy-model')
  assert.equal(c1.condenseMaxTokens, 999); assert.deepEqual(c1.prompts, { single: 'legacy prompt' })
  assert.equal(c1.condense, undefined)
  assert.equal(c1.keepInject, true)
  const sid = 'session-dddd4444-4444-4444-8444-444444444444'
  const s1 = await call('/api/context-inject/session', 'POST', { sessionId: sid, mode: 'double' })
  assert.equal(s1.code, 200); assert.equal(s1.body.mode, 'off'); assert.equal(s1.body.legacyMode, 'double')
  const c2 = JSON.parse(readFileSync(CONTROL, 'utf8'))
  assert.ok(c2.sessions.includes(sid)); assert.equal(c2.sessionModes[sid], 'off'); assert.equal(c2.enabled, true)
  const s2 = await call('/api/context-inject/session', 'POST', { sessionId: sid, mode: 'none' })
  assert.equal(s2.body.mode, 'none')
  const c3 = JSON.parse(readFileSync(CONTROL, 'utf8'))
  assert.ok(!c3.sessions.includes(sid)); assert.equal(c3.sessionModes[sid], undefined)
})

after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
