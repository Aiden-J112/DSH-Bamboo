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

test('查看电池电量按钮只在设备支持时可用，点击后显示本次估算值', async () => {
  let connection = { kind: 'connected', transport: 'usb' }
  let readCount = 0
  const card = mountSettingsCard({
    call: async (_channel, endpoint) => {
      if (endpoint === 'sessions') return { ok: true, value: { items: [] } }
      if (endpoint === 'battery-read') {
        readCount++
        connection = { ...connection, batteryReading: { millivolts: 3780 } }
      }
      return { ok: true, value: { connection } }
    },
  })
  const findButton = node => {
    if (node?.tag === 'button' && node.children.includes('查看电池电量')) return node
    const children = Array.isArray(node) ? node : node?.children ?? []
    return children.map(findButton).find(Boolean)
  }
  await setImmediate()
  assert.equal(findButton(card.tree()).props.disabled, true)
  assert.match(card.render(), /升级邦布固件/)
  connection = { ...connection, batteryRead: true }
  card.refresh()
  await setImmediate()
  const button = findButton(card.tree())
  assert.equal(button.props.disabled, false)
  assert.equal(readCount, 0)
  button.props.onClick()
  await setImmediate()
  assert.equal(readCount, 1)
  assert.match(card.render(), /本次估算电压（待标定）.*3[.]78 V/)
  assert.doesNotMatch(card.render(), /[0-4] \/ 4 格/)
})
