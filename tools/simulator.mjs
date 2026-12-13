#!/usr/bin/env node
// 模拟机器人：用命名管道接上插件，走和真板完全相同的消息。
//
// 用法（仓库根目录）：
//   node tools/simulator.mjs
//
// 先在 DSH 设置页打开「开启模拟机器人」，再运行本脚本。按 Ctrl+C 结束。

import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PIPENAME = process.env.STACKCHAN_PIPE ?? 'dsh-bamboo'
const PROTOCOL_VERSION = 1
const FW = 'sim-0.1.0'

const path = process.platform === 'win32'
  ? `\\\\.\\pipe\\${PIPENAME}`
  : join(tmpdir(), `${PIPENAME}.sock`)

function log(direction, line) {
  const time = new Date().toISOString().slice(11, 23)
  const arrow = direction === 'in' ? '←' : '→'
  process.stdout.write(`${time} ${arrow} ${line}\n`)
}

const socket = net.connect(path)
socket.setEncoding('utf8')

let buffer = ''
let helloAck = false
const seenEvents = new Set()

socket.on('connect', () => {
  process.stdout.write(`已连接 ${path}\n`)
  write({ v: PROTOCOL_VERSION, type: 'hello', device: 'stackchan', fw: FW })
})

socket.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const index = buffer.indexOf('\n')
    if (index === -1) return
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (line === '') continue
    handle(line)
  }
})

socket.on('close', () => {
  process.stdout.write('连接已关闭\n')
  process.exit(0)
})

socket.on('error', (error) => {
  process.stderr.write(`连接失败：${error.message}\n`)
  process.stderr.write('先在 DSH 设置页打开「开启模拟机器人」，再运行本脚本。\n')
  process.exit(1)
})

function write(message) {
  const line = JSON.stringify(message)
  log('out', line)
  socket.write(`${line}\n`)
}

function handle(line) {
  log('in', line)
  let message
  try {
    message = JSON.parse(line)
  } catch {
    process.stderr.write('收到无法解析的行\n')
    return
  }
  if (message.type === 'hello-ack') {
    helloAck = true
    process.stdout.write(`握手完成，插件协议 v${message.v}\n`)
    return
  }
  if (message.type === 'ping') {
    write({ v: PROTOCOL_VERSION, type: 'pong' })
    return
  }
  if (message.type === 'state') {
    process.stdout.write(
      `状态：${message.phase}${message.pending ? `（${message.pending}）` : ''} · 会话 ${message.sessionId ?? '—'}\n`,
    )
    return
  }
  if (message.type === 'event') {
    if (seenEvents.has(message.id)) {
      process.stdout.write(`重复事件已忽略：${message.id}\n`)
    } else {
      seenEvents.add(message.id)
      process.stdout.write(`一次性事件：${message.event} (${message.id})\n`)
    }
  }
}

process.on('SIGINT', () => {
  socket.end()
  process.exit(0)
})
