import test from 'node:test'
import assert from 'node:assert/strict'
import { createBridge } from '../lib/bridge.js'
import { createFakeClock, createFakeTransport } from './support/fake-clock.js'

const hello = (transport, extra = {}) => transport.receive(JSON.stringify({
  v: 1, type: 'hello', device: 'stackchan', fw: '0.5.0', bootId: 1, liveDsh: true, ...extra,
}) + '\n')

test('无线先同步当地时间和当前状态，再独立报告读取与链路存活', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 20))
  const wireless = createFakeTransport({ path: 'wireless' })
  let snapshot = { sessionId: 'agent', running: true, seq: 1 }
  const bridge = createBridge({
    clock,
    links: { listCandidates: async () => [] },
    source: { read: async () => snapshot },
    wifi: { connect: async () => wireless },
  })
  bridge.start()
  await clock.advance(0)
  hello(wireless)
  await clock.advance(0)
  assert.deepEqual(wireless.writes().map(frame => frame.type), ['hello-ack', 'clock-sync', 'state'])
  assert.equal(wireless.writes().at(-1).phase, 'working')

  await clock.advance(1999)
  assert.equal(wireless.writes().filter(frame => frame.type === 'ping').length, 0)
  assert.equal(wireless.writes().filter(frame => frame.type === 'state').length, 2)
  snapshot = { error: 'unavailable' }
  await clock.advance(1)
  assert.equal(wireless.writes().at(-1).type, 'ping')
  assert.equal(wireless.writes().filter(frame => frame.type === 'state').length, 2)
  wireless.receive('{"v":1,"type":"pong"}\n')
  await clock.advance(1)
  assert.equal(bridge.getStatus().transport, 'wifi')
  bridge.stop()
})

test('USB 探测不会抢占无线，握手接管和拔线恢复都只同步当前快照', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 20))
  const first = createFakeTransport({ path: 'before-usb' })
  const next = createFakeTransport({ path: 'after-usb' })
  const usb = createFakeTransport()
  let available = false
  let snapshot = { sessionId: 'agent', running: true, seq: 1 }
  const wireless = [first, next]
  const bridge = createBridge({
    clock,
    links: { listCandidates: async () => available ? [{ path: usb.path, kind: 'serial' }] : [], open: async () => usb },
    source: { read: async () => snapshot },
    wifi: { connect: async () => wireless.shift() },
  })
  bridge.start()
  await clock.advance(0)
  hello(first)
  await clock.advance(0)
  assert.equal(bridge.getStatus().transport, 'wifi')

  const low = { validity: 'valid', millivolts: 3550, bars: 1, alert: 'low' }
  const critical = { validity: 'valid', millivolts: 3400, bars: 1, alert: 'critical' }
  const pong = (transport, battery) => transport.receive(JSON.stringify({ v: 1, type: 'pong', battery }) + '\n')
  pong(first, low)
  assert.deepEqual(bridge.getStatus().battery, low)

  // A port may appear before the attached device sends a recognized hello.
  available = true
  await clock.advance(3000)
  assert.equal(first.isClosed(), false)
  assert.equal(bridge.getStatus().transport, 'wifi')
  snapshot = { error: 'temporarily unavailable' }
  hello(usb, { usbSnapshotAck: true })
  await clock.advance(0)
  assert.equal(bridge.getStatus().transport, 'wifi')
  assert.equal(first.isClosed(), false)
  assert.deepEqual(usb.writes().slice(-2).map(frame => frame.type), ['hello-ack', 'clock-sync'])
  pong(usb, critical)
  assert.deepEqual(bridge.getStatus().battery, low)

  snapshot = { sessionId: 'agent', running: false, seq: 2 }
  await clock.advance(1000)
  const stale = usb.writes().at(-1).usbSnapshot
  await clock.advance(1000)
  const latest = usb.writes().findLast(frame => frame.type === 'state')
  assert.match(latest.usbSnapshot, /^[a-f0-9]{32}$/)
  assert.notEqual(latest.usbSnapshot, stale)
  usb.receive(JSON.stringify({ v: 1, type: 'usb-snapshot-ack', usbSnapshot: stale }) + '\n')
  assert.equal(bridge.getStatus().transport, 'wifi')
  assert.equal(first.isClosed(), false)
  usb.receive(JSON.stringify({
    v: 1, type: 'usb-snapshot-ack', usbSnapshot: latest.usbSnapshot,
  }) + '\n')
  assert.equal(bridge.getStatus().transport, 'usb')
  assert.equal(first.isClosed(), true)
  assert.equal(bridge.getStatus().battery, null)
  pong(first, critical)
  assert.equal(bridge.getStatus().battery, null)
  pong(usb, low)
  assert.deepEqual(bridge.getStatus().battery, low)
  assert.equal(bridge.getStatus().batteryNotice, null)
  assert.equal(latest.phase, 'idle')
  assert.equal(usb.writes().some(frame => frame.type === 'event'), false)

  available = false
  usb.close()
  await clock.advance(0)
  hello(next)
  await clock.advance(0)
  assert.equal(bridge.getStatus().transport, 'wifi')
  assert.equal(next.writes().at(-1).phase, 'idle')
  assert.equal(next.writes().some(frame => frame.type === 'event'), false)
  bridge.stop()
  assert.equal(clock.pending(), 0)
})
