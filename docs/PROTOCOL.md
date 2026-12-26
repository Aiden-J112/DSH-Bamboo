# DSH-Bamboo USB 与无线消息约定

电量接入候选组合为固件 0.5.2 和 DSH-Bamboo 0.3.0-dev.28。USB 与无线使用同版 JSON 消息。无线连接先发现配对设备并验证连接身份，再同步电脑时间和当前状态。只有 USB 可执行配网和管理写入。

协议版本：**1**。改动既有消息的必填字段或语义时同时提升版本号；固件在握手时比对版本，不匹配就断开并在屏幕上提示。新增的 `clock-sync` 是兼容扩展，旧固件会忽略它。

## 按需读取电池电压

支持的设备在 USB 和无线的 `hello` 中发送 `batteryRead: true`。握手后 Host 可发送 `{"v":1,"type":"battery-read","id":1}`，设备回传 `{"v":1,"type":"battery-read-ack","id":1,"millivolts":3780}`。超出诊断范围时电压为 `null`。这是单次 ADC 估算，USB 供电时无法由电压判定是否装有电池。该操作不启动采样历史或低电判断。

## 线路

- **串口参数**：斑梨板使用 CH343 转接，插件默认 `115200`、8 数据位、无校验、1 停止位、无流控。
- **编码**：UTF-8，**一行一条 JSON**，以 `\n` 结尾。单行上限 1 KiB，超长行整行丢弃。
- **方向**：Host（DSH 插件）与设备（固件 / 模拟器）都能主动发。

## 时序

```
设备                      插件
 │  hello（设备主动）  →   │
 │   ←  hello-ack        │
 │   ←  clock-sync       │
 │   ←  state（当前快照） │
 │ usb-snapshot-ack   →  │（设备声明支持的 USB 通道）
 │   ←  state / event / ping …
 │  pong  →               │
```

1. 插件打开串口后先发 `hello` 探测，3 秒内没收到设备的 `hello` 就关掉这个端口，从下一个候选端口继续找（下一次扫描也从刚失败的那个端口后面开始，不会一直卡在同一个口上）。
2. 设备连上后**主动**发 `hello`。插件校验身份和版本，将 `hello-ack` 和 `clock-sync` 按顺序一次写入，再读取和发送当前 `state`。校时独立于会话状态。
3. 设备声明 `usbSnapshotAck: true` 时，插件在首个 USB `state` 中携带 `usbSnapshot`，为当前快照生成 32 位十六进制字符的标记。固件确认该帧已接收并接受后，以 `usb-snapshot-ack` 回显同一个标记。插件收到本次握手的匹配确认后才切换到 USB 并关闭无线通道。该字段仅用于 USB。
4. 无线连接及声明 `liveDsh: true` 的 USB 连接每 2 秒发 `ping`。插件 6 秒未收到有效 `pong` 时判通信失联。设备已取得首个状态后，持续 6 秒未收到有效消息或未收到有效快照都可触发重连。插件独立轮询会话状态，读取成功可重发相同的当前快照。
5. 设备重启会以新的 `bootId` 发送 `hello`，插件重新握手和校时，并同步当前 `state`。同一个串口会话内，同一启动标识的 `hello` 只握手一次。打开新的串口会话后仍会重新握手。旧固件省略 `bootId` 时，重复的 `hello` 沿用重启处理。

## 设备 → 插件

### hello

```json
{"v":1,"type":"hello","device":"stackchan","fw":"0.5.0","bootId":3450905132,"liveDsh":true,"usbSnapshotAck":true}
```

| 字段 | 说明 |
| --- | --- |
| `v` | 协议版本，必须等于插件版本 |
| `device` | 设备身份，默认只认 `stackchan` |
| `fw` | 固件版本，仅用于显示 |
| `bootId` | 可选，本次上电生成的无符号 32 位整数。固件主动发送与回应探测时使用同一标识 |
| `liveDsh` | 可选，`true` 表示 USB 使用在线 DSH 的心跳和状态时序。无线连接也使用该时序 |
| `usbSnapshotAck` | 可选，`true` 表示固件会确认携带 `usbSnapshot` 的首个 USB 快照 |

### usb-snapshot-ack

```json
{"v":1,"type":"usb-snapshot-ack","usbSnapshot":"0123456789abcdef0123456789abcdef"}
```

### pong

```json
{"v":1,"type":"pong"}
```

回应 `ping`。在线 DSH 通道用协议版本匹配的 `pong` 确认设备仍在线。旧设备通道收到任意字节即刷新插件侧的失联计时。

支持电量的设备在 USB 和已配对 Wi-Fi 的同一条心跳回复里附带可选字段 `battery`。原有校时结果 `clockSynced` 仍独立更新。

```json
{"v":1,"type":"pong","clockSynced":true,"battery":{"validity":"valid","millivolts":3550,"bars":1,"alert":"low"}}
```

| 字段 | 取值和用法 |
| --- | --- |
| `validity` | `valid` 为设备已确认可分档，`unknown` 为未知，`invalid` 为读数无效 |
| `millivolts` | 电压，单位 mV。设备显式开启 ADC 诊断时，`unknown` 可附带待标定的估算电压 |
| `bars` | 设备估算的四格档位，整数 1 至 4，仅在 `valid` 时提供 |
| `alert` | 设备判定的 `normal`、`low` 或 `critical`，仅在 `valid` 时提供 |

插件仅采用当前已同步快照的连接。缺字段、无可用读数、约 5 秒未收到新的电量数据或断线时，隐藏之前读数。未知但有诊断估算电压时，只在排障区显示该电压。提醒按当前桌面邦布连接去重，同档重连沿用本轮提醒记录，重新收到正常档位后允许下一次低电提醒。极低电量可能先切断 Wi-Fi，断线本身不产生告警。

固件 0.5.2 仍待实机标定。可用固件串口命令 `battery-sim 4000`、`battery-sim 3550`、`battery-sim 3400` 依次模拟正常、低电和极低电量。命令可附加毫秒延迟，重启后清除模拟；留出至少 5 秒确认进入告警，恢复需稳定 30 秒。在极低电量恢复后需要重新选择 DSH 模式以使用 Wi-Fi。

## 插件 → 设备

### hello-ack

```json
{"v":1,"type":"hello-ack","fw":"plugin","device":"stackchan"}
```

### clock-sync

```json
{"v":1,"type":"clock-sync","unixMs":1798732800000,"utcOffsetMinutes":480}
```

`unixMs` 是电脑的 Unix 毫秒时间戳。`utcOffsetMinutes` 是该时刻本地时间相对 UTC 的分钟偏移，UTC+8 发 `480`。两个字段均为整数。固件接受 ±840 分钟的偏移，换算后的当地时间须在 1970 年起且能由固件的 `time_t` 表示。

插件每次成功握手发一次。固件在握手后接受校时，并用上电计时推进最近一次校准的当地时间。断开连接不会清除时间，重启后须重新校时。时区和夏令时变化在下次握手时生效。

### state

```json
{"v":1,"type":"state","sessionId":"session-3","phase":"working","pending":null,"seq":42}
```

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `phase` | `idle` / `working` / `waiting` | 屏幕的主状态 |
| `pending` | `null` / `approval` / `question` / `other` | 仅 `waiting` 时非空 |
| `sessionId` | 字符串或 `null` | 正在观察的会话；`null` 表示没有会话 |
| `seq` | 数字 | 会话事件游标，仅用于去重和排障 |

映射规则：

| DSH 会话状态 | `phase` | `pending` |
| --- | --- | --- |
| `pendingInput` 含 `approval` | `waiting` | `approval` |
| `pendingInput` 含 `question` | `waiting` | `question` |
| `pendingInput` 有其它值 | `waiting` | `other` |
| `running: true` 且没有等待项 | `working` | `null` |
| 其余 | `idle` | `null` |

等待项有多个时按 `approval` → `question` → `other` 取第一个。

### event

```json
{"v":1,"type":"event","event":"turn-end","id":"session-3:42"}
```

目前只有一种：`turn-end`（收工）。**一次性**消息，`id` 用来让设备丢掉重复播放。

规则：

- 只有同一会话从 `working` / `waiting` 回到 `idle` 时才发。
- 先发 `state` 再发 `event`，设备可以先回到空闲眼再播收工。
- 首次读到空闲、持续空闲、切换会话、重连都**不**补播。

### ping

```json
{"v":1,"type":"ping","ts":1765149000000}
```

`ts` 是 Host 的毫秒时间戳。

## 超时初值

| 参数 | 初值 | 说明 |
| --- | --- | --- |
| 串口扫描间隔 | 3 s | 没有设备时多久重试 |
| 握手超时 | 3 s | 发出 `hello` 后等设备回应 |
| 状态轮询 | 1 s | 已连接时读会话状态的间隔 |
| 心跳间隔 | 2 s | 无线及 `liveDsh: true` 的 USB 通道。旧设备为 5 s |
| 插件侧失联判定 | 6 s | 在线 DSH 通道持续未收到有效 `pong`。旧设备持续 15 s 未收到字节时判失联 |
| 设备侧重连窗口 | 15 s | 已取得当前状态后失联时开始计时。超时提示断开并回到普通模式 |

插件侧规则见 `lib/bridge.js`，设备侧重连窗口由固件控制。

## 错误提示

| 情况 | 设置页提示 |
| --- | --- |
| 版本不匹配 | 「固件协议版本 N 与插件 1 不兼容」 |
| 不认识设备 | 「不认识的设备：xxx」 |
| 端口被占用 | 「端口被其它程序占用（可能是串口监视器）」 |
| 握手超时 | 「握手超时，没有收到机器人回应」 |
| 设备失联 | 「设备长时间没有回应」 |

## 模拟机器人

`tools/simulator.mjs` 连命名管道 `\\.\pipe\dsh-bamboo`（其它平台是 `$TMPDIR/dsh-bamboo.sock`），发 `hello`、回 `pong`，把收到的每一行打印出来。

它和真板走同一套消息，所以「会话状态 → 消息」这一段可以在硬件到货前验证完；真板到手后只需把串口目标换掉。

## 首次 USB 配网与无线验证

配网使用支持 `wifiSetup: true` 的固件。用数据线连接，在 DSH-Bamboo 设置页刷新设备能看到的 2.4 GHz 网络。Windows 当前 Wi-Fi 在扫描结果中时会优先选中。输入密码后确认，验证中保持 USB。看到「设备已保存配置，可以拔线」时，设备已收到并校验一次经无线发送的 DSH 当前状态。配网成功后可改用独立 USB 电源开机，从菜单进入 DSH 模式，设备会使用已存网络等待配对电脑连接。

### 消息时序

以下消息均沿用 v1 UTF-8 JSON 行。设备应答回传请求的 `id`。扫描、配网、保存和取消只允许在完成握手的 USB 串口上发送。

| 方向 | 消息 | 字段与行为 |
| --- | --- | --- |
| 电脑 → USB | `wifi-scan` | `id` |
| USB → 电脑 | `wifi-scan-ack` | `id`、`result`、成功时 `names`，为 SSID 原始字节的十六进制字符串列表 |
| 电脑 → USB | `wifi-start` | `id`、`ssid`、`password`、`name`、`key`。配对名为 20 位小写十六进制，预共享密钥为 64 位小写十六进制 |
| USB → 电脑 | `wifi-start-ack` | `id`、`result`。临时网络和服务就绪时返回 `ready` 及本次验证的 `nonce` |
| 电脑 → TLS | `clock-sync`、`state` | 先用现有格式发送电脑当地时间，然后发送真实 DSH 快照。快照附带 `probe`（配网请求的 `id`）及 `nonce`。没有任务时发送 `idle` |
| TLS → 电脑 | `state-ack` | `probe`、`nonce`、`proof`。设备只在当前 TLS 会话内校验两条消息后生成 `proof` |
| 电脑 → USB | `wifi-save` | 请求 `id`、原配网请求 `probe`、无线返回的 `proof` |
| USB → 电脑 | `wifi-save-ack` | 请求 `id`、`result`，保存及退出验证后返回 `saved` |
| 电脑 → USB | `wifi-abort` | `id`、`probe`，取消当前尝试，无应答 |

`nonce` 和 `proof` 各为 16 位小写十六进制，仅当前验证有效。固件在验证窗口临时发布 `<name>._bamboo._tcp.local`，通过 mDNS 发现地址后使用 TLS 1.2 的 `TLS_PSK_WITH_AES_128_GCM_SHA256` 相互认证。认证只依赖 USB 配对的密钥，冷启动无时间和局域网无互联网均不需要额外认证服务。配网验证期间常规表情继续走 USB。USB 状态和心跳不会成为验证证明。

日常无线 DSH 也使用此服务发现和配对认证。插件建立 TLS 连接后等待设备的 `hello`，随后按通用握手时序发送 `hello-ack`、`clock-sync` 和当前快照。Windows 桌面版的 Electron 缺少配对所需的 TLS 套件时，插件使用 DSH 自带的独立 Node 建立配对连接。

入网限时 15 秒，服务就绪后的设备验证窗口为 18 秒。电脑侧端到端等待最长 38 秒。USB 桥接断线或固件重启时，插件取消无线请求。斑梨板的 CH343 转接不提供固件可用的拔线通知，设备用约 8 秒 USB 活动期限清理临时配网。无有效的 USB 保存请求时，设备保留原有网络。失败后可用 USB 重试。认证或连接失败不等于密码错误。

设备进入极低电量会关闭 Wi-Fi。仍活跃的 USB 会话会收到对应扫描或配网原请求 ID 的 `result: "battery-critical"` 终止回执。配网即使已返回 `ready`，验证中仍可收到同一个 `wifi-start-ack` 的终止结果。若设备已经处理 `wifi-save`，原保存请求仍会收到实际保存结果。当前候选插件会提示充电后再试，旧版插件沿用其失败提示和超时行为。

Wi-Fi 密码只在本机设置表单和 USB 配网请求中短暂使用，由设备保存成功的配置。USB `hello` 用 `networkHex` 回报当前连接的网络名，用 `storedNetworkHexes` 回报已存网络名。电脑在当前用户目录的 `.dsh-bamboo/wireless-identity` 保存配对名和密钥，Windows 使用 `LOCALAPPDATA`。设备或电脑连接状态中没有密码或密钥。

### Saved network and pairing management

USB hello and `wifi-info-ack` expose `wifiManagement`, `clockSynced`,
`networkHex` (current association, empty when disconnected),
`storedNetworkHexes` (up to five SSIDs in attempted order), `paired` and
`lastWifiFailure` (latest failure code since boot). USB pong can update
`clockSynced` after the clock-sync message. Replies contain neither Wi-Fi
passwords nor the pairing key.

- `wifi-start` with a new SSID when all five slots are occupied must include
  `replace` as one of the stored hex SSIDs. The candidate only takes effect
  after the existing authenticated wireless state verification and USB save.
  The save reply returns USB management status.
- `wifi-forget` accepts one `ssidHex`. This leaves the computer pairing and
  the other networks intact.
- `wifi-pair` accepts the local plugin identity (the same `name` and `key`
  fields used by setup) over USB. It replaces the previous computer identity
  while retaining the saved networks.
- `wifi-reset-arm` returns a single-use device confirmation token. A second
  user action sends it in `wifi-reset` within 30 seconds on the same USB
  session. Reconnection invalidates the token.

These are USB requests with an `id` and a matching `<type>-ack`. Status and
confirmed mutations return `result: "ok"`. Wireless control sessions accept
no management commands.

The device returns `result: "battery-critical"` when the power lock prevents a
Wi-Fi operation. `wifi-info` remains available over USB.
