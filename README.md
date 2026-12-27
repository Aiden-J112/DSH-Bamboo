# DSH-Bamboo

让桌面机器人跟着 DeepSeek Harness（DSH）的工作节奏变化。机器人可通过 USB 或 Wi-Fi 同步本机时间，显示空闲、工作中或等待输入。任务结束时，它会做一次收工动作。

## 在 DSH 里安装

适用于 Windows x64 和 DeepSeek Harness 桌面版。插件 **0.3.0** 配套 StackChan **0.5.2** 固件。首次配网需要一根能传数据的 USB 线。

1. 打开 DSH 的「插件 → 添加插件」。如果装过旧版，先在已安装列表停用并卸载旧版 DSH-Bamboo，停用 `stackchan-bridge`，避免同时占用串口。
2. 将下面整行粘贴到「添加插件」输入框，点击「安装」。这个链接固定安装正式版 0.3.0。

   ```text
   https://github.com/Aiden-J112/DSH-Bamboo/releases/download/v0.3.0/dsh-bamboo-0.3.0.tgz
   ```

3. 在已安装列表确认 DSH-Bamboo 已启用，按界面提示重启 DSH。
4. 用 USB 数据线连接机器人，打开「设置 → DSH-Bamboo」。看到连接方式为 USB、固件为 0.5.2、设备已校时，即可使用。只用 USB 时可以跳过配网。

<details>
<summary>其他安装方式（任选一种）</summary>

- **本地目录**　下载 [v0.3.0 源码 ZIP](https://github.com/Aiden-J112/DSH-Bamboo/archive/refs/tags/v0.3.0.zip) 并解压。在「添加插件」输入框粘贴直接包含 `package.json` 的文件夹绝对路径，安装后保留该文件夹。
- **PowerShell**　至少打开过一次 DSH 桌面版，再从系统托盘完全退出，运行以下命令后重新打开 DSH。

```powershell
dsh plugin --profile desktop add https://github.com/Aiden-J112/DSH-Bamboo/releases/download/v0.3.0/dsh-bamboo-0.3.0.tgz
```

</details>

## 查看电量


接好电池后，在「连接情况」点击「查看电池电量」。USB 和 Wi-Fi 均支持单次读取。设置页用电池图标和百分比显示粗略估算，原电压保留在「模拟与排障」。估算使用通用单节锂聚合物电池参考曲线，以 10% 为单位显示。接 USB 时读数可能偏高。结果保留到下次读取或连接中断。

## 首次配网和使用

1. 在「2.4 GHz Wi-Fi 配置」刷新设备可见网络，选择可与电脑在局域网互访的网络。Windows 当前连接的 Wi-Fi 出现在设备扫描结果时优先选中。
2. 在插件设置页输入密码并点击「确认配置并验证无线连接」。保持数据线连接，直到出现「设备已保存配置，可以拔线」。设备完成入网、配对验证并通过 Wi-Fi 取得当前 DSH 状态后，才保存配置。
3. 机器人用独立 USB 电源开机后默认显示普通表情。三连敲打开菜单，单敲切换到 DSH，再双敲确认。蓝圈表示等待当前状态。首次等待时摇一摇可返回菜单。已连接后短暂意外断开会尝试自动重连。
4. 桌面默认自动跟随活跃会话，也可在设置中指定会话。校时独立于会话选择，仍用数据线时保持 USB 自动连接即可。

## 排障

- **找不到 USB 设备**　确认 USB 线能传数据，关闭占用串口的工具，停用旧版 `stackchan-bridge`，再重新连接。
- **无线验证失败**　核对 Wi-Fi 密码，确认电脑和机器人能在局域网互访。在 USB 接入时可从「模拟与排障」读取最近一次无线失败。USB 下可修改或忘记已存网络。替换网络时设备会在新配置验证成功后再保存。
- **电量极低，配网中断**　设备会停止 Wi-Fi。充电至设备恢复普通模式后，可通过 USB 重新配网。固件提供有效电量时，连接卡显示电池图标和估算百分比，排障区可查看电压。断线后卡片清除电量。
- **换了电脑**　用 USB 连接新电脑，选择「重新配对此电脑」。旧电脑随即失去无线连接权限。「清除设备配置」会清除已存网络、电脑配对和时区偏移，需在设置页二次确认。
- **会话不对**　在设置中手动选择要观察的会话。同一时间只显示一个会话。
- **卸载**　在已安装插件列表中停用并移除 DSH-Bamboo。

## 数据和设备访问

插件在本机读取会话状态，自动探测候选 USB 串口并发送握手消息。传输包括校时、状态、等待类型、收工事件和心跳。Wi-Fi 密码只经 USB 写入设备。对话正文留在 DSH 内，批准操作由用户完成。如有其他串口设备对探测敏感，请先断开这些设备。

## 开发与许可

使用 Node.js 22 或以上版本，在源码目录运行 `npm test`。也可在插件设置中开启模拟机器人，再运行 `node tools/simulator.mjs` 查看消息。详见[USB 与无线协议](docs/PROTOCOL.md)。设备握手标识保留为 `stackchan`，以兼容已有固件。

代码采用 [MIT 许可](LICENSE)。内置 Windows x64 串口驱动来自 [@serialport/bindings-cpp 13.0.0](https://www.npmjs.com/package/@serialport/bindings-cpp/v/13.0.0)，详见[第三方许可](vendor/LICENSE-bindings-cpp.txt)。
