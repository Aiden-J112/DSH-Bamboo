// StackChan ⇄ DSH 串口消息协议（版本 1）。
//
// 一行一条 UTF-8 JSON。Host 可发送握手应答、校时、状态、一次性事件和心跳。
// 设备发往 Host 的只有两种：hello、pong。协议只描述屏幕需要的信息，不传会话内容。
//
// 改动既有消息的必填字段或语义时提升 PROTOCOL_VERSION。旧固件会忽略新的可选消息。

export const PROTOCOL_VERSION = 1

/** 单行上限。屏幕状态消息只有几十字节，1 KiB 足够且能防止无界缓冲。 */
export const MAX_LINE_BYTES = 1024

/** 设备可能出现在串口上的工作阶段。 */
export const PHASES = Object.freeze(['idle', 'working', 'waiting'])

/**
 * 等待输入的具体类型，与 DSH 的 SessionPendingInput 一一对应。
 * 顺序即优先级：同时有多个等待项时取最靠前的那个，批准最引人注意。
 */
export const PENDING_PRIORITY = Object.freeze(['approval', 'question', 'other'])

/** 协议允许的等待项集合，由优先级顺序派生，避免两处各写一遍。 */
export const PENDING_KINDS = PENDING_PRIORITY

export function encodeMessage(message) {
  return `${JSON.stringify(message)}\n`
}

/**
 * 校验一条设备发来的消息：必须是对象、带 `type`、带当前协议版本。
 * 版本不匹配单独报告，Host 才能给出「固件版本不兼容」而不是笼统的「协议错误」。
 */
export function validateDeviceMessage(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return { ok: false, reason: 'invalid-json' }
  }
  if (typeof message.type !== 'string') return { ok: false, reason: 'missing-type' }
  if (message.v === undefined) return { ok: false, reason: 'missing-version' }
  if (message.v !== PROTOCOL_VERSION) return { ok: false, reason: 'unsupported-version' }
  return { ok: true, message }
}

/**
 * 校验一条设备发来的整行（`validateDeviceMessage` 的文本版本）。
 * 解码器用它处理坏行，桥接层用它区分「坏消息」和「版本不兼容」。
 */
export function parseDeviceLine(line) {
  const text = String(line).trim()
  if (text === '') return { ok: false, reason: 'empty' }

  let message
  try {
    message = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
  return validateDeviceMessage(message)
}

/**
 * 把任意大小的串口 chunk 切成完整行。
 * 返回的每一项要么是解析后的 JSON，要么是 `{ error }`；坏行只丢掉自己，不打断后面的流。
 * 信封校验交给调用方（`validateDeviceMessage`），这样版本不兼容的 hello 仍能被看见并给出具体提示。
 */
export class LineDecoder {
  #buffer = ''
  #discarding = false
  #maxLineBytes

  constructor({ maxLineBytes = MAX_LINE_BYTES } = {}) {
    this.#maxLineBytes = maxLineBytes
  }

  push(chunk) {
    const frames = []
    this.#buffer += chunk

    for (;;) {
      const newline = this.#buffer.indexOf('\n')
      if (newline === -1) {
        if (this.#discarding) this.#buffer = ''
        if (Buffer.byteLength(this.#buffer, 'utf8') > this.#maxLineBytes) {
          this.#buffer = ''
          this.#discarding = true
          frames.push({ error: 'line-too-long' })
        }
        return frames
      }

      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)

      if (this.#discarding) {
        this.#discarding = false
        continue
      }
      if (line.trim() === '') continue
      if (Buffer.byteLength(line, 'utf8') > this.#maxLineBytes) {
        frames.push({ error: 'line-too-long' })
        continue
      }

      try {
        frames.push(JSON.parse(line))
      } catch {
        frames.push({ error: 'invalid-json' })
      }
    }
  }
}

/** 可选的固件电量读数。未标定的电压仅供排障。 */
export function readPongBattery(frame) {
  const data = frame.battery
  if (!data || !Number.isSafeInteger(data.millivolts) || data.millivolts <= 0) return null
  const { validity, millivolts, bars, alert } = data
  if (validity === 'unknown' && bars === undefined && alert === undefined) {
    return Object.freeze({ validity, millivolts })
  }
  if (validity !== 'valid' || !Number.isInteger(bars) || bars < 1 || bars > 4 ||
      !['normal', 'low', 'critical'].includes(alert)) return null
  return Object.freeze({ validity, millivolts, bars, alert })
}

/** 固件在 hello 里报的身份。别家的 ESP32 也会枚举串口，所以身份必须对得上。 */
export const DEFAULT_DEVICE_IDS = Object.freeze(['stackchan'])

/** 设备身份 + 协议版本都匹配才算握手成功。 */
export function isCompatibleHello(message, { devices = DEFAULT_DEVICE_IDS } = {}) {
  if (message === null || typeof message !== 'object') return false
  if (message.type !== 'hello') return false
  if (message.v !== PROTOCOL_VERSION) return false
  return typeof message.device === 'string' && devices.includes(message.device)
}

export function makeHelloAck({ fw, device }) {
  return { v: PROTOCOL_VERSION, type: 'hello-ack', fw, device }
}

export function makeClockSync(unixMs, utcOffsetMinutes = -new Date(unixMs).getTimezoneOffset()) {
  return { v: PROTOCOL_VERSION, type: 'clock-sync', unixMs, utcOffsetMinutes }
}

export function makeStateMessage({ phase, pending, sessionId, seq }) {
  if (!PHASES.includes(phase)) {
    throw new TypeError(`unknown phase: ${String(phase)}`)
  }
  if (phase === 'waiting') {
    if (!PENDING_KINDS.includes(pending)) {
      throw new TypeError(`unknown pending: ${String(pending)}`)
    }
  } else if (pending !== null) {
    throw new TypeError('pending must be null unless phase is waiting')
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'state',
    sessionId: typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null,
    phase,
    pending,
    seq: Number.isFinite(seq) ? seq : 0,
  }
}

export function makeEventMessage({ event, id }) {
  return { v: PROTOCOL_VERSION, type: 'event', event, id }
}

export function makePing(ts) {
  return { v: PROTOCOL_VERSION, type: 'ping', ts }
}
