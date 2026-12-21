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

async function run(t, { credentials = identity, reply = { v: 1, type: 'state-ack', probe: 5, nonce, proof } } = {}) {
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
      signal: AbortSignal.timeout(1500), readMessages: async () => messages }),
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
