import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PROTOCOL_VERSION,
  MAX_LINE_BYTES,
  encodeMessage,
  LineDecoder,
  parseDeviceLine,
  isCompatibleHello,
  makeHelloAck,
  makeStateMessage,
  makeEventMessage,
  makePing,
} from '../lib/protocol.js'

test('encodes one JSON object per line', () => {
  const line = encodeMessage({ v: 1, type: 'ping', ts: 10 })
  assert.equal(line, '{"v":1,"type":"ping","ts":10}\n')
})

test('decodes several lines arriving in one chunk', () => {
  const decoder = new LineDecoder()
  const frames = decoder.push('{"v":1,"type":"ping"}\n{"v":1,"type":"pong"}\n')
  assert.deepEqual(
    frames.map((f) => f.type),
    ['ping', 'pong'],
  )
})

test('buffers a line split across chunks', () => {
  const decoder = new LineDecoder()
  assert.deepEqual(decoder.push('{"v":1,"ty'), [])
  const frames = decoder.push('pe":"ping"}\n')
  assert.equal(frames.length, 1)
  assert.equal(frames[0].type, 'ping')
})

test('a malformed line is reported and does not stop the stream', () => {
  const decoder = new LineDecoder()
  const frames = decoder.push('not json\n{"v":1,"type":"ping"}\n')
  assert.deepEqual(
    frames.map((f) => f.type ?? f.error),
    ['invalid-json', 'ping'],
  )
})

test('an oversized line is rejected and the buffer recovers', () => {
  const decoder = new LineDecoder({ maxLineBytes: 32 })
  const frames = decoder.push('x'.repeat(80))
  assert.equal(frames.length, 1)
  assert.equal(frames[0].error, 'line-too-long')
  const recovered = decoder.push('\n{"v":1,"type":"ping"}\n')
  assert.deepEqual(
    recovered.map((f) => f.type ?? f.error),
    ['ping'],
  )
})

test('the default line budget is one kilobyte', () => {
  assert.equal(MAX_LINE_BYTES, 1024)
})

test('hello must name the device and carry the current protocol version', () => {
  assert.equal(isCompatibleHello({ v: PROTOCOL_VERSION, type: 'hello', device: 'stackchan' }), true)
  assert.equal(isCompatibleHello({ v: 1, type: 'hello', device: 'other' }), false)
  assert.equal(isCompatibleHello({ v: 99, type: 'hello', device: 'stackchan' }), false)
  assert.equal(isCompatibleHello(undefined), false)
})

test('device parsing separates a bad envelope from a usable frame', () => {
  assert.deepEqual(parseDeviceLine(''), { ok: false, reason: 'empty' })
  assert.deepEqual(parseDeviceLine('{"type":"pong"}'), { ok: false, reason: 'missing-version' })
  assert.deepEqual(parseDeviceLine('{"v":2,"type":"pong"}'), { ok: false, reason: 'unsupported-version' })
  assert.deepEqual(parseDeviceLine('{"v":1,"type":"pong"}'), {
    ok: true,
    message: { v: 1, type: 'pong' },
  })
})

test('handshake ack advertises the plugin protocol and firmware slot', () => {
  const ack = makeHelloAck({ fw: '0.1.0', device: 'stackchan' })
  assert.equal(ack.type, 'hello-ack')
  assert.equal(ack.v, PROTOCOL_VERSION)
  assert.equal(ack.fw, '0.1.0')
  assert.equal(ack.device, 'stackchan')
})

test('a state message names exactly one phase and one pending kind', () => {
  const idle = makeStateMessage({ phase: 'idle', pending: null, sessionId: 'session-1', seq: 7 })
  assert.deepEqual(Object.keys(idle).sort(), ['pending', 'phase', 'seq', 'sessionId', 'type', 'v'])
  assert.equal(idle.type, 'state')
  assert.equal(idle.phase, 'idle')
  assert.equal(idle.pending, null)

  const waiting = makeStateMessage({ phase: 'waiting', pending: 'approval', sessionId: 'session-1', seq: 8 })
  assert.equal(waiting.phase, 'waiting')
  assert.equal(waiting.pending, 'approval')
})

test('a state message refuses phases and pending kinds outside the contract', () => {
  assert.throws(() => makeStateMessage({ phase: 'thinking', pending: null, sessionId: 's', seq: 1 }), /phase/)
  assert.throws(() => makeStateMessage({ phase: 'waiting', pending: 'coffee', sessionId: 's', seq: 1 }), /pending/)
})

test('turn-end events carry an id so a device can drop a replay', () => {
  const event = makeEventMessage({ event: 'turn-end', id: 'session-1:12' })
  assert.equal(event.type, 'event')
  assert.equal(event.event, 'turn-end')
  assert.equal(event.id, 'session-1:12')
  assert.equal(event.v, PROTOCOL_VERSION)
})

test('ping carries the host timestamp', () => {
  assert.deepEqual(makePing(1234), { v: PROTOCOL_VERSION, type: 'ping', ts: 1234 })
})
