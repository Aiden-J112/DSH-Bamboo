import test from 'node:test'
import assert from 'node:assert/strict'

import { reduce, initialState } from '../lib/reducer.js'

const snapshot = (overrides = {}) => ({
  sessionId: 'session-1',
  running: false,
  pendingInput: [],
  seq: 1,
  ...overrides,
})

test('首次读到空闲快照只发空闲状态，不播放收工', () => {
  const step = reduce(initialState(), snapshot())
  assert.deepEqual(step.messages.map((m) => m.type), ['state'])
  assert.equal(step.state.phase, 'idle')
  assert.equal(step.messages.some((m) => m.event === 'turn-end'), false)
})

test('没有选中的会话时，握手后仍同步一次空闲快照', () => {
  const first = reduce(initialState(), null)
  assert.deepEqual(first.messages, [
    { v: 1, type: 'state', sessionId: null, phase: 'idle', pending: null, seq: 0 },
  ])
  assert.deepEqual(reduce(first.state, null).messages, [])
})

test('持续空闲不重复发送任何消息', () => {
  const first = reduce(initialState(), snapshot())
  const second = reduce(first.state, snapshot({ seq: 2 }))
  assert.deepEqual(second.messages, [])
})

test('运行中发工作中，同一快照不重发', () => {
  const first = reduce(initialState(), snapshot({ running: true }))
  assert.deepEqual(first.messages.map((m) => m.type), ['state'])
  assert.equal(first.state.phase, 'working')
  const again = reduce(first.state, snapshot({ running: true, seq: 2 }))
  assert.deepEqual(again.messages, [])
  assert.equal(again.state, first.state)
})

test('等待输入优先于运行中', () => {
  const step = reduce(initialState(), snapshot({ running: true, pendingInput: ['approval'], seq: 3 }))
  assert.equal(step.state.phase, 'waiting')
  assert.equal(step.messages[0].phase, 'waiting')
  assert.equal(step.messages[0].pending, 'approval')
})

test('question 和 other 也映射到等待输入', () => {
  for (const kind of ['question', 'other']) {
    const step = reduce(initialState(), snapshot({ pendingInput: [kind] }))
    assert.equal(step.state.phase, 'waiting')
    assert.equal(step.messages[0].pending, kind)
  }
})

test('多种等待项时 approval 优先', () => {
  const step = reduce(
    initialState(),
    snapshot({ running: true, pendingInput: ['other', 'approval', 'question'] }),
  )
  assert.equal(step.messages[0].pending, 'approval')
})

test('从运行转空闲只播放一次收工，随后重复空闲不再播放', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const done = reduce(working.state, snapshot({ seq: 6 }))
  const events = done.messages.filter((m) => m.type === 'event')
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'turn-end')
  assert.equal(events[0].id, 'session-1:6')
  const after = reduce(done.state, snapshot({ seq: 7 }))
  assert.equal(after.messages.some((m) => m.type === 'event'), false)
})

test('状态消息先于收工事件，屏幕先回到空闲再播收工', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const done = reduce(working.state, snapshot({ seq: 6 }))
  assert.deepEqual(
    done.messages.map((m) => m.type),
    ['state', 'event'],
  )
})

test('运行中直接进入等待输入不算收工', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const waiting = reduce(working.state, snapshot({ running: true, pendingInput: ['approval'], seq: 6 }))
  assert.equal(waiting.messages.some((m) => m.event === 'turn-end'), false)
})

test('等待输入结束后继续保持工作中，不误报收工', () => {
  let step = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  step = reduce(step.state, snapshot({ running: true, pendingInput: ['approval'], seq: 6 }))
  step = reduce(step.state, snapshot({ running: true, seq: 7 }))
  assert.equal(step.messages.some((m) => m.event === 'turn-end'), false)
  assert.equal(step.state.phase, 'working')
})

test('等待输入回到空闲算收工，因为这一轮确实结束了', () => {
  let step = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  step = reduce(step.state, snapshot({ running: true, pendingInput: ['approval'], seq: 6 }))
  step = reduce(step.state, snapshot({ seq: 7 }))
  assert.equal(step.messages.filter((m) => m.type === 'event').length, 1)
})

test('重连时用当前快照重新对齐，不补播断线前的收工', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const reconnected = reduce(working.state, snapshot({ seq: 9, reconnect: true }))
  assert.equal(reconnected.messages.some((m) => m.event === 'turn-end'), false)
  assert.equal(reconnected.state.phase, 'idle')
})

test('重连后如果设备从工作中恢复，下一次结束仍然只播一次收工', () => {
  let step = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  step = reduce(step.state, snapshot({ seq: 6, reconnect: true }))
  assert.equal(step.messages.some((m) => m.event === 'turn-end'), false)
  step = reduce(step.state, snapshot({ running: true, seq: 7 }))
  step = reduce(step.state, snapshot({ seq: 8 }))
  assert.equal(step.messages.filter((m) => m.type === 'event').length, 1)
})

test('切换观察的会话时按新会话快照重新开始', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const other = reduce(working.state, snapshot({ sessionId: 'session-2', seq: 9 }))
  assert.equal(other.messages.some((m) => m.event === 'turn-end'), false)
  assert.equal(other.messages[0].sessionId, 'session-2')
})

test('会话消失时回到空闲且不误报收工', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const gone = reduce(working.state, null)
  assert.equal(gone.state.phase, 'idle')
  assert.equal(gone.state.sessionId, null)
  assert.equal(gone.messages.some((m) => m.event === 'turn-end'), false)
})

test('轮询失败不清空已知状态，避免闪烁', () => {
  const working = reduce(initialState(), snapshot({ running: true, seq: 5 }))
  const failed = reduce(working.state, { error: 'unreadable' })
  assert.deepEqual(failed.messages, [])
  assert.equal(failed.state.phase, 'working')
})

test('未知等待类型降级为 other', () => {
  const step = reduce(initialState(), snapshot({ pendingInput: ['mystery'] }))
  assert.equal(step.messages[0].pending, 'other')
})
