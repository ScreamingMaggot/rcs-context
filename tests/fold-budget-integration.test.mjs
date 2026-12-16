// controlled-rewrite 接入回归：默认关闭、一次提交、状态成功后写回、raw 准入与并发让路。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..")
for (const k of ["DSH_CONTEXTINJECTOR_ENABLED", "DSH_CONTEXTINJECTOR_TEST_ROUND", "DSH_CONTEXTINJECTOR_TRACE", "DSH_CONTEXTINJECTOR_FOLD_AT_TURN_END", "DSH_CONTEXTINJECTOR_FOLD_JOIN_MS", "DSH_CONTEXTINJECTOR_NATIVE_RESET"]) delete process.env[k]
  const root = mkdtempSync(join(tmpdir(), "rcs-fold-budget-"))
for (const d of ["web", "condense", "toolfold"]) mkdirSync(join(root, "code", d), { recursive: true })
for (const f of ["web/contextinjector.mjs", "web/transcript-budget.mjs", "condense/chunk.mjs", "condense/ivr.mjs", "toolfold/toolfold.mjs"]) copyFileSync(join(SRC, f), join(root, "code", f))
const stateDir = join(root, "state")
mkdirSync(stateDir, { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = stateDir
const CONTROL = join(stateDir, "control.json")
const writeControl = (obj) => writeFileSync(CONTROL, JSON.stringify(obj), "utf8")
const mod = await import(pathToFileURL(join(root, "code", "web", "contextinjector.mjs")).href)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 3000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(20) }
  return fn()
}

function makeHost(sid, { failReplace = false, compacting = false, adopt = null, pluginMod = mod } = {}) {
  const events = adopt?.events ?? []
  const appended = adopt?.appended ?? []
  const nodes = adopt?.nodes ?? []
  const handlers = {}
  let seq = adopt?.nextSeq ?? 1000
  const ctx = {
    on(name, h) { (handlers[name] ??= []).push(h) },
    inject() {},
    get(name) { return name === "llm" ? null : null },
  }
  pluginMod.default.apply(ctx)
  const session = {
    id: sid, surface: { nodes },
    ownEvents: () => events,
    eventAt: (s) => events[s],
    deriveEventMessage: (ev) => ev?.__msg ?? null,
    deriveMessages: () => nodes.map((s) => events[s]?.__msg).filter(Boolean),
    requestHeader: () => ({ config: { provider: "fake", model: "fake" } }),
    append(type, data, meta) {
      if (failReplace && type === "user/message") throw new Error("boom-user/message")
      const ev = { seq: seq++, type, data, meta }
      appended.push(ev); events[ev.seq] = ev
      const op = meta?.surfaceOp
      if (op?.op === "replace") {
        // 替换后的 compact-checkpoint 在宿主里也是可 derive 的消息；旧 mock 漏了 __msg，
        // 让 foldBody 把它当成空节点跳过，从而掩盖了旧 checkpoint 残留在 surface 的重复问题。
        ev.__msg = data
        const i = nodes.findIndex((s) => s >= op.startSeq && s <= op.endSeq)
        if (i >= 0) { let n = 0; while (i + n < nodes.length && nodes[i + n] >= op.startSeq && nodes[i + n] <= op.endSeq) n++; nodes.splice(i, n, ev.seq) }
        else nodes.push(ev.seq)
      } else if (String(type).includes("message")) { ev.__msg = data; nodes.push(ev.seq) }
      return ev
    },
  }
  const add = (role, text) => {
    const ev = { seq: seq++, type: role + "/message", data: {}, __msg: { role, source: role === "user" ? { kind: "user" } : undefined, content: [{ type: "text", text }] } }
    events[ev.seq] = ev; nodes.push(ev.seq); return ev.seq
  }
  const fire = (type, data) => { const ev = { seq: seq++, type, data }; events[ev.seq] = ev; for (const h of handlers["session/event"] ?? []) h(session, ev) }
  const turnEnd = (turn) => { const ev = { seq: seq++, type: "turn/end", data: { turn } }; events[ev.seq] = ev; fire("turn/end", { turn }) }
  return { session, events, appended, nodes, add, fire, turnEnd, nextSeq: () => seq++, currentSeq: () => seq }
}

const checkpoints = (host) => host.appended.filter((e) => e.type === "user/message")
const controlFor = (sid, extra = {}) => ({ enabled: true, sessions: [sid], sessionModes: { [sid]: "off" }, foldMinShadowBytes: 0, ...extra })
const lastFold = (sid) => JSON.parse(readFileSync(join(stateDir, ".ctxinjector", "last-fold", String(sid).replace(/^session-?/i, "") + ".json"), "utf8"))

// 两轮各带 raw 工具结果；第二轮后 K=1 使第一轮成为冷行。
function addRound(host, round) {
  host.add("user", "任务" + round + " ".repeat(2000))
  host.add("assistant", "回复" + round)
  const call = { seq: host.nextSeq(), type: "tool/call", data: {}, __msg: { role: "assistant", content: [{ type: "tool-call", id: "c" + round, name: "pwsh", arguments: JSON.stringify({ command: "Write-Output ok" }) }] } }
  host.events[call.seq] = call; host.nodes.push(call.seq)
  const resultText = "HEAD-" + "h".repeat(300) + "-MID-" + "m".repeat(300) + "-TAIL-" + "t".repeat(300)
  const result = { seq: host.nextSeq(), type: "tool/message", data: {}, __msg: { role: "tool", toolCallId: "c" + round, isError: false, source: { kind: "tool", callId: "c" + round }, content: [{ type: "text", text: resultText }] } }
  const rawSeq = result.seq
  host.events[result.seq] = result; host.nodes.push(result.seq)
  writeFileSync(join(stateDir, ".ctxinjector", "raw", "session-" + host.session.id.replace(/^session-?/i, "") + ".jsonl"), JSON.stringify({ seq: rawSeq, msg: result.__msg }) + "\n", { flag: "a" })
  host.turnEnd(round)
  return rawSeq
}

test("默认关闭：一次生命周期，旧文本逐字节累加且无预算元数据", async () => {
  const sid = "session-budget-default-1"; writeControl(controlFor(sid))
  const host = makeHost(sid)
  addRound(host, 1); await waitFor(() => checkpoints(host)[0])
  const first = checkpoints(host)[0]
  addRound(host, 2); await waitFor(() => checkpoints(host)[1])
  const second = checkpoints(host)[1]
  const lf = lastFold(sid)
  assert.equal(host.appended.filter((e) => e.type.startsWith("compaction/")).length, 6)
  assert.equal(second.data.source.compactionId, first.data.source.compactionId)
  assert.equal(lf.monotonic, true)
  assert.equal(lf.transcriptBudget, undefined)
  assert.ok(second.meta.surfaceOp.startSeq >= first.seq)
  assert.ok(second.data.content[0].text.startsWith(first.data.content[0].text))
})

test("开启预算：raw 准入降级、一次提交、last-fold/fold-index 记录 controlled-rewrite", async () => {
  const sid = "session-budget-enabled-2"; writeControl(controlFor(sid, { transcriptBudgetBytes: 450, transcriptKeepRounds: 1, toolfoldStructured: true, rawPtrMinBytes: 0 }))
  const host = makeHost(sid)
  addRound(host, 1); await waitFor(() => checkpoints(host)[0])
  const first = checkpoints(host)[0]
  addRound(host, 2); await waitFor(() => checkpoints(host)[1])
  const second = checkpoints(host)[1]
  const lf = lastFold(sid)
  assert.equal(host.appended.filter((e) => e.type.startsWith("compaction/")).length, 6)
  assert.ok(lf.transcriptBudget)
  assert.ok(lf.full.includes("raw="), lf.full)
  assert.ok(lf.transcriptBudget.degraded >= 1, JSON.stringify(lf.transcriptBudget))
  assert.equal(lf.monotonic, "controlled-rewrite")
  assert.ok(second.data.content[0].text.includes("|cold=1|"))
  assert.ok(!second.data.content[0].text.startsWith(first.data.content[0].text))
  assert.equal(lf.full, second.data.content[0].text)
  assert.equal(lf.transcriptBudget.committedHash, lf.transcriptHash)
  const idx = readFileSync(join(stateDir, ".ctxinjector", "fold-index", sid.replace(/^session-?/i, "") + ".jsonl"), "utf8").trim().split("\n").map(JSON.parse)
  assert.equal(idx.at(-1).monotonic, "controlled-rewrite")
  assert.equal(idx.at(-1).budget.status, lf.transcriptBudget.status)
  assert.ok(lf.transcriptBudget.beforeBytes >= lf.transcriptBudget.afterBytes)
  assert.equal(lf.transcriptBudget.afterBytes, Buffer.byteLength(lf.full, "utf8"))
  assert.equal(lf.transcriptBudget.savedBytes, lf.transcriptBudget.beforeBytes - lf.transcriptBudget.afterBytes)
  assert.equal(lf.transcriptBytes, lf.full.length) // 旧字段继续是 JS 字符口径
  // 第三折：surface 自身文本已是上次降级结果，drift 不得误拒。
  addRound(host, 3); await waitFor(() => checkpoints(host)[2])
  assert.equal(checkpoints(host).length, 3)
  assert.equal(lastFold(sid).monotonic, "controlled-rewrite")
})

test("seed 重启：从已提交 surface 重建完整 hash，第三次 fold 不误拒", async () => {
  const sid = "session-budget-restart-7"; writeControl(controlFor(sid, { transcriptBudgetBytes: 450, transcriptKeepRounds: 1, toolfoldStructured: true, rawPtrMinBytes: 0 }))
  const firstHost = makeHost(sid)
  addRound(firstHost, 1); await waitFor(() => checkpoints(firstHost)[0])
  addRound(firstHost, 2); await waitFor(() => checkpoints(firstHost)[1])
  assert.ok(lastFold(sid).transcriptBudget.degraded >= 1)
  const secondText = checkpoints(firstHost)[1].data.content[0].text
  // 模拟新进程：复用同一 events/nodes/raw，但丢掉所有内存 sessionStates。
  // 真正冷启动：新的模块实例 ⇒ 新的闭包 sessionStates；不能复用同 sid 的旧内存状态。
  const coldMod = await import(pathToFileURL(join(root, "code", "web", "contextinjector.mjs")).href + "?cold-start=" + Date.now())
  const restarted = makeHost(sid, { adopt: { events: firstHost.events, nodes: firstHost.nodes, appended: [], nextSeq: firstHost.currentSeq() }, pluginMod: coldMod })
  addRound(restarted, 3); await waitFor(() => checkpoints(restarted)[0])
  assert.equal(checkpoints(restarted).length, 1)
  assert.ok(checkpoints(restarted)[0].data.content[0].text.includes("[ROUND] 1"))
  assert.ok(checkpoints(restarted)[0].data.content[0].text.includes("[U] 任务3"))
  assert.equal(lastFold(sid).monotonic, "controlled-rewrite")
})

test("append 失败补 error-end，状态不得指向未提交文本", async () => {
  const sid = "session-budget-failed-3"; writeControl(controlFor(sid, { transcriptBudgetBytes: 100000, transcriptKeepRounds: 1 }))
  const host = makeHost(sid, { failReplace: true })
  addRound(host, 1)
  await sleep(800)
  assert.equal(checkpoints(host).length, 0)
  const compaction = host.appended.filter((e) => e.type.startsWith("compaction/"))
  assert.deepEqual(compaction.map((e) => e.type), ["compaction/start", "compaction/summary", "compaction/end"])
  assert.match(compaction.at(-1).data.error, /boom-user\/message/)
})

test("segments/standalone 回退：不调用预算规划且文本仍是旧段语义", async () => {
  const sid = "session-budget-segments-4"; writeControl(controlFor(sid, { transcriptBudgetBytes: 1, transcriptKeepRounds: 0, segments: true }))
  const host = makeHost(sid)
  addRound(host, 1); await waitFor(() => checkpoints(host)[0])
  const lf = lastFold(sid)
  assert.equal(lf.transcriptBudget.status, "disabled")
  assert.equal(lf.transcriptBudget.reason, "segments-or-standalone")
  assert.equal(lf.transcriptBudget.degraded, 0)
  assert.ok(!lf.full.includes("|cold=1|"))
})

test("原生 compaction 在飞：提交前让路，不产生 replace", async () => {
  const sid = "session-budget-compacting-5"; writeControl(controlFor(sid, { transcriptBudgetBytes: 100000, transcriptKeepRounds: 1 }))
  const host = makeHost(sid)
  host.add("user", "第一轮"); host.add("assistant", "回复")
  host.fire("compaction/start", { compactionId: "native-busy", turn: 1 })
  host.turnEnd(1)
  await sleep(800)
  assert.equal(checkpoints(host).length, 0)
  assert.ok(host.events.some((e) => e?.type === "compaction/start" && e.data.compactionId === "native-busy"))
})

test("readRawEntry optional per-fold cache matches uncached results and a fresh cache sees appended raw records", () => {
  const sid = "session-budget-rawcache-6"
  const rawDir = join(stateDir, ".ctxinjector", "raw")
  mkdirSync(rawDir, { recursive: true })
  const rawFile = join(rawDir, "session-budget-rawcache-6.jsonl")
  writeFileSync(rawFile, JSON.stringify({ seq: 11, msg: { role: "tool", content: [{ type: "text", text: "alpha" }] } }) + "\n" + JSON.stringify({ seq: 12, msg: { role: "tool", content: [{ type: "text", text: "beta" }] } }) + "\n")
  const cache = {}
  const aCached = mod.readRawEntry(rawDir, sid, 11, 20000, cache)
  const bCached = mod.readRawEntry(rawDir, sid, 12, 20000, cache)
  assert.deepEqual(aCached, mod.readRawEntry(rawDir, sid, 11, 20000))
  assert.deepEqual(bCached, mod.readRawEntry(rawDir, sid, 12, 20000))
  assert.equal(aCached.ok, true); assert.equal(aCached.text, "alpha")
  assert.equal(bCached.ok, true); assert.equal(bCached.text, "beta")
  assert.equal(mod.readRawEntry(rawDir, sid, 99, 20000, cache).error, "seq-not-in-raw")
  // Cache is a per-fold snapshot: a record appended later is not in this fold's cache, but a fresh cache sees it.
  writeFileSync(rawFile, JSON.stringify({ seq: 13, msg: { role: "tool", content: [{ type: "text", text: "gamma" }] } }) + "\n", { flag: "a" })
  assert.equal(mod.readRawEntry(rawDir, sid, 13, 20000, cache).error, "seq-not-in-raw")
  const fresh = mod.readRawEntry(rawDir, sid, 13, 20000, {})
  assert.equal(fresh.ok, true); assert.equal(fresh.text, "gamma")
})

test("sealed old volume still on surface is excluded from drift hash; fresh volume keeps folding under budget", async () => {
  const sid = "session-budget-sealed-7"
  const bare = sid.replace(/^session-/, "")
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000, transcriptKeepRounds: 1, segments: false, standalone: false }))
  const sealedDir = join(stateDir, ".ctxinjector", "sealed")
  mkdirSync(sealedDir, { recursive: true })
  writeFileSync(join(sealedDir, bare + ".json"), JSON.stringify({ baseRound: 1, resumeAfterSeq: 50, volumes: [], updatedAt: Date.now() }))
  const host = makeHost(sid)
  const oldMsg = { role: "user", content: [{ type: "text", text: "[ROUND] 1\n[U] old sealed volume" }], source: { kind: "compact-checkpoint", compactionId: "old", plugin: "CONTEXTinjector" } }
  host.events[10] = { seq: 10, type: "user/message", data: oldMsg, __msg: oldMsg }
  host.nodes.push(10)
  addRound(host, 1); await waitFor(() => checkpoints(host).length >= 1)
  assert.equal(checkpoints(host).length, 1)
  assert.equal(lastFold(sid).round, 2)
  addRound(host, 2); await waitFor(() => checkpoints(host).length >= 2)
  assert.equal(checkpoints(host).length, 2)
  const lf = lastFold(sid)
  assert.equal(lf.round, 3)
  assert.ok(lf.transcriptBudget)
  assert.notEqual(lf.transcriptBudget.status, "disabled")
  assert.ok(!lf.full.includes("old sealed volume"), "new volume must not re-import sealed content")
})

