// 0.1.45：WebUI 写接口的来源校验。DSH 0.3 用 `--host <LAN IP>` 绑定时，Host/Origin 是 LAN 地址，
// 旧守卫只认 127.0.0.1/localhost ⇒ 一切写操作 403 forbidden（读接口不校验，界面看着正常）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLocalOrigin, isLocalReadOrigin } from '../contextinjector-webui/lib/index.mjs'

const req = (headers) => ({ headers })

test('LAN 同源写请求放行（--host 192.168.31.193）', () => {
  assert.equal(isLocalOrigin(req({ host: '192.168.31.193:8080', origin: 'http://192.168.31.193:8080' })), true)
})

test('跨站 Origin 仍被拒（CSRF 防线不变）', () => {
  assert.equal(isLocalOrigin(req({ host: '192.168.31.193:8080', origin: 'http://evil.example' })), false)
  assert.equal(isLocalOrigin(req({ host: '192.168.31.193:8080', origin: 'http://192.168.31.193:9999' })), false)
  assert.equal(isLocalOrigin(req({ host: '192.168.31.193:8080', origin: 'null' })), false)
})

test('本机字面量保持原行为', () => {
  assert.equal(isLocalOrigin(req({ host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' })), true)
  assert.equal(isLocalOrigin(req({ host: 'localhost:8080', origin: 'http://localhost:8080' })), true)
  assert.equal(isLocalOrigin(req({ host: '127.0.0.1:8080' })), true)
  assert.equal(isLocalOrigin(req({ host: 'localhost' })), true)
})

test('无 Origin 时保持旧判定（LAN Host 裸请求不放行）', () => {
  assert.equal(isLocalOrigin(req({ host: '192.168.31.193:8080' })), false)
})

test('IPv6 本机回环放行', () => {
  assert.equal(isLocalOrigin(req({ host: '[::1]:8080', origin: 'http://[::1]:8080' })), true)
})

test('LAN 同源只读 GET（浏览器不带 Origin）且 Host=连接的本机地址时放行', () => {
  const get = (headers, localAddress) => ({ method: 'GET', headers, socket: { localAddress } })
  assert.equal(isLocalReadOrigin(get({ host: '192.168.31.193:8080' }, '192.168.31.193')), true)
  assert.equal(isLocalReadOrigin(get({ host: '[::1]:8080' }, '::1')), true)
  assert.equal(isLocalReadOrigin(get({ host: '127.0.0.1:8080' }, '127.0.0.1')), true)
})

test('只读 GET 的伪造 Host 仍拒绝（DNS rebinding）', () => {
  const get = (host, localAddress) => ({ method: 'GET', headers: { host }, socket: { localAddress } })
  assert.equal(isLocalReadOrigin(get('evil.example.com', '192.168.31.193')), false)
  assert.equal(isLocalReadOrigin(get('192.168.31.194:8080', '192.168.31.193')), false)
  assert.equal(isLocalReadOrigin(get('192.168.31.193:8080', undefined)), false)
})

test('只读 GET 带跨站 Origin 仍拒绝', () => {
  assert.equal(isLocalReadOrigin({ method: 'GET', headers: { host: '192.168.31.193:8080', origin: 'http://evil.example' }, socket: { localAddress: '192.168.31.193' } }), false)
})

test('LAN 写请求（POST）无 Origin 不被只读规则放行', () => {
  assert.equal(isLocalReadOrigin({ method: 'POST', headers: { host: '192.168.31.193:8080' }, socket: { localAddress: '192.168.31.193' } }), false)
})
