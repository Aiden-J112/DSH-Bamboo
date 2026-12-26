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

    const zh = {
      section: 'DSH-Bamboo',
      cardTitle: '邦布连接',
      brightness: '屏幕亮度 · 自动保存到设备',
      wifi: '2.4 GHz Wi-Fi 配置',
      wifiScan: '刷新设备可见网络',
      wifiSelect: '选择网络',
      wifiPassword: 'Wi-Fi 密码',
      wifiApply: '确认配置并验证无线连接',
      wifiKeepUsb: '验证期间保持 USB 数据线连接。',
      wifiSaved: '设备已保存配置，可以拔线。',
      'transportUsb': 'USB',
      'transportWifi': 'Wi-Fi',
      'transportSimulator': '模拟器',
      'wifiNetwork': '当前 Wi-Fi',
      'wifiCount': '已存网络',
      'wifiReplace': '选择要替换的已存网络',
      'wifiForget': '忘记',
      'wifiPair': '重新配对此电脑',
      'wifiPaired': '已配对',
      'wifiUnpaired': '未配对',
      'wifiReset': '清除设备配置',
      'wifiResetConfirm': '确认清除',
      'wifiResetHint': '将清除所有已存网络、电脑配对和时区偏移。',
      'cancel': '取消',
      'clock': '设备时钟',
      'clockYes': '已校时',
      'clockNo': '等待校时',
      battery: '邦布电量',
      readBattery: '查看电池电量',
      batteryEstimate: '估算电量',
      batteryEstimateValue: percent => '约 ' + percent + '%',
      batteryEstimateUsb: '接 USB 时，估算电量可能偏高。',
      batteryEstimateUnavailable: '本次读数无法估算电量。',
      batteryReadVoltage: '本次电压（排障）',
      batteryUnavailable: '暂无有效电压读数，请确认电池已接好。',
      batteryUpgrade: '升级邦布固件后可读取电池电量。',
      batteryLevel: (bars) => bars + ' / 4 格',
      batteryVoltage: '电池电压',
      batteryDiagnosticVoltage: '诊断估算电压（待标定）',
      batteryLow: '电量偏低，请准备充电。',
      batteryCritical: '电量极低，请充电。',
      'lastWifiFailure': '最近一次无线失败',
      'wifiDiagnostics': '读取设备排障信息',
      'wifiNoFailure': '暂无记录',
      'wifi_scan-failed': '设备无法扫描 Wi-Fi',
      'wifi_join-failed': '设备未能加入 Wi-Fi',
      'wifi_discovery-failed': '设备未能发布无线服务',
      'wifi_probe-failed': '无线验证未取得 DSH 当前状态',
      'wifi_save-failed': '设备未能保存配置',
      'wifi_verification-interrupted': '配网验证中断',
      'wifi_battery-critical': '机器人电量极低，设备已停止 Wi-Fi，请充电后重试',
      'wifi_network-disconnected': 'Wi-Fi 已断开',
      'wifi_peer-not-found': '本网络未取得配对电脑的 DSH 状态',
      'wifi_peer-lost': '配对电脑的连接已中断',
      'wifi_no-saved-network': '没有已存网络',
      'wifi_network-not-visible': '附近没有可用的已存网络',
      dim: '暗淡', standard: '标准', bright: '明亮',
      intro: '接入 USB 数据线可配置设备。配对后，邦布也能通过局域网接收 DSH 当前状态。',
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
      protocol: '协议版本',
      fw: '固件',
      loading: '读取中…',
      errorPrefix: '出错了',
      noSession: '没有可观察的会话',
      mainTitle: '机器人',
      connectionFailed: '读不到连接状态',
    }

    // Approximate 1S LiPo reference, not a discharge characterization of this battery.
    // https://www.cdmfc.org/archives/jun20/html/lipo_voltage.html
    const batteryCurve = [
      [3270, 0], [3690, 10], [3750, 20], [3800, 40], [3840, 50], [3870, 60],
      [3950, 70], [4020, 80], [4110, 90], [4200, 100],
    ]

    function estimateBatteryPercent(millivolts) {
      if (!Number.isInteger(millivolts) || millivolts < 3000 || millivolts > 4300) return null
      const next = batteryCurve.findIndex(([voltage]) => millivolts <= voltage)
      if (next < 0) return 100
      if (next === 0) return 0
      const [lowVoltage, lowPercent] = batteryCurve[next - 1]
      const [highVoltage, highPercent] = batteryCurve[next]
      const percent = lowPercent + (millivolts - lowVoltage) / (highVoltage - lowVoltage) * (highPercent - lowPercent)
      return Math.round(percent / 10) * 10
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
      battery: { display: 'inline-flex', gap: 3, verticalAlign: 'middle', marginRight: 8 },
      batteryBar: { width: 8, height: 10, border: '1px solid currentColor', borderRadius: 2, boxSizing: 'border-box' },
      batteryGaugeValue: { display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' },
      batteryGauge: { display: 'inline-flex', alignItems: 'center' },
      batteryGaugeBody: { display: 'inline-block', width: 26, height: 13, padding: 2, boxSizing: 'border-box',
        border: '1px solid currentColor', borderRadius: 3 },
      batteryGaugeTip: { width: 2, height: 5, background: 'currentColor', borderRadius: '0 1px 1px 0' },
      batteryGaugeFill: { display: 'block', height: '100%', background: 'currentColor', borderRadius: 1 },
      batteryAlert: { fontSize: 13, fontWeight: 600 },
      screenReader: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' },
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
      const battery = connection.battery
      const reading = kind === 'connected' ? connection.batteryReading : null
      const estimatedPercent = estimateBatteryPercent(reading?.millivolts)
      const level = battery?.validity === 'valid' ? battery.bars : null
      const batteryAlert = { low: 'batteryLow', critical: 'batteryCritical' }[battery?.alert]
      const batteryNotice = connection.batteryNotice?.alert === battery?.alert ? batteryAlert : null
      const batteryColor = battery?.alert === 'critical' ? 'var(--dsw-alias-state-error-primary)'
        : battery?.alert === 'low' ? 'var(--dsw-alias-state-warn-primary)' : 'inherit'
      const stored = Array.isArray(connection.storedNetworks) ? connection.storedNetworks : []
      const replacing = connection.savedNetworks === 5 &&
        !!props.wifiSsid && !stored.some(network => network.name === props.wifiSsid)
      const transport = { usb: 'transportUsb', wifi: 'transportWifi', simulator: 'transportSimulator' }[connection.transport]
      const row = (label, value) => h('div', { style: styles.row },
        h('span', { style: styles.label }, t(label)), h('span', { style: styles.value }, value))
      const phase = connection.phase || (status && status.session ? status.session.phase : null)
      const phaseLabel = phase ? text(t, 'phase_' + phase, phase) : null
      const pendingLabel = connection.pending ? text(t, 'pending_' + connection.pending, connection.pending) : null
      const selected = status && status.session && status.session.manual ? status.session.manual : ''
      const current = status && status.session ? status.session.sessionId : null

      const labelFor = (session) => {
        const title = typeof session.title === 'string' && session.title !== '' ? session.title : session.sessionId
        return session.running ? title + ' · ' + text(t, 'phase_working', '工作中') : title
      }

      const connectionRow = h('div', { style: styles.row },
        h('span', null,
          h('span', { style: { ...styles.dot, background: kindColor(kind) } }),
          text(t, 'kind_' + kind.replace(/-/g, '_'), kind)
        ),
        h('span', { style: styles.value }, [transport && t(transport), connection.path].filter(Boolean).join(' · ') || '—')
      )

      return h('div', { style: styles.card },
        h('div', { style: styles.titleRow },
          h('div', { style: styles.title }, text(t, 'cardTitle', 'USB')),
          h('button', { type: 'button', style: styles.btn, onClick: onRefresh, disabled: busy === true },
            busy === true ? text(t, 'loading', '…') : text(t, 'refresh', '刷新')
          )
        ),
        h('div', { style: styles.intro }, text(t, 'intro', '')),

        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'connection', '连接情况')),
          connectionRow,
          level !== null ? row('battery', h('span', null,
            h('span', { style: { ...styles.battery, color: batteryColor }, 'aria-hidden': true },
              [1, 2, 3, 4].map(bar => h('span', {
                key: bar,
                style: { ...styles.batteryBar, background: bar <= level ? 'currentColor' : 'transparent' },
              }))
            ),
            t('batteryLevel')(level)
          )) : null,
          batteryAlert ? h('div', { style: { ...styles.batteryAlert, color: batteryColor } }, t(batteryAlert)) : null,
          h('span', { role: 'status', style: styles.screenReader }, batteryNotice
            ? h('span', { key: connection.batteryNotice.id }, t(batteryNotice)) : null),
          typeof connection.clockSynced === 'boolean'
            ? row('clock', t(connection.clockSynced ? 'clockYes' : 'clockNo')) : null,
          reading ? h('div', { role: 'status' },
            estimatedPercent !== null
              ? row('batteryEstimate', h('span', { style: styles.batteryGaugeValue },
                  h('span', { style: styles.batteryGauge, 'aria-hidden': true },
                    h('span', { style: styles.batteryGaugeBody },
                      h('span', { style: { ...styles.batteryGaugeFill, width: estimatedPercent + '%' } })),
                    h('span', { style: styles.batteryGaugeTip })),
                  t('batteryEstimateValue')(estimatedPercent)))
              : h('div', { style: styles.muted }, t(reading.millivolts == null ? 'batteryUnavailable' : 'batteryEstimateUnavailable')),
            estimatedPercent !== null && connection.transport === 'usb'
              ? h('div', { style: styles.muted }, t('batteryEstimateUsb')) : null
          ) : null,
          Number.isInteger(connection.savedNetworks) ? row('wifiCount', String(connection.savedNetworks)) : null,
          connection.wifiNetwork ? row('wifiNetwork', connection.wifiNetwork) : null,
          connection.message ? h('div', { style: styles.muted }, connection.message) : null,
          connection.device
            ? h('div', { style: { ...styles.row, marginTop: 6 } },
                h('span', { style: styles.label }, text(t, 'fw', '固件')),
                h('span', { style: styles.value }, connection.device + ' · ' + (connection.fw || '—'))
              )
            : null,
          kind === 'scanning' ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'noDevice', '')) : null,
          h('div', { style: { marginTop: 10 } },
            h('button', { type: 'button', style: styles.btn, onClick: onRescan, disabled: busy === true },
              text(t, 'rescan', '重新查找设备')
            ),
            h('button', {
              type: 'button',
              style: { ...styles.btn, marginLeft: 8 },
              onClick: props.onReadBattery,
              disabled: busy === true || kind !== 'connected' || connection.batteryRead !== true,
            }, t('readBattery')),
            kind === 'connected' && connection.batteryRead !== true && connection.transport !== 'simulator'
              ? h('div', { style: { ...styles.muted, marginTop: 4 } }, t('batteryUpgrade')) : null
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
          h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiScan }, t('wifiScan')),
          h('form', {
            onSubmit: event => {
              event.preventDefault()
              const input = event.currentTarget.elements.namedItem('wifiPassword')
              const password = input.value
              input.value = ''
              props.onWifiApply({
                ssid: props.wifiSsid, password,
                ...(replacing ? { replace: event.currentTarget.elements.namedItem('wifiReplace').value } : {}),
              })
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
            replacing ? h('label', null, t('wifiReplace'),
              h('select', { name: 'wifiReplace', style: styles.select, disabled: busy, required: true },
                h('option', { value: '' }, '—'),
                stored.map(network => h('option', { key: network.hex, value: network.hex }, network.name))
              )
            ) : null,
            h('label', null, t('wifiPassword'),
              h('input', { name: 'wifiPassword', type: 'password', autoComplete: 'off', disabled: busy || !props.wifiSsid })
            ),
            h('div', { style: styles.muted }, t('wifiKeepUsb')),
            h('button', { type: 'submit', style: styles.btn, disabled: busy || !props.wifiSsid }, t('wifiApply'))
          ),
          connection.wifiResult === 'saved' ? h('div', { role: 'status' }, t('wifiSaved')) : null
        ) : null,
        connection.wifiManagement ? h('div', { style: styles.block },
          stored.map(network => h('div', { key: network.hex, style: styles.row },
            h('span', { style: styles.value }, network.name),
            h('button', { type: 'button', style: styles.btn, disabled: busy,
              onClick: () => props.onWifiForget(network.hex),
              'aria-label': t('wifiForget') + ' ' + network.name,
            }, t('wifiForget'))
          )),
          h('div', { style: styles.row },
            t(connection.paired ? 'wifiPaired' : 'wifiUnpaired'),
            h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiPair }, t('wifiPair'))
          ),
          props.resetToken ? h('div', null,
            h('p', { style: styles.muted }, t('wifiResetHint')),
            h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiReset }, t('wifiResetConfirm')),
            h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiResetCancel }, t('cancel'))
          ) : h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiResetArm }, t('wifiReset'))
        ) : null,
        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'session', '观察的会话')),
          h('select', {
            style: styles.select,
            value: selected,
            disabled: busy === true,
            onChange: (event) => onSelect(event.target.value === '' ? null : event.target.value),
          },
            h('option', { value: '' }, text(t, 'autoSession', '自动跟随')),
            sessions.map((session) => h('option', { key: session.sessionId, value: session.sessionId }, labelFor(session)))
          ),
          sessions.length === 0 ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'noSession', '')) : null,
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('span', { style: styles.label }, text(t, 'state', '当前状态')),
            h('span', null, [phaseLabel, pendingLabel].filter(Boolean).join(' · ') || '—')
          ),
          current ? h('div', { style: { ...styles.muted, marginTop: 4, wordBreak: 'break-all' } }, current) : null
        ),

        h('div', { style: styles.block },
          h('div', { style: styles.blockTitle }, text(t, 'advanced', '模拟与排障')),
          h('label', { style: { ...styles.row, justifyContent: 'flex-start', cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: status ? status.simulated === true : false,
              disabled: busy === true,
              onChange: (event) => onSimulate(event.target.checked),
            }),
            h('span', null, text(t, 'simulate', '模拟器'))
          ),
          h('div', { style: { ...styles.muted, marginTop: 4 } }, text(t, 'simulateHint', '')),
          status && status.simulated === true
            ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'simulateOn', ''))
            : null,
          status && status.serialAvailable === false
            ? h('div', { style: { ...styles.muted, marginTop: 6 } }, text(t, 'serialMissing', ''))
            : null,
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('span', { style: styles.label }, text(t, 'protocol', '协议版本')),
            h('span', { style: styles.value }, String(status && status.protocolVersion !== undefined ? status.protocolVersion : '—'))
          ),
          reading?.millivolts != null
            ? row('batteryReadVoltage', (reading.millivolts / 1000).toFixed(2) + ' V') : null,
          battery ? row(battery.validity === 'valid' ? 'batteryVoltage' : 'batteryDiagnosticVoltage',
            (battery.millivolts / 1000).toFixed(3) + ' V') : null,
          connection.wifiManagement ? h('div', null,
            row('lastWifiFailure', connection.lastWifiFailure ? text(t, 'wifi_' + connection.lastWifiFailure, '未知的无线错误') : t('wifiNoFailure')),
            h('button', { type: 'button', style: styles.btn, disabled: busy, onClick: props.onWifiInfo }, t('wifiDiagnostics'))
          ) : null
        ),

        error ? h('div', { style: styles.error }, text(t, 'errorPrefix', '出错了') + '：' + (/\p{Script=Han}/u.test(error) ? error : '无法完成插件请求，请重试')) : null
      )
    }

    /** 每张卡片实例自己的状态；RPC 连接由外层 ctx 提供，不放进 React 状态。 */
    function makeContainer(connection, translate) {
      const call = async (endpoint, payload) => {
        const response = await connection.rpc.call(CHANNEL, endpoint, payload)
        if (!response || response.ok !== true) {
          throw new Error(response && response.error ? response.error.message : '无法完成插件请求，请重试')
        }
        return response.value
      }

      return function BambooSettings() {
        const [status, setStatus] = useState(null)
        const [sessions, setSessions] = useState([])
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState(null)
        const [statusError, setStatusError] = useState(null)
        const [sessionsError, setSessionsError] = useState(null)
        const [wifiNetworks, setWifiNetworks] = useState([])
        const [wifiSsid, setWifiSsid] = useState('')
        const [resetToken, setResetToken] = useState('')
        const mounted = useRef(true)
        const refreshes = useRef({ next: 0, status: 0, sessions: 0 })

        const refresh = useCallback((clearError = false) => {
          if (clearError) setError(null)
          const order = refreshes.current
          const sequence = ++order.next
          async function refreshEndpoint(endpoint, applyValue, applyError) {
            try {
              const value = await call(endpoint, {})
              if (!mounted.current || sequence < order[endpoint]) return
              order[endpoint] = sequence
              applyValue(value)
              applyError(null)
            } catch (failure) {
              if (!mounted.current || sequence < order[endpoint]) return
              order[endpoint] = sequence
              applyError(failure?.message ?? String(failure))
            }
          }
          void refreshEndpoint('status', setStatus, setStatusError)
          void refreshEndpoint('sessions', value => {
            setSessions(Array.isArray(value?.items) ? value.items : [])
          }, setSessionsError)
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
              } else if (endpoint === 'wifi-reset-arm') {
                setResetToken(next.token)
              } else {
                refreshes.current.status = ++refreshes.current.next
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
          error: error ?? statusError ?? sessionsError,
          t: translate,
          onRefresh: () => { void refresh(true) },
          onSelect: (sessionId) => { void act('select', { sessionId }) },
          onRescan: () => { void act('rescan', {}) },
          onReadBattery: () => { void act('battery-read', {}) },
          onBrightness: level => { void act('brightness', { level }) },
          wifiNetworks,
          wifiSsid,
          onWifiSelect: setWifiSsid,
          onWifiScan: () => { void act('wifi-scan', {}) },
          onWifiApply: payload => { void act('wifi-configure', payload) },
          onWifiForget: ssidHex => { void act('wifi-forget', { ssidHex }) },
          onWifiPair: () => { void act('wifi-pair', {}) },
          onWifiInfo: () => { void act('wifi-info', {}) },
          resetToken,
          onWifiResetArm: () => { void act('wifi-reset-arm', {}) },
          onWifiResetCancel: () => setResetToken(''),
          onWifiReset: () => {
            void act('wifi-reset', { token: resetToken })
            setResetToken('')
          },
          onSimulate: (enabled) => { void act('simulate', { enabled }) },
        })
      }
    }

    return {
      inject: ['slots', 'connection'],
      apply(inner) {
        const translate = key => zh[key]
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
