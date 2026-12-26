import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { mountSettingsCard } from './support/settings-card.js'

test('设置卡在会话读取失败或卡住时仍显示设备状态、过期和断线', async () => {
  const low = { validity: 'valid', millivolts: 3550, bars: 1, alert: 'low' }
  let status = { kind: 'connected', transport: 'usb', battery: low }
  let sessions = () => Promise.resolve({ ok: true, value: { items: [] } })
  const card = mountSettingsCard({
    call: async (_channel, endpoint) => endpoint === 'status'
      ? { ok: true, value: { connection: status } } : sessions(),
  })
  await setImmediate()
  assert.match(card.render(), /3\.550 V/)

  status = { ...status, battery: null }
  sessions = () => Promise.resolve({ ok: false, error: { message: '读取会话状态失败' } })
  card.refresh()
  await setImmediate()
  assert.match(card.render(), /读取会话状态失败/)
  assert.doesNotMatch(card.render(), /邦布电量|3\.550 V/)

  status = { ...status, battery: low }
  card.refresh()
  await setImmediate()
  assert.match(card.render(), /3\.550 V/)

  status = { kind: 'disconnected' }
  sessions = () => new Promise(() => {})
  card.refresh()
  await setImmediate()
  assert.match(card.render(), /未连接/)
  assert.doesNotMatch(card.render(), /邦布电量|3\.550 V/)
})
