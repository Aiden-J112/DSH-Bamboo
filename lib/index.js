// DSH-Bamboo 桥接插件（Host 半）：把本机 DSH 的会话状态经 USB 串口送到机器人。
//
// 这一层只做装配：选会话、读状态、开串口、挂设置页的 RPC 通道。
// 纯逻辑（协议、状态归约、连接生命周期）在各自模块里，可以脱离 DSH 跑单元测试。

import { createBridge, DEFAULT_CONFIG } from './bridge.js'
import { createDshSource, listObservableSessions } from './dsh-source.js'
import { createSerialLinks } from './serial.js'
import { createPipeLinks } from './pipe.js'
import { bridgeToHttp, createRpcHandler } from './rpc.js'
import { fenceRequest } from './fence.js'
import { PROTOCOL_VERSION } from './protocol.js'
import { readWindowsLocalTime } from './local-time.js'
import { connectLiveBamboo, getWifiIdentity, getCurrentWifi, probeWifi } from './wifi.js'

const name = 'dsh-bamboo'
const inject = ['webServer', 'connection']

export const CHANNEL = '/dsh-bamboo'

export const CONFIG_DEFAULTS = Object.freeze({
  /** 观察哪个会话。留空表示自动跟随：优先运行中的会话，其次最近活跃的非空会话。 */
  sessionId: '',
  /** 串口波特率。固件的 USB CDC 不依赖波特率，但少数转接板需要一致。 */
  baudRate: 115200,
  /** 打开模拟通道（命名管道）。没有硬件时也能验证整条链路；默认关闭。 */
  simulate: false,
  /** DSH 启动时自动连接。 */
  autoStart: true,
})

function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  return {
    ...CONFIG_DEFAULTS,
    ...input,
    sessionId: typeof input.sessionId === 'string' ? input.sessionId.trim() : CONFIG_DEFAULTS.sessionId,
    baudRate: positive(input.baudRate, CONFIG_DEFAULTS.baudRate),
    pollIntervalMs: positive(input.pollIntervalMs, DEFAULT_CONFIG.pollIntervalMs),
    pingIntervalMs: positive(input.pingIntervalMs, DEFAULT_CONFIG.pingIntervalMs),
    lostTimeoutMs: positive(input.lostTimeoutMs, DEFAULT_CONFIG.lostTimeoutMs),
    scanIntervalMs: positive(input.scanIntervalMs, DEFAULT_CONFIG.scanIntervalMs),
    handshakeTimeoutMs: positive(input.handshakeTimeoutMs, DEFAULT_CONFIG.handshakeTimeoutMs),
    simulate: input.simulate === true,
    autoStart: input.autoStart !== false,
  }
}

/**
 * 选当前观察的会话：手动选择 > 配置 > 自动。
 *
 * 自动模式跟完已观察到的忙碌轮次。空闲时，有其它会话开始工作就切过去。
 */
export function createSessionResolver(ctx, { configured, manual }) {
  let cache = { at: 0, value: null }
  const cacheTtlMs = 4000
  /** 最近一次自动选中的会话。 */
  let pinned = null

  function invalidate() {
    cache = { at: 0, value: null }
  }

  const offAdded = ctx.on?.('api-session/added', invalidate)
  const offRemoved = ctx.on?.('api-session/removed', invalidate)
  const offStatus = ctx.on?.('agent/status', invalidate)

  return {
    invalidate,
    async current({ retain = null, requireFresh = false, signal } = {}) {
      const manualId = manual()
      if (manualId !== null && manualId !== '') {
        return manualId
      }
      const configuredId = configured()
      if (configuredId !== '') {
        return configuredId
      }

      const now = Date.now()
      if (!requireFresh && cache.value !== null && now - cache.at < cacheTtlMs) return cache.value

      const sessions = await listObservableSessions(ctx, { signal })

      const previous = sessions.find((session) => session.sessionId === pinned)
      const running = sessions.find((session) => session.running === true)
      const settled = sessions.find((session) => session.blank !== true)
      const picked = previous && (previous.running || previous.sessionId === retain)
        ? previous.sessionId
        : running?.sessionId ?? previous?.sessionId ?? settled?.sessionId ?? sessions[0]?.sessionId ?? null
      pinned = picked
      cache = { at: now, value: picked }
      return picked
    },
    dispose() {
      offAdded?.()
      offRemoved?.()
      offStatus?.()
    },
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  const log = ctx.logger ?? console

  let manualSessionId = null
  let simulateEnabled = config.simulate
  let serialFailure = null

  const resolver = createSessionResolver(ctx, {
    configured: () => config.sessionId,
    manual: () => manualSessionId,
  })

  const serial = createSerialLinks({ baudRate: config.baudRate, log })
  const pipe = createPipeLinks({ log })

  let bridge = null
  let lastSession = null
  let busySession = null

  function buildSource() {
    const base = createDshSource(ctx, {
      sessionId: () => lastSession,
      log,
    })
    return {
      ...base,
      async readProof(signal) {
        try {
          const sessionId = await resolver.current({ retain: busySession, requireFresh: true, signal })
          return await base.read(sessionId, signal)
        } catch {
          throw new Error('暂时读不到 DSH 当前状态，请重试')
        }
      },
      async read() {
        const sessionId = await resolver.current({ retain: busySession, requireFresh: true })
        if (sessionId !== lastSession) {
          lastSession = sessionId
          bridge?.setSession(sessionId)
        }
        const snapshot = sessionId ? await base.read() : null
        const previousBusy = busySession
        busySession = snapshot?.running || snapshot?.pendingInput?.length ? sessionId : null
        if (previousBusy && !busySession) resolver.invalidate()
        return snapshot
      },
    }
  }

  const source = buildSource()

  const links = {
    async listCandidates() {
      const candidates = []
      try {
        candidates.push(...(await serial.listCandidates()))
        if (serialFailure !== null && candidates.length > 0) serialFailure = null
      } catch (error) {
        serialFailure = error
        log.warn?.('dsh-bamboo: 串口不可用', error?.message ?? error)
      }
      if (simulateEnabled) {
        candidates.push(...(await pipe.listCandidates()))
      }
      return candidates
    },
    async open(candidate) {
      if (candidate.kind === 'pipe') return pipe.open(candidate)
      return serial.open(candidate)
    },
  }

  function makeBridge() {
    return createBridge({
      links,
      source,
      readLocalTime: process.platform === 'win32' ? readWindowsLocalTime : undefined,
      wifi: {
        readIdentity: async () => {
          try { return await getWifiIdentity() } catch { throw new Error('无法读取或保存电脑配对身份') }
        },
        readCurrentNetwork: getCurrentWifi,
        probe: probeWifi,
        connect: connectLiveBamboo,
      },
      clock: {
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (id) => clearInterval(id),
      },
      config: {
        ...DEFAULT_CONFIG,
        pollIntervalMs: config.pollIntervalMs,
        pingIntervalMs: config.pingIntervalMs,
        lostTimeoutMs: config.lostTimeoutMs,
        scanIntervalMs: config.scanIntervalMs,
        handshakeTimeoutMs: config.handshakeTimeoutMs,
      },
      onStatus: () => {},
    })
  }

  bridge = makeBridge()

  function buildStatusView() {
    const status = bridge.getStatus()
    const sessionId = status.sessionId ?? manualSessionId ?? (config.sessionId || lastSession)
    return {
      protocolVersion: PROTOCOL_VERSION,
      connection: {
        kind: status.kind,
        path: status.path,
        device: status.device,
        fw: status.fw,
        brightness: status.brightness ?? null,
        battery: status.battery,
        batteryRead: status.batteryRead,
        batteryReading: status.batteryReading,
        batteryNotice: status.batteryNotice,
        transport: status.transport,
        wifiSetup: status.wifiSetup,
        wifiManagement: status.wifiManagement,
        savedNetworks: status.savedNetworks,
        storedNetworks: status.storedNetworks,
        clockSynced: status.clockSynced,
        paired: status.paired,
        lastWifiFailure: status.lastWifiFailure,
        wifiNetwork: status.wifiNetwork,
        wifiResult: status.wifiResult,
        message: status.message,
        phase: status.phase,
        pending: status.pending,
      },
      session: {
        sessionId,
        manual: manualSessionId,
        configured: config.sessionId === '' ? null : config.sessionId,
      },
      simulated: simulateEnabled,
      serialAvailable: serialFailure === null,
      serialError: serialFailure === null ? null : serialFailure.message,
      config: {
        pollIntervalMs: config.pollIntervalMs,
        pingIntervalMs: config.pingIntervalMs,
        lostTimeoutMs: config.lostTimeoutMs,
        scanIntervalMs: config.scanIntervalMs,
      },
    }
  }

  const rpc = createRpcHandler(CHANNEL, async (endpoint, payload) => {
    switch (endpoint) {
      case 'status':
        return { ok: true, value: buildStatusView() }

      case 'sessions':
        return { ok: true, value: { ok: true, items: await listObservableSessions(ctx) } }

      case 'select': {
        const requested = payload?.sessionId
        if (requested !== null && requested !== undefined && typeof requested !== 'string') {
          return { ok: false, value: null }
        }
        manualSessionId = requested === null || requested === undefined || requested === '' ? null : requested
        lastSession = manualSessionId
        bridge.setSession(manualSessionId)
        resolver.invalidate()
        return { ok: true, value: buildStatusView() }
      }

      case 'brightness':
        await bridge.setBrightness(payload?.level)
        return { ok: true, value: buildStatusView() }

      case 'battery-read':
        await bridge.readBattery()
        return { ok: true, value: buildStatusView() }

      case 'wifi-scan':
        return { ok: true, value: await bridge.scanWifi() }

      case 'wifi-info':
        await bridge.refreshWifi()
        return { ok: true, value: buildStatusView() }

      case 'wifi-forget':
        await bridge.forgetWifi(payload?.ssidHex)
        return { ok: true, value: buildStatusView() }

      case 'wifi-pair':
        await bridge.pairWifi()
        return { ok: true, value: buildStatusView() }

      case 'wifi-reset-arm':
        return { ok: true, value: { token: await bridge.armWifiReset() } }

      case 'wifi-reset':
        await bridge.resetWifi(payload?.token)
        return { ok: true, value: buildStatusView() }

      case 'wifi-configure':
        await bridge.configureWifi(payload ?? {})
        return { ok: true, value: buildStatusView() }

      case 'rescan':
        bridge.rescan()
        return { ok: true, value: buildStatusView() }

      case 'simulate': {
        const enabled = payload?.enabled === true
        simulateEnabled = enabled
        // 端口列表变了：重扫一次才能接上新出现的模拟通道。
        bridge.rescan()
        return { ok: true, value: buildStatusView() }
      }

      case 'restart':
        bridge.stop()
        bridge = makeBridge()
        lastSession = null
        bridge.start()
        return { ok: true, value: buildStatusView() }

      default:
        throw new Error(`未知端点：${endpoint}`)
    }
  })

  const disposeRoute = ctx.webServer.register({
    kind: 'prefix',
    path: CHANNEL,
    handler: async (req, res) => {
      const verdict = fenceRequest(ctx.get?.('connection'), req)
      if (!verdict.allowed) {
        res.writeHead(verdict.status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ forbidden: true, reason: verdict.reason }))
        return
      }
      if (new URL(req.url, 'http://localhost').pathname.startsWith(CHANNEL + '/wifi-') &&
          !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) {
        res.writeHead(403)
        res.end()
        return
      }
      await bridgeToHttp(req, res, rpc)
    },
  })

  if (config.autoStart) bridge.start()

  ctx.effect(() => {
    return () => {
      bridge.stop()
      pipe.close()
      resolver.dispose()
      source.dispose()
      try {
        disposeRoute?.()
      } catch {
        // 路由可能随宿主一起卸载。
      }
    }
  }, 'dsh-bamboo: lifecycle')

  // 供设置页订阅的运行时接口（Client 半通过 RPC 访问，这里只留给宿主调试）。
  return {
    bridge,
    getStatus: () => bridge.getStatus(),
    selectSession: (sessionId) => {
      manualSessionId = sessionId
      lastSession = sessionId
      bridge.setSession(sessionId)
    },
    setSimulate: (enabled) => {
      simulateEnabled = enabled === true
      bridge.rescan()
    },
    channel: CHANNEL,
    protocolVersion: PROTOCOL_VERSION,
  }
}

export { name, inject }

