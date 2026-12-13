// 串口传输：优先用 node-serialport，否则用插件自带的 N-API 绑定。
//
// 两个驱动都实现同一组操作（list / open / read / write / close），
// 这样上层 bridge 只认识「一行一行的文本」，换驱动不影响逻辑。
//
// 自带绑定的原因：插件装在 profile 里，`import('serialport')` 未必解析得到；
// N-API 绑定跨 Node/Electron 版本 ABI 稳定，直接 require `.node` 就能用。

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

/** 常见 USB 串口芯片。ESP32-S3 裸板走原生 USB 时是 303A。 */
const USB_SERIAL_VIDS = new Set(['303A', '1A86', '10C4', '0403', '067B', '2E8A'])

/**
 * 把端口列表筛成「可能是这块板子」的候选。
 * 没有 vendorId 的端口保留：部分驱动不上报 VID，宁可多试一个也不能漏掉真板。
 */
export function pickSerialCandidates(ports, { includeUnknownVendor = true } = {}) {
  return (Array.isArray(ports) ? ports : [])
    .filter((port) => typeof port?.path === 'string' && port.path.length > 0)
    .filter((port) => {
      const vid = String(port.vendorId ?? '').toUpperCase()
      if (vid === '') return includeUnknownVendor
      return USB_SERIAL_VIDS.has(vid)
    })
    .map((port) => ({
      kind: 'serial',
      path: port.path,
      label: [port.manufacturer, port.friendlyName ?? port.pnpId].filter(Boolean).join(' ') || port.path,
      vendorId: port.vendorId ?? null,
      productId: port.productId ?? null,
    }))
}

/** 归一化不同驱动报出来的错误，让上层能区分「端口忙」和「其它失败」。 */
export function normalizeSerialError(error) {
  if (error === null || error === undefined) return new Error('未知串口错误')
  const message = String(error.message ?? error)
  const wrapped = new Error(message)
  if (/access (is )?denied|拒绝访问|\bbusy\b|被占用|permission/i.test(message)) wrapped.code = 'EACCES'
  else if (/file not found|cannot find|找不到/i.test(message)) wrapped.code = 'ENOENT'
  else if (error.canceled === true) wrapped.code = 'ECANCELED'
  return wrapped
}

function resolveVendoredBinding() {
  const candidates = [
    join(here, '..', 'vendor', 'serial-binding.node'),
    join(here, '..', 'vendor', `serial-binding-${process.platform}-${process.arch}.node`),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** 自带 N-API 绑定 → 统一驱动接口。 */
export function createBindingDriver(binding) {
  const call = (fn, ...args) => new Promise((resolve, reject) => {
    fn(...args, (error, value) => (error ? reject(normalizeSerialError(error)) : resolve(value)))
  })

  return {
    id: 'binding',
    async list() {
      const ports = await call(binding.list)
      return (Array.isArray(ports) ? ports : []).map((port) => ({
        path: port.path,
        vendorId: port.vendorId,
        productId: port.productId,
        manufacturer: port.manufacturer,
        pnpId: port.pnpId,
      }))
    },
    async open(path, options) {
      const fd = await call(binding.open, path, options)
      return {
        fd,
        async read(target, offset, length) {
          return call(binding.read, fd, target, offset, length)
        },
        async write(buffer) {
          await call(binding.write, fd, buffer)
        },
        async close() {
          await call(binding.close, fd)
        },
      }
    },
  }
}

/** node-serialport → 统一驱动接口。它自己是流式 API，这里包成按块读。 */
export function createSerialPortDriver(SerialPort) {
  return {
    id: 'serialport',
    async list() {
      return (await SerialPort.list()).map((port) => ({
        path: port.path,
        vendorId: port.vendorId,
        productId: port.productId,
        manufacturer: port.manufacturer,
        pnpId: port.pnpId,
      }))
    },
    async open(path, options) {
      const port = new SerialPort({ path, baudRate: options.baudRate, autoOpen: false })
      await new Promise((resolve, reject) => {
        port.open((error) => (error ? reject(normalizeSerialError(error)) : resolve()))
      })
      const chunks = []
      let waiter = null
      let failure = null
      port.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        waiter?.()
      })
      port.on('error', (error) => {
        failure = normalizeSerialError(error)
        waiter?.()
      })
      port.on('close', () => {
        failure = failure ?? Object.assign(new Error('端口已关闭'), { code: 'ECANCELED' })
        waiter?.()
      })
      return {
        fd: port,
        async read(target, offset, length) {
          for (;;) {
            if (chunks.length > 0) {
              const chunk = chunks.shift()
              const take = Math.min(length, chunk.length)
              chunk.copy(target, offset, 0, take)
              if (take < chunk.length) chunks.unshift(chunk.subarray(take))
              return take
            }
            if (failure !== null) throw failure
            await new Promise((resolve) => {
              waiter = resolve
            })
            waiter = null
          }
        },
        async write(buffer) {
          await new Promise((resolve, reject) => {
            port.write(buffer, (error) => (error ? reject(normalizeSerialError(error)) : resolve()))
          })
        },
        async close() {
          await new Promise((resolve) => port.close(() => resolve()))
        },
      }
    },
  }
}

/** 选出能用的驱动，返回 null 表示没有可用的串口驱动。 */
export function createDefaultDriver({ log = console } = {}) {
  const vendored = resolveVendoredBinding()
  if (vendored !== null) {
    try {
      return createBindingDriver(require(vendored))
    } catch (error) {
      log.warn?.('dsh-bamboo: 自带串口绑定加载失败', error?.message ?? error)
    }
  }
  try {
    // 只有宿主环境恰好装过 serialport 才走这条。
    const mod = require('serialport')
    const SerialPort = mod?.SerialPort ?? mod?.default?.SerialPort
    if (typeof SerialPort === 'function') return createSerialPortDriver(SerialPort)
  } catch {
    // 没有就算了，模拟通道仍然可用。
  }
  return null
}

const OPEN_OPTIONS = Object.freeze({
  lock: true,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  rtscts: false,
  xon: false,
  xoff: false,
  xany: false,
  hupcl: true,
})

/**
 * 建 links：listCandidates 只列真实串口；open 建一个「按块读、按行交」的传输。
 * 读循环是主动拉取式的，断开或 close 时安静退出。
 *
 * 没有可用的串口驱动时，listCandidates 会抛出明确错误，而不是静默返回空列表：
 * 上层才能把「驱动不可用」和「暂时没插设备」分开，设置页也才有话可说。
 */
export function createSerialLinks({ driver = createDefaultDriver(), baudRate = 115200, log = console } = {}) {
  return {
    driverId: driver?.id ?? null,
    async listCandidates() {
      if (driver === null) {
        throw Object.assign(new Error('串口驱动不可用（未找到可加载的串口模块）'), { code: 'DRIVER_MISSING' })
      }
      return pickSerialCandidates(await driver.list())
    },
    async open(candidate) {
      if (driver === null) throw Object.assign(new Error('串口驱动不可用'), { code: 'DRIVER_MISSING' })
      const handle = await driver.open(candidate.path, { baudRate, ...OPEN_OPTIONS })
      const dataListeners = new Set()
      const closeListeners = new Set()
      /** 监听方挂上之前读到的字节先存着：open 返回到 onData 注册之间不能丢数据。 */
      const pending = []
      let closed = false
      const buffer = Buffer.alloc(1024)

      const deliver = (text) => {
        if (dataListeners.size === 0) {
          pending.push(text)
          return
        }
        for (const listener of dataListeners) listener(text)
      }

      const finish = () => {
        if (closed) return
        closed = true
        for (const listener of closeListeners) listener()
      }

      const loop = (async () => {
        try {
          while (!closed) {
            const bytes = await handle.read(buffer, 0, buffer.length)
            if (closed) break
            if (bytes > 0) deliver(buffer.subarray(0, bytes).toString('utf8'))
          }
        } catch (error) {
          const normalized = normalizeSerialError(error)
          if (normalized.code !== 'ECANCELED' && !closed) {
            log.warn?.('dsh-bamboo: 串口读取中断', normalized.message)
          }
          finish()
        }
      })()

      return {
        path: candidate.path,
        onData(listener) {
          dataListeners.add(listener)
          while (pending.length > 0) listener(pending.shift())
          return () => dataListeners.delete(listener)
        },
        onClose(listener) {
          closeListeners.add(listener)
          return () => closeListeners.delete(listener)
        },
        async write(line) {
          if (closed) throw new Error('串口已关闭')
          await handle.write(Buffer.from(line, 'utf8'))
        },
        close() {
          if (closed) return
          closed = true
          void handle.close().catch(() => {})
          void loop
        },
        isOpen: () => !closed,
      }
    },
  }
}
