// v1.10.77：单段迁移不得保留旧转录副本；折叠跨度含 mid-surface system 节点时安全拒折。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createHash } from "node:crypto"

const hash16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16)

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..")
for (const k of ["DSH_CONTEXTINJECTOR_ENABLED", "DSH_CONTEXTINJECTOR_TEST_ROUND", "DSH_CONTEXTINJECTOR_TRACE", "DSH_CONTEXTINJECTOR_FOLD_AT_TURN_END", "DSH_CONTEXTINJECTOR_FOLD_JOIN_MS", "DSH_CONTEXTINJECTOR_NATIVE_RESET"]) delete process.env[k]
const root = mkdtempSync(join(tmpdir(), "rcs-fold-span-"))
for (const d of ["web", "condense", "toolfold"]) mkdirSync(join(root, "code", d), { recursive: true })
for (const f of ["web/contextinjector.mjs", "web/transcript-budget.mjs", "condense/chunk.mjs", "condense/ivr.mjs", "toolfold/toolfold.mjs"]) copyFileSync(join(SRC, f), join(root, "code", f))
const stateDir = join(root, "state")
mkdirSync(stateDir, { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = stateDir
const CONTROL = join(stateDir, "control.json")
const writeControl = (obj) => writeFileSync(CONTROL, JSON.stringify(obj), "utf8")
const mod = await import(pathToFileURL(join(root, "code", "web", "contextinjector.mjs")).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(20) } return fn() }
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

function makeHost(sid) {
  const events = []
  const appended = []
  const nodes = []
  const handlers = {}
  let seq = 1000
  const next = () => seq++
  const ctx = {
    on(name, h) { (handlers[name] ??= []).push(h) },
    inject() {},
    get() { return null },
  }
  mod.default.apply(ctx)
  const session = {
    id: sid,
    surface: { nodes },
    ownEvents: () => events,
    eventAt: (s) => events[s],
    deriveEventMessage: (ev) => ev?.__msg ?? null,
    deriveMessages: () => nodes.map((s) => events[s]?.__msg).filter(Boolean),
    requestHeader: () => ({ config: { provider: "fake", model: "fake" } }),
    append(type, data, meta) {
      const seqNo = next()
      if (type === "compaction/summary") {
        const seqs = data.shadowedSeqs ?? []
        const start = nodes.indexOf(data.shadowedRange?.start)
        const end = nodes.indexOf(data.shadowedRange?.end)
        const expected = start >= 0 && end >= start ? nodes.slice(start, end + 1) : []
        if (!same(expected, seqs)) throw new Error("host-summary-span-mismatch")
        const ev = { seq: seqNo, type, data }
        events[seqNo] = ev; appended.push(ev)
        return ev
      }
      if (type === "compaction/start" || type === "compaction/end") {
        const ev = { seq: seqNo, type, data }
        events[seqNo] = ev; appended.push(ev)
        return ev
      }
      if (type === "user/message") {
        const op = meta?.surfaceOp
        if (op?.op === "replace") {
          const i = nodes.indexOf(op.startSeq)
          const j = nodes.indexOf(op.endSeq)
          if (i < 0 || j < i) throw new Error("replace-range-not-on-surface")
          const removed = nodes.slice(i, j + 1)
          const sources = meta?.sourceEventSeqs ?? []
          const missing = removed.filter((s) => !sources.includes(s))
          if (missing.length) throw new Error("replace-source-missing:" + missing.join(","))
          const ev = { seq: seqNo, type, data, meta, __msg: data }
          events[seqNo] = ev; appended.push(ev); nodes.splice(i, removed.length, seqNo)
          return ev
        }
      }
      throw new Error("unexpected-append:" + type)
    },
  }
  const addMessage = (role, text, sourceKind = role === "assistant" ? "model" : "user") => {
    const s = next()
    const msg = { role, source: { kind: sourceKind }, content: [{ type: "text", text }] }
    const ev = { seq: s, type: role + "/message", data: msg, __msg: msg, surfaceOp: "append" }
    events[s] = ev; nodes.push(s); return s
  }
  const fire = (type, data) => {
    const ev = { seq: next(), type, data }
    events[ev.seq] = ev
    for (const h of handlers["session/event"] ?? []) h(session, ev)
  }
  const turnEnd = (turn) => {
    const ev = { seq: next(), type: "turn/end", data: { turn } }
    events[ev.seq] = ev
    fire("turn/end", { turn })
  }
  return { session, events, appended, nodes, addMessage, turnEnd }
}
const own = (host) => host.appended.filter((e) => e.type === "user/message")
const controlFor = (sid, extra = {}) => ({ enabled: true, sessions: [sid], sessionModes: { [sid]: "off" }, foldMinShadowBytes: 0, segments: false, standalone: false, keepInject: true, transcriptBudgetBytes: 0, ...extra })
const count = (text, needle) => text.split(needle).length - 1

const addOwnCheckpoint = (host, text) => {
  const seq = host.addMessage("user", text, "compact-checkpoint")
  const msg = { role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] }
  host.events[seq].data = msg
  host.events[seq].__msg = msg
  return seq
}
const addToolRegistry = (host) => {
  const seq = host.addMessage("developer", "", "tool-registry")
  const msg = host.events[seq].data
  msg.content = [
    "apply_patch", "cordis_inspect", "cua_run_code", "enter_worktree", "exit_worktree", "wait_agent",
  ].map((toolName) => ({ type: "tool-addition", toolName })).concat([
    { type: "tool-removal", toolName: "interrupt_agent" },
    { type: "tool-removal", toolName: "working_directory" },
  ])
  host.events[seq].__msg = msg
  return seq
}

test("single-segment + keepInject=true consolidates old checkpoints without duplicating history", async () => {
  const sid = "session-span-single-1"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "alpha-first")
  host.addMessage("user", "MEMORY-ONE", "plugin:MEMORY")
  host.addMessage("assistant", "reply-one")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1, "first turn should fold once")
  assert.equal(host.nodes[0], head, "protected system head stays on surface")
  assert.equal(host.nodes.length, 2, "system head + exactly one checkpoint after first fold")
  assert.equal(own(host).filter((e) => e.data.source.plugin === "CONTEXTinjector").length, 1)

  host.addMessage("user", "beta-second")
  host.addMessage("user", "MEMORY-TWO", "plugin:MEMORY")
  host.addMessage("assistant", "reply-two")
  host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(own(host).length, 2, "second turn should fold once")
  const checkpoints = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(checkpoints.length, 1, "only the newest checkpoint may remain on surface")
  assert.equal(host.nodes.length, 2, "after second fold: system head + one checkpoint")
  const text = host.events[checkpoints[0]].data.content[0].text
  for (const s of ["alpha-first", "reply-one", "beta-second", "reply-two"]) assert.equal(count(text, s), 1, s)
  for (const s of ["MEMORY-ONE", "MEMORY-TWO"]) assert.equal(count(text, s), 0, "injected user notices are not transcribed")
  const lf = JSON.parse(readFileSync(join(stateDir, ".ctxinjector", "last-fold", sid.replace(/^session-?/i, "") + ".json"), "utf8"))
  assert.equal(lf.liveBytes, lf.afterNodes.reduce((n, x) => n + x.bytes, 0))
  assert.ok(lf.liveBytes < text.length + 2000, "live bytes cannot include a stale duplicate transcript")
})

test("mid-surface system/message inside the fold span is rejected before any compaction event", async () => {
  const sid = "session-span-system-2"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "q1")
  host.addMessage("assistant", "a1")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1)
  const beforeAppended = host.appended.length

  const midSys = host.addMessage("system", "TEAM-POLICY-AND-TOOLS", "system-prompt")
  host.addMessage("user", "q2")
  host.addMessage("assistant", "a2")
  host.turnEnd(2)
  await sleep(900)

  assert.equal(own(host).length, 1, "fold must not commit across a mid-surface system node")
  assert.equal(host.appended.length, beforeAppended, "no start/summary/end may be written when the span is unsafe")
  assert.ok(host.nodes.includes(midSys), "the dynamic system instruction must remain intact")
  assert.equal(host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector").length, 1)
  assert.equal(host.nodes[0], head)
})

test("appendFoldCheckpoint validates the exact current surface span before writing anything", () => {
  const host = makeHost("session-span-preflight-3")
  host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "q1")
  const sys = host.addMessage("system", "MID-SYSTEM", "system-prompt")
  host.addMessage("assistant", "a1")
  const before = host.appended.length
  assert.throws(() => mod.appendFoldCheckpoint(host.session, {
    transcript: "should-not-write",
    shadowedSeqs: host.nodes.filter((s) => s !== sys),
    compactionId: "test-compaction",
  }), /exact contiguous current surface span/)
  assert.equal(host.appended.length, before, "preflight failure must precede compaction/start")
  assert.equal(host.events.filter((e) => e?.type?.startsWith("compaction/")).length, 0)
  assert.ok(host.nodes.includes(sys))
  assert.throws(() => mod.appendFoldCheckpoint(host.session, {
    transcript: "should-not-write",
    shadowedSeqs: [host.nodes[0], host.nodes[0]],
    compactionId: "test-compaction-dup",
  }), /duplicate shadowedSeqs/)
  assert.equal(host.appended.length, before, "duplicate sequences must not be silently de-duplicated")
})


test("restart seed drops legacy superseded checkpoints instead of concatenating duplicates", () => {
  const sid = "session-seed-dedupe-4"
  const host = makeHost(sid)
  const old1 = "[ROUND] 1\n[U] first"
  const old2 = "[ROUND] 2\n[U] second"
  const full = old1 + "\n" + old2
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  for (const [seq, text] of [[1, old1], [2, old2], [3, full]]) {
    host.events[seq] = { seq, type: "user/message", data: ownMsg(text), __msg: ownMsg(text) }
    host.nodes.push(seq)
  }
  const lfDir = join(stateDir, ".ctxinjector", "last-fold")
  mkdirSync(lfDir, { recursive: true })
  const lfFile = join(lfDir, sid.replace(/^session-?/i, "") + ".json")
  writeFileSync(lfFile, JSON.stringify({ full, segCount: 1 }))
  let st = {}
  mod.seedFoldState(host.session, host.session.surface, st, sid, true)
  assert.equal(st.foldText, full, "must use canonical latest full, not old1+old2+full")
  assert.equal(st.segCount, 1)
  assert.equal(st.foldSeq, 3)

  const seg = "[ROUND] 3\n[U] third"
  const full2 = full + "\n" + seg
  host.events[4] = { seq: 4, type: "user/message", data: ownMsg(seg), __msg: ownMsg(seg) }
  host.nodes.push(4)
  writeFileSync(lfFile, JSON.stringify({ full: full2, segCount: 1, transcriptBudget: { priorTextHash: hash16(old1 + "\n" + old2 + "\n" + full) } }))
  st = {}
  mod.seedFoldState(host.session, host.session.surface, st, sid, true)
  assert.equal(st.foldText, old1 + "\n" + old2 + "\n" + full2, "without proof for a later incremental segment, keep every node rather than guess")
  assert.equal(st.foldSeq, 4)
  assert.equal(st.legacyDedupe, false, "a later incremental segment removes the containment proof")

  // No last-fold metadata: single-segment mode must still choose the newest own checkpoint only.
  const sid2 = "session-seed-dedupe-5"
  const host2 = makeHost(sid2)
  for (const [seq, text] of [[1, old1], [2, old2]]) {
    host2.events[seq] = { seq, type: "user/message", data: ownMsg(text), __msg: ownMsg(text) }
    host2.nodes.push(seq)
  }
  const st2 = {}
  mod.seedFoldState(host2.session, host2.session.surface, st2, sid2, false)
  assert.equal(st2.foldText, old1 + "\n" + old2, "no last-fold proof: keep every incremental segment")
  assert.equal(st2.legacyDedupe, false)

  // Standalone A/B: last-fold.full is B alone, but A and B are legitimate separate segments.
  const sid3 = "session-seed-dedupe-standalone"
  const host3 = makeHost(sid3)
  for (const [seq, text] of [[1, old1], [2, old2]]) {
    host3.events[seq] = { seq, type: "user/message", data: ownMsg(text), __msg: ownMsg(text) }
    host3.nodes.push(seq)
  }
  writeFileSync(join(lfDir, sid3 + ".json"), JSON.stringify({ full: old2, segCount: 1 }))
  const st3 = {}
  mod.seedFoldState(host3.session, host3.session.surface, st3, sid3, false)
  assert.equal(st3.foldText, old1 + "\n" + old2, "last segment alone is not proof it supersedes earlier segments")
  assert.equal(st3.legacyDedupe, false)
})



test("controlled-rewrite fold cleans a seeded legacy duplicate once without drift lockout", async () => {
  const sid = "session-legacy-dedupe-6"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const old1 = "[ROUND] 1\n[U] first ORIGINAL"
  const old2 = "[ROUND] 2\n[U] second ORIGINAL"
  const full = "[ROUND] 1\n[U] first REWRITTEN\n[ROUND] 2\n[U] second REWRITTEN"
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  for (const [seq, text] of [[1, old1], [2, old2], [3, full]]) {
    host.events[seq] = { seq, type: "user/message", data: ownMsg(text), __msg: ownMsg(text) }
    host.nodes.push(seq)
  }
  const lfDir = join(stateDir, ".ctxinjector", "last-fold")
  mkdirSync(lfDir, { recursive: true })
  writeFileSync(join(lfDir, sid.replace(/^session-?/i, "") + ".json"), JSON.stringify({ full, segCount: 1, transcriptBudget: { priorTextHash: hash16(old1 + "\n" + old2) } }))
  host.addMessage("user", "third question")
  host.addMessage("assistant", "third answer")
  host.turnEnd(3)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1, "legacy duplicate state must still fold once")
  const remaining = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(remaining.length, 1, "all stale checkpoints must be replaced by one")
  const text = host.events[remaining[0]].data.content[0].text
  for (const s of ["first REWRITTEN", "second REWRITTEN", "third question", "third answer"]) assert.equal(count(text, s), 1, s)
  assert.equal(count(text, "ORIGINAL"), 0, "superseded original copies are gone after proven dedupe")
  const lf = JSON.parse(readFileSync(join(lfDir, sid.replace(/^session-?/i, "") + ".json"), "utf8"))
  assert.equal(lf.full, text)
  assert.equal(count(lf.full, "first"), 1, "new transcript must not bake in old duplicate copies")
})


test("mid-surface developer/message inside the fold span is rejected and preserved", async () => {
  const sid = "session-span-developer-7"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "q1")
  host.addMessage("assistant", "a1")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  const beforeAppended = host.appended.length
  const dev = host.addMessage("developer", "DEV-INSTRUCTIONS", "developer")
  host.addMessage("user", "q2")
  host.addMessage("assistant", "a2")
  host.turnEnd(2)
  await sleep(900)
  assert.equal(own(host).length, 1, "no fold may span a developer/message")
  assert.equal(host.appended.length, beforeAppended)
  assert.ok(host.nodes.includes(dev), "developer instruction must stay intact")
})

test("tool-registry block with extra fields is not eligible for fold-through", async () => {
  const sid = "session-span-tool-registry-extra-16"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "Q-ONE", "user")
  host.addMessage("assistant", "A-ONE", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  const before = host.appended.length

  const dev = host.addMessage("developer", "", "tool-registry")
  const msg = host.events[dev].data
  msg.content = [{ type: "tool-addition", toolName: "apply_patch", text: "HIDDEN-DEVELOPER-TEXT-POLICY" }]
  host.events[dev].__msg = msg
  host.addMessage("user", "Q-TWO", "user")
  host.addMessage("assistant", "A-TWO", "model")
  host.turnEnd(2)
  await sleep(900)

  assert.equal(own(host).length, 1, "extra fields can smuggle text and must stay protected")
  assert.equal(host.appended.length, before, "no compaction event may be written")
  assert.ok(host.nodes.includes(dev), "the non-canonical developer node must remain on the surface")
})

test("tool-registry additions are protected when the referenced header declares deferred tools", async () => {
  const sid = "session-span-tool-registry-deferred-17"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "Q-ONE", "user")
  host.addMessage("assistant", "A-ONE", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  const before = host.appended.length

  const dev = addToolRegistry(host)
  const headerSeq = 90000
  host.events[headerSeq] = { seq: headerSeq, type: "request/header", data: { header: { tools: [{ name: "deferred_tool", deferLoading: true }] } } }
  host.events[dev].data.headerSeq = headerSeq
  host.addMessage("user", "Q-TWO", "user")
  host.addMessage("assistant", "A-TWO", "model")
  host.turnEnd(2)
  await sleep(900)

  assert.equal(own(host).length, 1, "deferred tools must not lose their activation update")
  assert.equal(host.appended.length, before, "no compaction event may be written")
  assert.ok(host.nodes.includes(dev), "the tool-registry update must stay on the surface for deferred routes")
})

test("no last-fold proof: a seeded multi-segment history keeps every old segment through the next fold", async () => {
  const sid = "session-span-nolastfold-8"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const old1 = "[ROUND] 1\n[U] FIRST-OLD-SEGMENT"
  const old2 = "[ROUND] 2\n[U] SECOND-OLD-SEGMENT"
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  for (const [seq, text] of [[1, old1], [2, old2]]) {
    host.events[seq] = { seq, type: "user/message", data: ownMsg(text), __msg: ownMsg(text) }
    host.nodes.push(seq)
  }
  host.addMessage("user", "THIRD-NEW")
  host.addMessage("assistant", "ANSWER-NEW")
  host.turnEnd(3)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1)
  const remaining = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(remaining.length, 1)
  const text = host.events[remaining[0]].data.content[0].text
  for (const s of ["FIRST-OLD-SEGMENT", "SECOND-OLD-SEGMENT", "THIRD-NEW", "ANSWER-NEW"]) assert.equal(count(text, s), 1, s)
})


test("single-mode fresh volume after native compaction transcribes the retained window before injected nodes", async () => {
  const sid = "session-native-fresh-single-9"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  const hostCp = host.addMessage("user", "NATIVE-SUMMARY", "compact-checkpoint")
  const retainedUser = host.addMessage("user", "RETAINED-USER", "user")
  host.addMessage("user", "RUNTIME-SNAPSHOT", "runtime-context")
  const skillSeq = host.addMessage("user", "SKILL-CATALOG", "skill-catalog")
  host.addMessage("assistant", "RETAINED-ASSISTANT", "model")
  host.addMessage("user", "NEW-QUESTION", "user")
  host.addMessage("assistant", "NEW-ANSWER", "model")
  const sealedDir = join(stateDir, ".ctxinjector", "sealed")
  mkdirSync(sealedDir, { recursive: true })
  // 真实事故形状：旧 RCS 封存边界(resumeAfterSeq)晚于保留窗口里更早的原始消息；
  // 单段新卷必须转录整个新卷起点之后的范围，不能被旧 foldSeq 过滤掉 retainedUser。
  writeFileSync(join(sealedDir, sid.replace(/^session-?/i, "") + ".json"), JSON.stringify({ baseRound: 3, resumeAfterSeq: skillSeq + 1, volumes: [] }))
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1, "fresh volume should fold once")
  let ownSeqs = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(ownSeqs.length, 1)
  let text = host.events[ownSeqs[0]].data.content[0].text
  for (const s of ["RETAINED-USER", "RETAINED-ASSISTANT", "NEW-QUESTION", "NEW-ANSWER"]) assert.equal(count(text, s), 1, "fresh fold: " + s)
  assert.ok(retainedUser < skillSeq)
  assert.equal(count(text, "RUNTIME-SNAPSHOT"), 0)
  assert.equal(count(text, "SKILL-CATALOG"), 1, "skill catalog is [C]-transcribed once even though its surface node is replaced")
  assert.ok(host.nodes.includes(head) && host.nodes.includes(hostCp), "system head and host native checkpoint remain")

  host.addMessage("user", "SECOND-QUESTION", "user")
  host.addMessage("assistant", "SECOND-ANSWER", "model")
  host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(own(host).length, 2)
  ownSeqs = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(ownSeqs.length, 1, "second fold must leave exactly one RCS checkpoint")
  text = host.events[ownSeqs[0]].data.content[0].text
  for (const s of ["RETAINED-USER", "RETAINED-ASSISTANT", "NEW-QUESTION", "NEW-ANSWER", "SECOND-QUESTION", "SECOND-ANSWER"]) assert.equal(count(text, s), 1, "after second fold: " + s)
})


test("fresh single volume with embedded sealed old RCS checkpoint keeps retained raw messages across two folds", async () => {
  const sid = "session-native-fresh-old-own-10"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  const hostCp = host.addMessage("user", "NATIVE-SUMMARY", "compact-checkpoint")
  host.addMessage("user", "RETAINED-BEFORE-OLD-OWN", "user")
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  const oldOwnSeq = host.addMessage("user", "OLD-SEALED-TRANSCRIPT", "compact-checkpoint")
  // Replace the helper's source with the CONTEXTinjector own source shape.
  host.events[oldOwnSeq].data = ownMsg("OLD-SEALED-TRANSCRIPT")
  host.events[oldOwnSeq].__msg = ownMsg("OLD-SEALED-TRANSCRIPT")
  const runtimeSeq = host.addMessage("user", "RUNTIME-SNAPSHOT", "runtime-context")
  host.addMessage("user", "FRESH-Q1", "user")
  host.addMessage("assistant", "FRESH-A1", "model")
  const sealedDir = join(stateDir, ".ctxinjector", "sealed")
  mkdirSync(sealedDir, { recursive: true })
  writeFileSync(join(sealedDir, sid.replace(/^session-?/i, "") + ".json"), JSON.stringify({ baseRound: 1, resumeAfterSeq: runtimeSeq, volumes: [] }))
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  assert.equal(own(host).length, 1, "first fold should commit")
  let ownSeqs = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(ownSeqs.length, 1, "old sealed own is removed in the same single-mode consolidation")
  let text = host.events[ownSeqs[0]].data.content[0].text
  for (const s of ["RETAINED-BEFORE-OLD-OWN", "FRESH-Q1", "FRESH-A1"]) assert.equal(count(text, s), 1, "first fold: " + s)
  assert.equal(count(text, "OLD-SEALED-TRANSCRIPT"), 0, "old sealed transcript must not be re-imported")
  assert.ok(host.nodes.includes(head) && host.nodes.includes(hostCp))

  host.addMessage("user", "FRESH-Q2", "user")
  host.addMessage("assistant", "FRESH-A2", "model")
  host.turnEnd(2)
  await waitFor(() => own(host).length === 2)
  assert.equal(own(host).length, 2, "second fold should commit")
  ownSeqs = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(ownSeqs.length, 1)
  text = host.events[ownSeqs[0]].data.content[0].text
  for (const s of ["RETAINED-BEFORE-OLD-OWN", "FRESH-Q1", "FRESH-A1", "FRESH-Q2", "FRESH-A2"]) assert.equal(count(text, s), 1, "second fold: " + s)
  assert.equal(count(text, "OLD-SEALED-TRANSCRIPT"), 0)
})



test("fresh single volume with active baseline and older sealed own refuses to drop retained raw messages", async () => {
  const sid = "session-native-fresh-active-uncovered-11"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  const hostCp = host.addMessage("user", "NATIVE-SUMMARY", "compact-checkpoint")
  const retained = host.addMessage("user", "RETAINED-RAW-UNIQUE", "user")
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  const oldOwn = host.addMessage("user", "OLD-SEALED-OWN", "compact-checkpoint")
  host.events[oldOwn].data = ownMsg("OLD-SEALED-OWN"); host.events[oldOwn].__msg = ownMsg("OLD-SEALED-OWN")
  const runtimeSeq = host.addMessage("user", "RUNTIME-SNAPSHOT", "runtime-context")
  const activeOwn = host.addMessage("user", "ACTIVE-OWN-BASELINE-UNIQUE", "compact-checkpoint")
  host.events[activeOwn].data = ownMsg("ACTIVE-OWN-BASELINE-UNIQUE"); host.events[activeOwn].__msg = ownMsg("ACTIVE-OWN-BASELINE-UNIQUE")
  const sealedDir = join(stateDir, ".ctxinjector", "sealed")
  mkdirSync(sealedDir, { recursive: true })
  writeFileSync(join(sealedDir, sid.replace(/^session-?/i, "") + ".json"), JSON.stringify({ baseRound: 2, resumeAfterSeq: runtimeSeq, volumes: [] }))
  host.addMessage("user", "NEW-Q-AFTER-ACTIVE", "user")
  host.addMessage("assistant", "NEW-A-AFTER-ACTIVE", "model")
  host.turnEnd(1)
  await sleep(900)
  assert.equal(own(host).length, 0, "unsafe fresh-volume consolidation must be skipped before commit")
  assert.equal(host.appended.filter((e) => e.type.startsWith("compaction/")).length, 0)
  for (const s of [head, hostCp, retained, oldOwn, activeOwn]) assert.ok(host.nodes.includes(s), "surface must remain intact: " + s)
})



test("non-fresh single-mode active baseline also refuses to replace retained raw before its foldSeq", async () => {
  const sid = "session-active-raw-uncovered-12"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  const retained = host.addMessage("user", "RETAINED-BEFORE-ACTIVE-RAW", "user")
  const ownMsg = (text) => ({ role: "user", source: { kind: "compact-checkpoint", plugin: "CONTEXTinjector" }, content: [{ type: "text", text }] })
  const active = host.addMessage("user", "[ROUND] 2\n[U] ACTIVE-B-ONLY", "compact-checkpoint")
  host.events[active].data = ownMsg("[ROUND] 2\n[U] ACTIVE-B-ONLY"); host.events[active].__msg = ownMsg("[ROUND] 2\n[U] ACTIVE-B-ONLY")
  host.addMessage("user", "NEW-Q-AFTER-ACTIVE-B", "user")
  host.addMessage("assistant", "NEW-A-AFTER-ACTIVE-B", "model")
  host.turnEnd(1)
  await sleep(900)
  assert.equal(own(host).length, 0, "must skip rather than replace a baseline that does not cover retained raw")
  assert.equal(host.appended.filter((e) => e.type.startsWith("compaction/")).length, 0)
  for (const s of [head, retained, active]) assert.ok(host.nodes.includes(s), "surface intact: " + s)
})

test("tool-registry developer/message inside a fold span is folded through without a gap", async () => {
  const sid = "session-span-tool-registry-13"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "Q-ONE", "user")
  host.addMessage("assistant", "A-ONE", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)

  const dev = addToolRegistry(host)
  host.addMessage("user", "Q-TWO", "user")
  host.addMessage("assistant", "A-TWO", "model")
  host.turnEnd(2)
  await waitFor(() => own(host).length === 2)

  assert.equal(own(host).length, 2, "second fold must commit through the tool-registry node")
  const summary = host.appended.filter((e) => e.type === "compaction/summary").at(-1)
  assert.ok(summary.data.shadowedSeqs.includes(dev), "the developer node stays inside the declared shadowed span")
  const replace = own(host).at(-1)
  assert.ok(replace.meta.sourceEventSeqs.includes(dev), "sourceEventSeqs must include the developer node too")
  assert.ok(!host.nodes.includes(dev), "the folded tool-registry node is replaced, not leaked as a stale surface node")
  const remaining = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(remaining.length, 1, "single-segment mode leaves one authoritative checkpoint")
  assert.ok(host.nodes.includes(head))
  const text = host.events[remaining[0]].data.content[0].text
  for (const s of ["Q-ONE", "A-ONE", "Q-TWO", "A-TWO"]) assert.equal(count(text, s), 1, s)
})

test("tool-registry developer/message with a text block remains protected", async () => {
  const sid = "session-span-tool-registry-text-14"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "Q-ONE", "user")
  host.addMessage("assistant", "A-ONE", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)
  const before = host.appended.length

  const dev = host.addMessage("developer", "DEV-INSTRUCTIONS", "tool-registry")
  host.addMessage("user", "Q-TWO", "user")
  host.addMessage("assistant", "A-TWO", "model")
  host.turnEnd(2)
  await sleep(900)

  assert.equal(own(host).length, 1, "a text-bearing developer node is not eligible for tool-registry fold-through")
  assert.equal(host.appended.length, before, "no compaction event may be written")
  assert.ok(host.nodes.includes(dev), "developer instruction must stay intact")
})

test("legacy multi-checkpoint layout with raw gaps keeps incremental segments and folds only the new tail", async () => {
  const sid = "session-legacy-segments-15"
  writeControl(controlFor(sid, { transcriptBudgetBytes: 400000 }))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  const own1 = addOwnCheckpoint(host, "[ROUND] 1\n[U] OLD-SEG-ONE")
  const rawGap = host.addMessage("user", "RAW-GAP-USER", "user")
  const own2 = addOwnCheckpoint(host, "[ROUND] 2\n[U] OLD-SEG-TWO")
  const memory = host.addMessage("user", "MEMORY-AFTER-OWN", "plugin:MEMORY")
  const dev = addToolRegistry(host)
  host.addMessage("user", "NEW-QUESTION", "user")
  host.addMessage("assistant", "NEW-ANSWER", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)

  assert.equal(own(host).length, 1, "legacy compatibility must fold the new tail instead of stalling on uncovered raw")
  for (const s of [head, own1, rawGap, own2, memory]) assert.ok(host.nodes.includes(s), "legacy prefix/raw gap must stay untouched: " + s)
  assert.ok(!host.nodes.includes(dev), "new tool-registry node is folded through")
  const remaining = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(remaining.length, 3, "two old incremental segments remain plus one new incremental segment")
  const added = own(host)[0].seq
  const newText = host.events[added].data.content[0].text
  for (const s of ["OLD-SEG-ONE", "OLD-SEG-TWO"]) assert.equal(count(newText, s), 0, "new segment must not re-embed old segments: " + s)
  for (const s of ["NEW-QUESTION", "NEW-ANSWER"]) assert.equal(count(newText, s), 1, s)
  const joined = remaining.map((s) => host.events[s].data.content[0].text).join("\n")
  for (const s of ["OLD-SEG-ONE", "OLD-SEG-TWO", "NEW-QUESTION", "NEW-ANSWER"]) assert.equal(count(joined, s), 1, "combined transcript: " + s)
  assert.equal(count(joined, "RAW-GAP-USER"), 0, "raw gap remains raw, not duplicated into transcript")
  const summary = host.appended.filter((e) => e.type === "compaction/summary").at(-1)
  assert.ok(summary.data.shadowedSeqs.includes(dev))
  for (const s of [own1, rawGap, own2, memory]) assert.ok(!summary.data.shadowedSeqs.includes(s), "legacy node must stay outside replace span: " + s)
})

function addSystemPromptDelta(host, body = 'UPDATED-CUA-INSTRUCTIONS-UNIQUE') {
  const seq = host.addMessage("system", "", "system-prompt")
  const msg = host.events[seq].data
  msg.source = { kind: "system-prompt", sections: [{ name: "computer-use:dsh-cua", order: 3000, state: "active", contentIndex: 1, noticeIndex: [0] }] }
  msg.content = [
    { type: "text", text: "The following replaces the earlier instructions from computer-use:dsh-cua." },
    { type: "text", text: body },
  ]
  host.events[seq].__msg = msg
  return seq
}

test('structured active-only system-prompt delta folds through without a span gap', async () => {
  const sid = "session-span-system-delta-16"
  writeControl(controlFor(sid))
  const host = makeHost(sid)
  const head = host.addMessage("system", "SYSTEM-HEAD")
  host.addMessage("user", "Q-ONE", "user")
  host.addMessage("assistant", "A-ONE", "model")
  host.turnEnd(1)
  await waitFor(() => own(host).length === 1)

  const delta = addSystemPromptDelta(host)
  host.addMessage("user", "Q-TWO", "user")
  host.addMessage("assistant", "A-TWO", "model")
  host.turnEnd(2)
  await waitFor(() => own(host).length === 2)

  assert.equal(own(host).length, 2, "second fold must commit through the legal system-prompt delta")
  const summary = host.appended.filter((e) => e.type === "compaction/summary").at(-1)
  assert.ok(summary.data.shadowedSeqs.includes(delta), "delta stays inside the declared exact shadowed span")
  const replace = own(host).at(-1)
  assert.ok(replace.meta.sourceEventSeqs.includes(delta), "sourceEventSeqs must cover the delta too")
  assert.ok(!host.nodes.includes(delta), "delta is replaced together with its span")
  assert.ok(host.nodes.includes(head), "protected system head remains")
  const remaining = host.nodes.filter((s) => host.events[s]?.data?.source?.plugin === "CONTEXTinjector")
  assert.equal(remaining.length, 1, "single-segment mode leaves one authoritative checkpoint")
  const text = host.events[remaining[0]].data.content[0].text
  for (const s of ["Q-ONE", "A-ONE", "Q-TWO", "A-TWO"]) assert.equal(count(text, s), 1, s)
  assert.equal(count(text, "UPDATED-CUA-INSTRUCTIONS-UNIQUE"), 0, "RCS must not transcribe system instructions as chat history")
})

test('system-prompt delta validator is fail-closed for reset/full, retired, extra keys and incomplete attribution', () => {
  const base = () => ({
    role: "system",
    source: { kind: "system-prompt", sections: [{ name: "computer-use:dsh-cua", order: 3000, state: "active", contentIndex: 1, noticeIndex: [0] }] },
    content: [{ type: "text", text: "replacement notice" }, { type: "text", text: "updated instructions" }],
  })
  assert.equal(mod.isSystemPromptDelta(base()), true)
  const bad = []
  let m = base(); m.source.reset = true; bad.push(m)
  m = base(); m.source.complete = true; bad.push(m)
  m = base(); m.source.sections[0].state = "retired"; delete m.source.sections[0].order; bad.push(m)
  m = base(); m.source.sections[0].extra = 1; bad.push(m)
  m = base(); m.source.sections = []; bad.push(m)
  m = base(); m.content = [{ type: "text", text: "only" }]; bad.push(m)
  m = base(); m.content.push({ type: "text", text: "unattributed" }); bad.push(m)
  m = base(); m.content[0] = { type: "tool-call", text: "x" }; bad.push(m)
  m = base(); m.content[0].payload = "extra"; bad.push(m)
  m = base(); delete m.source.sections[0].contentIndex; bad.push(m)
  for (const x of bad) assert.equal(mod.isSystemPromptDelta(x), false, JSON.stringify(x))
})

test('rawBackfillResolver requires positional proof, maps only missing old rows, and ignores trailing new rows', () => {
  const sid = "session-backfill-17"
  const rawDir = join(stateDir, ".ctxinjector", "raw")
  mkdirSync(rawDir, { recursive: true })
  const mkRaw = (seq, text) => JSON.stringify({ seq, msg: { role: "tool", toolCallId: "c" + seq, source: { kind: "tool" }, content: [{ type: "text", text }] } })
  writeFileSync(join(rawDir, "session-backfill-17.jsonl"), [mkRaw(1, "one"), mkRaw(2, "two")].join("\n") + "\n")
  const row = (raw, text) => "[T] shell|pwsh|-|OK|P2|cmd=x|exit=0|out_n=20|head=\"" + text + "\"" + (raw ? "|raw=" + raw : "")
  const transcript = ["[ROUND] 1", row(1, "one"), "[T] subagent | agent-1 | OK", "[V] RELAY-TEXT-IS-NOT-RAW-TOOL", row(null, "two"), "[ROUND] 2", row(3, "three")].join("\n")
  const cache = {}
  const resolver = mod.rawBackfillResolver(rawDir, sid, transcript, cache)
  assert.equal(typeof resolver, "function")
  assert.equal(resolver(null, 1), null, "already-pointed row is not remapped")
  assert.equal(resolver(null, 2), null, "subagent relay [T] row is not mapped to a raw tool slot")
  assert.equal(resolver(null, 4), 2, "missing pointer of the second real tool row maps to raw seq 2 (relay did not shift alignment)")
  assert.equal(resolver(null, 6), null, "trailing new tool row after raw log is ignored")
  // existing pointer mismatch => disable entirely
  const mismatch = ["[ROUND] 1", row(2, "one"), row(null, "two")].join("\n")
  assert.equal(mod.rawBackfillResolver(rawDir, sid, mismatch, {}), null)
  // no existing proof pointer => refuse migration
  const noProof = ["[ROUND] 1", row(null, "one"), row(null, "two")].join("\n")
  assert.equal(mod.rawBackfillResolver(rawDir, sid, noProof, {}), null)
  // raw log has more tool records than transcript => refuse
  assert.equal(mod.rawBackfillResolver(rawDir, sid, ["[ROUND] 1", row(1, "one")].join("\n"), {}), null)
})
