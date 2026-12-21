import test from 'node:test'
import assert from 'node:assert/strict'

import { createSessionResolver } from '../lib/index.js'

/** 伪造一个只提供 ctx.on / ctx.get 的上下文，并让会话列表可控。 */
function makeCtx(sessionsRef) {
  return {
    on() {
      return () => {}
    },
    get(name) {
      if (name === 'sessionController') {
        return {
          async list() {
            return {
              items: sessionsRef.current.map((session) => ({
                sessionId: session.sessionId,
                running: session.running === true,
                blank: session.blank === true,
                updatedAt: session.updatedAt ?? 0,
                agentAvailable: true,
              })),
            }
          },
        }
      }
      return undefined
    },
  }
}

test('自动模式会盯住已经选中的会话，运行结束后也不换人', async () => {
  const sessions = {
    current: [
      { sessionId: 'a', running: true, updatedAt: 30 },
      { sessionId: 'b', running: false, updatedAt: 20 },
    ],
  }
  const resolver = createSessionResolver(makeCtx(sessions), {
    configured: () => '',
    manual: () => null,
    log: { warn() {} },
  })

  assert.equal(await resolver.current(), 'a')

  // 过了缓存时间，a 跑完了、b 仍是最近活跃：仍然盯 a，收工才不会丢。
  sessions.current = [
    { sessionId: 'a', running: false, updatedAt: 31 },
    { sessionId: 'b', running: false, updatedAt: 40 },
  ]
  await new Promise((resolve) => setTimeout(resolve, 0))
  resolver.invalidate()
  const realNow = Date.now
  Date.now = () => realNow() + 10_000
  try {
    assert.equal(await resolver.current(), 'a')
  } finally {
    Date.now = realNow
  }

  resolver.dispose()
})

test('盯住的会话消失后重新挑选', async () => {
  const sessions = {
    current: [{ sessionId: 'a', running: false, updatedAt: 30 }],
  }
  const resolver = createSessionResolver(makeCtx(sessions), {
    configured: () => '',
    manual: () => null,
    log: { warn() {} },
  })
  assert.equal(await resolver.current(), 'a')

  sessions.current = [
    { sessionId: 'b', running: true, updatedAt: 10 },
    { sessionId: 'c', running: false, updatedAt: 9 },
  ]
  resolver.invalidate()
  const realNow = Date.now
  Date.now = () => realNow() + 10_000
  try {
    assert.equal(await resolver.current(), 'b')
  } finally {
    Date.now = realNow
  }

  resolver.dispose()
})

test('手动选择优先于配置和自动', async () => {
  const sessions = { current: [{ sessionId: 'auto', running: true, updatedAt: 1 }] }
  let manual = 'chosen'
  const resolver = createSessionResolver(makeCtx(sessions), {
    configured: () => 'configured',
    manual: () => manual,
    log: { warn() {} },
  })
  assert.equal(await resolver.current(), 'chosen')
  manual = null
  assert.equal(await resolver.current(), 'configured')
  resolver.dispose()
})

test('旧会话空闲时转向新开工的会话，已观察到的轮次先完整读到结束', async () => {
  const sessions = { current: [{ sessionId: 'old', updatedAt: 1 }] }
  const resolver = createSessionResolver(makeCtx(sessions), {
    configured: () => '', manual: () => null,
  })
  try {
    assert.equal(await resolver.current(), 'old')
    sessions.current.push({ sessionId: 'task', running: true, updatedAt: 2 })
    resolver.invalidate()
    assert.equal(await resolver.current(), 'task')

    sessions.current[1].running = false
    sessions.current.push({ sessionId: 'next', running: true, updatedAt: 3 })
    resolver.invalidate()
    assert.equal(await resolver.current({ retain: 'task' }), 'task')
    resolver.invalidate()
    assert.equal(await resolver.current(), 'next')
  } finally {
    resolver.dispose()
  }
})

test('自动观察将读取失败与空列表区分，并保留上次选中会话供恢复', async () => {
  let controller
  const resolver = createSessionResolver({
    get: (name) => name === 'sessionController' ? controller : undefined,
  }, {
    configured: () => '', manual: () => null, log: { warn() {} },
  })
  try {
    await assert.rejects(resolver.current(), /无法列出会话/)
    controller = { list: async () => ({}) }
    await assert.rejects(resolver.current(), /未收到 DSH 会话列表/)
    controller.list = async () => ({ items: [] })
    assert.equal(await resolver.current(), null)
    controller.list = async () => ({ items: [{ sessionId: 'old', running: true }] })
    assert.equal(await resolver.current(), 'old')
    resolver.invalidate()
    controller.list = async () => { throw new Error('temporary failure') }
    await assert.rejects(resolver.current(), /temporary failure/)
    controller.list = async () => ({ items: [
      { sessionId: 'old', running: false },
      { sessionId: 'new', running: true },
    ] })
    assert.equal(await resolver.current({ retain: 'old' }), 'old')
  } finally {
    resolver.dispose()
  }
})
