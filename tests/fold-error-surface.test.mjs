// v1.10.80：single/double [A] 明文压缩已移除；本文件保留为 UI/源码契约回归，
// 防止旧压缩模型配置面板、旧 fold 调用或旧 sid 门控以静态/行为方式重新溜回来。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const plugin = readFileSync(join(root, 'web', 'contextinjector.mjs'), 'utf8')
const client = readFileSync(join(root, 'contextinjector-webui', 'lib', 'client.js'), 'utf8')
const host = readFileSync(join(root, 'contextinjector-webui', 'lib', 'index.mjs'), 'utf8')

test('① foldBody 不再调用 [A] 压缩，也不再有 no-mode 门控', () => {
assert.match(plugin, /const PLUGIN_VERSION = 'v\d+\.\d+\.\d+ \(/)
  assert.doesNotMatch(plugin, /applyCondense\(newRows/)
  assert.doesNotMatch(plugin, /const mode = condenseMode\(gate, ctrl, sid\)/)
  assert.doesNotMatch(plugin, /no-mode skip trigger/)
  assert.match(plugin, /const mode = 'off' \/\/ 历史 last-fold 字段兼容/)
  // 历史 last-fold 字段可读取，但不应再从压缩分支引用块内变量（旧事故回归）。
  const i = plugin.indexOf('persistLastFold({')
  assert.ok(i > 0, 'persistLastFold 调用必须存在')
  const block = plugin.slice(i, i + 4500)
  assert.doesNotMatch(block, /\bioc\./, 'last-fold 字面量不得引用块内 ioc')
})

test('② WebUI 不再渲染旧压缩模型/参数/提示词面板或单双档选项', () => {
  assert.doesNotMatch(client, /e\("div", \{ className: "ci-sech" \}, "\\u538B\\u7F29\\u5668\\u6A21\\u578B"/)
  assert.doesNotMatch(client, /saveMaxTokens\(/) // 旧函数定义可以删除；即便保留也不允许再有调用
  assert.doesNotMatch(client, /saveMinBytes\(/)
  assert.doesNotMatch(client, /savePrompts\(/)
  assert.doesNotMatch(client, /onProviderChange|onModelChange/)
  assert.doesNotMatch(client, /\["single", "单压缩"\]/)
  assert.doesNotMatch(client, /\["double", "双压缩"\]/)
  assert.doesNotMatch(client, /loadModels\(\); \/\/ v1\.8/)
  assert.match(client, /function curOwn\(id\) \{[\s\S]{0,600}data\.control\.sessions/)
  assert.doesNotMatch(client, /function curOwn\(id\) \{[\s\S]{0,600}data\.control\.sessionModes/)
})

test('③ host /config 忽略旧压缩字段，/session 把旧 single/double 规范化为 off', () => {
  assert.doesNotMatch(host, /args\?\.condenseMaxTokens|args\?\.condenseMinBytes|args\?\.prompts/)
  assert.doesNotMatch(host, /next\.condenseProvider|next\.condenseModel|next\.condense =/)
  assert.match(host, /canonical = mode === 'single' \|\| mode === 'double' \? 'off' : mode/)
  assert.match(host, /modes\[key\] = 'off'/)
  assert.match(host, /sendJson\(res, ok \? 200 : 500, \{ ok, sessionId: sid, mode: canonical, legacyMode, config: readControl\(\) \}\)/)
})
