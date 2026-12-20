// DSH-Bamboo 桥接的客户端半：设置页里的一张卡片。
//
// 打包成 DSH 的浏览器模块格式（window.__ModuleLoader__.load + lazy factory）。
// 不引入任何客户端 UI 包：只 require('react')，其余全靠宿主主题 token 和原生元素，
// 这样 DSH 升级时这张卡片不会因为内部组件改名而崩掉。

window.__ModuleLoader__.load({
  id: 'dsh-bamboo',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const CHANNEL = '/dsh-bamboo'
    const NS = 'dsh-bamboo'

    const zh = {
      section: 'DSH-Bamboo',
      cardTitle: 'USB 串口同步',
      brightness: '屏幕亮度 · 自动保存到设备',
      wifi: '2.4 GHz Wi-Fi 配置',
      wifiScan: '刷新设备可见网络',
      wifiSelect: '选择网络',
      wifiPassword: 'Wi-Fi 密码',
      wifiApply: '确认配置并验证无线连接',
      wifiKeepUsb: '验证期间保持 USB 数据线连接。',
      wifiSaved: '设备已保存配置，可以拔线。',
      wifiNetwork: '设备已保存的网络',
      dim: '暗淡', standard: '标准', bright: '明亮',
      intro: '用一根 USB 数据线把机器人接在电脑上，插件会把 DSH 的工作状态发过去。不用单独开助手，也不用选串口。',
      connection: '连接情况',
      session: '观察的会话',
      state: '当前状态',
      advanced: '模拟与排障',
      kind_stopped: '已停止',
      kind_scanning: '正在查找设备',
      kind_connecting: '正在握手',
      kind_connected: '已连接',
      kind_disconnected: '未连接',
      kind_incompatible: '设备不兼容',
      kind_busy: '串口被占用',
      kind_open_failed: '打不开串口',
      kind_scan_failed: '查找串口失败',
      phase_idle: '空闲',
      phase_working: '工作中',
      phase_waiting: '等待输入',
      pending_approval: '等你批准',
      pending_question: '等你回答',
      pending_other: '等你处理',
      noDevice: '还没有找到设备。插上 USB 数据线后会自动重连。',
      autoSession: '自动跟随（优先正在工作的会话）',
      refresh: '刷新',
      rescan: '重新查找设备',
      simulate: '开启模拟机器人',
      simulateHint: '没有硬件时，用命名管道接入一个模拟机器人，验证同一套消息。',
      simulateOn: '模拟通道已开启，等待模拟端连接。',
      serialMissing: '串口驱动不可用，只能使用模拟机器人。',
      scopeNote: '验证范围：模拟通道与消息链路已可验证；真板串口要等到货后实测。',
      protocol: '协议版本',
      fw: '固件',
      loading: '读取中…',
      errorPrefix: '出错了',
      noSession: '没有可观察的会话',
      mainTitle: '机器人',
      connectionFailed: '读不到连接状态',
    }

    const en = {
      section: 'DSH-Bamboo',
      cardTitle: 'USB state sync',
      brightness: 'Brightness · saved to device',
      wifi: '2.4 GHz Wi-Fi setup',
      wifiScan: 'Refresh networks visible to the device',
      wifiSelect: 'Select a network',
      wifiPassword: 'Wi-Fi password',
      wifiApply: 'Confirm and verify wireless connection',
      wifiKeepUsb: 'Keep the USB data cable connected during verification.',
      wifiSaved: 'The device saved the network. You can unplug the cable.',
      wifiNetwork: 'Saved device network',
      dim: 'Dim', standard: 'Standard', bright: 'Bright',
      intro: 'Plug the robot into this computer with a USB cable and the plugin sends DSH work state over serial. No separate helper and no port picking.',
      connection: 'Connection',
      session: 'Watched session',
      state: 'Current state',
      advanced: 'Simulator and troubleshooting',
      kind_stopped: 'Stopped',
      kind_scanning: 'Looking for the device',
      kind_connecting: 'Handshaking',
      kind_connected: 'Connected',
      kind_disconnected: 'Not connected',
      kind_incompatible: 'Incompatible device',
      kind_busy: 'Port busy',
      kind_open_failed: 'Cannot open port',
      kind_scan_failed: 'Port scan failed',
      phase_idle: 'Idle',
      phase_working: 'Working',
      phase_waiting: 'Waiting for input',
      pending_approval: 'Waiting for approval',
      pending_question: 'Waiting for an answer',
      pending_other: 'Waiting for you',
      noDevice: 'No device yet. Plug in the USB cable and it reconnects automatically.',
      autoSession: 'Follow automatically (running session first)',
      refresh: 'Refresh',
      rescan: 'Find device again',
      simulate: 'Enable simulator',
      simulateHint: 'Without hardware, attach a simulator over the named pipe and verify the same messages.',
      simulateOn: 'Simulator channel is open, waiting for the simulator to connect.',
      serialMissing: 'The serial driver is unavailable; only the simulator can be used.',
      scopeNote: 'Verified scope: the simulator and message chain. Real-board serial is verified once the board arrives.',
      protocol: 'Protocol',
      fw: 'Firmware',
      loading: 'Loading…',
      errorPrefix: 'Something went wrong',
      noSession: 'No observable session',
      mainTitle: 'Robot',
      connectionFailed: 'Cannot read the connection state',
    }

    const styles = {
      card: {
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 12,
        padding: '16px 20px',
        maxWidth: 520,
        color: 'var(--dsw-alias-label-primary)',
      },
      titleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
      title: { fontSize: 14, fontWeight: 600 },
      intro: { color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.7, marginTop: 6 },
      block: { borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 16, paddingTop: 16 },
      blockTitle: { fontSize: 13, fontWeight: 600, marginBottom: 8 },
      row: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between', fontSize: 13, lineHeight: 1.9 },
      label: { color: 'var(--dsw-alias-label-secondary)' },
      value: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12, wordBreak: 'break-all' },
      muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: 1.6 },
      btn: {
        font: 'inherit',
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        height: 32,
        padding: '0 14px',
        borderRadius: 999,
        fontSize: 13,
      },
      select: {
        font: 'inherit',
        fontSize: 13,
        height: 32,
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        padding: '0 8px',
        maxWidth: 320,
      },
      dot: { width: 8, height: 8, borderRadius: 999, display: 'inline-block', marginRight: 6 },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: 1.6, marginTop: 8 },
    }

    function kindColor(kind) {
      if (kind === 'connected') return 'var(--dsw-alias-state-success-primary)'
      if (kind === 'busy' || kind === 'incompatible' || kind === 'open-failed' || kind === 'scan-failed') {
        return 'var(--dsw-alias-state-warn-primary)'
      }
      if (kind === 'connecting') return 'var(--dsw-alias-brand-primary)'
      return 'var(--dsw-alias-state-idle-primary)'
    }

    function text(t, key, fallback) {
      const value = t(key)
      if (value === undefined || value === null || value === '') return fallback
      return value === key ? key : value
    }

    function View(props) {
      const { status, sessions, busy, error, onRefresh, onSelect, onRescan, onSimulate, t } = props
      const connection = status && status.connection ? status.connection : {}
      const kind = connection.kind || 'stopped'
      const phase = connection.phase || (status && status.session ? status.session.phase : null)
      const phaseLabel = phase ? text(t, 'phase_' + phase, phase) : null
      const pendingLabel = connection.pending ? text(t, 'pending_' + connection.pending, connection.pending) : null
      const selected = status && status.session && status.session.manual ? status.session.manual : ''
      const current = status && status.session ? status.session.sessionId : null

      const labelFor = (session) => {
        const title = typeof session.title === 'string' && session.title !== '' ? session.title : session.sessionId
        return session.running ? title + ' · ' + text(t, 'phase_working', 'working') : title
      }

      const connectionRow = h('div', { style: styles.row },
        h('span', null,
          h('span', { style: { ...styles.dot, background: kindColor(kind) } }),
          text(t, 'kind_' + kind.replace(/-/g, '_'), kind)
        ),
        h('span', { style: styles.value }, connection.path || '—')
      )

      return h('div', { style: styles.card },
        h('div', { style: styles.titleRow },
          h('div', { style: styles.title }, text(t, 'cardTitle', 'USB')),
          h('button', { type: 'button', style: styles.btn, onClick: onRefresh, disabled: busy === true },
            busy === true ? text(t, 'loading', '…') : text(t, 'refresh', 'Refresh')
          )
        ),
        h('div', { style: styles.intro }, text(t, 'intro', '')),

        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'connection', 'Connection')),
          connectionRow,
          connection.message ? h('div', { style: styles.muted }, connection.message) : null,
          connection.device
            ? h('div', { style: { ...styles.row, marginTop: 6 } },
                h('span', { style: styles.label }, text(t, 'fw', 'Firmware')),
                h('span', { style: styles.value }, connection.device + ' · ' + (connection.fw || '—'))
              )
            : null,
          kind === 'scanning' ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'noDevice', '')) : null,
          h('div', { style: { marginTop: 10 } },
            h('button', { type: 'button', style: styles.btn, onClick: onRescan, disabled: busy === true },
              text(t, 'rescan', 'Rescan')
            )
          )
        ),

        Number.isInteger(connection.brightness) ? h('div', { style: styles.block },
          h('label', null, h('div', { style: styles.blockTitle }, t('brightness')),
            h('select', {
              style: styles.select, disabled: busy, value: connection.brightness,
              onChange: e => props.onBrightness(Number(e.target.value)),
            }, ['dim', 'standard', 'bright'].map((key, i) => h('option', { key, value: i }, t(key))))
          )
        ) : null,
        connection.wifiSetup ? h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, t('wifi')),
          connection.wifiNetwork ? h('div', { style: styles.row },
            h('span', null, t('wifiNetwork')), h('span', null, connection.wifiNetwork)
          ) : null,
          h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiScan }, t('wifiScan')),
          h('form', {
            onSubmit: event => {
              event.preventDefault()
              const input = event.currentTarget.elements.namedItem('wifiPassword')
              const password = input.value
              input.value = ''
              props.onWifiApply({ ssid: props.wifiSsid, password })
            },
          },
            h('label', null, t('wifiSelect'),
              h('select', {
                style: styles.select, disabled: busy || !props.wifiNetworks.length, value: props.wifiSsid,
                onChange: event => props.onWifiSelect(event.target.value),
              },
                h('option', { value: '' }, '—'),
                props.wifiNetworks.map(name => h('option', { key: name, value: name }, name))
              )
            ),
            h('label', null, t('wifiPassword'),
              h('input', { name: 'wifiPassword', type: 'password', autoComplete: 'off', disabled: busy || !props.wifiSsid })
            ),
            h('div', { style: styles.muted }, t('wifiKeepUsb')),
            h('button', { type: 'submit', style: styles.btn, disabled: busy || !props.wifiSsid }, t('wifiApply'))
          ),
          connection.wifiResult === 'saved' ? h('div', { role: 'status' }, t('wifiSaved')) : null
        ) : null,
        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'session', 'Session')),
          h('select', {
            style: styles.select,
            value: selected,
            disabled: busy === true,
            onChange: (event) => onSelect(event.target.value === '' ? null : event.target.value),
          },
            h('option', { value: '' }, text(t, 'autoSession', 'auto')),
            sessions.map((session) => h('option', { key: session.sessionId, value: session.sessionId }, labelFor(session)))
          ),
          sessions.length === 0 ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'noSession', '')) : null,
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('span', { style: styles.label }, text(t, 'state', 'State')),
            h('span', null, [phaseLabel, pendingLabel].filter(Boolean).join(' · ') || '—')
          ),
          current ? h('div', { style: { ...styles.muted, marginTop: 4, wordBreak: 'break-all' } }, current) : null
        ),

        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'advanced', 'Advanced')),
          h('label', { style: { ...styles.row, justifyContent: 'flex-start', cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: status ? status.simulated === true : false,
              disabled: busy === true,
              onChange: (event) => onSimulate(event.target.checked),
            }),
            h('span', null, text(t, 'simulate', 'Simulator'))
          ),
          h('div', { style: { ...styles.muted, marginTop: 4 } }, text(t, 'simulateHint', '')),
          status && status.simulated === true
            ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'simulateOn', ''))
            : null,
          status && status.serialAvailable === false
            ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'serialMissing', ''))
            : null,
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('span', { style: styles.label }, text(t, 'protocol', 'Protocol')),
            h('span', { style: styles.value }, String(status && status.protocolVersion !== undefined ? status.protocolVersion : '—'))
          ),
          h('div', { style: { ...styles.muted, marginTop: 8 } }, text(t, 'scopeNote', ''))
        ),

        error ? h('div', { style: styles.error }, text(t, 'errorPrefix', 'Error') + '：' + error) : null
      )
    }

    /** 每张卡片实例自己的状态；RPC 连接由外层 ctx 提供，不放进 React 状态。 */
    function makeContainer(connection, translate) {
      const call = async (endpoint, payload) => {
        const response = await connection.rpc.call(CHANNEL, endpoint, payload)
        if (!response || response.ok !== true) {
          throw new Error(response && response.error ? response.error.message : 'RPC failed')
        }
        return response.value
      }

      return function BambooSettings() {
        const [status, setStatus] = useState(null)
        const [sessions, setSessions] = useState([])
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState(null)
        const [wifiNetworks, setWifiNetworks] = useState([])
        const [wifiSsid, setWifiSsid] = useState('')
        const mounted = useRef(true)

        const refresh = useCallback(async (clearError = false) => {
          try {
            const results = await Promise.all([call('status', {}), call('sessions', {})])
            if (!mounted.current) return
            setStatus(results[0])
            setSessions(results[1] && Array.isArray(results[1].items) ? results[1].items : [])
            if (clearError) setError(null)
          } catch (failure) {
            if (!mounted.current) return
            setError(failure && failure.message ? failure.message : String(failure))
          }
        }, [])

        useEffect(() => {
          mounted.current = true
          void refresh()
          const timer = setInterval(() => { void refresh() }, 3000)
          return () => {
            mounted.current = false
            clearInterval(timer)
          }
        }, [refresh])

        const act = useCallback(async (endpoint, payload) => {
          setBusy(true)
          try {
            const next = await call(endpoint, payload)
            if (mounted.current && next && typeof next === 'object') {
              if (endpoint === 'wifi-scan') {
                setWifiNetworks(next.networks)
                setWifiSsid(old => next.current || (next.networks.includes(old) ? old : ''))
              } else {
                setStatus(next)
              }
            }
            setError(null)
          } catch (failure) {
            if (mounted.current) setError(failure && failure.message ? failure.message : String(failure))
          } finally {
            if (mounted.current) setBusy(false)
          }
        }, [])

        return h(View, {
          status,
          sessions,
          busy,
          error,
          t: translate,
          onRefresh: () => { void refresh(true) },
          onSelect: (sessionId) => { void act('select', { sessionId }) },
          onRescan: () => { void act('rescan', {}) },
          onBrightness: level => { void act('brightness', { level }) },
          wifiNetworks,
          wifiSsid,
          onWifiSelect: setWifiSsid,
          onWifiScan: () => { void act('wifi-scan', {}) },
          onWifiApply: payload => { void act('wifi-configure', payload) },
          onSimulate: (enabled) => { void act('simulate', { enabled }) },
        })
      }
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      apply(inner) {
        const translate = inner.locale.bind(NS)
        inner.effect(
          () => inner.locale.register(NS, { zh: zh, en: en }),
          'dsh-bamboo: locale dictionaries'
        )
        const Settings = makeContainer(inner.connection, translate)
        inner.slots.inject('settings.section', () => inner.slots.register(
          {
            name: 'settings.section',
            id: 'dsh-bamboo',
            order: 2,
            label: () => translate('section'),
          },
          Settings
        ))
      },
    }
  },
})
