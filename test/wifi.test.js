import test from 'node:test'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getWifiIdentity, verifyWifiState } from '../lib/wifi.js'

const identity = { name: '0123456789abcdefabcd', key: Buffer.alloc(32, 7) }
const nonce = '0123456789abcdef'
const proof = 'fedcba9876543210'
const messages = [
  { v: 1, type: 'clock-sync', unixMs: 1780000000000, utcOffsetMinutes: 480 },
  { v: 1, type: 'state', phase: 'idle', sessionId: null, pending: null, seq: 0, probe: 5, nonce },
]

async function run(t, {
  credentials = identity, reply = { v: 1, type: 'state-ack', probe: 5, nonce, proof },
  nodeExecutable, signal = AbortSignal.timeout(5000),
} = {}) {
  const accepted = []
  const received = []
  const server = tls.createServer({
    minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'PSK-AES128-GCM-SHA256',
    pskCallback: (_, name) => name === identity.name ? identity.key : null,
  }, socket => {
    accepted.push(true)
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    let buffer = ''
    socket.on('data', data => {
      buffer += data
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) received.push(JSON.parse(line))
      if (received.length === 2 && reply) socket.end(JSON.stringify(reply) + '\n')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const endpoint = { host: '127.0.0.1', port: server.address().port }
  return {
    accepted, received,
    result: verifyWifiState({ endpoint, identity: credentials, id: 5, nonce,
      signal, nodeExecutable, readMessages: async () => messages }),
  }
}

test('PSK TLS 双向握手后才发送 DSH 快照并等待匹配确认', async t => {
  const { result, accepted, received } = await run(t)
  assert.equal(await result, proof)
  assert.equal(accepted.length, 1)
  assert.deepEqual(received, messages)
})

test('错误 PSK 无法读取 DSH 状态', async t => {
  const { result, accepted, received } = await run(t, { credentials: { ...identity, key: Buffer.alloc(32, 9) } })
  await assert.rejects(result, /身份验证/)
  assert.deepEqual(accepted, [])
  assert.deepEqual(received, [])
})

test('指定独立 Node 不可执行时，配网验证停止且不发送 DSH 快照', async t => {
  const { result, accepted, received } = await run(t, {
    nodeExecutable: join(process.execPath, 'not-an-executable'),
  })
  await assert.rejects(result, /无法启动无线连接所需的 Node/)
  assert.deepEqual(accepted, [])
  assert.deepEqual(received, [])
})

const independentNode = process.env.BAMBOO_TEST_NODE ?? process.execPath

test('独立 Node 通过配对验证并转发 DSH 快照和设备确认', async t => {
  const { result, accepted, received } = await run(t, { nodeExecutable: independentNode })
  assert.equal(await result, proof)
  assert.equal(accepted.length, 1)
  assert.deepEqual(received, messages)
})

test('独立 Node 拒绝错误的配对密钥', async t => {
  const { result, accepted, received } = await run(t, {
    nodeExecutable: independentNode,
    credentials: { ...identity, key: Buffer.alloc(32, 9) },
  })
  await assert.rejects(result, /身份验证/)
  assert.deepEqual(accepted, [])
  assert.deepEqual(received, [])
})

test('停止等待设备确认会关闭独立 Node 建立的连接', async t => {
  const attempt = new AbortController()
  const { result, accepted, received } = await run(t, {
    nodeExecutable: independentNode,
    reply: null,
    signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(5000)]),
  })
  const deadline = Date.now() + 3000
  while (received.length < 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  attempt.abort(new Error('停止配网'))
  await assert.rejects(result, /停止配网/)
  assert.equal(accepted.length, 1)
  assert.deepEqual(received, messages)
})

test('无线端收到心跳或错误的确认后无法完成配网', async t => {
  const { result } = await run(t, { reply: { v: 1, type: 'pong', probe: 5, nonce, proof } })
  await assert.rejects(result, /无线状态/)
})

test('保留早期版本写入的配对身份文件', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bamboo-test-identity-'))
  const path = join(directory, 'wireless-identity')
  t.after(async () => {
    await unlink(path)
    await rmdir(directory)
  })
  await writeFile(path, identity.name + '\n' + identity.key.toString('hex') + '\n')
  assert.deepEqual(await getWifiIdentity(directory), identity)
  assert.deepEqual(await readdir(directory), ['wireless-identity'])
})

test('并发首次创建配对时只发布同一个完整身份', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bamboo-test-identity-'))
  const published = join(directory, 'wireless-identity')
  const path = join(published, 'identity')
  t.after(async () => {
    await unlink(path)
    await rmdir(published)
    await rmdir(directory)
  })
  const identities = await Promise.all(Array.from({ length: 12 }, () => getWifiIdentity(directory)))
  const [first] = identities
  for (const identity of identities) assert.deepEqual(identity, first)
  assert.deepEqual(await getWifiIdentity(directory), first)
  assert.deepEqual(await readdir(directory), ['wireless-identity'])
  assert.equal(await readFile(path, 'utf8'), first.name + '\n' + first.key.toString('hex') + '\n')
})
