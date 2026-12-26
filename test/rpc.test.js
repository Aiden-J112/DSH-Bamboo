import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

import { apply } from '../lib/index.js'
import { createRpcHandler } from '../lib/rpc.js'
import { toSnapshot, describeStateError } from '../lib/dsh-source.js'

function post(channel, endpoint, payload, rpcId = 'r1') {
  return new Request(`http://127.0.0.1:14258${channel}/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload }),
  })
}

test('插件 status RPC 不依赖 DSH 会话控制器', async () => {
  let handler
  let dispose
  let listCalls = 0
  const controller = { async list() { listCalls++; throw new Error('sessions unavailable') } }
  apply({
    get: name => name === 'sessionController' ? controller : undefined,
    on: () => () => {},
    webServer: { register: route => { handler = route.handler } },
    effect: fn => { dispose = fn() },
  }, { autoStart: false })
  try {
    const request = Readable.from([Buffer.from(JSON.stringify({
      type: 'client-request', rpcId: 'r1', method: 'status', payload: {},
    }))])
    request.url = '/dsh-bamboo/status'
    request.method = 'POST'
    request.headers = { host: 'localhost:14258', 'content-type': 'application/json' }
    const response = new EventEmitter()
    response.writeHead = () => {}
    const chunks = []
    response.write = chunk => { chunks.push(chunk); return true }
    response.end = () => {}
    await handler(request, response)
    const { result } = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(result.value.connection.kind, 'stopped')
    assert.equal(listCalls, 0)
  } finally {
    dispose()
  }
})

test('RPC 通道把端点转发给 handler 并包回 server-response', async () => {
  const calls = []
  const handler = createRpcHandler('/dsh-bamboo', async (endpoint, payload) => {
    calls.push([endpoint, payload])
    return { ok: true, value: { hello: 'world' } }
  })
  const response = await handler.fetch(post('/dsh-bamboo', 'status', {}))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.type, 'server-response')
  assert.equal(body.rpcId, 'r1')
  assert.deepEqual(body.result, { ok: true, value: { hello: 'world' } })
  assert.deepEqual(calls, [['status', {}]])
})

test('非 POST 或未知路径返回 404', async () => {
  const handler = createRpcHandler('/dsh-bamboo', async () => ({ ok: true }))
  const notPost = await handler.fetch(new Request('http://127.0.0.1:14258/dsh-bamboo/status', { method: 'GET' }))
  assert.equal(notPost.status, 404)
  const wrongPath = await handler.fetch(post('/other', 'status', {}))
  assert.equal(wrongPath.status, 404)
})

test('错误的 content-type 返回 415，非 JSON 返回 400', async () => {
  const handler = createRpcHandler('/dsh-bamboo', async () => ({ ok: true }))
  const wrongType = await handler.fetch(new Request('http://127.0.0.1:14258/dsh-bamboo/status', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'x',
  }))
  assert.equal(wrongType.status, 415)

  const badBody = await handler.fetch(new Request('http://127.0.0.1:14258/dsh-bamboo/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not json',
  }))
  assert.equal(badBody.status, 400)
})

test('method 与端点不一致时返回 bad-request 而不是执行', async () => {
  let called = false
  const handler = createRpcHandler('/dsh-bamboo', async () => {
    called = true
    return { ok: true }
  })
  const response = await handler.fetch(post('/dsh-bamboo', 'status', {}, 'r9'))
  assert.equal(called, true)
  const mismatch = await handler.fetch(new Request('http://127.0.0.1:14258/dsh-bamboo/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rpcId: 'r2', method: 'other' }),
  }))
  const body = await mismatch.json()
  assert.equal(body.result.ok, false)
  assert.equal(body.result.error.code, 'bad-request')
})

test('handler 抛错时返回 internal 错误而不是 500 空响应', async () => {
  const handler = createRpcHandler('/dsh-bamboo', async () => {
    throw new Error('boom')
  })
  const response = await handler.fetch(post('/dsh-bamboo', 'status', {}))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.result.ok, false)
  assert.equal(body.result.error.code, 'internal')
  assert.match(body.result.error.message, /boom/)
})

test('路径里出现 .. 不会被当成端点', async () => {
  const handler = createRpcHandler('/dsh-bamboo', async () => ({ ok: true }))
  const response = await handler.fetch(post('/dsh-bamboo', '..', {}))
  assert.equal(response.status, 404)
})

test('会话状态压缩成协议快照', () => {
  assert.deepEqual(
    toSnapshot('s1', { cursor: 42, active: true, running: true, queue: [], pendingInput: ['approval'] }),
    { sessionId: 's1', running: true, pendingInput: ['approval'], seq: 42 },
  )
  assert.deepEqual(toSnapshot('s1', null), { sessionId: 's1', running: false, pendingInput: [], seq: 0 })
})

test('已知的会话错误有中文提示', () => {
  assert.match(describeStateError({ code: 'session/not-found' }), /会话不存在/)
  assert.match(describeStateError({ code: 'session/agent-busy' }), /占用/)
  assert.equal(describeStateError({ message: 'other' }), 'other')
})
