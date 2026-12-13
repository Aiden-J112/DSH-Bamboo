#!/usr/bin/env node
// 串口自检：只列可用端口，不打开、不写入。
// 用来确认插件自带的串口绑定能在当前 DSH / Node 版本上加载。
//
// 用法（仓库根目录）：
//   node tools/serial-probe.mjs

import { createDefaultDriver, pickSerialCandidates } from '../lib/serial.js'

const driver = createDefaultDriver({ log: console })

if (driver === null) {
  process.stderr.write('没有可用的串口驱动。\n')
  process.stderr.write('插件会退回模拟通道；真板串口需要先把 vendor/serial-binding.node 对应到当前平台。\n')
  process.exit(1)
}

process.stdout.write(`串口驱动：${driver.id}\n`)
process.stdout.write(`Node ${process.versions.node} · Electron ${process.versions.electron ?? '—'} · ${process.platform}-${process.arch}\n\n`)

const ports = await driver.list()
if (ports.length === 0) {
  process.stdout.write('没有找到串口。插上板子后再试一次。\n')
  process.exit(0)
}

process.stdout.write(`共 ${ports.length} 个端口，其中 ${pickSerialCandidates(ports).length} 个可能是串口芯片：\n`)
for (const port of ports) {
  const vid = port.vendorId ? `VID ${port.vendorId}` : '无厂商信息'
  process.stdout.write(`  ${port.path}  ${vid}  ${port.manufacturer ?? ''}\n`)
}
