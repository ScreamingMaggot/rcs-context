// v1.10.84: 注入面板 Tgroup 实验开关（/api/context-inject/config tgroupEnabled）
// 验证：开关写 control.tgroup.enabled；allowSessions 与注入白名单同步（去 session- 前缀、去重）；
// 保留手工调参字段；/session 增删白名单时只在 Tgroup 已启用才同步；生成配置能通过插件 tgroupGate。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import * as Tg from '../web/tgroup.mjs'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-tgroup-ui-'))
const state = join(root, 'state')
mkdirSync(state, { recursive: true })
process.env.DSH_HOME = root
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
const hostMod = await import(pathToFileURL(join(SRC, 'contextinjector-webui', 'lib', 'index.mjs')).href + '?tgroupui=' + Date.now())
const routes = []
hostMod.default.apply({ webServer: { register(h) { routes.push(h); return () => {} } }, effect(fn) { fn() } })
const CONTROL = join(state, 'control.json')
const call = (path, method, body) => new Promise((resolve) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method; req.url = path; req.headers = { host: '127.0.0.1:8080', 'content-type': 'application/json' }
  const res = { code: 0, writeHead(c) { this.code = c }, end(buf) { let b = null; try { b = JSON.parse(String(buf)) } catch {} resolve({ code: this.code, body: b }) } }
  routes.find((r) => r.path === path).handler(req, res)
})
const writeControl = (o) => writeFileSync(CONTROL, JSON.stringify(o), 'utf8')
const readControl = () => JSON.parse(readFileSync(CONTROL, 'utf8'))
const base = () => ({
  enabled: true,
  sessions: ['session-aaaa1111-1111-4111-8111-111111111111', 'bbbb2222-2222-4222-8222-222222222222', 'session-aaaa1111-1111-4111-8111-111111111111', ''],
  keepInject: true, toolfoldStructured: true, updatedAt: 1,
  tgroup: { enabled: false, allowSessions: ['stale-old'], maxInputUtf8Bytes: 524288, maxOutputTokens: 2048, maxWallMs: 45000, minNetSavingBytes: 64 },
})

test('面板开关开启：control.tgroup.enabled=true，allowSessions 规范化为白名单 bare id 并保留调参字段', async () => {
  writeControl(base())
  const r = await call('/api/context-inject/config', 'POST', { tgroupEnabled: true })
  assert.equal(r.code, 200); assert.equal(r.body.ok, true)
  const c = readControl()
  assert.equal(c.tgroup.enabled, true)
  assert.deepEqual(c.tgroup.allowSessions, ['aaaa1111-1111-4111-8111-111111111111', 'bbbb2222-2222-4222-8222-222222222222'])
  assert.equal(c.tgroup.maxInputUtf8Bytes, 524288); assert.equal(c.tgroup.maxOutputTokens, 2048); assert.equal(c.tgroup.maxWallMs, 45000); assert.equal(c.tgroup.minNetSavingBytes, 64)
  assert.equal(c.keepInject, true); assert.equal(c.toolfoldStructured, true); assert.equal(c.enabled, true)
  assert.equal(c.tgroup.maxCallsPerFold, undefined)
  // 插件侧校验与门禁：生成的 tgroup 可被 validateTgroupConfig 接受，且 bare sid 通过 tgroupGate
  const v = Tg.validateTgroupConfig(c.tgroup)
  assert.equal(v.ok, true); assert.equal(v.enabled, true)
  assert.equal(Tg.tgroupGate({ tgroup: c.tgroup, sid: 'aaaa1111-1111-4111-8111-111111111111', sessionGate: 'control', env: {} }).reason, 'enabled')
  assert.equal(Tg.tgroupGate({ tgroup: c.tgroup, sid: 'not-whitelisted', sessionGate: 'control', env: {} }).reason, 'sid-not-allowed')
})

test('面板开关关闭：enabled=false，不删除既有调参/allowSessions；再次开启恢复', async () => {
  writeControl(base())
  await call('/api/context-inject/config', 'POST', { tgroupEnabled: true })
  const off = await call('/api/context-inject/config', 'POST', { tgroupEnabled: false })
  assert.equal(off.body.ok, true)
  let c = readControl()
  assert.equal(c.tgroup.enabled, false)
  assert.deepEqual(c.tgroup.allowSessions, ['aaaa1111-1111-4111-8111-111111111111', 'bbbb2222-2222-4222-8222-222222222222'])
  assert.equal(c.tgroup.maxInputUtf8Bytes, 524288)
  assert.equal(Tg.tgroupGate({ tgroup: c.tgroup, sid: 'aaaa1111-1111-4111-8111-111111111111', sessionGate: 'control', env: {} }).reason, 'disabled')
  await call('/api/context-inject/config', 'POST', { tgroupEnabled: true })
  c = readControl(); assert.equal(c.tgroup.enabled, true)
})

test('白名单变化同步 allowSessions：/config 改 sessions 与 /session 加/移出；Tgroup 未启用时不动', async () => {
  writeControl(base())
  // 未启用时改白名单：tgroup 保持原样（allowSessions 仍是手工旧值）
  await call('/api/context-inject/config', 'POST', { sessions: ['session-cccc3333-3333-4333-8333-333333333333'] })
  let c = readControl()
  assert.equal(c.tgroup.enabled, false); assert.deepEqual(c.tgroup.allowSessions, ['stale-old'])
  // 开启时按当前白名单派生
  await call('/api/context-inject/config', 'POST', { tgroupEnabled: true })
  c = readControl(); assert.deepEqual(c.tgroup.allowSessions, ['cccc3333-3333-4333-8333-333333333333'])
  // 启用后 /config 换白名单 → 同步
  await call('/api/context-inject/config', 'POST', { sessions: ['session-dddd4444-4444-4444-8444-444444444444'] })
  c = readControl(); assert.deepEqual(c.tgroup.allowSessions, ['dddd4444-4444-4444-8444-444444444444'])
  // 启用后 /session 加入与移出
  const add = await call('/api/context-inject/session', 'POST', { sessionId: 'session-eeee5555-5555-4555-8555-555555555555', mode: 'off' })
  assert.equal(add.body.ok, true)
  c = readControl(); assert.ok(c.sessions.includes('session-eeee5555-5555-4555-8555-555555555555'))
  assert.deepEqual(c.tgroup.allowSessions, ['dddd4444-4444-4444-8444-444444444444', 'eeee5555-5555-4555-8555-555555555555'])
  const rem = await call('/api/context-inject/session', 'POST', { sessionId: 'session-dddd4444-4444-4444-8444-444444444444', mode: 'none' })
  assert.equal(rem.body.ok, true)
  c = readControl(); assert.deepEqual(c.sessions, ['session-eeee5555-5555-4555-8555-555555555555'])
  assert.deepEqual(c.tgroup.allowSessions, ['eeee5555-5555-4555-8555-555555555555'])
})

test('非法 tgroupEnabled 值被忽略；无 tgroup 字段的旧 control 只有显式开关才创建 tgroup', async () => {
  writeControl({ enabled: true, sessions: ['session-ffff6666-6666-4666-8666-666666666666'], updatedAt: 1 })
  await call('/api/context-inject/config', 'POST', { toolfoldStructured: true })
  let c = readControl(); assert.equal(c.tgroup, undefined); assert.equal(c.keepInject, undefined)
  const r = await call('/api/context-inject/config', 'POST', { tgroupEnabled: 'yes' })
  assert.equal(r.body.ok, true)
  c = readControl(); assert.equal(c.tgroup, undefined)
  await call('/api/context-inject/config', 'POST', { tgroupEnabled: true })
  c = readControl()
  assert.equal(c.tgroup.enabled, true); assert.deepEqual(c.tgroup.allowSessions, ['ffff6666-6666-4666-8666-666666666666'])
  assert.equal(Tg.validateTgroupConfig(c.tgroup).ok, true)
})

test('client bundle：开关渲染并 POST tgroupEnabled（静态接线检查）', () => {
  const src = readFileSync(join(SRC, 'contextinjector-webui', 'lib', 'client.js'), 'utf8')
  assert.ok(src.includes("var tgOn = !!(data && data.control && data.control.tgroup && data.control.tgroup.enabled === true)"))
  assert.ok(src.includes("function setTgroup(on)"))
  assert.ok(src.includes("tgroupEnabled: !!on"))
  assert.ok(src.includes("setTgroup(!tgOn)"))
  assert.ok(src.includes("旧轮工具组整理 Tgroup（实验）"))
  assert.ok(src.includes("setTgroup"))
})

after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
