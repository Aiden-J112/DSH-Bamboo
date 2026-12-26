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

test('查看电池电量显示参考百分比和电池图标，电压保留在排障区', async () => {
  let connection = { kind: 'connected', transport: 'usb' }
  let readCount = 0
  let millivolts = 3780
  const card = mountSettingsCard({
    call: async (_channel, endpoint) => {
      if (endpoint === 'sessions') return { ok: true, value: { items: [] } }
      if (endpoint === 'battery-read') {
        readCount++
        connection = { ...connection, batteryReading: { millivolts } }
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
  const rendered = card.render()
  const troubleshooting = rendered.indexOf('模拟与排障')
  assert.ok(troubleshooting > 0)
  const main = rendered.slice(0, troubleshooting)
  assert.match(main, /估算电量.*约 30%/)
  assert.match(main, /"width":"30%"/)
  assert.match(main, /接 USB 时，估算电量可能偏高/)
  assert.doesNotMatch(main, /3[.]78 V/)
  assert.match(rendered.slice(troubleshooting), /本次电压（排障）.*3[.]78 V/)
  assert.doesNotMatch(rendered, /[0-4] \/ 4 格/)

  for (const [mv, expected] of [[3270, 0], [4200, 100]]) {
    millivolts = mv
    findButton(card.tree()).props.onClick()
    await setImmediate()
    assert.ok(card.render().includes('约 ' + expected + '%'))
  }

  millivolts = 4450
  findButton(card.tree()).props.onClick()
  await setImmediate()
  assert.match(card.render(), /本次读数无法估算电量/)
  assert.doesNotMatch(card.render(), /约 \d+%/)
  assert.match(card.render(), /本次电压（排障）.*4[.]45 V/)

  millivolts = null
  findButton(card.tree()).props.onClick()
  await setImmediate()
  assert.match(card.render(), /暂无有效电压读数/)
  assert.doesNotMatch(card.render(), /本次电压（排障）|约 \d+%/)
})
