import { setImmediate } from 'node:timers/promises'

// 可控时钟：让「扫描间隔 / 握手超时 / 心跳超时」在测试里瞬时推进。
export function createFakeClock(start = 0) {
  let now = start
  let nextId = 1
  const timers = new Map()

  function schedule(at, fn, every) {
    const id = nextId++
    timers.set(id, { at, fn, every })
    return id
  }

  return {
    now: () => now,
    setTimeout(fn, ms) {
      return schedule(now + ms, fn, 0)
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    setInterval(fn, ms) {
      return schedule(now + ms, fn, ms)
    },
    clearInterval(id) {
      timers.delete(id)
    },
    async advance(ms) {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)
        if (due.length === 0) break
        const [id, timer] = due[0]
        now = timer.at
        if (timer.every > 0) timer.at = now + timer.every
        else timers.delete(id)
        timer.fn()
        // 让串口和状态源的 Promise 回调跑完，再推进下一个定时器。
        await setImmediate()
      }
      now = target
      await setImmediate()
    },
    pending: () => timers.size,
  }
}

/** 假串口：记录写入的行，可主动注入数据或断开。 */
export function createFakeTransport({ path = 'COM9' } = {}) {
  const listeners = { data: [], close: [] }
  const written = []
  let closed = false

  return {
    path,
    written,
    writes() {
      return written.join('').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    },
    async write(line) {
      if (closed) throw new Error('port closed')
      written.push(line)
    },
    close() {
      if (closed) return
      closed = true
      for (const fn of listeners.close) fn()
    },
    onData(fn) {
      listeners.data.push(fn)
      return () => {
        listeners.data = listeners.data.filter((x) => x !== fn)
      }
    },
    onClose(fn) {
      listeners.close.push(fn)
      return () => {
        listeners.close = listeners.close.filter((x) => x !== fn)
      }
    },
    receive(line) {
      for (const fn of listeners.data) fn(line)
    },
    isClosed: () => closed,
  }
}
