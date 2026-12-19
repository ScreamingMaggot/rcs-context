// v1.10.81：子代理在宿主 detach 前完成 RCS 折叠。
//   - turn/end（已提交）后，宿主 finalize 正常/显式 stop 会 await session/flush，此时会话仍 attached；
//     由 flush 回调提交确定性折叠（host 栈内同步完成四事件），并取消 400ms 定时器。
//   - flush 未到而会话仍 attached 时，400ms 定时器可兜底（先清 pending，避免随后 flush 重复）；
//   - 中段空 system-prompt retire（sections:[]/content:[]）可被跨度完整覆盖，不丢指令；
//   - 主会话仍走既有 turn/end 400ms 后台折叠；已 detach/replaced 时跳过。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-subfold-lifecycle-'))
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
const parent = 'session-77777777-7777-4777-8777-777777777777'
const base = { enabled: true, sessions: [parent], foldMinShadowBytes: 0 }
const user = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const assistant = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] })

function makeHost(sid, { header = null } = {}) {
  const events = [], appended = [], nodes = [], handlers = {}
  let live = true
  let llmCalls = 0
  let appending = false
  let reentryAttempts = 0
  const llm = { listProviders: () => [], listModels: async () => [], async *stream() { llmCalls += 1; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const sessions = { get(id) { return id === sid && live ? session : undefined } }
  const ctx = {
    on(n, h) { (handlers[n] ??= []).push(h) }, inject() {},
    get(n) { if (n === 'sessions') return sessions; if (n === 'llm') return llm; return null },
    agents: { get: () => null },
  }
  mod.default.apply(ctx)
  const session = {
    id: sid, header: header || undefined, surface: { nodes }, ownEvents: () => events, eventAt: (seq) => events[seq],
    deriveEventMessage: (ev) => {
      const m = ev?.__msg ?? null
      if (!m) return null
      // 镜像真实 DSH surface.ts：空 content 的 system/developer/assistant 不派生消息，但 surface 仍保留 seq
      if (['system/message', 'developer/message', 'assistant/message'].includes(ev.type) && Array.isArray(m.content) && m.content.length === 0) return null
      return m
    },
    deriveMessages: () => nodes.map((s) => session.deriveEventMessage(events[s])).filter(Boolean),
    requestHeader: () => ({ config: { provider: 'fake', model: 'm' } }),
    append(type, data, meta) {
      if (appending) { reentryAttempts += 1; throw new Error('session append cannot reenter while another append is being published') }
      const ev = { seq: 1000 + appended.length, type, data, meta }; appended.push(ev); events[ev.seq] = ev
      const op = meta?.surfaceOp
      if (op?.op === 'replace') {
        const i = nodes.indexOf(op.startSeq), j = nodes.indexOf(op.endSeq)
        assert.ok(i >= 0 && j >= i, 'fake replace endpoints must exist on surface')
        nodes.splice(i, j - i + 1, ev.seq)
      } else if (op === 'append' || op?.op === 'append') nodes.push(ev.seq)
      return { seq: ev.seq, type, data }
    },
  }
  return {
    session, events, appended, nodes, liveSessions: sessions, handlers, get live() { return live }, detach() { live = false }, get llmCalls() { return llmCalls },
    get reentryAttempts() { return reentryAttempts },
    addTurnStart(turn = 1) { events[0] = { seq: 0, type: 'turn/start', data: { turn } } },
    show(seq, msg, type = msg?.role === 'assistant' ? 'assistant/message' : 'user/message') { events[seq] = { seq, type, data: type === 'user/message' ? msg : { message: msg }, __msg: msg }; nodes.push(seq) },
    addTurnEnd(seq, turn = 1) { events[seq] = { seq, type: 'turn/end', data: { turn } } },
    fireTurnEnd(turn = 1) { appending = true; try { for (const h of [...(handlers['session/event'] ?? [])]) h(session, { type: 'turn/end', data: { turn } }) } finally { appending = false } },
    // 镜像 projection-cache 的 turn/end observer：发布尚未返回时同步调用 sessions.flush。
    // order='after' = 生产 RCS observer 先注册；order='before' = projection-cache 先注册。
    async fireTurnEndWithSyncFlush(turn = 1, order = 'after') {
      let flushP
      appending = true
      try {
        if (order === 'before') flushP = this.flush()
        for (const h of [...(handlers['session/event'] ?? [])]) h(session, { type: 'turn/end', data: { turn } })
        if (order === 'after') flushP = this.flush()
      } finally { appending = false }
      await flushP
    },
    async flush() { for (const h of [...(handlers['session/flush'] ?? [])]) await h(session) },
  }
}
const compaction = (h) => h.appended.filter((e) => String(e.type).startsWith('compaction/'))
const checkpoints = (h) => h.appended.filter((e) => e.type === 'user/message')

test('子代理：turn/end 后由 awaited session/flush 提交；取消定时器，后续 flush 不重复', async () => {
  writeControl(base)
  const child = 'session-81818181-0001-4001-8001-000000000001'
  const h = makeHost(child, { header: { origin: 'subagent', parentSession: parent, id: child } })
  assert.equal((h.handlers['agent/turn-stopping'] ?? []).length, 0, 'turn-stopping must not be used (steering can continue same turn)')
  h.addTurnStart(1)
  h.show(1, user('SUBFOLD-Q: ' + '需求'.repeat(30)))
  h.show(2, assistant('SUBFOLD-A: ' + '答案'.repeat(100)))
  h.addTurnEnd(3, 1)
  h.fireTurnEnd(1)
  assert.equal(checkpoints(h).length, 0, 'turn/end observer must not append (host would reject reentrant append)')
  // 宿主 local finalize 在 400ms 之前 await session/flush
  await h.flush()
  assert.deepEqual(h.appended.map((e) => e.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  const cp = checkpoints(h)[0]
  assert.equal(cp.meta.surfaceOp.op, 'replace')
  assert.equal(cp.meta.surfaceOp.startSeq, 1); assert.equal(cp.meta.surfaceOp.endSeq, 2)
  assert.deepEqual(cp.meta.sourceEventSeqs.slice(2), [1, 2])
  assert.ok(cp.data.content[0].text.includes('SUBFOLD-A: 答案'))
  const sum = h.appended.find((e) => e.type === 'compaction/summary')
  assert.deepEqual(sum.data.shadowedSeqs, [1, 2])
  assert.equal(sum.data.shadowedRange.start, 1); assert.equal(sum.data.shadowedRange.end, 2)
  const st = h.appended.find((e) => e.type === 'compaction/start')
  assert.equal(st.data.turn, null, 'turn/end already committed; fold runs after it as existing turn-end path')
  assert.equal(h.llmCalls, 0)
  const count = h.appended.length
  await sleep(550)
  assert.equal(h.appended.length, count, 'flush must cancel turn-end timer; no second fold')
  await h.flush() // 模拟宿主 seq-check 重试
  await sleep(50)
  assert.equal(h.appended.length, count)
  h.detach()
})

test('子代理：turn/end 发布内同步 flush（projection-cache）两种监听顺序都不重入且只提交一次', async () => {
  for (const order of ['after', 'before']) {
    writeControl(base)
    const child = order === 'after'
      ? 'session-81818181-0005-4001-8001-000000000006'
      : 'session-81818181-0005-4001-8001-000000000007'
    const h = makeHost(child, { header: { origin: 'subagent', parentSession: parent, id: child } })
    h.addTurnStart(1)
    h.show(1, user('REENTRY-' + order + '-Q: ' + '问题'.repeat(30)))
    h.show(2, assistant('REENTRY-' + order + '-A: ' + '答案'.repeat(100)))
    h.addTurnEnd(3, 1)
    // 宿主在 Session.commit 的 session/event 派发中仍持 entry.appending=true；
    // projection-cache 的 turn/end observer 在此期间 void flushSoft→sessions.flush。
    await h.fireTurnEndWithSyncFlush(1, order)
    assert.equal(h.reentryAttempts, 0, order + ': must not append while outer commit is publishing')
    assert.deepEqual(h.appended.map((e) => e.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'], order + ': fold must commit after microtask')
    const sum = h.appended.find((e) => e.type === 'compaction/summary')
    assert.deepEqual(sum.data.shadowedSeqs, [1, 2])
    const cp = checkpoints(h)[0]
    assert.ok(cp.data.content[0].text.includes('REENTRY-' + order + '-A: 答案'))
    assert.equal(h.llmCalls, 0)
    const count = h.appended.length
    await h.flush() // 模拟 manager 在 seq 改变后的重试 flush
    await sleep(520)
    assert.equal(h.appended.length, count, order + ': retry flush and 400ms timer must not duplicate')
    h.detach()
  }
})

test('子代理：flush 未到但会话仍 attached 时 400ms 定时器兜底；随后 flush 不重复', async () => {
  writeControl(base)
  const child = 'session-81818181-0002-4001-8001-000000000002'
  const h = makeHost(child, { header: { origin: 'subagent', parentSession: parent, id: child } })
  h.addTurnStart(1)
  h.show(1, user('TIMER-Q: ' + '问题'.repeat(30)))
  h.show(2, assistant('TIMER-A: ' + '正文'.repeat(100)))
  h.addTurnEnd(3, 1)
  h.fireTurnEnd(1)
  await sleep(520)
  assert.equal(checkpoints(h).length, 1, 'attached child still benefits from fallback timer')
  assert.deepEqual(compaction(h).map((e) => e.type), ['compaction/start', 'compaction/summary', 'compaction/end'])
  const count = h.appended.length
  await h.flush()
  await sleep(30)
  assert.equal(h.appended.length, count, 'timer cleared pending; later flush is a no-op')
  h.detach(); assert.equal(h.llmCalls, 0)
})

test('子代理：真实 2b68a121 形状的 mid-surface 空 system-prompt retire 随跨度覆盖且不丢指令', async () => {
  writeControl(base)
  const child = 'session-81818181-0003-4001-8001-000000000003'
  const h = makeHost(child, { header: { origin: 'subagent', parentSession: parent, id: child } })
  h.addTurnStart(1)
  h.show(0, { role: 'system', source: { kind: 'system-prompt', sections: [{ name: 'x', order: 0, state: 'active', contentIndex: 0 }] }, content: [{ type: 'text', text: 'HEAD_SYSTEM_KEEP' }], id: 'sys-head' }, 'system/message')
  h.show(1, user('Q1: 保留问题'))
  h.show(2, assistant('A1: 保留回答'))
  h.show(3, { role: 'system', source: { kind: 'system-prompt', sections: [] }, content: [], id: 'sys-retire' }, 'system/message')
  h.show(4, user('Q2: 第二轮问题'))
  h.show(5, assistant('A2: 第二轮回答'))
  // 真实宿主语义：该空 system 节点在 surface 中，但 deriveEventMessage 返回 null
  assert.equal(h.session.deriveEventMessage(h.events[3]), null)
  h.addTurnEnd(6, 1)
  h.fireTurnEnd(1)
  await h.flush()
  const cp = checkpoints(h)[0]
  assert.ok(cp, 'fold through retired empty system node must commit')
  const sum = h.appended.find((e) => e.type === 'compaction/summary')
  assert.deepEqual(sum.data.shadowedSeqs, [1, 2, 3, 4, 5])
  assert.deepEqual(cp.meta.sourceEventSeqs.slice(2), [1, 2, 3, 4, 5])
  assert.equal(cp.meta.surfaceOp.startSeq, 1); assert.equal(cp.meta.surfaceOp.endSeq, 5)
  const text = cp.data.content[0].text
  assert.ok(text.includes('Q1: 保留问题') && text.includes('A2: 第二轮回答'))
  assert.ok(!text.includes('HEAD_SYSTEM_KEEP'), 'leading system prompt must not be transcribed/folded')
  assert.deepEqual(h.nodes, [0, cp.seq], 'system head + replacement checkpoint remain')
  h.detach()
})

test('主会话：仍由 turn/end 400ms 后台折叠，不写子代理 pending flush', async () => {
  writeControl(base)
  const h = makeHost(parent)
  h.addTurnStart(1)
  h.show(1, user('ROOT-Q: ' + '问题'.repeat(30)))
  h.show(2, assistant('ROOT-A: ' + '回答'.repeat(100)))
  h.addTurnEnd(3, 1)
  h.fireTurnEnd(1)
  assert.equal(checkpoints(h).length, 0)
  await sleep(520)
  assert.equal(checkpoints(h).length, 1)
  const count = h.appended.length
  await h.flush()
  assert.equal(h.appended.length, count, 'parent flush must not fold')
  h.detach()
})

test('子代理/主会话：有 sessions 服务但已 detach 时跳过定时器提交，不产生半折事件', async () => {
  writeControl(base)
  for (const [sid, header] of [
    ['session-81818181-0004-4001-8001-000000000004', { origin: 'subagent', parentSession: parent, id: 'session-81818181-0004-4001-8001-000000000004' }],
    [parent, null],
  ]) {
    const h = makeHost(sid, { header })
    h.addTurnStart(1); h.show(1, user('DETACH-Q: ' + '问题'.repeat(30))); h.show(2, assistant('DETACH-A: ' + '回答'.repeat(80))); h.addTurnEnd(3, 1)
    h.detach()
    h.fireTurnEnd(1)
    await h.flush()
    await sleep(520)
    assert.equal(h.appended.length, 0, 'detached session must be skipped before scheduleFold')
  }
})

test('empty system-prompt retire validator：仅严格空 shapes 通过，带隐藏文本/额外字段拒绝', () => {
  const ok = { role: 'system', content: [], source: { kind: 'system-prompt', sections: [] }, id: 's1' }
  assert.equal(mod.isEmptySystemPromptRetire(ok), true)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, id: undefined }), true)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, content: [{ type: 'text', text: '' }] }), false, 'even empty text block is not the exact observed retire shape')
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, content: [{ type: 'text', text: 'HIDDEN' }] }), false)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, source: { kind: 'system-prompt', sections: [], extra: 1 } }), false)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, source: { kind: 'system-prompt', sections: [{ name: 'x' }] } }), false)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, extra: 'HIDDEN' }), false)
  assert.equal(mod.isEmptySystemPromptRetire({ ...ok, __msg: 'x' }), false, 'unknown top-level key (also guards fake/internal markers) is rejected')
  const clean = { ...ok, content: [{ type: 'text', text: 'X' }] }
  assert.equal(mod.isEmptySystemPromptRetire(clean), false)
})

after(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
