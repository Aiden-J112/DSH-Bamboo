# DSH-Bamboo

让桌面机器人跟着 DeepSeek Harness（DSH）的工作节奏变化。插上 USB 数据线，机器人会自动校时，显示空闲、工作中或等待输入。任务结束时，它还会做一次收工动作。

## 收到机器人后，先安装插件

适用于 Windows x64、DSH 桌面版和已刷好配套固件的机器人。无需单独安装 Node.js、Git 或编译工具。

1. 在电脑上至少打开过一次 DeepSeek Harness，然后从系统托盘完全退出它。
2. 打开 PowerShell，复制下面这一行，按回车，等待安装完成。

```powershell
dsh plugin --profile desktop add https://github.com/Aiden-J112/DSH-Bamboo/releases/download/v0.2.0/dsh-bamboo-0.2.0.tgz
```

3. 打开 DSH，用 USB 数据线连接机器人。进入 **设置 → DSH-Bamboo**，看到「已连接」就可以了。如果该项没有出现，在「插件」的已安装列表中找到 DSH-Bamboo 并启用。
4. 机器人开机默认显示普通表情。双敲打开菜单，单敲切换到 DSH，再双敲确认。给 DSH 发一个任务，观察屏幕变化。

以后照常打开 DSH 即可。默认自动跟随一个活跃会话，也可以在设置中指定会话。只想校时的话，无需切换机器人模式。

## 首次验证无线配网

配套开发版固件通过 USB 连接后，设置页会显示 **2.4 GHz Wi-Fi 配置**。刷新设备可见网络，选中家里的 2.4 GHz 网络，并输入密码后确认。保持 USB 数据线连接，直到页面提示设备已保存配置。Windows 当前连接的 Wi-Fi 在设备扫描结果中时会优先选中。验证失败后可检查密码、电脑和设备是否能在局域网互访，再通过 USB 重试。

## 如果安装或连接遇到问题

- **找不到 dsh 命令，或 GitHub 下载失败**　下载 [v0.2.0 源码 ZIP](https://github.com/Aiden-J112/DSH-Bamboo/archive/refs/tags/v0.2.0.zip)，解压到长期保留的位置。在 DSH「插件 → 添加插件 → 本地目录」中选择直接包含 `package.json` 的文件夹并启用。安装后保留该文件夹。
- **找不到设备**　确认 USB 线能传数据，关闭占用串口的程序，再到设置页重新查找。若装过旧版 `stackchan-bridge`，请先停用旧版，避免两个插件同时连接。
- **会话不对**　在设置中手动选择要观察的会话。同一时间只显示一个会话。
- **卸载**　在 DSH 的已安装插件列表中找到 DSH-Bamboo，停用并移除。

## 数据和设备访问

插件在本机读取会话状态，自动探测候选 USB 串口并发送握手消息。串口传输包括校时、状态、等待类型、收工事件和心跳，不发送对话正文，也不会替你批准操作。如有其他串口设备对探测敏感，请先断开这些设备。

## 开发与许可

使用 Node.js 22 或以上版本，在源码目录运行 `npm test`。也可在插件设置中开启模拟机器人，再运行 `node tools/simulator.mjs` 查看消息。详见[串口协议](docs/PROTOCOL.md)。设备握手标识保留为 `stackchan`，以兼容已有固件。

代码采用 [MIT 许可](LICENSE)。内置 Windows x64 串口驱动来自 [@serialport/bindings-cpp 13.0.0](https://www.npmjs.com/package/@serialport/bindings-cpp/v/13.0.0)，详见[第三方许可](vendor/LICENSE-bindings-cpp.txt)。
