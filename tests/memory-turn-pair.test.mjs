// 轮对记忆：只编相邻两轮，不把旧事件窗口或全局 insight 塞进提示。
// 运行：node tests/memory-turn-pair.test.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = mkdtempSync(join(tmpdir(), 'rcs-turn-pair-'))
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = root
const {
  MemoryStore, TurnPairCompiler, extractTurnWindows, parseTurnPair, compileModeNow,
} = await import('../web/memory.mjs')

let fails = 0
const check = (name, cond, detail) => {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail !== undefined ? '   ' + String(detail) : ''))
  if (!cond) fails++
}

const store = new MemoryStore(new DatabaseSync(join(root, 'turnpair.sqlite')), { stateDir: root, rawDir: join(root, 'raw') })
const route = { provider: 'ollama-local', model: 'qwen3:4b' }
const ws = 'd:/turnpair/proj'
const sid = 'session-tp1'

const U = (seq, text, source = { kind: 'user' }) => ({ seq, type: 'user/message', t: 1000 + seq, data: { source, message: { role: 'user', content: [{ type: 'text', text }] } } })
const A = (seq, text) => ({ seq, type: 'assistant/message', t: 1000 + seq, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } })
const TC = (seq, callId, name, args) => ({ seq, type: 'tool/call', t: 1000 + seq, data: { callId, name, arguments: args } })
const TR = (seq, callId, text, isError = false) => ({ seq, type: 'tool/result', t: 1000 + seq, data: { message: { role: 'tool', toolCallId: callId, isError, content: [{ type: 'text', text }] } } })
const TS = (seq, turn) => ({ seq, type: 'turn/start', t: 1000 + seq, data: { turn } })
const TE = (seq, turn) => ({ seq, type: 'turn/end', t: 1000 + seq, data: { turn } })

const turn1Events = [TS(1, 1), U(2, '先开始任务'), A(3, '开始任务。'), TE(4, 1)]
const turn2Events = [TS(5, 2), U(6, '决定保留端口 8848，继续完成第二步'), TC(7, 'c1', 'read', { path: 'a.txt' }), TR(8, 'c1', 'a.txt 内容'), A(9, '第二步完成，已核对 12 个文件。'), TE(10, 2)]
const events = [...turn1Events]
const session = { ownEvents: () => events, id: sid, header: { cwd: ws } }

// 注入消息与纯命令轮不应构成一轮。
const exEvents = [
  TS(1, 1), U(2, '真实问题'), U(3, '[ROUND] 注入的转录', { kind: 'plugin:CONTEXTinjector' }), A(4, '回答'), TE(5, 1),
  TS(6, 2), TE(7, 2),
]
const extracted = extractTurnWindows({ ownEvents: () => exEvents })
check('① 只保留含真实用户消息的轮', extracted.length === 1 && extracted[0].turn === 1 && extracted[0].userText === '真实问题', JSON.stringify(extracted.map((t) => ({ turn: t.turn, u: t.userText }))))
check('① 注入的 user/message 不进轮文本', !extracted[0].userText.includes('ROUND'))
check('① 轮视图含工具动作与结果', extracted[0].actions.length === 0)

// 预置一条旧 insight：轮对编译不得把它塞进提示（旧实现会塞 20 条）。
store.ingest({ sid, seq: 90, kind: 'insight', key: 'legacy-only', scope: 'ws:' + ws, value: { summary: 'SHOULD_NOT_APPEAR_IN_PAIR_PROMPT', confidence: 0.9 }, source: { sid, seq: 90 } })

const makeBox = (answers) => {
  const box = { calls: 0, prompts: [] }
  box.llm = {
    stream: async function* (req) {
      const p = req?.messages?.map((m) => m?.content?.map((c) => c?.text ?? '').join('') ?? '').join('\n') ?? ''
      box.prompts.push(p)
      const ans = answers[Math.min(box.calls, answers.length - 1)]
      box.calls++
      yield { type: 'text-delta', text: ans }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  return box
}
const ans1 = JSON.stringify({ turn: { intent: '开始任务', actions: [], outcome: '已开始任务', open: [] }, relation: { type: 'start', reason: '首个实质轮' }, changes: [], open: [] })
const ans2 = JSON.stringify({
  turn: {
    intent: '继续完成第二步',
    actions: [{ tool: 'read', target: 'a.txt', result: 'ok', note: '读取 a.txt' }],
    outcome: '第二步完成，已核对 12 个文件。',
    open: [],
  },
  relation: { type: 'completes', reason: '延续并完成上一轮任务' },
  changes: [{ kind: 'constraint', summary: '决定保留端口 8848' }],
  open: [],
})
const box = makeBox([ans1, ans2])
const comp = new TurnPairCompiler(store, { foldGraceMs: 0, cooldownMs: 0 })
const r1 = await comp.compileSession({ sid, session, workspace: ws, llm: box.llm, route })
check('② 首轮编译成功', r1.ok === true && r1.turn === 1 && r1.relation === 'start', JSON.stringify(r1))
check('② 首轮只调用一次模型', box.calls === 1)
check('② 首轮提示明确没有前一轮', box.prompts[0].includes('This is the first substantive turn'))
check('② 轮卡落库且作用域是工作区', store.get({ sid, workspace: ws, scope: 'project', kind: 'turn_card', key: 'turn:tp1:1' })?.value?.turn === 1)
const link1 = store.get({ sid, workspace: ws, scope: 'project', kind: 'turn_link', key: 'link:tp1:start-1' })
check('② 首轮关系为 start', link1?.value?.relation === 'start', JSON.stringify(link1?.value))
check('② 轮对游标推进到 1', store.getMetaRaw('turnPairThrough:tp1') === '1')

events.push(...turn2Events)
const r2 = await comp.compileSession({ sid, session, workspace: ws, llm: box.llm, route })
check('③ 第二轮编译成功', r2.ok === true && r2.turn === 2 && r2.prevTurn === 1 && r2.relation === 'completes', JSON.stringify(r2))
check('③ 第二次提示包含前一轮卡片', box.prompts[1].includes('PREVIOUS TURN CARD') && box.prompts[1].includes('已开始任务'))
check('③ 第二次提示只含当前轮与上一轮，不含旧 insight', !box.prompts[1].includes('SHOULD_NOT_APPEAR_IN_PAIR_PROMPT'))
check('③ 第二次提示不含更早的原始轮 1 事件窗口', !box.prompts[1].includes('TURN 1 [seq'))
const card2 = store.get({ sid, workspace: ws, scope: 'project', kind: 'turn_card', key: 'turn:tp1:2' })
check('③ 当前轮卡保存意图/结果/动作/证据', card2?.value?.intent === '继续完成第二步' && card2.value.actions?.[0]?.tool === 'read' && card2.value.evidence?.length > 0, JSON.stringify(card2?.value))
const link2 = store.get({ sid, workspace: ws, scope: 'project', kind: 'turn_link', key: 'link:tp1:1-2' })
check('③ 关系卡保存关系/原因/变化', link2?.value?.relation === 'completes' && /延续并完成/.test(link2.value.reason) && link2.value.changes?.[0]?.kind === 'constraint', JSON.stringify(link2?.value))
check('③ 轮对游标推进到 2', store.getMetaRaw('turnPairThrough:tp1') === '2')

const searched = store.search({ sid, workspace: ws, scope: 'project', query: '第二步', kind: 'turn_card' })
check('④ memory_search 可检索轮卡', searched.results.some((x) => x.kind === 'turn_card' && x.value?.turn === 2), JSON.stringify(searched.results.map((x) => x.key)))
const got = store.get({ sid, workspace: ws, scope: 'project', kind: 'turn_link', key: 'link:tp1:1-2' })
check('④ memory_get 可读取关系卡', got?.value?.prevTurn === 1 && got?.value?.curTurn === 2)

const before = box.calls
const r3 = await comp.compileSession({ sid, session, workspace: ws, llm: box.llm, route })
check('⑤ 同一轮重复触发幂等：不重复调用模型', r3.reason === 'already' && box.calls === before, JSON.stringify(r3))

// 解析器：围栏、字符串动作、非法关系。
const parsed = parseTurnPair('\u0060\u0060\u0060json\n{"turn":{"intent":"做","outcome":"完成","actions":["read a.txt"]},"relation":"confirms","changes":[]}\n\u0060\u0060\u0060')
check('⑥ 解析器剥围栏并接受字符串动作', parsed.ok === true && parsed.relation.type === 'confirms' && parsed.turn.actions[0]?.target === 'read a.txt', JSON.stringify(parsed))
check('⑥ 非法关系被拒', parseTurnPair('{"turn":{"intent":"做","outcome":"完成"},"relation":"made-up"}').ok === false)
check('⑥ 空轮被拒', parseTurnPair('{"turn":{},"relation":"continues"}').ok === false)

// ⑥c 关系同义词归一（生产实测 bad-relation 的容错）。
check('⑥c 英文同义词归一', parseTurnPair('{"turn":{"intent":"做","outcome":"完成"},"relation":"complete"}').relation.type === 'completes')
check('⑥c 中文关系归一', parseTurnPair('{"turn":{"intent":"做","outcome":"完成"},"relation":{"type":"更正","reason":"改口"}}').relation.type === 'corrects')
check('⑥c 大小写/标点归一', parseTurnPair('{"turn":{"intent":"做","outcome":"完成"},"relation":" CONTINUES. "}').relation.type === 'continues')

// ⑥d 首次解析失败后的单次修复重试（生产 cherry 路由偶发 bad-json / bad-relation）。
{
  const sid3 = 'session-tp3'
  const ev3 = [TS(1, 1), U(2, '把端口改成 9000'), A(3, '已改为 9000'), TE(4, 1)]
  const ses3 = { ownEvents: () => ev3, id: sid3, header: { cwd: ws } }
  const repair = makeBox(['{"turn":{"intent":"改端口"},"relation":"oops"}', JSON.stringify({ turn: { intent: '把端口改成 9000', actions: [], outcome: '已改为 9000', open: [] }, relation: { type: 'start', reason: '首轮' }, changes: [], open: [] })])
  const c3 = new TurnPairCompiler(store, { foldGraceMs: 0, cooldownMs: 0 })
  const r3b = await c3.compileSession({ sid: sid3, session: ses3, workspace: ws, llm: repair.llm, route })
  check('⑥d 解析失败后自动重试一次并成功', r3b.ok === true && repair.calls === 2, JSON.stringify({ ok: r3b.ok, calls: repair.calls }))
  check('⑥d 第二次提示回喂了被拒原因与上次输出', repair.prompts[1].includes('YOUR PREVIOUS REPLY WAS REJECTED') && repair.prompts[1].includes('bad-relation') && repair.prompts[1].includes('oops'))

  const sid4 = 'session-tp4'
  const ev4 = [TS(1, 1), U(2, '第四个会话'), A(3, '已回答'), TE(4, 1)]
  const ses4 = { ownEvents: () => ev4, id: sid4, header: { cwd: ws } }
  const bad2 = makeBox(['not json', 'still not json'])
  const c4 = new TurnPairCompiler(store, { foldGraceMs: 0, cooldownMs: 0 })
  const r4 = await c4.compileSession({ sid: sid4, session: ses4, workspace: ws, llm: bad2.llm, route })
  const diag4 = JSON.parse(store.getMetaRaw('turnPairLast:tp4') || '{}')
  check('⑥d 两次都失败才放弃且只多调一次', r4.ok === false && r4.reason === 'parse-failed' && bad2.calls === 2, JSON.stringify({ calls: bad2.calls, r4 }))
  check('⑥d 失败诊断保存了原始输出摘录', diag4.err === 'no-json' && diag4.repairTried === true && /still not json/.test(String(diag4.raw || '')), JSON.stringify(diag4))
}

check('⑥b 默认编译模式为 turn-pair', compileModeNow({}) === 'turn-pair' && compileModeNow({ memoryCompileMode: 'legacy' }) === 'legacy')
process.env.DSH_MEMORY_COMPILE_MODE = 'legacy'
check('⑥b 环境变量可回滚 legacy', compileModeNow({ memoryCompileMode: 'turn-pair' }) === 'legacy')
delete process.env.DSH_MEMORY_COMPILE_MODE

// 失败不推进游标；下一轮可用原始前轮兜底。
{
  const sid2 = 'session-tp2'
  const ev2 = [TS(1, 1), U(2, '第一轮原始问题'), A(3, '第一轮原始回答'), TE(4, 1)]
  const ses2 = { ownEvents: () => ev2, id: sid2, header: { cwd: ws } }
  const bad = makeBox(['not json at all'])
  const c2 = new TurnPairCompiler(store, { foldGraceMs: 0, cooldownMs: 0 })
  const b1 = await c2.compileSession({ sid: sid2, session: ses2, workspace: ws, llm: bad.llm, route })
  check('⑦ 解析失败不推进游标', b1.ok === false && b1.reason === 'parse-failed' && store.getMetaRaw('turnPairThrough:tp2') === null, JSON.stringify(b1))
  ev2.push(TS(5, 2), U(6, '第二轮继续'), A(7, '第二轮完成'), TE(8, 2))
  const good = makeBox([JSON.stringify({ turn: { intent: '第二轮继续', actions: [], outcome: '第二轮完成', open: [] }, relation: { type: 'completes', reason: '完成上一轮' }, changes: [], open: [] })])
  const b2 = await c2.compileSession({ sid: sid2, session: ses2, workspace: ws, llm: good.llm, route })
  check('⑦ 下一轮用原始前轮兜底并成功', b2.ok === true && b2.prevTurn === 1, JSON.stringify(b2))
  check('⑦ 兜底提示包含原始前轮', good.prompts[0].includes('TURN 1 [seq') && good.prompts[0].includes('第一轮原始问题'))
}

store.close()
rmSync(root, { recursive: true, force: true })
console.log(fails === 0 ? '\nALL PASS' : '\n' + fails + ' FAILED')
process.exit(fails ? 1 : 0)
