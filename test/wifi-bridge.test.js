import test from 'node:test'
import assert from 'node:assert/strict'
import { createBridge } from '../lib/bridge.js'
import { createFakeClock, createFakeTransport } from './support/fake-clock.js'

async function setup({ probe, read = async () => null, kind = 'serial' } = {}) {
  const clock = createFakeClock(Date.UTC(2026, 11, 20))
  const usb = createFakeTransport()
  const bridge = createBridge({
    clock,
    links: { listCandidates: async () => [{ path: usb.path, kind }], open: async () => usb },
    source: { read },
    readLocalTime: async () => ({ unixMs: clock.now(), utcOffsetMinutes: 480 }),
    wifi: {
      readIdentity: async () => ({ name: '0123456789abcdefabcd', key: Buffer.alloc(32, 7) }),
      readCurrentNetwork: async () => '当前网络',
      probe,
    },
  })
  const receive = frame => usb.receive(JSON.stringify({ v: 1, ...frame }) + '\n')
  bridge.start()
  await clock.advance(0)
  receive({ type: 'hello', device: 'stackchan', wifiSetup: true, bootId: 71 })
  await clock.advance(0)
  const reply = (request, fields) => receive({ type: request.type + '-ack', id: request.id, ...fields })
  const start = () => {
    const pending = bridge.configureWifi({ ssid: '当前网络', password: 'test-only' })
    void pending.catch(() => {})
    return { pending, async ready() {
      await clock.advance(0)
      const request = usb.writes().at(-1)
      assert.equal(request.type, 'wifi-start')
      reply(request, { result: 'ready', nonce: '0123456789abcdef' })
      await clock.advance(0)
    } }
  }
  return { bridge, clock, usb, receive, reply, start }
}

test('USB 扫描只返回网络名并将电脑当前网络排在首位', async () => {
  const { bridge, usb, reply } = await setup()
  const scan = bridge.scanWifi()
  const request = usb.writes().at(-1)
  assert.equal(request.type, 'wifi-scan')
  const names = ['其他网络', '当前网络'].map(ssid => Buffer.from(ssid).toString('hex'))
  reply(request, { result: 'ok', names })
  assert.deepEqual(await scan, { networks: ['当前网络', '其他网络'], current: '当前网络' })
})

test('真实 DSH 无任务时发无线当地时间和空闲快照，设备确认前 USB 不保存', async () => {
  let acknowledge
  const probe = async ({ readMessages, id, nonce }) => {
    const messages = await readMessages()
    assert.deepEqual(messages[0], { v: 1, type: 'clock-sync', unixMs: Date.UTC(2026, 11, 20), utcOffsetMinutes: 480 })
    assert.deepEqual(messages[1], { v: 1, type: 'state', sessionId: null, phase: 'idle', pending: null, seq: 0, probe: id, nonce })
    return new Promise(resolve => { acknowledge = resolve })
  }
  const { bridge, clock, usb, receive, reply, start } = await setup({ probe })
  const { pending, ready } = start()
  await ready()
  receive({ type: 'pong' })
  assert.equal(usb.writes().some(f => f.type === 'wifi-save'), false)
  acknowledge('0123456789abcdea')
  await clock.advance(0)
  const save = usb.writes().at(-1)
  assert.equal(save.type, 'wifi-save')
  assert.equal(save.proof, '0123456789abcdea')
  assert.equal(bridge.getStatus().wifiNetwork, null)
  reply(save, { result: 'saved' })
  await pending
  assert.equal(bridge.getStatus().wifiNetwork, '当前网络')
})

test('无线超时会取消 USB 事务，原配置仍在且可重试', async () => {
  const attempts = []
  const { bridge, clock, receive, usb, start } = await setup({
    probe: async ({ signal }) => {
      attempts.push(signal)
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    },
  })
  receive({ type: 'hello', device: 'stackchan', wifiSetup: true, bootId: 72, networkHex: '6f6c64' })
  await clock.advance(0)
  const { pending, ready } = start()
  await ready()
  for (let elapsed = 0; elapsed < 38000; elapsed += 4000) {
    receive({ type: 'pong' })
    await clock.advance(Math.min(4000, 38000 - elapsed))
  }
  await assert.rejects(pending, /超时/)
  assert.equal(attempts[0].aborted, true)
  assert.equal(usb.writes().filter(frame => frame.type === 'wifi-abort').length, 1)
  assert.equal(usb.writes().some(frame => frame.type === 'wifi-save'), false)
  assert.equal(bridge.getStatus().wifiNetwork, 'old')
  const retry = start()
  await retry.ready()
  assert.equal(attempts.length, 2)
  usb.close()
  await assert.rejects(retry.pending, /断开/)
})

test('拔线后到达的无线确认无法触发保存', async () => {
  let confirm
  const { clock, usb, start } = await setup({
    probe: async () => new Promise(resolve => { confirm = resolve }),
  })
  const { pending, ready } = start()
  await ready()
  usb.close()
  confirm('0123456789abcdea')
  await clock.advance(0)
  await assert.rejects(pending, /断开/)
  assert.equal(usb.writes().some(frame => frame.type === 'wifi-save'), false)
})

test('DSH 读取失败无法作为空闲状态证明，USB 仍可继续使用', async () => {
  const { bridge, clock, usb, receive, start } = await setup({
    read: async () => ({ error: 'unavailable' }),
    probe: async ({ readMessages }) => { await readMessages() },
  })
  const { pending, ready } = start()
  await ready()
  await assert.rejects(pending, /读不到/)
  assert.equal(usb.writes().some(frame => frame.type === 'wifi-save'), false)
  receive({ type: 'pong' })
  await clock.advance(5000)
  assert.equal(usb.writes().at(-1).type, 'ping')
  assert.equal(bridge.getStatus().kind, 'connected')
})

test('模拟通道不会收到配网凭据', async () => {
  const { bridge, usb } = await setup({ kind: 'pipe' })
  await assert.rejects(bridge.configureWifi({ ssid: 'test', password: 'test-only' }), /USB/)
  assert.equal(usb.writes().some(frame => frame.type === 'wifi-start'), false)
})
