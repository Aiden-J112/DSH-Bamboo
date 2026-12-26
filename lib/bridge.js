// 连接生命周期：找端口 → 握手 → 推状态 → 心跳 → 失联重连。
//
// 这一层不认识 DSH，也不认识 node-serialport：端口通过 links 注入，状态通过 source 注入。
// 于是测试可以用假时钟和假串口跑完整条链路，真实环境只是换掉这两个依赖。
//
// 核心规则
//   - 每次新连接都从干净的状态机开始，重连只同步当前快照，不补播断线前的收工；
//   - 握手前只接受 hello，握手后接受 pong 和重复 hello（重复 hello 视为设备重启）；
//   - 不认识设备 / 版本不兼容 / 端口忙都给出具体提示，而不是笼统的「未连接」。

import { randomBytes } from 'node:crypto'
import { initialState, reduce } from './reducer.js'
import {
  DEFAULT_DEVICE_IDS,
  LineDecoder,
  PROTOCOL_VERSION,
  encodeMessage,
  isCompatibleHello,
  makeClockSync,
  makeHelloAck,
  makePing,
  makeStateMessage,
  readPongBattery,
} from './protocol.js'

export const DEFAULT_CONFIG = Object.freeze({
  /** 没有设备时多久重新扫一次串口。 */
  scanIntervalMs: 3000,
  /** 发出 hello 后多久没等到 hello 就放弃这个端口。 */
  handshakeTimeoutMs: 3000,
  /** 已连接时轮询会话状态的间隔。 */
  pollIntervalMs: 1000,
  /** 在线心跳间隔。 */
  pingIntervalMs: 5000,
  /** 多久收不到任何字节就判定设备失联。 */
  lostTimeoutMs: 15000,
  /** 失联检查的粒度。 */
  lostCheckIntervalMs: 1000,
  /** hello 里允许的设备身份。 */
  devices: DEFAULT_DEVICE_IDS,
})

const BATTERY_EXPIRY_MS = 5000 // Two missed 2-second live heartbeats, before disconnect.
const EMPTY_BATTERY = { battery: null, batteryNotice: null }
const BATTERY_CRITICAL = '机器人电量极低，请充电后重试'
const BATTERY_ALERT_ORDER = { normal: 0, low: 1, critical: 2 }

export const EMPTY_STATUS = Object.freeze({
  ...EMPTY_BATTERY,
  batteryRead: false,
  batteryReading: null,
  brightness: null,
  kind: 'stopped',
  transport: null,
  path: null,
  device: null,
  fw: null,
  message: null,
  sessionId: null,
  phase: null,
  pending: null,
  transport: null,
  wifiSetup: false,
  wifiManagement: false,
  savedNetworks: null,
  storedNetworks: [],
  clockSynced: null,
  paired: null,
  lastWifiFailure: null,
  wifiNetwork: null,
  wifiResult: null,
})

/** 断开或刚开始时把界面上的连接细节全部清空，只留下 kind 和原因。 */
function clearedStatus(kind, patch = {}) {
  return { ...EMPTY_STATUS, kind, ...patch }
}

const HEX_SSID = /^(?:[a-f0-9]{2}){1,32}$/
const WIFI_FAILURES = new Set([
  'scan-failed', 'join-failed', 'discovery-failed', 'probe-failed', 'save-failed', 'verification-interrupted',
  'network-disconnected', 'peer-not-found', 'peer-lost', 'no-saved-network', 'network-not-visible',
])

function usbWifiStatus(frame) {
  const patch = {}
  if (Array.isArray(frame.storedNetworkHexes)) {
    patch.storedNetworks = [...new Set(frame.storedNetworkHexes.filter(
      id => typeof id === 'string' && HEX_SSID.test(id),
    ))].slice(0, 5).map(hex => ({ hex, name: Buffer.from(hex, 'hex').toString('utf8') }))
    patch.savedNetworks = patch.storedNetworks.length
  }
  if (typeof frame.networkHex === 'string') {
    patch.wifiNetwork = HEX_SSID.test(frame.networkHex) ? Buffer.from(frame.networkHex, 'hex').toString('utf8') : null
  }
  if (typeof frame.clockSynced === 'boolean') patch.clockSynced = frame.clockSynced
  if (typeof frame.paired === 'boolean') patch.paired = frame.paired
  if (typeof frame.lastWifiFailure === 'string') {
    patch.lastWifiFailure = WIFI_FAILURES.has(frame.lastWifiFailure) ? frame.lastWifiFailure : null
  }
  return patch
}

function isPortBusyError(error) {
  const code = error?.code
  if (code === 'EACCES' || code === 'EBUSY' || code === 'EPERM') return true
  return /access denied|busy|拒绝访问|被占用/i.test(String(error?.message))
}

/**
 * @param {object} options
 * @param {{ listCandidates(): Promise<{path: string}[]>, open(candidate: {path: string}): Promise<object> }} options.links
 * @param {{ read(): Promise<object|null>, subscribe?(listener: () => void): () => void }} options.source
 * @param {{ setTimeout, clearTimeout, setInterval, clearInterval, now }} options.clock
 * @param {() => Promise<{unixMs: number, utcOffsetMinutes: number}>} [options.readLocalTime]
 * @param {object} [options.config]
 * @param {(status: object) => void} [options.onStatus]
 */
export function createBridge({ links, source, clock, readLocalTime, wifi, config = DEFAULT_CONFIG, onStatus = () => {} }) {
  const settings = { ...DEFAULT_CONFIG, ...config }

  let running = false
  let status = EMPTY_STATUS
  let session = null
  let wireless = null
  let wirelessTimer = null
  let wirelessAttempt = null
  let scanTimer = null
  let scanToken = 0
  let unsubscribeSource = null
  /** 最近一次打开失败的端口；下次扫描从它后面开始，避免同一个端口反复挡住后面的候选。 */
  let lastTriedPath = null
  let nextId = 0
  let lastBatteryAlert = 'normal'
  let batteryNoticeId = 0

  function active(current) {
    return current === session || current === wireless
  }

  function usbOnline() {
    return session?.handshaken === true && session.hasSnapshot
  }

  function displayingBatteryFrom(current) {
    return current.handshaken && status.kind === 'connected' &&
      current.connectedStatus.transport === status.transport && current.path === status.path
  }

  function updateBattery(current, frame) {
    if (!displayingBatteryFrom(current)) return
    const battery = readPongBattery(frame)
    if (!battery) {
      if (status.battery) publish(EMPTY_BATTERY)
      return
    }
    current.batteryAt = clock.now()
    const alert = battery.alert
    let batteryNotice = status.batteryNotice?.alert === alert ? status.batteryNotice : null
    if (alert) {
      if (BATTERY_ALERT_ORDER[alert] > BATTERY_ALERT_ORDER[lastBatteryAlert]) {
        batteryNotice = Object.freeze({ id: ++batteryNoticeId, alert })
      }
      lastBatteryAlert = alert
    }
    publish({ battery, batteryNotice })
  }

  function scheduleWireless(delay = 500) {
    if (!running || !wifi?.connect || wireless || wirelessAttempt ||
        wirelessTimer !== null || usbOnline()) return
    wirelessTimer = clock.setTimeout(async () => {
      wirelessTimer = null
      if (usbOnline()) return
      const attempt = new AbortController()
      wirelessAttempt = attempt
      try {
        const transport = await wifi.connect(attempt.signal)
        if (attempt.signal.aborted || !running || usbOnline()) transport.close()
        else attach(transport.path, transport, 'wifi')
      } catch {
        // Discovery and validation repeat while the paired device is away.
      } finally {
        if (wirelessAttempt === attempt) wirelessAttempt = null
        scheduleWireless()
      }
    }, delay)
  }

  function closeWireless() {
    wirelessAttempt?.abort()
    wirelessAttempt = null
    if (wirelessTimer !== null) clock.clearTimeout(wirelessTimer)
    wirelessTimer = null
    if (wireless) detach(null, 'disconnected', wireless)
  }

  function publishUsb(patch) {
    if (!wireless?.handshaken) publish(patch)
  }

  function cancelWifi(current) {
    current?.wifiAttempt?.abort(new Error('设备已断开或重启'))
  }

  function publish(patch) {
    status = Object.freeze({ ...status, ...patch })
    try {
      onStatus(status)
    } catch {
      // 界面回调抛错不能打断串口状态机。
    }
    return status
  }

  function clearSessionTimers(target) {
    if (target === null) return
    target.pendingCommand?.fail('设备已断开或重启')
    for (const key of ['pollTimer', 'pingTimer', 'lostTimer', 'handshakeTimer']) {
      if (target[key] !== null) {
        clock.clearInterval(target[key])
        clock.clearTimeout(target[key])
        target[key] = null
      }
    }
  }

  function scheduleScan(delay) {
    if (scanTimer !== null || !running) return
    scanTimer = clock.setTimeout(() => {
      scanTimer = null
      void scan()
    }, delay)
  }

  /**
   * 一次写入可包含多条有序消息。串口与管道的 write 都是异步的，同步抛错和 Promise 拒绝都要处理，
   * 否则一次写入失败会变成未处理的拒绝，把宿主进程带崩。
   */
  function send(current, ...messages) {
    let result
    try {
      result = current.transport.write(messages.map(encodeMessage).join(''))
    } catch {
      if (active(current)) detach('写入设备失败', 'disconnected', current)
      return false
    }
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      return result.then(() => true, () => {
        if (active(current)) detach('写入设备失败', 'disconnected', current)
        return false
      })
    }
    return true
  }

  function detach(reason, kind, current = session) {
    if (current === null) return
    if (current === wireless) wireless = null
    else session = null
    cancelWifi(current)
    clearSessionTimers(current)
    current.disposeData?.()
    try {
      current.transport.close()
    } catch {
      // 端口可能已经被系统拔走。
    }
    // 握手没走完就失败的端口记下来，下次扫描从它后面开始，别一直卡在同一个口上。
    if (current.kind === 'wifi') {
      if (!usbOnline()) {
        publish(session?.handshaken ? session.connectedStatus : clearedStatus(kind, { message: reason }))
      }
    } else {
      if (!current.handshaken) lastTriedPath = current.path
      publishUsb(clearedStatus(kind, { path: current.path, message: reason ?? null }))
      scheduleScan(settings.scanIntervalMs)
    }
    scheduleWireless(0)
  }

  async function scan() {
    if (!running || session !== null) return
    const token = ++scanToken
    let candidates
    try {
      candidates = await links.listCandidates()
    } catch (error) {
      if (token !== scanToken || !running) return
      publishUsb({ kind: 'scan-failed', message: error?.message ?? String(error) })
      scheduleScan(settings.scanIntervalMs)
      return
    }
    if (token !== scanToken || !running || session !== null) return

    if (candidates.length === 0) {
      lastTriedPath = null
      publishUsb(clearedStatus('scanning'))
      scheduleScan(settings.scanIntervalMs)
      return
    }

    // 从上一个失败端口的下一个开始试，握手超时的端口不会一直挡在最前面。
    const start = lastTriedPath === null ? 0 : candidates.findIndex((candidate) => candidate.path === lastTriedPath) + 1
    const ordered = start <= 0 ? candidates : [...candidates.slice(start), ...candidates.slice(0, start)]

    for (const candidate of ordered) {
      if (!running || session !== null) return
      let transport
      try {
        transport = await links.open(candidate)
      } catch (error) {
        if (token !== scanToken || !running) return
        lastTriedPath = candidate.path
        const busy = isPortBusyError(error)
        publishUsb({
          kind: busy ? 'busy' : 'open-failed',
          path: candidate.path,
          message: busy ? '端口被其它程序占用（可能是串口监视器）' : (error?.message ?? String(error)),
        })
        continue
      }
      if (!running || session !== null) {
        try { transport.close() } catch { /* 已经关掉了 */ }
        return
      }
      attach(candidate.path, transport, candidate.kind)
      return
    }
    scheduleScan(settings.scanIntervalMs)
  }

  function attach(path, transport, kind) {
    const current = {
      path,
      kind,
      transport,
      decoder: new LineDecoder(),
      handshaken: false,
      handshake: null,
      lastSeen: clock.now(),
      state: initialState(),
      device: null,
      fw: null,
      pollTimer: null,
      pingTimer: null,
      lostTimer: null,
      handshakeTimer: null,
      polling: null,
      disposeData: null,
    }
    if (kind === 'wifi') wireless = current
    else {
      session = current
      publishUsb(clearedStatus('connecting', { path }))
    }

    current.disposeData = transport.onData((chunk) => {
      if (!active(current)) return
      if (!current.liveDsh) current.lastSeen = clock.now()
      for (const frame of current.decoder.push(chunk)) onFrame(current, frame)
    })
    transport.onClose(() => {
      if (active(current)) detach('设备已断开', 'disconnected', current)
    })

    if (kind !== 'wifi' && !send(current, { v: PROTOCOL_VERSION, type: 'hello' })) return

    current.handshakeTimer = clock.setTimeout(() => {
      if (!active(current) || current.handshaken) return
      detach('握手超时，没有收到机器人回应', 'disconnected', current)
    }, settings.handshakeTimeoutMs)
  }

  function onFrame(current, frame) {
    if (!active(current) || frame === null || typeof frame !== 'object') return
    if (frame.error) return

    if (frame.type === 'hello') {
      if (!isCompatibleHello(frame, { devices: settings.devices })) {
        const detail = frame.v !== PROTOCOL_VERSION
          ? `固件协议版本 ${String(frame.v)} 与插件 ${PROTOCOL_VERSION} 不兼容`
          : `不认识的设备：${String(frame.device)}`
        detach(detail, 'incompatible', current)
        return
      }
      // 上电主动发和回应探测的 hello 共享启动标识。新串口会话或设备重启仍会校时。
      if (Number.isInteger(frame.bootId) && current.handshake?.bootId === frame.bootId) return
      void completeHandshake(current, frame)
      return
    }

    if (!current.handshaken) return
    const pendingSnapshot = current.pendingUsbSnapshot
    if (frame.v === PROTOCOL_VERSION && frame.type === 'usb-snapshot-ack' &&
        pendingSnapshot && frame.usbSnapshot === pendingSnapshot.frame.usbSnapshot &&
        clock.now() - pendingSnapshot.sentAt < 6000) {
      current.pendingUsbSnapshot = null
      acceptUsbSnapshot(current)
      publishSnapshot(pendingSnapshot.frame)
      return
    }
    const request = current.pendingCommand
    if (request && frame.v === PROTOCOL_VERSION && frame.type === request.ack && frame.id === request.id) {
      request.finish(frame)
      return
    }
    if (current.wifiAttempt && current.wifiStartId !== undefined &&
        frame.v === PROTOCOL_VERSION && frame.type === 'wifi-start-ack' &&
        frame.id === current.wifiStartId && frame.result === 'battery-critical') {
      current.wifiAttempt.abort(new Error(BATTERY_CRITICAL))
      return
    }
    if (frame.v === PROTOCOL_VERSION && frame.type === 'pong') {
      current.lastSeen = clock.now()
      updateBattery(current, frame)
      if (typeof frame.clockSynced === 'boolean') {
        current.connectedStatus.clockSynced = frame.clockSynced
        if (current.kind === 'wifi' || !wireless?.handshaken) publish({ clockSynced: frame.clockSynced })
      }
    }
  }

  async function completeHandshake(current, hello) {
    cancelWifi(current)
    clearSessionTimers(current)
    current.handshaken = false
    current.handshake = hello
    if ((current.kind === 'wifi' && !usbOnline()) ||
        (current === session && !wireless?.handshaken)) publish({ ...EMPTY_BATTERY, batteryReading: null })
    let time
    if (readLocalTime) {
      try { time = await readLocalTime() } catch { /* 系统读取失败时使用运行时的当地时间 */ }
    }
    if (!active(current) || current.handshake !== hello) return
    const { unixMs = clock.now(), utcOffsetMinutes } = time ?? {}
    const ack = makeHelloAck({ fw: 'plugin', device: hello.device })
    // 确认握手和时间先写完，原生串口才可写后续会话状态。
    if (!await send(current, ack, makeClockSync(unixMs, utcOffsetMinutes))) return
    if (!active(current) || current.handshake !== hello) return

    current.handshaken = true
    current.lastSeen = clock.now()
    current.liveDsh = current.kind === 'wifi' || hello.liveDsh === true
    current.hasSnapshot = false
    current.pendingUsbSnapshot = null
    current.usbSnapshotAck = current.kind === 'serial' && hello.usbSnapshotAck === true
    current.state = initialState()
    current.device = hello.device
    current.fw = typeof hello.fw === 'string' ? hello.fw : null
    current.level = current.kind === 'serial' && [0,1,2].includes(hello.brightness) ? hello.brightness : null
    const wifiSetup = current.kind === 'serial' && hello.wifiSetup === true && wifi !== undefined
    current.connectedStatus = { ...EMPTY_BATTERY, batteryRead: hello.batteryRead === true, batteryReading: null, kind: 'connected', path: current.path, device: current.device,
      fw: current.fw, message: null, brightness: current.level,
      transport: current.kind === 'serial' ? 'usb' : current.kind === 'wifi' ? 'wifi' : 'simulator',
      wifiSetup, wifiManagement: wifiSetup && hello.wifiManagement === true,
      wifiNetwork: null, savedNetworks: null, storedNetworks: [], paired: null, lastWifiFailure: null,
      clockSynced: hello.clockSynced === true,
      ...(wifiSetup || current.kind === 'wifi' ? usbWifiStatus(hello) : {}),
      wifiResult: null }
    if (current.kind === 'wifi') {
      current.connectedStatus.paired = true
      if (Number.isInteger(hello.savedNetworks) && hello.savedNetworks >= 0 && hello.savedNetworks <= 5) {
        current.connectedStatus.savedNetworks = hello.savedNetworks
      }
    }
    if (current.kind === 'wifi' || !wireless?.handshaken) publish(current.connectedStatus)
    startTimers(current)
    void poll(current, { immediate: true })
  }

  function startTimers(current) {
    clearSessionTimers(current)
    current.pollTimer = clock.setInterval(() => {
      if (active(current)) void poll(current)
    }, settings.pollIntervalMs)
    current.pingTimer = clock.setInterval(() => {
      if (!active(current)) return
      send(current, makePing(clock.now()))
    }, current.liveDsh ? 2000 : settings.pingIntervalMs)
    current.lostTimer = clock.setInterval(() => {
      if (!active(current)) return
      if (displayingBatteryFrom(current) && status.battery &&
          clock.now() - current.batteryAt >= BATTERY_EXPIRY_MS) publish(EMPTY_BATTERY)
      if (clock.now() - current.lastSeen >= (current.liveDsh ? 6000 : settings.lostTimeoutMs)) {
        detach('设备长时间没有回应', 'disconnected', current)
      }
    }, settings.lostCheckIntervalMs)
  }

  function acceptUsbSnapshot(current) {
    current.hasSnapshot = true
    closeWireless()
    if (status.transport !== current.connectedStatus.transport) publish(current.connectedStatus)
  }

  function publishSnapshot(snapshot) {
    publish({ sessionId: snapshot.sessionId, phase: snapshot.phase, pending: snapshot.pending, message: null })
  }

  async function poll(current, { immediate = false } = {}) {
    const handshake = current.handshake
    if (!current.handshaken || current.polling === handshake || !active(current)) return
    current.polling = handshake
    try {
      let snapshot
      try {
        snapshot = await source.read()
      } catch (error) {
        snapshot = { error: error?.message ?? String(error) }
      }
      if (!active(current) || current.handshake !== handshake) return
      if (snapshot && typeof snapshot === 'object' && 'error' in snapshot) {
        if (current.kind === 'wifi' || !wireless?.handshaken) {
          publish({ message: `读取会话状态失败：${snapshot.error}` })
        }
        return
      }

      // After a read outage, synchronize the current state without replaying the turn.
      const previous = current.liveDsh && clock.now() - current.lastRead >= 6000
        ? initialState() : current.state
      current.lastRead = clock.now()
      const step = reduce(previous, snapshot)
      current.state = step.state
      const messages = step.messages
      const state = messages.find(message => message.type === 'state')
      if (!state && (immediate || current.liveDsh)) {
        messages.unshift(makeStateMessage({
          phase: current.state.phase ?? 'idle',
          pending: current.state.pending ?? null,
          sessionId: current.state.sessionId,
          seq: current.state.seq ?? 0,
        }))
      }
      const first = messages[0]
      const awaitingUsbAck = first?.type === 'state' && current.usbSnapshotAck && !current.hasSnapshot
      if (awaitingUsbAck) {
        first.usbSnapshot = randomBytes(16).toString('hex')
        current.pendingUsbSnapshot = { frame: first, sentAt: clock.now() }
      }
      if (messages.length && !await send(current, ...messages)) return
      if (!active(current) || current.handshake !== handshake || awaitingUsbAck || first?.type !== 'state') return

      if (!current.hasSnapshot) {
        if (current.kind === 'wifi') current.hasSnapshot = true
        else if (current.liveDsh && wireless?.handshaken) return
        else acceptUsbSnapshot(current)
      }
      publishSnapshot(first)
    } finally {
      if (current.polling === handshake) current.polling = null
    }
  }

  function deviceRequest(current, type, fields, timeoutMs = 3000, timeoutMessage = '设备未确认设置，请重新连接') {
    if (current.pendingCommand) throw new Error('请等待上次设置完成')
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const clear = () => {
        clock.clearTimeout(timer)
        current.pendingCommand = null
      }
      const timer = clock.setTimeout(() => current.pendingCommand?.fail(timeoutMessage), timeoutMs)
      current.pendingCommand = {
        id, ack: type + '-ack',
        fail(reason) { clear(); reject(new Error(reason)) },
        finish(frame) { clear(); resolve(frame) },
      }
      send(current, { v: PROTOCOL_VERSION, type, id, ...fields })
    })
  }

  function usbRequest(current, type, fields, timeoutMs) {
    if (!current?.handshaken || session !== current || current.kind !== 'serial') {
      throw new Error('请通过 USB 连接机器人')
    }
    return deviceRequest(current, type, fields, timeoutMs)
  }

  function managementSession() {
    const current = session
    if (!status.wifiManagement || current?.kind !== 'serial') throw new Error('请通过 USB 连接支持设备管理的固件')
    if (current.wifiAttempt || current.pendingCommand) throw new Error('请等待上次设置完成')
    return current
  }

  async function manageWifi(type, fields = {}, current = managementSession()) {
    const handshake = current.handshake
    const ack = await usbRequest(current, type, fields)
    if (session !== current || current.handshake !== handshake) throw new Error('设备已断开或重启')
    if (ack.result !== 'ok') {
      if (ack.result === 'battery-critical') throw new Error(BATTERY_CRITICAL)
      throw new Error(ack.result === 'confirmation-required' ? '确认已过期，请重新开始' : '设备未完成操作，请重试')
    }
    publish(usbWifiStatus(ack))
    return ack
  }

  return {
    async readBattery() {
      const current = status.transport === 'wifi' ? wireless : session
      if (!current || !displayingBatteryFrom(current)) throw new Error('请先连接机器人')
      if (current.handshake.batteryRead !== true) throw new Error('请升级邦布固件后再读取电池电量')
      if (current.wifiAttempt) throw new Error('请等待配网完成')
      const handshake = current.handshake
      publish({ batteryReading: null })
      const { millivolts } = await deviceRequest(current, 'battery-read', {}, 3000, '设备未返回电压读数，请重试')
      if (!active(current) || current.handshake !== handshake || !displayingBatteryFrom(current)) {
        throw new Error('设备连接已切换，请重新读取')
      }
      const available = Number.isInteger(millivolts) && millivolts >= 2500 && millivolts <= 4500
      publish({ batteryReading: { millivolts: available ? millivolts : null } })
    },

    async refreshWifi() {
      await manageWifi('wifi-info')
    },

    async forgetWifi(ssidHex) {
      if (typeof ssidHex !== 'string' || !HEX_SSID.test(ssidHex)) throw new Error('请选择已存网络')
      await manageWifi('wifi-forget', { ssidHex })
      publish({ wifiResult: null })
    },

    async pairWifi() {
      const current = managementSession()
      const handshake = current.handshake
      const identity = await wifi.readIdentity()
      if (session !== current || current.handshake !== handshake) throw new Error('设备已断开或重启')
      await manageWifi('wifi-pair', { name: identity.name, key: identity.key.toString('hex') }, current)
      publish({ wifiResult: null })
    },

    async armWifiReset() {
      const ack = await manageWifi('wifi-reset-arm')
      if (typeof ack.token !== 'string' || !/^[a-f0-9]{16}$/.test(ack.token)) throw new Error('设备未确认清除请求')
      return ack.token
    },

    async resetWifi(token) {
      if (typeof token !== 'string' || !/^[a-f0-9]{16}$/.test(token)) throw new Error('请先确认清除设备配置')
      await manageWifi('wifi-reset', { token })
      publish({ wifiResult: null })
    },

    async scanWifi() {
      const current = session
      if (!status.wifiSetup) throw new Error('请通过 USB 连接支持配网的固件')
      if (current.wifiAttempt) throw new Error('请等待上次设置完成')
      const handshake = current.handshake
      const [ack, network] = await Promise.all([
        usbRequest(current, 'wifi-scan', {}, 15000).then(reply => {
          if (reply.result === 'battery-critical') throw new Error(BATTERY_CRITICAL)
          return reply
        }),
        wifi.readCurrentNetwork(),
      ])
      if (session !== current || current.handshake !== handshake) throw new Error('设备已断开或重启')
      if (ack.result !== 'ok' || !Array.isArray(ack.names)) {
        if (ack.result === 'scan-failed') publish({ lastWifiFailure: ack.result })
        throw new Error('设备扫描 Wi-Fi 失败，请重试')
      }
      const networks = [...new Set(ack.names
        .filter(name => typeof name === 'string' && /^(?:[0-9a-f]{2}){1,32}$/.test(name))
        .map(name => Buffer.from(name, 'hex').toString('utf8'))
        .filter(name => !name.includes('\ufffd') && !name.includes('\0')))]
      const selected = networks.includes(network) ? network : null
      return { networks: selected ? [selected, ...networks.filter(name => name !== selected)] : networks, current: selected }
    },

    async configureWifi({ ssid, password, replace } = {}) {
      const current = session
      if (!status.wifiSetup) throw new Error('请通过 USB 连接支持配网的固件')
      if (current.wifiAttempt || current.pendingCommand) throw new Error('请等待上次设置完成')
      if (typeof ssid !== 'string' || !ssid || ssid.includes('\0') || Buffer.byteLength(ssid) > 32 ||
          typeof password !== 'string' || password.includes('\0') ||
          (Buffer.byteLength(password) > 63 && !/^[a-f0-9]{64}$/i.test(password))) {
        throw new Error('Wi-Fi 名称或密码格式无效')
      }
      const ssidHex = Buffer.from(ssid).toString('hex')
      const replacing = status.savedNetworks === 5 && !status.storedNetworks.some(network => network.hex === ssidHex)
      if (replacing && !status.storedNetworks.some(network => network.hex === replace)) {
        throw new Error('请选择要替换的已存网络')
      }
      const attempt = new AbortController()
      current.wifiAttempt = attempt
      const handshake = current.handshake
      const signal = attempt.signal
      let id
      const timer = clock.setTimeout(() => attempt.abort(new Error('无线状态验证超时，请重试')), 38000)
      const keepUsb = clock.setInterval(() => {
        if (!signal.aborted && session === current && current.handshake === handshake) send(current, makePing(clock.now()))
      }, 2000)
      const check = () => {
        signal.throwIfAborted()
        if (session !== current || current.handshake !== handshake) throw new Error('设备已断开或重启')
      }
      const abortable = async work => {
        let onAbort
        try {
          return await Promise.race([work, new Promise((_, reject) => {
            onAbort = () => reject(signal.reason)
            if (signal.aborted) onAbort()
            else signal.addEventListener('abort', onAbort, { once: true })
          })])
        } finally {
          signal.removeEventListener('abort', onAbort)
        }
      }
      publish({ wifiResult: 'checking' })
      try {
        const identity = await abortable(wifi.readIdentity())
        check()
        const ready = usbRequest(current, 'wifi-start', {
          ssid, password, name: identity.name, key: identity.key.toString('hex'),
          ...(replacing ? { replace } : {}),
        }, 18500)
        id = current.pendingCommand?.id
        current.wifiStartId = id
        password = undefined
        const ack = await abortable(ready)
        check()
        if (ack.result !== 'ready' || !/^[a-f0-9]{16}$/.test(ack.nonce ?? '')) {
          const details = {
            'join-failed': '设备未能加入 Wi-Fi，请检查网络和密码',
            'pair-required': '机器人已配对，请先通过 USB 重新配对此电脑',
            'replace-required': '请选择要替换的已存网络',
            'invalid-replacement': '已存网络已变化，请刷新后重试',
            'battery-critical': BATTERY_CRITICAL,
          }
          throw new Error(details[ack.result] ?? '设备未能开始无线验证，请重试')
        }
        const nonce = ack.nonce
        const proof = await abortable(wifi.probe({
          identity, id, nonce, signal,
          async readMessages() {
            const time = readLocalTime ? await readLocalTime().catch(() => null) : null
            const snapshot = source.readProof ? await source.readProof(signal) : await source.read()
            check()
            if (snapshot !== null && (typeof snapshot !== 'object' || 'error' in snapshot)) {
              throw new Error('暂时读不到 DSH 当前状态，请重试')
            }
            const state = reduce(initialState(), snapshot).messages[0]
            return [makeClockSync(time?.unixMs ?? clock.now(), time?.utcOffsetMinutes), { ...state, probe: id, nonce }]
          },
        }))
        check()
        if (typeof proof !== 'string' || !/^[a-f0-9]{16}$/.test(proof)) throw new Error('设备未确认无线状态')
        const saved = await abortable(usbRequest(current, 'wifi-save', { probe: id, proof }, 3000))
        check()
        if (saved.result === 'battery-critical') throw new Error(BATTERY_CRITICAL)
        if (saved.result !== 'saved') throw new Error('设备未保存 Wi-Fi，请重试')
        publish({ ...(status.wifiManagement ? usbWifiStatus(saved) : { wifiNetwork: ssid }), wifiResult: 'saved' })
      } catch (error) {
        if (session === current && current.handshake === handshake) {
          if (id !== undefined) send(current, { v: PROTOCOL_VERSION, type: 'wifi-abort', id: ++nextId, probe: id })
          publish({ wifiResult: null })
        }
        throw error
      } finally {
        password = undefined
        attempt.abort()
        clock.clearTimeout(timer)
        clock.clearInterval(keepUsb)
        if (current.wifiAttempt === attempt) {
          current.wifiAttempt = null
          current.wifiStartId = undefined
        }
      }
    },

    async setBrightness(level) {
      if (![0,1,2].includes(level)) throw new Error('无效亮度档位')
      const current = session
      if (current?.wifiAttempt) throw new Error('请等待 Wi-Fi 配置完成')
      if (current?.level == null) throw new Error('请通过 USB 连接支持调光的固件')
      const handshake = current.handshake
      const ack = await usbRequest(current, 'brightness', { level })
      if (current !== session || current.handshake !== handshake || ![0, 1, 2].includes(ack.level)) {
        throw new Error('设备未保存亮度')
      }
      current.level = ack.level
      publish({ brightness: ack.level })
      if (ack.level !== level) throw new Error('设备未保存亮度')
    },
    start() {
      if (running) return
      running = true
      publish({ ...EMPTY_STATUS, kind: 'scanning' })
      if (typeof source.subscribe === 'function') {
        unsubscribeSource = source.subscribe(() => {
          const current = usbOnline() ? session : wireless
          if (current?.handshaken) void poll(current)
        })
      }
      scheduleScan(0)
      scheduleWireless(0)
    },

    stop() {
      running = false
      lastBatteryAlert = 'normal'
      closeWireless()
      scanToken += 1
      if (scanTimer !== null) {
        clock.clearTimeout(scanTimer)
        scanTimer = null
      }
      unsubscribeSource?.()
      unsubscribeSource = null
      const current = session
      session = null
      if (current !== null) {
        cancelWifi(current)
        clearSessionTimers(current)
        current.disposeData?.()
        try { current.transport.close() } catch { /* 已关闭 */ }
      }
      publish({ ...EMPTY_STATUS, kind: 'stopped' })
    },

    /** 切换观察的会话：丢掉旧会话的「正在跑」记忆，按新快照重新开始。 */
    setSession(sessionId) {
      const current = usbOnline() ? session : wireless
      if (!current) return
      current.state = initialState()
      publish({ sessionId, phase: null, pending: null })
    },

    getStatus() {
      return status
    },

    /** 供界面手动重试：清掉等待中的扫描并立即重扫。 */
    rescan() {
      if (!running) return
      if (scanTimer !== null) {
        clock.clearTimeout(scanTimer)
        scanTimer = null
      }
      if (session !== null) detach('用户请求重新连接', 'disconnected')
      else scheduleScan(0)
      closeWireless()
      scheduleWireless(0)
    },
  }
}
