// DSH 0.4 workspace.json shape (path lives in environments[].resources) + turn-pair records in the graph.
// Run: node tests/memory-webui-ws-env.test.mjs
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'rcs-webui-wsenv-'))
const state = join(root, 'state')
mkdirSync(state, { recursive: true })
mkdirSync(join(root, 'sessions'), { recursive: true })
mkdirSync(join(root, 'storages', 'session_projcache', 'sessions'), { recursive: true })
process.env.DSH_CONTEXTINJECTOR_STATE_DIR = state
process.env.DSH_MEMORY_DB = join(root, 'memory.sqlite')
writeFileSync(join(state, 'control.json'), JSON.stringify({ memoryEnabled: true }), 'utf8')

// Reproduce the DSH 0.4.0-rc.1 layout: workspaces[] has no `path`; it points at an environment
// whose resources[] carries the directory. Old fixtures with workspaces[].path are covered by
// memory-webui-scope.test.mjs and must keep working.
writeFileSync(join(root, 'storages', 'workspace.json'), JSON.stringify({
  tables: {
    workspaces: {
      w1: { title: 'RCS', defaultEnvironmentId: 'e1', sessionIds: ['session-s1', 'session-s2'] },
      w2: { title: 'Other', defaultEnvironmentId: 'e2', sessionIds: ['session-s3'] },
    },
    environments: {
      e1: { resources: [{ kind: 'dir', path: 'D:\\RCS' }] },
      e2: { resources: [{ kind: 'dir', path: 'D:\\Other' }] },
    },
  },
  global: {},
}), 'utf8')
writeFileSync(join(root, 'storages', 'session_projcache', 'sessions', 'session-s1.json'), JSON.stringify({
  record: { identity: { cwd: 'D:\\RCS' }, rows: { title: { val: 'Current task' }, workingDirectory: { val: 'D:\\RCS' } } },
}), 'utf8')

const { MemoryStore } = await import(pathToFileURL(join(ROOT, 'web', 'memory.mjs')).href)
const store = new MemoryStore(new DatabaseSync(join(root, 'memory.sqlite')), { stateDir: state, rawDir: join(root, 'raw') })
const put = (sid, seq, kind, key, scope, value) => store.ingest({ sid, seq, kind, key, scope, value, source: { sid, seq } })
put('s1', 1, 'search', 'search:test', 'ws:d:/rcs', { action: 'glob', target: 'x', status: 'OK' })
put('s1', 2, 'insight', 'legacy-fact', 'ws:d:/rcs', { summary: 'Legacy insight in RCS workspace', confidence: 0.9, type: 'state' })
put('s1', 3, 'turn_card', 'turn:s1:1', 'ws:d:/rcs', { summary: '[轮 1] 目标 → 结果', turn: 1, intent: '目标', outcome: '结果', actions: [{ tool: 'read', target: 'a.txt' }], open: [], confidence: 0.8, model: 'm', evidence: [{ turn: 1, seq: 1, type: 'tool-call' }] })
put('s1', 3, 'turn_link', 'link:s1:start-1', 'ws:d:/rcs', { summary: '[轮 1] start', relation: 'start', reason: '首个实质轮', prevTurn: null, curTurn: 1, changes: [], open: [], confidence: 0.8, model: 'm', evidence: [{ turn: 1, seq: 1, type: 'tool-call' }] })
put('s1', 4, 'insight', 'private-fact', 'sess:s1', { summary: 'Private insight', confidence: 0.9, type: 'task' })
put('s3', 5, 'insight', 'other-fact', 'ws:d:/other', { summary: 'Other workspace', confidence: 0.9, type: 'state' })
store.close()

const mod = await import(pathToFileURL(join(ROOT, 'contextinjector-webui', 'lib', 'index.mjs')).href)
const routes = []
mod.default.apply({ webServer: { register(h) { routes.push(h); return () => {} } }, effect(fn) { fn() } })
const routeOf = (path) => routes.find((r) => r.path === path)
const call = (route, url) => new Promise((resolve) => {
  const req = Readable.from([])
  req.method = 'GET'; req.url = url; req.headers = { host: '127.0.0.1:8080' }
  const res = { code: 0, writeHead(c) { this.code = c }, end(buf) { resolve({ code: this.code, body: JSON.parse(String(buf)) }) } }
  route.handler(req, res)
})
const getGraph = (url) => call(routeOf('/api/memory/graph'), url)
const getStatus = (url) => call(routeOf('/api/memory/status'), url)
const getEvidence = (url) => call(routeOf('/api/memory/evidence'), url)

let fails = 0
const check = (name, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '   ' + String(detail) : ''}`); if (!cond) fails++ }

// ① status: workspace resolved through the environment record
{
  const s = (await getStatus('/api/memory/status?sessionId=session-s1')).body
  check('① current workspace resolved from environments[]', s.current?.workspace?.title === 'RCS' && s.current.workspace.path === 'D:\\RCS', JSON.stringify(s.current?.workspace))
  check('① current range includes workspace + private records', s.rangeEffective === 'current' && s.current?.workspace?.records === 4 && s.current?.session?.records === 1 && s.session?.privateRecords === 1, JSON.stringify({ r: s.current?.workspace?.records, p: s.current?.session?.records, sp: s.session?.privateRecords }))
}

// ② current graph: workspace node + legacy insight + turn card/link, not another workspace
{
  const g = (await getGraph('/api/memory/graph?sessionId=session-s1&range=current')).body.graph
  const facts = g.nodes.filter((n) => n.kind === 'fact')
  const keys = facts.map((n) => n.key).sort()
  check('② current graph contains legacy + turn-pair + private records', keys.join(',') === 'legacy-fact,link:s1:start-1,private-fact,turn:s1:1', JSON.stringify(keys))
  check('② current graph excludes other workspace facts', !keys.includes('other-fact') && g.stats.facts === 4 && g.stats.factTotal === 4, JSON.stringify(g.stats))
  const w = g.nodes.find((n) => n.kind === 'workspace' && n.current)
  const s = g.nodes.find((n) => n.kind === 'session' && n.current)
  check('② current workspace/session nodes are marked', w?.label === 'RCS' && w?.path === 'D:\\RCS' && s?.title === 'Current task' && s?.workspaceScope === 'ws:d:/rcs', JSON.stringify({ w, s }))
  const card = facts.find((n) => n.key === 'turn:s1:1')
  const link = facts.find((n) => n.key === 'link:s1:start-1')
  check('② turn card exposed as factType=turn', card?.recordKind === 'turn_card' && card?.factType === 'turn' && card?.turn === 1 && card?.actions === 1 && card?.scope === 'ws:d:/rcs', JSON.stringify(card))
  check('② turn link exposed as factType=relation', link?.recordKind === 'turn_link' && link?.factType === 'relation' && link?.relation === 'start' && link?.prevTurn === null && link?.curTurn === 1, JSON.stringify(link))
  const edge = (k) => g.edges.some((e) => e.kind === k)
  check('② edges include shared/origin/private/turn', edge('shared') && edge('origin') && edge('private') && edge('turn'), JSON.stringify(g.edges))
  check('② turn edge joins the card and its relation', g.edges.some((e) => e.kind === 'turn' && e.source === card.id && e.target === link.id), JSON.stringify(g.edges.filter((e) => e.kind === 'turn')))
  const ids = g.nodes.map((n) => n.id)
  check('② node ids unique and edges resolvable', new Set(ids).size === ids.length && g.edges.every((e) => ids.includes(e.source) && ids.includes(e.target)), JSON.stringify(ids))
}

// ③ workspace scope excludes the session-private record; all scope sees the other workspace
{
  const wg = (await getGraph('/api/memory/graph?sessionId=session-s1&range=workspace')).body.graph
  const wk = wg.nodes.filter((n) => n.kind === 'fact').map((n) => n.key).sort()
  check('③ workspace scope keeps shared records only', wk.join(',') === 'legacy-fact,link:s1:start-1,turn:s1:1', JSON.stringify(wk))
  const ag = (await getGraph('/api/memory/graph?sessionId=session-s1&range=all')).body.graph
  check('③ all scope includes other workspace', ag.nodes.some((n) => n.kind === 'fact' && n.key === 'other-fact') && ag.nodes.filter((n) => n.kind === 'workspace').length === 2, JSON.stringify(ag.stats))
}

// ④ evidence drill-down for a turn card resolves {seq} against the stored session event
{
  const ev = (await getEvidence('/api/memory/evidence?scope=' + encodeURIComponent('ws:d:/rcs') + '&key=' + encodeURIComponent('turn:s1:1'))).body
  check('④ turn-card evidence is readable', ev.ok === true && ev.summary === '[轮 1] 目标 → 结果' && ev.evidence?.length === 1 && ev.evidence[0].seq === 1 && ev.evidence[0].kind === 'search', JSON.stringify(ev).slice(0, 700))
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
process.exit(fails ? 1 : 0)
