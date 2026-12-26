import test from 'node:test'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { mountSettingsCard } from './support/settings-card.js'
import assert from 'node:assert/strict'

import { createBridge, DEFAULT_CONFIG } from '../lib/bridge.js'
import { createFakeClock, createFakeTransport } from './support/fake-clock.js'

const HELLO = '{"v":1,"type":"hello","device":"stackchan","fw":"0.1.0"}\n'
const PONG = '{"v":1,"type":"pong"}\n'

function sourceOf(...snapshots) {
  const queue = [...snapshots]
  return {
    reads: 0,
    read() {
      this.reads += 1
      return Promise.resolve(queue.length > 0 ? queue.shift() : snapshots[snapshots.length - 1] ?? null)
    },
    subscribe() {
      return () => {}
    },
  }
}

function setup({ ports = ['COM9'], kind = 'serial', snapshots = [{ sessionId: 's1', running: false, pendingInput: [], seq: 1 }], config = {}, start = 0, readLocalTime } = {}) {
  const clock = createFakeClock(start)
  const opened = []
  const links = {
    async listCandidates() {
      return ports.map((path) => ({ path, kind }))
    },
    async open(candidate) {
      const transport = createFakeTransport({ path: candidate.path })
      opened.push(transport)
      return transport
    },
  }
  const source = sourceOf(...snapshots)
  const statuses = []
  const bridge = createBridge({
    links,
    source,
    clock,
    readLocalTime,
    config: { ...DEFAULT_CONFIG, ...config },
    onStatus: (status) => statuses.push(status),
  })
  return { bridge, clock, opened, source, statuses }
}

const panelHello = JSON.stringify({ ...JSON.parse(HELLO), brightness: 1, bootId: 42 }) + '\n'
test('亮度仅在 USB 设备匹配确认后更新，拒绝非法值和并发写入', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  const usb = opened[0]
  usb.receive(panelHello)
  await clock.advance(0)
  await assert.rejects(bridge.setBrightness(3))
  const saved = bridge.setBrightness(2)
  const cmd = usb.writes().at(-1)
  assert.equal(cmd.type, 'brightness')
  await assert.rejects(bridge.setBrightness(0))
  const ack = { v: 1, type: 'brightness-ack', level: 2 }
  usb.receive(JSON.stringify({ ...ack, id: cmd.id + 1 }) + '\n')
  assert.equal(bridge.getStatus().brightness, 1)
  usb.receive(JSON.stringify({ ...ack, id: cmd.id }) + '\n')
  await saved
  assert.equal(bridge.getStatus().brightness, 2)
  const failed = assert.rejects(bridge.setBrightness(0), /未确认/)
  await clock.advance(3000)
  await failed
  assert.equal(bridge.getStatus().brightness, 2)
  const interrupted = assert.rejects(bridge.setBrightness(1), /断开/)
  usb.close()
  await interrupted
})

test('模拟端不能写亮度', async () => {
  const { bridge, clock, opened } = setup({ kind: 'pipe' })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(panelHello)
  await clock.advance(0)
  await assert.rejects(bridge.setBrightness(2))
})

test('启动后扫描候选端口并发送握手探测', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  assert.equal(opened.length, 1)
  assert.deepEqual(opened[0].writes()[0], { v: 1, type: 'hello' })
})

test('没有 Agent 会话时，握手也会校时并同步空闲快照', async (t) => {
  const originalZone = process.env.TZ
  t.after(() => {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  })
  process.env.TZ = 'Asia/Kathmandu'
  const start = Date.parse('2026-12-31T20:15:00.123Z')
  const { bridge, clock, opened } = setup({ snapshots: [null], start })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  const messages = opened[0].writes()
  assert.deepEqual(messages[0], { v: 1, type: 'hello' })
  assert.equal(messages[1].type, 'hello-ack')
  assert.deepEqual(messages[2], { v: 1, type: 'clock-sync', unixMs: start, utcOffsetMinutes: 345 })
  assert.deepEqual(opened[0].written[1].trimEnd().split('\n').map(JSON.parse), messages.slice(1, 3))
  assert.equal(messages[3].type, 'state')
  assert.equal(messages[3].phase, 'idle')
  assert.equal(bridge.getStatus().kind, 'connected')
})

test('握手成功后状态变化立即推送', async () => {
  const { bridge, clock, opened } = setup({
    snapshots: [
      { sessionId: 's1', running: false, pendingInput: [], seq: 1 },
      { sessionId: 's1', running: true, pendingInput: [], seq: 2 },
    ],
  })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  await clock.advance(1000)
  const states = opened[0].writes().filter((m) => m.type === 'state')
  assert.equal(states.at(-1).phase, 'working')
})

test('版本不兼容时报告具体原因并关闭端口', async () => {
  const { bridge, clock, opened, statuses } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive('{"v":2,"type":"hello","device":"stackchan"}\n')
  await clock.advance(0)
  assert.equal(opened[0].isClosed(), true)
  assert.deepEqual(opened[0].writes().map((message) => message.type), ['hello'])
  assert.equal(bridge.getStatus().kind, 'incompatible')
  assert.match(bridge.getStatus().message, /2/)
  assert.ok(statuses.length > 0)
})

test('不认识的设备不会被当成机器人', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive('{"v":1,"type":"hello","device":"printer"}\n')
  await clock.advance(0)
  assert.equal(opened[0].isClosed(), true)
  assert.deepEqual(opened[0].writes().map((message) => message.type), ['hello'])
  assert.notEqual(bridge.getStatus().kind, 'connected')
})

test('端口被占用时报 busy，并记录路径', async () => {
  const clock = createFakeClock()
  const busy = Object.assign(new Error('Access denied'), { code: 'EACCES' })
  const bridge = createBridge({
    links: {
      async listCandidates() { return [{ path: 'COM9' }] },
      async open() { throw busy },
    },
    source: sourceOf({ sessionId: 's1', running: false, pendingInput: [], seq: 1 }),
    clock,
    config: DEFAULT_CONFIG,
    onStatus() {},
  })
  bridge.start()
  await clock.advance(0)
  assert.equal(bridge.getStatus().kind, 'busy')
  assert.equal(bridge.getStatus().path, 'COM9')
})

test('握手超时会关掉端口并重新扫描', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  assert.equal(opened.length, 1)
  await clock.advance(DEFAULT_CONFIG.handshakeTimeoutMs + 1)
  assert.equal(opened[0].isClosed(), true)
  await clock.advance(DEFAULT_CONFIG.scanIntervalMs)
  assert.equal(opened.length, 2)
})

test('拔线后回到扫描，重连时重新校时并同步快照，不补播收工', async () => {
  const { bridge, clock, opened } = setup({
    snapshots: [
      { sessionId: 's1', running: true, pendingInput: [], seq: 1 },
      { sessionId: 's1', running: false, pendingInput: [], seq: 2 },
    ],
  })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  opened[0].close()
  await clock.advance(0)
  assert.equal(bridge.getStatus().kind, 'disconnected')
  await clock.advance(DEFAULT_CONFIG.scanIntervalMs)
  assert.equal(opened.length, 2)
  opened[1].receive(HELLO)
  await clock.advance(0)
  const messages = opened[1].writes()
  assert.deepEqual(messages.map((message) => message.type), ['hello', 'hello-ack', 'clock-sync', 'state'])
  assert.equal(messages[2].unixMs, clock.now())
  assert.equal(messages.filter((m) => m.type === 'event').length, 0)
  assert.equal(messages.at(-1).type, 'state')
  assert.equal(messages.at(-1).phase, 'idle')
})

test('设备主动重新握手时重发 ack、时间和快照', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive('{"v":1,"type":"hello","device":"stackchan","bootId":10}\n')
  await clock.advance(0)
  const before = opened[0].writes().length
  await clock.advance(200)
  opened[0].receive('{"v":1,"type":"hello","device":"stackchan","bootId":11}\n')
  await clock.advance(0)
  const after = opened[0].writes().slice(before)
  assert.deepEqual(after.map((message) => message.type), ['hello-ack', 'clock-sync', 'state'])
  assert.equal(after[1].unixMs, 200)
})

test('上电通知和探测响应属于同一次握手，只校时一次', async () => {
  const { bridge, clock, opened } = setup()
  const hello = '{"v":1,"type":"hello","device":"stackchan","bootId":27}\n'
  bridge.start()
  await clock.advance(0)
  opened[0].receive(hello + hello)
  await clock.advance(0)
  opened[0].receive(hello)
  await clock.advance(0)
  assert.deepEqual(opened[0].writes().map((message) => message.type), ['hello', 'hello-ack', 'clock-sync', 'state'])
})

test('握手和校时写入完成后才发送会话快照', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  const transport = opened[0]
  const write = transport.write
  let finishHandshake
  const pendingHandshake = new Promise((resolve) => { finishHandshake = resolve })
  transport.write = async (chunk) => {
    if (JSON.parse(chunk.split('\n')[0]).type === 'hello-ack') await pendingHandshake
    await write(chunk)
  }
  transport.receive(HELLO)
  await clock.advance(0)
  assert.deepEqual(transport.writes().map((message) => message.type), ['hello'])
  finishHandshake()
  await clock.advance(0)
  assert.deepEqual(transport.writes().map((message) => message.type), ['hello', 'hello-ack', 'clock-sync', 'state'])
})

test('不重启插件，重新握手也会读取新的系统时区', async () => {
  const unixMs = Date.parse('2026-12-31T20:00:00Z')
  let utcOffsetMinutes = 480
  const { bridge, clock, opened } = setup({
    readLocalTime: async () => ({ unixMs, utcOffsetMinutes }),
  })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  utcOffsetMinutes = -480
  opened[0].receive(HELLO)
  await clock.advance(0)
  const times = opened[0].writes().filter((message) => message.type === 'clock-sync')
  assert.deepEqual(times, [
    { v: 1, type: 'clock-sync', unixMs, utcOffsetMinutes: 480 },
    { v: 1, type: 'clock-sync', unixMs, utcOffsetMinutes: -480 },
  ])
})

test('空闲时定期发心跳，收到 pong 保持在线', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  const baseline = opened[0].writes().length
  await clock.advance(DEFAULT_CONFIG.pingIntervalMs)
  assert.deepEqual(opened[0].writes().slice(baseline).map((message) => message.type), ['ping'])
  opened[0].receive(PONG)
  await clock.advance(DEFAULT_CONFIG.pingIntervalMs)
  assert.equal(bridge.getStatus().kind, 'connected')
})

test('长时间收不到任何数据判定失联并重新扫描', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  assert.equal(bridge.getStatus().kind, 'connected')
  await clock.advance(DEFAULT_CONFIG.lostTimeoutMs + DEFAULT_CONFIG.pingIntervalMs + 1)
  assert.notEqual(bridge.getStatus().kind, 'connected')
  assert.equal(opened[0].isClosed(), true)
})

test('切换观察会话时用新会话快照重新对齐', async () => {
  const { bridge, clock, opened, source } = setup({
    snapshots: [
      { sessionId: 's1', running: true, pendingInput: [], seq: 1 },
      { sessionId: 's2', running: false, pendingInput: [], seq: 9 },
    ],
  })
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  await clock.advance(1000)
  bridge.setSession('s2')
  await clock.advance(1000)
  const states = opened[0].writes().filter((m) => m.type === 'state')
  assert.equal(states.at(-1).sessionId, 's2')
  assert.equal(states.at(-1).phase, 'idle')
  assert.equal(source.reads >= 2, true)
})

test('停止后关闭端口并清空定时器', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  bridge.stop()
  assert.equal(opened[0].isClosed(), true)
  assert.equal(clock.pending(), 0)
  assert.equal(bridge.getStatus().kind, 'stopped')
})

test('状态快照携带端口、设备和固件版本供界面显示', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  opened[0].receive(HELLO)
  await clock.advance(0)
  const status = bridge.getStatus()
  assert.equal(status.path, 'COM9')
  assert.equal(status.device, 'stackchan')
  assert.equal(status.fw, '0.1.0')
})

test('异步写入被拒绝时回到断线状态，而不是变成未处理的拒绝', async () => {
  const clock = createFakeClock()
  let transport = null
  const bridge = createBridge({
    links: {
      async listCandidates() { return [{ path: 'COM9' }] },
      async open() {
        transport = createFakeTransport({ path: 'COM9' })
        return transport
      },
    },
    source: { async read() { return { sessionId: 's1', running: false, pendingInput: [], seq: 1 } } },
    clock,
    config: DEFAULT_CONFIG,
    onStatus() {},
  })

  bridge.start()
  await clock.advance(0)
  transport.receive(HELLO)
  await clock.advance(0)

  // 让端口进入「写入必定失败」的状态，再推进心跳。
  const failing = { write: () => Promise.reject(new Error('device gone')) }
  transport.write = failing.write
  await clock.advance(DEFAULT_CONFIG.pingIntervalMs)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.notEqual(bridge.getStatus().kind, 'connected')
  bridge.stop()
})
test('写入失败时读回设备档位，纠正前一笔确认丢失后的设置显示', async () => {
  const { bridge, clock, opened } = setup()
  bridge.start()
  await clock.advance(0)
  const usb = opened[0]
  usb.receive(panelHello)
  await clock.advance(0)

  const unconfirmed = assert.rejects(bridge.setBrightness(2), /未确认/)
  await clock.advance(3000)
  await unconfirmed
  assert.equal(bridge.getStatus().brightness, 1)

  const failed = assert.rejects(bridge.setBrightness(0), /未保存/)
  const { id } = usb.writes().at(-1)
  usb.receive(JSON.stringify({ v: 1, type: 'brightness-ack', id, level: 2 }) + '\n')
  await failed
  assert.equal(bridge.getStatus().brightness, 2)
})

test('设备重启和 USB 重连后读回新握手的档位，忽略旧确认', async () => {
  const { bridge, clock, opened } = setup()
  const hello = (bootId, brightness) => JSON.stringify({ ...JSON.parse(HELLO), bootId, brightness }) + '\n'
  bridge.start()
  await clock.advance(0)
  const usb = opened[0]
  usb.receive(hello(1, 1))
  await clock.advance(0)
  assert.equal(bridge.getStatus().brightness, 1)

  const interrupted = assert.rejects(bridge.setBrightness(2), /重启/)
  const { id } = usb.writes().at(-1)
  const oldAck = JSON.stringify({ v: 1, type: 'brightness-ack', id, level: 2 }) + '\n'
  usb.receive(hello(2, 0))
  await interrupted
  await clock.advance(0)
  usb.receive(oldAck)
  assert.equal(bridge.getStatus().brightness, 0)

  usb.close()
  assert.equal(bridge.getStatus().brightness, null)
  await clock.advance(DEFAULT_CONFIG.scanIntervalMs)
  opened[1].receive(hello(2, 0))
  await clock.advance(0)
  usb.receive(oldAck)
  assert.equal(bridge.getStatus().brightness, 0)
})

const firmwareBatteryFrames = readFileSync(new URL('./fixtures/battery-pong.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n')

for (const kind of ['serial', 'wifi']) {
  test(`电量只显示当前有效读数，告警升级和恢复在 ${kind} 上遵循同一顺序`, async () => {
    const clock = createFakeClock()
    let device
    const open = () => (device = createFakeTransport())
    const bridge = createBridge({
      clock,
      links: { async listCandidates() { return kind === 'serial' ? [{ path: 'COM9', kind }] : [] }, open },
      wifi: kind === 'wifi' ? { connect: open } : undefined,
      source: sourceOf(null),
    })
    const hello = () => device.receive('{"v":1,"type":"hello","device":"stackchan","liveDsh":true,"bootId":42}\n')
    const [unknownFrame, diagnosticFrame, invalidFrame, lowFrame, criticalFrame, normalFrame] = firmwareBatteryFrames
    const pong = (frame = '{"v":1,"type":"pong"}') => device.receive(frame + '\n')
    const status = () => bridge.getStatus()
    const card = mountSettingsCard({
      call: async (_channel, endpoint) => ({
        ok: true,
        value: endpoint === 'status' ? { connection: status() } : { items: [] },
      }),
    })
    const cardText = async () => {
      card.refresh()
      await setImmediate()
      return card.render()
    }
    const alertCount = (rendered, alert) => rendered.split(alert).length - 1
    const low = { validity: 'valid', millivolts: 3550, bars: 1, alert: 'low' }
    const critical = { validity: 'valid', millivolts: 3400, bars: 1, alert: 'critical' }
    const normal = { validity: 'valid', millivolts: 4000, bars: 4, alert: 'normal' }
    const diagnostic = { validity: 'unknown', millivolts: 3780 }

    bridge.start()
    await clock.advance(500)
    hello()
    await clock.advance(0)
    assert.equal(status().battery, null)
    pong()
    assert.equal(status().battery, null)
    pong(unknownFrame)
    assert.equal(status().clockSynced, true)
    pong(diagnosticFrame)
    assert.deepEqual(status().battery, diagnostic)
    assert.equal(status().batteryNotice, null)
    const diagnosticCard = await cardText()
    assert.match(diagnosticCard, /诊断估算电压（待标定）.*3\.780 V/)
    assert.doesNotMatch(diagnosticCard, /邦布电量/)
    pong(invalidFrame)
    assert.equal(status().battery, null)
    assert.equal(status().batteryNotice, null)
    assert.doesNotMatch(await cardText(), /邦布电量|电池电压|诊断估算电压/)
    pong(lowFrame)
    assert.deepEqual(status().battery, low)
    const first = status().batteryNotice
    assert.equal(first.alert, 'low')
    const lowCard = await cardText()
    assert.match(lowCard, /1 \/ 4 格.*3\.550 V/)
    assert.equal(alertCount(lowCard, '电量偏低，请准备充电。'), 2)
    pong(lowFrame)
    assert.strictEqual(status().batteryNotice, first)
    assert.equal(await cardText(), lowCard)

    await clock.advance(5000)
    assert.equal(status().kind, 'connected')
    assert.equal(status().battery, null)
    assert.equal(status().batteryNotice, null)
    assert.doesNotMatch(await cardText(), /邦布电量|电量偏低/)
    pong(lowFrame)
    assert.deepEqual(status().battery, low)
    assert.equal(status().batteryNotice, null)
    device.close() // The device may shut Wi-Fi down before sending the critical reading.
    assert.equal(status().kind, 'disconnected')
    assert.equal(status().battery, null)
    assert.equal(status().batteryNotice, null)
    const disconnectedCard = await cardText()
    assert.match(disconnectedCard, /未连接/)
    assert.doesNotMatch(disconnectedCard, /邦布电量|电量极低/)

    await clock.advance(DEFAULT_CONFIG.scanIntervalMs)
    hello()
    await clock.advance(0)
    assert.equal(status().battery, null)
    pong(lowFrame)
    assert.deepEqual(status().battery, low)
    assert.equal(status().batteryNotice, null)
    assert.equal(alertCount(await cardText(), '电量偏低，请准备充电。'), 1)
    pong(criticalFrame)
    assert.deepEqual(status().battery, critical)
    assert.equal(status().batteryNotice.alert, 'critical')
    assert.ok(status().batteryNotice.id > first.id)
    const criticalCard = await cardText()
    assert.match(criticalCard, /1 \/ 4 格.*3\.400 V/)
    assert.equal(alertCount(criticalCard, '电量极低，请充电。'), 2)
    pong(normalFrame)
    assert.deepEqual(status().battery, normal)
    assert.equal(status().batteryNotice, null)
    const normalCard = await cardText()
    assert.match(normalCard, /4 \/ 4 格.*4\.000 V/)
    assert.doesNotMatch(normalCard, /电量偏低|电量极低/)
    pong(lowFrame)
    assert.equal(status().batteryNotice.alert, 'low')
    pong()
    assert.equal(status().battery, null)
    assert.equal(status().batteryNotice, null)
    bridge.stop()
  })
}

for (const kind of ['serial', 'wifi']) {
  test(`电量在 DSH 会话读取失败时仍从已连接的 ${kind} 更新`, async () => {
    const clock = createFakeClock()
    const device = createFakeTransport()
    const bridge = createBridge({
      clock,
      links: {
        listCandidates: async () => kind === 'serial' ? [{ path: device.path, kind }] : [],
        open: async () => device,
      },
      wifi: kind === 'wifi' ? { connect: async () => device } : undefined,
      source: { read: async () => ({ error: 'unavailable' }) },
    })
    bridge.start()
    await clock.advance(500)
    device.receive('{"v":1,"type":"hello","device":"stackchan","liveDsh":true,"usbSnapshotAck":true}\n')
    await clock.advance(0)
    assert.match(bridge.getStatus().message, /unavailable/)
    const battery = { validity: 'valid', millivolts: 3550, bars: 1, alert: 'low' }
    device.receive(JSON.stringify({ v: 1, type: 'pong', battery }) + '\n')
    assert.deepEqual(bridge.getStatus().battery, battery)
    await clock.advance(5000)
    assert.equal(bridge.getStatus().kind, 'connected')
    assert.equal(bridge.getStatus().battery, null)
    bridge.stop()
  })
}

for (const kind of ['serial', 'wifi']) {
  test(`单次电压读取使用当前 ${kind} 链路并与心跳读数分开`, async () => {
    const clock = createFakeClock()
    let device
    const open = () => (device = createFakeTransport())
    const bridge = createBridge({
      clock,
      links: { async listCandidates() { return kind === 'serial' ? [{ path: 'COM9', kind }] : [] }, open },
      wifi: kind === 'wifi' ? { connect: open } : undefined,
      source: sourceOf(null),
    })
    const receive = frame => device.receive(JSON.stringify({ v: 1, ...frame }) + '\n')
    const status = () => bridge.getStatus()
    bridge.start()
    await clock.advance(500)
    receive({ type: 'hello', device: 'stackchan', bootId: 42 })
    await clock.advance(0)
    await assert.rejects(bridge.readBattery(), /升级/)
    assert.equal(device.writes().some(frame => frame.type === 'battery-read'), false)
    receive({ type: 'hello', device: 'stackchan', bootId: 43, batteryRead: true })
    await clock.advance(0)
    assert.equal(status().batteryRead, true)

    const reading = bridge.readBattery()
    const command = device.writes().at(-1)
    assert.equal(command.type, 'battery-read')
    receive({ type: 'battery-read-ack', id: command.id + 1, millivolts: 4000 })
    assert.equal(status().batteryReading, null)
    receive({ type: 'battery-read-ack', id: command.id, millivolts: 3780 })
    await reading
    receive({ type: 'pong' })
    assert.deepEqual(status().batteryReading, { millivolts: 3780 })
    assert.equal(status().battery, null)

    const second = bridge.readBattery()
    receive({ type: 'battery-read-ack', id: device.writes().at(-1).id, millivolts: null })
    await second
    assert.deepEqual(status().batteryReading, { millivolts: null })
    const timedOut = assert.rejects(bridge.readBattery(), /未返回电压/)
    await clock.advance(3000)
    await timedOut
    const closing = assert.rejects(bridge.readBattery(), /断开/)
    device.close()
    await closing
    assert.equal(status().batteryReading, null)
  })
}
