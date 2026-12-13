// 把一次会话快照折叠成「屏幕该显示什么」以及「还要额外发哪条一次性消息」。
//
// 纯函数，没有定时器、没有 IO，因此 Host 的事件回调和轮询器可以共用同一条规则，
// 测试也只需要构造快照对象。
//
// 核心规则
//   - 等待输入优先于运行中；
//   - 只有运行标记时显示通用工作中；
//   - 同一会话从「有任务」回到「空闲」时播放一次收工；
//   - 首次读到空闲、持续空闲、切换会话、重连都不补播旧收工。

import { PENDING_PRIORITY, makeEventMessage, makeStateMessage } from './protocol.js'

export function initialState() {
  return Object.freeze({
    sessionId: null,
    phase: null,
    pending: null,
    /** 上一轮是否有任务在跑，用来判断「转空闲」而不是「一直空闲」。 */
    busy: false,
    seq: 0,
  })
}

function phaseOf(snapshot) {
  const wanted = Array.isArray(snapshot.pendingInput) ? snapshot.pendingInput : []
  const pending = PENDING_PRIORITY.find((kind) => wanted.includes(kind))
  if (pending !== undefined) return { phase: 'waiting', pending }
  const unknown = wanted.find((kind) => typeof kind === 'string')
  if (unknown !== undefined) return { phase: 'waiting', pending: 'other' }
  if (snapshot.running === true) return { phase: 'working', pending: null }
  return { phase: 'idle', pending: null }
}

/**
 * @param {ReturnType<typeof initialState>} state
 * @param {null | { sessionId?: string, running?: boolean, pendingInput?: string[], seq?: number, reconnect?: boolean, error?: string }} snapshot
 */
export function reduce(state, snapshot) {
  // 轮询失败：保留屏幕上已知的内容，避免网络抖动把表情打回空闲。
  if (snapshot !== null && typeof snapshot === 'object' && 'error' in snapshot) {
    return { state, messages: [] }
  }

  // 会话消失：回到空闲并重新同步，不把「找不到会话」当成一轮结束。
  if (snapshot === null) {
    if (state.sessionId === null && state.phase === 'idle') return { state, messages: [] }
    const next = Object.freeze({
      sessionId: null,
      phase: 'idle',
      pending: null,
      busy: false,
      seq: state.seq,
    })
    return {
      state: next,
      messages: [makeStateMessage({ phase: 'idle', pending: null, sessionId: null, seq: 0 })],
    }
  }

  const sessionId = typeof snapshot.sessionId === 'string' ? snapshot.sessionId : state.sessionId
  const seq = Number.isFinite(snapshot.seq) ? snapshot.seq : 0
  const { phase, pending } = phaseOf(snapshot)

  // 换了一个会话：以新会话的快照为起点，不继承上一个会话的「正在跑」。
  const switched = sessionId !== state.sessionId
  const previousBusy = switched ? false : state.busy
  const busy = phase !== 'idle'

  const messages = []
  const changed = state.phase !== phase || state.pending !== pending || state.sessionId !== sessionId

  if (changed) {
    messages.push(makeStateMessage({ phase, pending, sessionId, seq }))
  }

  // 收工只在「有任务 → 空闲」且不是重连时播放一次；重连的基线由 Host 重置。
  const finished = previousBusy && phase === 'idle' && !switched && snapshot.reconnect !== true
  if (finished) {
    messages.push(makeEventMessage({ event: 'turn-end', id: `${sessionId}:${seq}` }))
  }

  if (messages.length === 0) return { state, messages }

  return {
    state: Object.freeze({ sessionId, phase, pending, busy, seq }),
    messages,
  }
}


