// 从本机 DSH 读出「机器人该显示什么」。
//
// 只用已经查证过的只读接口：`ctx.sessionController.list()` / `.state()` 拿与 REST
// `session/list`、`session/state` 完全一致的被动数据（cursor / active / running / queue /
// pendingInput）。插件不写会话、不触发恢复，也不订阅工具级事件。

/** 后端不认识的状态查询错误，统一收敛成给使用者看的文案。 */
export function describeStateError(error) {
  const code = error?.code
  if (code === 'session/not-found') return '会话不存在（可能已被归档）'
  if (code === 'session/agent-busy') return '会话正被其它操作占用'
  if (code === 'gateway/cancelled') return '读取被取消'
  return error?.message ?? String(error)
}

/**
 * 把 Host 的被动状态压成协议需要的形状。
 * `cursor` 用作 seq，这样「收工」的 id 在同一会话里稳定可去重。
 */
export function toSnapshot(sessionId, state) {
  return {
    sessionId,
    running: state?.running === true,
    pendingInput: Array.isArray(state?.pendingInput) ? state.pendingInput : [],
    seq: Number.isFinite(state?.cursor) ? state.cursor : 0,
  }
}

function controllerOf(ctx) {
  return ctx.get?.('sessionController') ?? ctx.sessionController
}

/**
 * @param {object} ctx Cordis 上下文
 * @param {object} options
 * @param {() => string | null} options.sessionId 当前观察的会话
 */
export function createDshSource(ctx, { sessionId, log = console }) {
  const listeners = new Set()

  function notify() {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // 订阅方自己的错误不影响其它订阅方。
      }
    }
  }

  // Agent 的运行状态一变就通知桥接层，省掉一次轮询等待。
  const offStatus = ctx.on('agent/status', () => notify())
  const offAdded = ctx.on('api-session/added', () => notify())

  return {
    async read(wanted = sessionId(), signal = new AbortController().signal) {
      if (wanted === null || wanted === undefined || wanted === '') return null

      const controller = controllerOf(ctx)
      if (controller === undefined || typeof controller.state !== 'function') {
        throw new Error('当前 DSH 版本没有 sessionController.state，无法读取会话状态')
      }

      try {
        const state = await controller.state({ sessionId: wanted }, signal)
        if (state === null || typeof state !== 'object') throw new Error('未收到 DSH 会话状态')
        return toSnapshot(wanted, state)
      } catch (error) {
        // 带上可读原因：设置页会原样显示，用户才分得清「没这个会话」和「读不到」。
        throw Object.assign(new Error(describeStateError(error)), { cause: error })
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    dispose() {
      listeners.clear()
      offStatus?.()
      offAdded?.()
    },
  }
}

/**
 * 列出可以观察的会话，供设置页选择。标题只取活会话上已折叠好的文本，
 * 不为了显示标题去恢复冷会话。
 */
export async function listObservableSessions(ctx, { signal = new AbortController().signal, requireFresh = false } = {}) {
  const controller = controllerOf(ctx)
  if (controller === undefined || typeof controller.list !== 'function') {
    if (requireFresh) throw new Error('当前 DSH 版本无法列出会话')
    return []
  }

  const page = await controller.list({}, signal)
  if (requireFresh && !Array.isArray(page?.items)) throw new Error('未收到 DSH 会话列表')
  const items = Array.isArray(page?.items) ? page.items : []
  const live = ctx.get?.('sessions')
  const titles = ctx.get?.('sessionTitle')

  return items
    .filter((item) => item?.agentAvailable !== false)
    .map((item) => {
      const session = live?.get?.(item.sessionId)
      let title = null
      if (session !== undefined && typeof titles?.get === 'function') {
        try {
          title = titles.get(session)?.title ?? null
        } catch {
          title = null
        }
      }
      return {
        sessionId: String(item.sessionId),
        title,
        running: item.running === true,
        blank: item.blank === true,
        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}
