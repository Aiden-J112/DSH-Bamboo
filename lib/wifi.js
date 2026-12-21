import dgram from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { connect } from 'node:tls'
import { mkdir, mkdtemp, readFile, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { LineDecoder, PROTOCOL_VERSION, encodeMessage } from './protocol.js'

const CIPHER = 'PSK-AES128-GCM-SHA256'
const IDENTITY = /^[a-f0-9]{20}$/
const MDNS_HOST = '224.0.0.251'
const MDNS_PORT = 5353

export async function getWifiIdentity(directory = join(process.env.LOCALAPPDATA ?? homedir(), '.dsh-bamboo')) {
  const filename = join(directory, 'wireless-identity')
  const decode = text => {
    const [name, hex] = text.trim().split('\n')
    if (!IDENTITY.test(name) || !/^[a-f0-9]{64}$/.test(hex ?? '')) throw new Error('配对身份文件无效')
    return { name, key: Buffer.from(hex, 'hex') }
  }
  async function load() {
    const identityPath = (await stat(filename)).isDirectory() ? join(filename, 'identity') : filename
    return decode(await readFile(identityPath, 'utf8'))
  }

  try {
    return await load()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const name = randomBytes(10).toString('hex')
  const key = randomBytes(32).toString('hex')
  const staging = await mkdtemp(join(directory, 'identity-'))
  const stagedFile = join(staging, 'identity')
  try {
    await writeFile(stagedFile, name + '\n' + key + '\n', { flag: 'wx', mode: 0o600, flush: true })
    try {
      // A populated directory is published atomically and cannot replace another identity.
      await rename(staging, filename)
    } catch (error) {
      return await load().catch(failure => { throw failure.code === 'ENOENT' ? error : failure })
    }
    return { name, key: Buffer.from(key, 'hex') }
  } finally {
    await unlink(stagedFile).catch(() => {})
    await rmdir(staging).catch(() => {})
  }
}

export async function getCurrentWifi() {
  if (process.platform !== 'win32') return null
  try {
    const { stdout } = await promisify(execFile)('cmd.exe',
      ['/d', '/c', 'chcp 65001 >nul & netsh wlan show interfaces'],
      { windowsHide: true, timeout: 2500 })
    return stdout.match(/^\s*SSID\s*:\s*(.*?)\s*$/mi)?.[1] ?? null
  } catch {
    return null
  }
}

function srvQuestion(name) {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(1, 4)
  const labels = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]))
  return Buffer.concat([header, ...labels, Buffer.from([0, 0, 33, 0, 1])])
}

// DNS names can refer back to earlier names via compression pointers.
function dnsName(packet, start) {
  let offset = start
  let end
  const labels = []
  for (let count = 0; count < 128; count++) {
    const length = packet.readUInt8(offset++)
    if (!length) return { name: labels.join('.').toLowerCase(), end: end ?? offset }
    if ((length & 0xc0) === 0xc0) {
      const pointer = ((length & 0x3f) << 8) + packet.readUInt8(offset++)
      if (pointer >= offset - 2) break
      end ??= offset
      offset = pointer
      continue
    }
    if (length > 63 || offset + length > packet.length) break
    labels.push(packet.toString('ascii', offset, offset + length))
    offset += length
  }
  throw new Error('invalid DNS name')
}

function srvPort(packet, name) {
  try {
    if ((packet.readUInt16BE(2) & 0xf80f) !== 0x8000) return 0
    let offset = 12
    for (let count = packet.readUInt16BE(4); count > 0; count--) {
      offset = dnsName(packet, offset).end + 4
    }
    for (let count = packet.readUInt16BE(6); count > 0; count--) {
      const record = dnsName(packet, offset)
      offset = record.end
      const type = packet.readUInt16BE(offset)
      const klass = packet.readUInt16BE(offset + 2) & 0x7fff
      const ttl = packet.readUInt32BE(offset + 4)
      const length = packet.readUInt16BE(offset + 8)
      offset += 10
      if (offset + length > packet.length) return 0
      if (record.name === name && type === 33 && klass === 1 && ttl && length >= 7) {
        return packet.readUInt16BE(offset + 4)
      }
      offset += length
    }
  } catch {
    // Ignore malformed or incomplete replies.
  }
  return 0
}

/** Query the paired instance on each IPv4 LAN. A reply is only an address hint. */
export function discoverBamboo(name, signal) {
  if (!IDENTITY.test(name)) throw new Error('配对身份无效')
  signal.throwIfAborted()
  const record = name + '._bamboo._tcp.local'
  const packet = srvQuestion(record)
  const addresses = Object.values(networkInterfaces()).flat()
    .filter(info => info.family === 'IPv4' && !info.internal).map(info => info.address)
  return new Promise((resolve, reject) => {
    if (!addresses.length) {
      reject(new Error('电脑没有可用的局域网地址'))
      return
    }
    const sockets = new Set()
    let timer
    const finish = (error, endpoint) => {
      clearInterval(timer)
      signal.removeEventListener('abort', abort)
      for (const socket of sockets) socket.close()
      sockets.clear()
      if (error) reject(error)
      else resolve(endpoint)
    }
    const abort = () => finish(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    const send = socket => socket.send(packet, MDNS_PORT, MDNS_HOST, () => {})
    for (const address of addresses) {
      const socket = dgram.createSocket('udp4')
      sockets.add(socket)
      socket.on('error', () => {
        if (!sockets.delete(socket)) return
        socket.close()
        if (!sockets.size) finish(new Error('无法在局域网上发现设备'))
      })
      socket.on('message', (reply, from) => {
        if (from.port !== MDNS_PORT) return
        const port = srvPort(reply, record)
        if (port) finish(null, { host: from.address, port })
      })
      socket.bind(0, address, () => {
        if (!sockets.has(socket)) return
        try {
          socket.setMulticastInterface(address)
          socket.readyToQuery = true
          send(socket)
        } catch (error) {
          socket.emit('error', error)
        }
      })
    }
    timer = setInterval(() => {
      for (const socket of sockets) {
        if (socket.readyToQuery) send(socket)
      }
    }, 700)
  })
}

export function connectBamboo(endpoint, identity, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let usedPsk = false
    const socket = connect({
      ...endpoint, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: CIPHER,
      // The sole permitted suite authenticates both peers with the USB-paired PSK.
      // There is no X.509 certificate or hostname to check.
      checkServerIdentity: () => undefined,
      rejectUnauthorized: true,
      pskCallback: () => {
        usedPsk = true
        return { identity: identity.name, psk: identity.key }
      },
    })
    const onAbort = () => socket.destroy(signal.reason)
    const onError = () => reject(signal.aborted ? signal.reason : new Error('设备无线身份验证失败'))
    signal.addEventListener('abort', onAbort, { once: true })
    socket.on('error', onError)
    socket.once('close', () => {
      signal.removeEventListener('abort', onAbort)
      reject(new Error('设备关闭了无线连接'))
    })
    socket.once('secureConnect', () => {
      if (!usedPsk || !socket.authorized || socket.getCipher()?.name !== CIPHER) {
        socket.destroy(new Error('无线身份验证失败'))
        return
      }
      resolve(socket)
    })
  })
}

export async function verifyWifiState({ endpoint, identity, signal, id, nonce, readMessages }) {
  const socket = await connectBamboo(endpoint, identity, signal)
  try {
    const messages = await readMessages()
    signal.throwIfAborted()
    const decoder = new LineDecoder()
    socket.setEncoding('utf8')
    socket.write(messages.map(encodeMessage).join(''))
    for await (const chunk of socket) {
      for (const frame of decoder.push(chunk)) {
        if (frame?.v === PROTOCOL_VERSION && frame.type === 'state-ack' && frame.probe === id &&
            frame.nonce === nonce && /^[a-f0-9]{16}$/.test(frame.proof ?? '')) return frame.proof
      }
    }
    throw new Error('设备未确认无线状态')
  } finally {
    socket.destroy()
  }
}

export async function probeWifi(options) {
  const discoveryDeadline = AbortSignal.any([options.signal, AbortSignal.timeout(13000)])
  let endpoint
  try {
    endpoint = await discoverBamboo(options.identity.name, discoveryDeadline)
  } catch {
    options.signal.throwIfAborted()
    throw new Error('局域网中未发现设备，请确认电脑和设备的网络能互访')
  }
  return verifyWifiState({ ...options, endpoint })
}

// The probe uses the same discovery and TLS identity; the daily connection
// keeps the authenticated socket open and exchanges the regular bridge frames.
export async function connectLiveBamboo(signal) {
  const identity = await getWifiIdentity()
  const attempt = new AbortController()
  const abort = () => attempt.abort(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => attempt.abort(new Error('无线连接超时')), 2000)
  try {
    const endpoint = await discoverBamboo(identity.name, attempt.signal)
    const socket = await connectBamboo(endpoint, identity, attempt.signal)
    socket.setEncoding('utf8')
    return {
      path: endpoint.host,
      onData(handler) {
        socket.on('data', handler)
        return () => socket.off('data', handler)
      },
      onClose(handler) {
        if (socket.destroyed) queueMicrotask(handler)
        else socket.once('close', handler)
      },
      write(frame) {
        return new Promise((resolve, reject) => {
          socket.write(frame, error => error ? reject(error) : resolve())
        })
      },
      close() { socket.destroy() },
    }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}
