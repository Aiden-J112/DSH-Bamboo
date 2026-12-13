# DSH-Bamboo 串口消息约定

协议版本：**1**。改动既有消息的必填字段或语义时同时提升版本号；固件在握手时比对版本，不匹配就断开并在屏幕上提示。新增的 `clock-sync` 是兼容扩展，旧固件会忽略它。

## 线路

- **串口参数**：USB CDC 下波特率不影响传输，插件默认 `115200`、8 数据位、无校验、1 停止位、无流控。
- **编码**：UTF-8，**一行一条 JSON**，以 `\n` 结尾。单行上限 1 KiB，超长行整行丢弃。
- **方向**：Host（DSH 插件）与设备（固件 / 模拟器）都能主动发。

## 时序

```
设备                      插件
 │  hello（设备主动）  →   │
 │   ←  hello-ack        │
 │   ←  clock-sync       │
 │   ←  state（当前快照） │
 │   ←  state / event / ping …
 │  pong  →               │
```

1. 插件打开串口后先发 `hello` 探测，3 秒内没收到设备的 `hello` 就关掉这个端口，从下一个候选端口继续找（下一次扫描也从刚失败的那个端口后面开始，不会一直卡在同一个口上）。
2. 设备连上后**主动**发 `hello`。插件校验身份和版本，将 `hello-ack` 和 `clock-sync` 按顺序一次写入，再读取和发送当前 `state`。校时独立于会话状态。
3. 握手成功后插件每 1 秒读一次会话状态，有变化才发 `state`；每 5 秒发 `ping`，15 秒收不到任何字节判定失联。
4. 设备重启会以新的 `bootId` 发送 `hello`，插件重新握手和校时，并同步当前 `state`。同一个串口会话内，同一启动标识的 `hello` 只握手一次。打开新的串口会话后仍会重新握手。旧固件省略 `bootId` 时，重复的 `hello` 沿用重启处理。

## 设备 → 插件

### hello

```json
{"v":1,"type":"hello","device":"stackchan","fw":"0.4.0","bootId":3450905132}
```

| 字段 | 说明 |
| --- | --- |
| `v` | 协议版本，必须等于插件版本 |
| `device` | 设备身份，默认只认 `stackchan` |
| `fw` | 固件版本，仅用于显示 |
| `bootId` | 可选，本次上电生成的无符号 32 位整数。固件主动发送与回应探测时使用同一标识 |

### pong

```json
{"v":1,"type":"pong"}
```

回应 `ping`。任何字节都算「还活着」，但 `pong` 是明确证据。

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
| 心跳间隔 | 5 s | 发 `ping` |
| 失联判定 | 15 s | 收不到任何字节 |

这些值都在 `lib/bridge.js` 的 `DEFAULT_CONFIG` 里，联测后可以按实际手感调整。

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
