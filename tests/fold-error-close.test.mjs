// 折叠提交失败必须补 error-end：否则宿主的 compaction 锁永远不释放
// （compaction-basic 的 assertCompactionInactive 见到未闭合 start 会一直抛
//  "compaction already in progress"，该会话此后再也无法原生压缩）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFoldCheckpoint } from '../web/contextinjector.mjs'

function makeSession({ failOn = null } = {}) {
  const events = []
  let seq = 0
  return {
    events,
    surface: { nodes: [10, 11, 12] },
    append(type, data, meta) {
      if (failOn && type === failOn) throw new Error('boom-' + type)
      const e = { seq: seq++, type, data, meta }
      events.push(e)
      return e
    },
  }
}

const args = {
  transcript: '[T] shell|pwsh|-|OK|P2|cmd="x"',
  shadowedSeqs: [10, 11, 12],
  turn: 3,
  shadowedBytes: 120,
  compactionId: 'test-fold-1',
}

test('成功路径：start/summary/replace/end 四事件齐全且无 error', () => {
  const s = makeSession()
  const r = appendFoldCheckpoint(s, args)
  const types = s.events.map((e) => e.type)
  assert.deepEqual(types, ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  const end = s.events.at(-1)
  assert.equal(end.data.compactionId, r.compactionId)
  assert.equal(end.data.error, undefined)
})

test('replace 失败：补一条带 error 的 compaction/end', () => {
  const s = makeSession({ failOn: 'user/message' })
  assert.throws(() => appendFoldCheckpoint(s, args), /boom-user\/message/)
  const types = s.events.map((e) => e.type)
  assert.deepEqual(types, ['compaction/start', 'compaction/summary', 'compaction/end'])
  const end = s.events.at(-1)
  assert.equal(end.type, 'compaction/end')
  assert.equal(end.data.compactionId, args.compactionId)
  assert.match(String(end.data.error), /boom/)
})

test('summary 失败：同样补 error-end', () => {
  const s = makeSession({ failOn: 'compaction/summary' })
  assert.throws(() => appendFoldCheckpoint(s, args))
  const types = s.events.map((e) => e.type)
  assert.deepEqual(types, ['compaction/start', 'compaction/end'])
  assert.match(String(s.events.at(-1).data.error), /boom/)
})

test('start 本身失败：不产生任何事件，也不补 end', () => {
  const s = makeSession({ failOn: 'compaction/start' })
  assert.throws(() => appendFoldCheckpoint(s, args))
  assert.equal(s.events.length, 0)
})
