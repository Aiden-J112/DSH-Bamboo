import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { Duplex } from 'node:stream'
import { getCiphers } from 'node:tls'
import { connectPsk, PSK_CIPHER } from './wifi-psk.js'

function bundledNode() {
  const resources = process.resourcesPath ?? join(dirname(process.execPath), 'resources')
  const roots = [
    process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR,
    process.env.DSH_PRIMARY_RUNTIME,
    process.env.DSH_BUNDLED_PRIMARY_RUNTIME,
    join(resources, 'runtime', 'primary-runtime'),
  ]
  return roots
    .filter(root => root && isAbsolute(root))
    .map(root => join(root, 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node'))
    .find(path => existsSync(path))
}

export function connectBamboo(endpoint, identity, signal, nodeExecutable) {
  signal.throwIfAborted()
  if (!nodeExecutable && getCiphers().includes(PSK_CIPHER.toLowerCase())) {
    return connectPsk(endpoint, identity, signal)
  }
  const execPath = nodeExecutable ?? bundledNode()
  if (!execPath) return Promise.reject(new Error('找不到无线连接所需的 DSH 内置 Node'))

  return new Promise((resolve, reject) => {
    const { NODE_OPTIONS, ...env } = process.env
    const child = fork(new URL('./wifi-psk-worker.js', import.meta.url), [], {
      execPath, execArgv: [], env, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
    })
    const socket = Duplex.from({ readable: child.stdout, writable: child.stdin })
    const close = error => {
      reject(error ?? new Error('设备关闭了无线连接'))
      socket.destroy(error)
    }
    const abort = () => close(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    socket.on('error', reject)
    socket.once('close', () => {
      signal.removeEventListener('abort', abort)
      child.kill()
    })
    const launchError = error => {
      if (error) close(new Error('无法启动无线连接所需的 Node'))
    }
    child.on('error', launchError)
    child.once('message', message => {
      if (message === 'connected') resolve(socket)
      else close(new Error('设备无线身份验证失败'))
    })
    child.once('close', code => {
      if (code === 0) {
        reject(new Error('设备关闭了无线连接'))
        // Keep any received bytes available to readers until stdout is drained.
        socket.once('end', () => socket.destroy())
        if (socket.readableEnded) socket.destroy()
      } else {
        close(new Error('设备无线连接已中断'))
      }
    })
    // Electron and bundled Node can use different V8 serialization versions.
    child.send({ endpoint, name: identity.name, keyHex: identity.key.toString('hex') }, launchError)
  })
}
