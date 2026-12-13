import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'

import { createPipeLinks, pipePath } from '../lib/pipe.js'
import { createBridge, DEFAULT_CONFIG } from '../lib/bridge.js'
import { LineDecoder } from '../lib/protocol.js'

const HELLO = '{"v":1,"type":"hello","device":"stackchan","fw":"sim"}\n'

function connectWhenListening(path) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const socket = net.connect(path)
      socket.once('connect', () => resolve(socket))
      socket.once('error', (error) => {
        socket.destroy()
        if (left <= 0) reject(error)
        else setTimeout(() => attempt(left - 1), 30)
      })
    }
    attempt(40)
  })
}

test('模拟器在插件空窗期连上，也会被下一次 open 认领而不是断开', async () => {
  const name = `dsh-bamboo-early-${process.pid}`
  const pipe = createPipeLinks({ name, log: { warn() {} } })
  try {
    // 先把监听建起来（等同插件启动过一次扫描）。
    await pipe.listCandidates()
    // 这时没有人在等，模拟器先连上来。
    const socket = await connectWhenListening(pipe.path)
    assert.equal(socket.destroyed, false)

    // 下一次 open 应该直接把这个连接交出去。
    const transport = await pipe.open({ kind: 'pipe', path: pipe.path }, { timeoutMs: 500 })
    assert.equal(transport.isOpen(), true)
    transport.close()
    socket.destroy()
  } finally {
    pipe.close()
  }
})

test('命名管道路径按平台生成', () => {
  const path = pipePath('dsh-bamboo')
  if (process.platform === 'win32') assert.equal(path, '\\\\.\\pipe\\dsh-bamboo')
  else assert.match(path, /dsh-bamboo\.sock$/)
})

test('模拟机器人通过命名管道完成握手并收到状态', async () => {
  const name = `dsh-bamboo-test-${process.pid}`
  const pipe = createPipeLinks({ name, log: { warn() {} } })
  const sources = [{ sessionId: 's1', running: false, pendingInput: [], seq: 1 }]
  const clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  }

  const bridge = createBridge({
    links: {
      async listCandidates() {
        return pipe.listCandidates()
      },
      async open(candidate) {
        return pipe.open(candidate, { timeoutMs: 2000 })
      },
    },
    source: { async read() { return sources[0] } },
    clock,
    config: { ...DEFAULT_CONFIG, scanIntervalMs: 20, handshakeTimeoutMs: 2000 },
    onStatus() {},
  })

  bridge.start()
  const socket = await connectWhenListening(pipe.path)
  socket.setEncoding('utf8')

  const received = []
  const decoder = new LineDecoder()
  socket.on('data', (chunk) => {
    for (const frame of decoder.push(chunk)) {
      received.push(frame)
      if (frame.type === 'hello') socket.write(HELLO)
      if (frame.type === 'ping') socket.write('{"v":1,"type":"pong"}\n')
    }
  })

  try {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const types = received.map((frame) => frame.type)
    assert.equal(types[0], 'hello')
    assert.equal(types.includes('hello-ack'), true, `收到 ${types.join(',')}`)
    assert.equal(types.includes('state'), true, `收到 ${types.join(',')}`)
    const state = received.find((frame) => frame.type === 'state')
    assert.equal(state.phase, 'idle')
    assert.equal(state.sessionId, 's1')
    assert.equal(bridge.getStatus().kind, 'connected')
  } finally {
    socket.destroy()
    bridge.stop()
    pipe.close()
  }
})
