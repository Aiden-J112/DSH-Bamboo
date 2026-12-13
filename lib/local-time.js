import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function readWindowsLocalTime() {
  // DSH 的 Node 子进程会缓存时区。每次握手从新的系统进程取得同一时刻的时间戳和偏移。
  const executable = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = '$t = [DateTimeOffset]::Now; $t.ToUnixTimeMilliseconds(); [int]$t.Offset.TotalMinutes'
  const { stdout } = await run(executable, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    timeout: 2000,
    maxBuffer: 1024,
  })
  const parts = stdout.trim().split(/\s+/)
  const [unixMs, utcOffsetMinutes] = parts.map(Number)
  if (parts.length !== 2 || !Number.isSafeInteger(unixMs) || !Number.isInteger(utcOffsetMinutes)) {
    throw new Error('无法读取 Windows 当地时间')
  }
  return { unixMs, utcOffsetMinutes }
}
