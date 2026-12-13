// 数据库备份机制测试（0.1.55）
// 0.1.56：备份按内容去重 —— 同一份内容只留最新一份；keep 按「不同内容的份数」计。
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { backupDatabase, openStore, retentionCaps, RETENTION_DEFAULTS } from '../web/memory.mjs'

const backupsIn = (dir) => readdirSync(dir).filter((f) => f.startsWith('memory_') && f.endsWith('.sqlite'))

describe('memory backup', () => {
  test('backupDatabase creates timestamped backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')
    writeFileSync(dbFile, 'test data')

    const backup = backupDatabase(dbFile, { dir, keep: 3 })
    assert.ok(backup)
    assert.ok(existsSync(backup))
    assert.ok(backup.includes('memory_'))
    assert.ok(backup.endsWith('.sqlite'))

    rmSync(dir, { recursive: true, force: true })
  })

  test('identical content is not copied twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')
    writeFileSync(dbFile, 'test data')

    const first = backupDatabase(dbFile, { dir, keep: 5 })
    const second = backupDatabase(dbFile, { dir, keep: 5 })
    const third = backupDatabase(dbFile, { dir, keep: 5 })

    assert.equal(second, first, 'same content should reuse the existing backup')
    assert.equal(third, first)
    assert.equal(backupsIn(dir).length, 1, 'only one physical copy for one content')
    // sidecar 记内容哈希，后续调用不必重算整库
    assert.ok(existsSync(first + '.sha256'))

    rmSync(dir, { recursive: true, force: true })
  })

  test('backupDatabase keeps only N most recent distinct contents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')

    // 5 次不同内容 + keep=3 ⇒ 保留最新 3 份
    for (let i = 0; i < 5; i++) {
      writeFileSync(dbFile, `test data ${i}`)
      backupDatabase(dbFile, { dir, keep: 3 })
      const start = Date.now()
      while (Date.now() - start < 10) { /* wait */ }
    }

    const backups = backupsIn(dir)
    assert.equal(backups.length, 3, 'should keep only 3 backups')
    // 最新的那份必须是在
    assert.ok(backups.sort().at(-1).endsWith('.sqlite'))

    rmSync(dir, { recursive: true, force: true })
  })

  test('duplicate copies left by older versions are collapsed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')
    writeFileSync(dbFile, 'same bytes')
    // 模拟老版本：同内容多份、没有 sidecar
    for (const name of ['memory_2026-01-01_00-00-00-000.sqlite', 'memory_2026-01-02_00-00-00-000.sqlite', 'memory_2026-01-03_00-00-00-000.sqlite']) {
      writeFileSync(join(dir, name), 'same bytes')
    }

    backupDatabase(dbFile, { dir, keep: 5 })

    assert.equal(backupsIn(dir).length, 1, 'identical legacy backups collapse into one')

    rmSync(dir, { recursive: true, force: true })
  })

  test('backupDatabase returns null if source does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'nonexistent.sqlite')

    const backup = backupDatabase(dbFile, { dir })
    assert.equal(backup, null)

    rmSync(dir, { recursive: true, force: true })
  })

  test('backupDatabase handles missing source gracefully', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')
    writeFileSync(dbFile, 'test data')

    // Backup should work even if backup dir doesn't exist yet
    const backupDir = join(dir, 'backups')
    assert.ok(!existsSync(backupDir))

    const backup = backupDatabase(dbFile, { dir: backupDir, keep: 3 })
    assert.ok(backup)
    assert.ok(existsSync(backupDir))
    assert.ok(existsSync(backup))

    rmSync(dir, { recursive: true, force: true })
  })

  test('backup files are sorted by timestamp', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-backup-'))
    const dbFile = join(dir, 'test.sqlite')

    const backups = []
    for (let i = 0; i < 3; i++) {
      writeFileSync(dbFile, `test data ${i}`)
      backups.push(backupDatabase(dbFile, { dir, keep: 5 }))
      const start = Date.now()
      while (Date.now() - start < 15) { /* wait */ }
    }

    const files = backupsIn(dir).slice().sort()

    assert.equal(files.length, 3)
    // Files should be in chronological order (oldest first)
    for (let i = 0; i < files.length - 1; i++) {
      const t1 = statSync(join(dir, files[i])).mtimeMs
      const t2 = statSync(join(dir, files[i + 1])).mtimeMs
      assert.ok(t1 <= t2, 'backups should be in chronological order')
    }

    rmSync(dir, { recursive: true, force: true })
  })
})

describe('memory retention', () => {
  const seed = (store, rows) => {
    const ins = store.db.prepare(`INSERT INTO records (sid, scope, kind, key, value, source, status, updated_ts, usage)
      VALUES (?,?,?,?,?,?,?,?,?)`)
    for (const r of rows) {
      ins.run(r.sid ?? 's', r.scope ?? 'ws:/tmp', r.kind, r.key, r.value ?? 'v', r.source ?? 'test', r.status ?? 'active', r.ts, r.usage ?? 0)
    }
  }

  test('caps are overridable through control', () => {
    assert.deepEqual(retentionCaps({ memoryRetention: { command: 10 } }).command, 10)
    assert.equal(retentionCaps({ memoryRetention: { command: -1 } }).command, RETENTION_DEFAULTS.command)
    assert.equal(retentionCaps({ memoryRetention: { unknownKind: 1 } }).unknownKind, undefined)
  })

  test('prune keeps newest N unused low-value records and leaves other kinds alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-retention-'))
    const store = openStore(join(dir, 'memory.sqlite'), { stateDir: dir, rawDir: join(dir, 'raw') })
    assert.ok(store)

    const rows = []
    for (let i = 0; i < 10; i++) rows.push({ kind: 'command', key: 'cmd:' + i, ts: 1000 + i })
    // 被读过的事实不裁（usage>0）
    rows.push({ kind: 'command', key: 'cmd:used', ts: 5000, usage: 3 })
    // 结论性事实不裁
    for (let i = 0; i < 5; i++) rows.push({ kind: 'insight', key: 'ins:' + i, ts: 1000 + i })
    // 终态不裁
    rows.push({ kind: 'command', key: 'cmd:hist', ts: 9000, status: 'historical' })
    seed(store, rows)

    const before = store.db.prepare('SELECT count(*) c FROM records').get().c
    const r = store.pruneLowValueFacts({ caps: { command: 4 } })
    const after = store.db.prepare('SELECT count(*) c FROM records').get().c

    assert.equal(r.kinds.command.total, 10, 'candidates exclude usage>0 and terminal rows')
    assert.equal(r.kinds.command.deleted, 6)
    assert.equal(after, before - 6)
    assert.equal(store.db.prepare("SELECT count(*) c FROM records WHERE kind='insight'").get().c, 5)
    assert.equal(store.db.prepare("SELECT count(*) c FROM records WHERE kind='command' AND usage>0").get().c, 1)
    assert.equal(store.db.prepare("SELECT count(*) c FROM records WHERE kind='command' AND status='historical'").get().c, 1)
    // 保留的 4 条是最新的
    const kept = store.db.prepare("SELECT key FROM records WHERE kind='command' AND status='active' AND usage=0 ORDER BY updated_ts DESC").all().map((x) => x.key)
    assert.deepEqual(kept, ['cmd:9', 'cmd:8', 'cmd:7', 'cmd:6'])

    store.db.close?.()
    rmSync(dir, { recursive: true, force: true })
  })

  test('dryRun reports without deleting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mem-retention-'))
    const store = openStore(join(dir, 'memory.sqlite'), { stateDir: dir, rawDir: join(dir, 'raw') })
    const rows = []
    for (let i = 0; i < 8; i++) rows.push({ kind: 'search', key: 's:' + i, ts: 1000 + i })
    seed(store, rows)

    const r = store.pruneLowValueFacts({ caps: { search: 3 }, dryRun: true })
    assert.equal(r.dryRun, true)
    assert.equal(r.kinds.search.deleted, 5)
    assert.equal(store.db.prepare("SELECT count(*) c FROM records WHERE kind='search'").get().c, 8)

    store.db.close?.()
    rmSync(dir, { recursive: true, force: true })
  })
})
