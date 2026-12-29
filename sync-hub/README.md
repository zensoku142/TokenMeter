# 自托管同步服务

一组设备只需要一个 Hub。可以直接连接已有的 Token Monitor Hub，也可以在常开的 Windows、Mac 或 NAS 上启动。这里直接运行 [Token Monitor v0.115.0 的 Node Hub](https://github.com/Javis603/token-monitor/tree/v0.115.0/src/hub)，首次准备时下载固定的 npm 发行包并校验 SHA-256，只解出服务端、共享模块和许可。Hub 不会扫描这台机器的使用日志。

## 在可信局域网使用

准备一个长随机密钥，保存到密码管理器。示例中的 `192.168.1.25` 要改成运行 Hub 的电脑的内网 IP。使用 Node.js 24 和系统自带的 `tar`，在仓库根目录执行。

**Windows PowerShell**

```powershell
$env:TOKEN_MONITOR_HOST = '192.168.1.25'
$env:TOKEN_MONITOR_SECRET = [System.Net.NetworkCredential]::new('', (Read-Host 'Hub 密钥' -AsSecureString)).Password
node sync-hub/start.mjs
```

**macOS 终端**

```sh
export TOKEN_MONITOR_HOST=192.168.1.25
printf 'Hub 密钥  '
read -rs TOKEN_MONITOR_SECRET
export TOKEN_MONITOR_SECRET
node sync-hub/start.mjs
```

两台电脑都填 `http://192.168.1.25:17321` 和相同的密钥。HTTP 会明文传输密钥和统计，仅在可信局域网中勾选允许 HTTP。若跨网络使用，请在 Hub 前配置 HTTPS 反向代理，两端填写类似 `https://hub.example.com` 的完整站点地址，不带路径、查询参数或登录信息。

命令行方式退出终端会停止服务。默认数据文件是用户主目录下的 `.tokenmeter-hub/devices.sqlite`，可以通过 `TOKEN_MONITOR_DATA_FILE` 改成独立的 SQLite 文件。未设置 `TOKEN_MONITOR_HOST` 时只监听本机回环地址。可通过 `TOKEN_MONITOR_PORT` 改端口。不要将 Hub 指向客户端数据库。

## Docker Compose

先按上面的方式设置 `TOKEN_MONITOR_HOST` 和 `TOKEN_MONITOR_SECRET`，将启动命令换成以下命令。Compose 默认只向本机发布 17321 端口，数据保存在独立卷。请勿把密钥写入仓库。

```sh
docker compose -f sync-hub/compose.yaml up -d --build
```

停止时运行 `docker compose -f sync-hub/compose.yaml down`。再次启动时沿用原来的密钥和数据卷。
