import test from 'node:test'
import assert from 'node:assert/strict'

import { createBridge, DEFAULT_CONFIG } from '../lib/bridge.js'
import { createFakeClock, createFakeTransport } from './support/fake-clock.js'

const HELLO = '{"v":1,"type":"hello","device":"stackchan","fw":"0.1.0"}\n'

test('多个候选端口时，握手超时的端口不会一直挡住后面的', async () => {
  const clock = createFakeClock()
  const opened = []
  const links = {
    async listCandidates() {
      return [{ path: 'COM3' }, { path: 'COM9' }]
    },
    async open(candidate) {
      const transport = createFakeTransport({ path: candidate.path })
      opened.push(transport)
      return transport
    },
  }
  const bridge = createBridge({
    links,
    source: { async read() { return { sessionId: 's1', running: false, pendingInput: [], seq: 1 } } },
    clock,
    config: { ...DEFAULT_CONFIG, scanIntervalMs: 1000 },
    onStatus() {},
  })

  bridge.start()
  await clock.advance(0)
  assert.equal(opened.length, 1)
  assert.equal(opened[0].path, 'COM3')

  // COM3 一直不回话：超时后应该换到 COM9，而不是再试一次 COM3。
  await clock.advance(DEFAULT_CONFIG.handshakeTimeoutMs + 1)
  await clock.advance(1000)
  assert.equal(opened.length, 2)
  assert.equal(opened[1].path, 'COM9')

  opened[1].receive(HELLO)
  await clock.advance(0)
  assert.equal(bridge.getStatus().kind, 'connected')

  bridge.stop()
})
