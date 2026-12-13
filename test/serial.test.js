import test from 'node:test'
import assert from 'node:assert/strict'

import { createSerialLinks, pickSerialCandidates, createBindingDriver, normalizeSerialError } from '../lib/serial.js'

test('候选端口只保留 USB 串口芯片和无厂商信息的端口', () => {
  const candidates = pickSerialCandidates([
    { path: 'COM3', vendorId: '0403', productId: '6001' },
    { path: 'COM5', vendorId: '303A' },
    { path: 'COM7', vendorId: '8086' },
    { path: 'COM9' },
    { path: '' },
  ])
  assert.deepEqual(
    candidates.map((candidate) => candidate.path),
    ['COM3', 'COM5', 'COM9'],
  )
  assert.equal(candidates[0].kind, 'serial')
})

test('端口错误归一化成 EACCES / ENOENT', () => {
  assert.equal(normalizeSerialError(new Error('Opening COM3: Access denied')).code, 'EACCES')
  assert.equal(normalizeSerialError(new Error('File not found')).code, 'ENOENT')
  assert.equal(normalizeSerialError({ canceled: true, message: 'canceled' }).code, 'ECANCELED')
})

function fakeDriver(chunks) {
  const written = []
  let cursor = 0
  let closed = false
  return {
    written,
    async list() {
      return [{ path: 'COM9', vendorId: '303A' }]
    },
    async open() {
      return {
        async read(target, offset, length) {
          if (closed) throw Object.assign(new Error('端口已关闭'), { code: 'ECANCELED' })
          if (cursor >= chunks.length) {
            await new Promise((resolve) => setTimeout(resolve, 5))
            return 0
          }
          const chunk = Buffer.from(chunks[cursor++], 'utf8')
          chunk.copy(target, offset, 0, Math.min(length, chunk.length))
          return Math.min(length, chunk.length)
        },
        async write(buffer) {
          written.push(buffer.toString('utf8'))
        },
        async close() {
          closed = true
        },
      }
    },
  }
}

test('读循环把字节切成行交给监听方', async () => {
  const driver = fakeDriver(['{"v":1,"type":"he', 'llo"}\n'])
  const links = createSerialLinks({ driver, log: { warn() {} } })
  const candidates = await links.listCandidates()
  assert.equal(candidates[0].path, 'COM9')

  const transport = await links.open(candidates[0])
  const received = []
  transport.onData((text) => received.push(text))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(received.join(''), '{"v":1,"type":"hello"}\n')
  await transport.write('ok\n')
  assert.deepEqual(driver.written, ['ok\n'])
  transport.close()
})

test('没有驱动时列出候选会抛专用错误，而不是静默返回空列表', async () => {
  const links = createSerialLinks({ driver: null, log: { warn() {} } })
  await assert.rejects(() => links.listCandidates(), (error) => error.code === 'DRIVER_MISSING')
  await assert.rejects(() => links.open({ path: 'COM9' }), /串口驱动不可用/)
})

test('N-API 绑定驱动把回调接口包成 Promise', async () => {
  const calls = []
  const binding = {
    list(cb) {
      calls.push('list')
      cb(null, [{ path: 'COM9', vendorId: '303A' }])
    },
    open(path, options, cb) {
      calls.push(['open', path, options.baudRate])
      cb(null, 7)
    },
    read(fd, buffer, offset, length, cb) {
      const data = Buffer.from('hi', 'utf8')
      data.copy(buffer, offset)
      cb(null, data.length)
    },
    write(fd, buffer, cb) {
      calls.push(['write', fd, buffer.toString('utf8')])
      cb(null)
    },
    close(fd, cb) {
      calls.push(['close', fd])
      cb(null)
    },
  }
  const driver = createBindingDriver(binding)
  assert.equal(driver.id, 'binding')
  assert.deepEqual(await driver.list(), [{ path: 'COM9', vendorId: '303A', productId: undefined, manufacturer: undefined, pnpId: undefined }])
  const handle = await driver.open('COM9', { baudRate: 115200 })
  const target = Buffer.alloc(8)
  assert.equal(await handle.read(target, 0, 8), 2)
  assert.equal(target.subarray(0, 2).toString('utf8'), 'hi')
  await handle.write(Buffer.from('x'))
  await handle.close()
  assert.deepEqual(calls.slice(1), [['open', 'COM9', 115200], ['write', 7, 'x'], ['close', 7]])
})

test('绑定报错会变成带 code 的 Error', async () => {
  const binding = {
    list(cb) {
      cb(Object.assign(new Error('Opening COM3: Access denied'), {}))
    },
  }
  const driver = createBindingDriver(binding)
  await assert.rejects(() => driver.list(), (error) => error.code === 'EACCES')
})
