// 模拟机器人通道：Host 自己建命名管道，模拟器连上来就能跑完整条链路。
//
// 硬件到货前，这条通道让「会话状态 → 消息 → 设备端显示」可以先在真机上验证，

//
// Windows 命名管道在 Node 里就是一个路径 `\\.\pipe\<name>`；其它平台退回 Unix socket。

import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function pipePath(name) {
  if (process.platform === 'win32') return `\\\\.\\pipe\\${name}`
  return join(tmpdir(), `${name}.sock`)
}

/**
 * 创建一端可复用的管道监听：模拟器每次断开后，下一次连接仍然能接上。
 * `open()` 在客户端连上来（或超时）时 resolve，符合 links.open 的语义。
 */
export function createPipeLinks({ name = 'dsh-bamboo', log = console } = {}) {
  const path = pipePath(name)
  let server = null
  let waiting = null
  let pendingSocket = null
  /**
   * 早到的模拟器连接先留在这里，等下一次 open 认领。
   * 插件两次扫描之间有大约一个扫描间隔的空窗，模拟器正好在这时启动很常见；
   * 直接断开会让使用者以为「连上了又断」。
   */
  let earlySocket = null

  function ensureServer() {
    if (server !== null) return server
    server = net.createServer((socket) => {
      socket.setEncoding('utf8')
      const consumer = waiting
      waiting = null
      if (consumer !== null) {
        consumer(socket)
        return
      }
      // 没有人在等：留一个最新的，把更早的顶掉（同一时刻只让一个模拟器驱动状态）。
      if (earlySocket !== null) {
        earlySocket.destroy()
      }
      earlySocket = socket
      socket.on('close', () => {
        if (earlySocket === socket) earlySocket = null
      })
    })
    server.on('error', (error) => {
      log.warn?.('dsh-bamboo: 模拟通道错误', error?.message ?? error)
    })
    server.listen(path)
    return server
  }

  function waitForClient(timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting = null
        reject(new Error('等待模拟机器人连接超时'))
      }, timeoutMs)
      waiting = (socket) => {
        clearTimeout(timer)
        resolve(socket)
      }
      // 已经连上、还没被认领的模拟器：直接交出去，不必再等。
      if (earlySocket !== null) {
        const socket = earlySocket
        earlySocket = null
        clearTimeout(timer)
        waiting = null
        resolve(socket)
      }
    })
  }

  function wrap(socket) {
    const dataListeners = new Set()
    const closeListeners = new Set()
    let closed = false
    const handleClose = () => {
      if (closed) return
      closed = true
      for (const listener of closeListeners) listener()
    }
    socket.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      for (const listener of dataListeners) listener(text)
    })
    socket.on('close', handleClose)
    socket.on('error', () => handleClose())
    return {
      path,
      onData(listener) {
        dataListeners.add(listener)
        return () => dataListeners.delete(listener)
      },
      onClose(listener) {
        closeListeners.add(listener)
        return () => closeListeners.delete(listener)
      },
      async write(line) {
        if (closed) throw new Error('模拟通道已关闭')
        await new Promise((resolve, reject) => {
          socket.write(line, (error) => (error ? reject(error) : resolve()))
        })
      },
      close() {
        if (closed) return
        socket.destroy()
        handleClose()
      },
      isOpen: () => !closed,
    }
  }

  return {
    path,
    async listCandidates() {
      ensureServer()
      return [{ kind: 'pipe', path, label: '模拟机器人（命名管道）' }]
    },
    async open(_candidate, { timeoutMs = 3000 } = {}) {
      ensureServer()
      const socket = await waitForClient(timeoutMs)
      pendingSocket = socket
      return wrap(socket)
    },
    close() {
      waiting = null
      earlySocket?.destroy()
      earlySocket = null
      pendingSocket?.destroy()
      pendingSocket = null
      if (server !== null) {
        try { server.close() } catch { /* 已关闭 */ }
        server = null
      }
    },
  }
}
