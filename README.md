<h1 align="center">TokenMeter</h1>
<p align="center"><strong>Token 用量监控与跨设备统计</strong></p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/download/v2.2.0/TokenMeter-Setup-v2.2.0-x64.exe"><strong>下载 Windows x64 安装包</strong></a> ·
  <a href="https://zensoku142.github.io/TokenMeter/">产品官网</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases/tag/v2.2.0">发布说明</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases/download/v2.2.0/SHA256SUMS.txt">SHA256 校验</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">反馈与讨论</a>
</p>

> 源码版新增 [Windows 与 macOS 多设备同步](#多设备同步) 和 [Mac 仪表盘](#mac-源码版)。上方已发布的 Windows v2.2.0 安装包尚未包含这些改动。

## TokenMeter v2.2.0 正式版

在 Windows 桌面查看 Codex、Claude Code 等平台的剩余额度、重置时间和 API 余额。打开独立仪表盘，可以按工作区和会话追踪 Token 用量。

支持 Windows 10 / 11 x64，需要 Microsoft Edge WebView2 Runtime。升级前请从托盘退出程序并备份数据目录，再运行安装包。首次启动会尝试导入旧版设置。

### 快速上手

1. **看本机用量**　点小窗左下角的「仪表盘」，或从托盘右键菜单打开。无需先连接平台账户。
2. **查额度和余额**　按 `Ctrl+K` 添加账户，开启「显示」。在主页点开账户，查看近 7 天的用量和重置时间。
3. **保留桌面读数**　按 `Ctrl+,` 打开「设置 → 窗口」，选择悬浮球、细环或仅托盘。按 `F5` 手动刷新。

<a href="site/assets/zh-cn-dash.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/assets/zh-cn-dash-dark.webp">
  <img src="site/assets/zh-cn-dash.webp" alt="仪表盘显示当天的 Token 用量、实时速率、工作区与会话流向、各平台剩余额度" width="100%">
</picture></a>

<p align="center">仪表盘 · 演示数据 · 点击查看原图</p>

<table>
  <tr>
    <th>小窗主页与每日签到</th>
    <th>账户额度与近 7 天用量</th>
  </tr>
  <tr>
    <td><a href="site/assets/zh-cn-home.webp"><img src="site/assets/zh-cn-home.webp" alt="小窗显示账户额度、余额与每日签到" width="360"></a></td>
    <td><a href="site/assets/zh-cn-detail-dark.webp"><img src="site/assets/zh-cn-detail-dark.webp" alt="深色小窗中展开的 Codex 额度、用量趋势和输出速度" width="360"></a></td>
  </tr>
</table>

<p align="center">小窗演示数据 · <a href="site/assets/zh-cn-home-dark.webp">深色主页</a> · <a href="site/assets/zh-cn-detail.webp">浅色详情</a> · <a href="site/assets/ball-light.png">悬浮球</a> · <a href="site/assets/light-ring.png">细环</a></p>

### 窗口与快捷键

主程序与 1.x 共用单实例锁。首次运行会识别已配置的平台。没有可用连接时会显示主页，可从「账户连接」添加平台，或直接打开仪表盘。点击悬浮窗打开主面板。默认情况下，点击窗口外、点 × 或最小化会收起面板，在原位置恢复悬浮球或细环。「仅托盘」模式保持隐藏。右键托盘菜单可以退出程序。

- `Ctrl+K` 搜索和管理连接。开启「显示」后会自动采集已连接的账户。关闭后停止采集，保留连接和历史记录。在「设置 → 主画面」调整主页的额度显示、平台顺序和统计时段。
- `Ctrl+,` 打开设置。在「常规」设置更新通道和本机数据，在「窗口」管理细环、悬浮球、托盘和桌宠。在「额度账户」管理连接和多账户。
- `F5` 刷新当前平台或重新扫描本机日志。平台请求失败时显示对应账户的缓存和失败状态。
- 「设置 → 采集」控制本机日志采集。可在「采集与提醒」中更改日志目录、刷新间隔和提醒规则。
- 平台用量历史保存在本机。可在「设置 → 常规 → 系统与数据 → 数据存储」暂停保留 Codex 日摘要。摘要不含对话原文。
- 在「设置 → 常规 → 系统与数据 → 数据存储」选择起止日期，确认后会永久清除所有已缓存账户的面板记录、Codex 额度实测和所有目录的日摘要。包含首尾两天，所选日期不会再次写入这些历史。选中今天也会排除当天后续用量。平台账单、旧版历史、原始日志和短期预估不受影响。
- 右键悬浮窗打开菜单。悬浮球用滚轮调整大小。拖动细环只移动窗口，贴近屏幕顶部或底部时横排，左右停靠或自由悬浮时竖排。按住 Ctrl 滚动滚轮可调整细环宽度。
- 右键细环选择「细环排序」，或打开「设置 → 窗口 → 侧边 → 账户一览 → 细环排序」。点击上下箭头或拖动手柄即可调整顺序，顶部平台顺序保持不变。
- 在「设置 → 窗口 → 侧边」中，可直接选择停靠位置、宽度和详情进度条样式。在「账户一览」里可以单独配色、切换显示或刷新已显示的账户。
- 悬停查看细环详情，点详情卡空白处或「固定」保留卡片，按 Esc 或点右上角 × 收起。点击已连接平台的细环会在主面板中打开对应入口。进度条显示剩余额度，竖线表示当前周期剩余时间的比例。剩余额度低于竖线时，说明消耗快于均匀使用的节奏。仅在周期和重置时间有效时显示竖线。
- 在「设置 → 窗口」的「气泡」和「托盘」中分别选择读数。默认保留原有球读数和应用图标。托盘图标悬停可看单位，右键「仪表盘」可打开或恢复原来的大窗。
- 在细环设置中打开「显示近期会话」，可从 Codex、Claude Code 详情进入近 7 天的会话记录。默认关闭。每个工具最多显示三场，仅显示脱敏编号、时间与用量，不区分账户，不表示任务状态。没有快照时可先在仪表盘刷新。

### 数据来源

| 来源 | 支持的读数 |
| --- | --- |
| Codex、Claude Code、Cursor | 本机登录、额度、重置时间，部分平台支持活动趋势 |
| Gemini | Gemini CLI、Antigravity 桌面与 CLI、状态栏快照、Magpie |
| DeepSeek、MiMo、NayutoAI | 余额、费用和 Token 用量，DeepSeek 官方 API Key 可单独查余额 |
| OpenAI API | 指定组织的美元余额，与 Codex 订阅分开 |
| WorkBuddy | 积分余额、每日消耗、模型排行和签到 |
| TRAE CN | 可用积分、总量、已用积分和签到 |
| Qoder CN | 个人套餐、附加积分和每日通用积分领取 |

### 查看用量

小窗主页显示所选时段的用量和各账户的额度或余额。点账户可展开近 7 天 Token 用量，再点一次收起。支持测速的平台在空闲时显示上次速度。

点小窗左下角的「仪表盘」可直接打开大窗，查看趋势、热力图、会话和用量明细。也可以从托盘打开。需要导出时选择「本机明细与导出」。本机日志可能包含多个账户的请求，实际费用以平台账单为准。

### 多设备同步

默认只看本机。两台电脑都运行源码版 TokenMeter 时，可以连接同一个带密钥的 [Token Monitor Hub](https://github.com/Javis603/token-monitor/blob/v0.115.0/docs/API.md)。已有 Hub 可以直接用，无需重复部署或在同一台机器上再跑采集代理。

1. 没有 Hub 时，在一台常开的电脑或 NAS 上按[启动说明](sync-hub/README.md)设置地址和密钥，再运行 `npm run sync:hub`。也可用 Docker Compose 启动。
2. Windows 打开「设置 → 多设备同步」。Mac 打开仪表盘右上角的设置，点「采集与同步」。分别取名，在两台机器上填写同一个地址和密钥，点「连接并同步」。
3. 等待下次自动同步，或在先连上的机器上点「立即同步」。在仪表盘左上角选择「全部设备」或单台设备，总览、趋势和热力图一起切换。Windows 小窗显示合计，明细和导出仍是本机数据。

**同步范围**　每台设备按自己的本地日历汇总已启用的采集目录，发送随机设备 ID、显示名称、系统类型、版本、时间、各工具的 Token 分量和估算费用，以及可用的每日消息数、活跃时间。模型名和用量需要单独勾选。项目、会话、分时记录、原始日志、账户凭据、额度和账单不上传。同一账户的账单不会在设备之间相加。不要让两台设备采集同一份复制的日志。

**掉线和清除**　客户端每分钟检查一次，在用量变化时按设备替换快照。离线时显示上次成功结果，重连后按仍在本机的日志补传。最近 370 天保留按日明细，更早的日期保留日合计。Hub 单次上传上限为 2 MiB，过大时先省略按日模型明细。Windows 已清除的历史日期不会重新上传。断开同步会移除本机保存的连接和远端缓存，可另行勾选删除 Hub 上本机的统计。要迁移到新 Hub 并清除旧数据，请先在旧连接上执行删除。

同步密钥保存在 Windows 凭据管理器或 macOS 钥匙串，其他设备的统计缓存保存在本机 `monitor-v2.db`。密钥持有者可以读写该 Hub 的数据，只应在自己的受信设备之间共享。

<!-- 任务监控暂停，恢复时与 tasks::AVAILABLE 一并开放。
### 多平台任务监控

在「设置 → 窗口 → 任务监控」顶部选择平台，分别设置监控、审批提醒和完成通知。各平台默认关闭，顶部细环汇集已开启平台的会话。仅提供账户账单的 API 连接可在用量总览中查看。

| 平台 | 接入与审批 |
| --- | --- |
| DeepSeek Harness 桌面端和 CLI | 选择 DeepSeek Harness，直接开启监控。共用 [DSH 本机会话目录](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-persistence-jsonl/README.zh.md)，无需安装钩子。审批回原客户端处理，「打开 DeepSeek Harness」唤起已安装的桌面应用。 |
| Codex | 安装并信任下文所列钩子。默认只提醒，可单独开启手动命令审批。 |
| Claude Code、Gemini CLI、Qoder、Qoder CN、TRAE、TRAE CN、ZCode、Kimi Code CLI | 安装对应平台扩展，按客户端提示授权并开启监控，再新建会话。只有客户端上报明确的审批事件时才提醒，旧版 Kimi CLI 可能缺少此事件。 |
| Cursor、Antigravity | 安装扩展后可监控任务和接收完成通知。当前接入的事件不含独立审批请求。 |
| WorkBuddy | 实验性支持，取决于客户端版本是否发送兼容的 Hook 事件。 |

Harness 读取 `DSH_HOME` 或默认的 `%USERPROFILE%\.dsh` 下的 `sessions`，支持多帧压缩的 `session.v4.jsonl.zstd` 和 JSONL。启动时仅恢复仍在活动的任务。总览按需统计本地文件，关闭任务监控不影响用量查询。普通网页版对话不在监控范围内。

其他平台的扩展只在点击安装时合并对应用户配置，使用 `TokenMeter.exe --agent-task-hook <平台标识>` 上报本机事件。授权与决定由原客户端负责。移除时只清理与当前程序匹配的配置，保留其他工具的钩子。移动程序前请先移除已安装的扩展。

### Codex 任务监控扩展

在「设置 → 窗口 → 任务监控」中选择 Codex 的「安装扩展」。TokenMeter 会向当前用户的 `$CODEX_HOME/hooks.json`（默认 `%USERPROFILE%\.codex\hooks.json`）追加四项 [Codex Hooks](https://developers.openai.com/codex/hooks/)，保留已有命令。适用于使用 PowerShell 的本机 Windows 会话。

1. 如果显示「需要更新」，点「更新钩子」。程序会原位更新旧配置、补齐缺项并去掉重复注册，保留其他工具的命令和手动修改过的组。
2. 看到「等待授权」后，在 Codex 输入框旁点「Review hooks」。若没有此入口，打开「设置 → Hooks」或在 CLI 输入 `/hooks`。查找名称为 TokenMeter 的四项。若客户端只显示编号，可对照任务监控页的事件和编号，展开核对命令，只信任指向当前 `TokenMeter.exe --codex-task-hook` 的四项。
3. TokenMeter 通过本机 Codex CLI 的 [hooks/list](https://developers.openai.com/codex/app-server/) 检查授权。首次安装时，四项都已信任并启用后，监控自动开启一次。更新钩子会保留原有开关，配置变化后可能需重新确认信任。若显示「无法检查」，请确认已安装支持该接口的 `codex.exe`，再点刷新。可按需开启「审批提醒」和「完成通知」，两者默认关闭并遵守免打扰时段。
4. 在顶部细环或主面板点击「任务」查看当前进展。顶部细环显示时，审批与完成提醒直接在细环旁展开。其他位置使用系统通知。能识别的自动审核不弹人工审批。连续 30 分钟没有新进展时移出当前任务，不触发完成提醒。

默认只提醒，审批仍在 Codex 处理。打开「审批提醒」后可另行选择「在顶部细环审批命令」。切换会更新 `PermissionRequest`，需在 Codex 中重新检查该钩子。只有在顶部细环可见、非免打扰、能关联本轮手动审核且命令符合展示条件时，才会提供「允许一次」「拒绝」「交给 Codex」。命令、理由和目录会在审批期间显示在屏幕上。自动审核、未能完整核对的请求、连接异常或等待超时均交回 Codex，不自动批准。

监控只在 TokenMeter 运行期间接收事件，各平台合计最多在内存中保留 50 条任务。通知会显示项目目录名。任务快照不保存提示词、完整路径、命令或回复正文。交互审批详情由独立临时通道按请求读取，不写入历史。关闭某个平台的监控会清空该平台的任务，保留提醒偏好。移动或卸载 TokenMeter 前，请在原位置点击「移除扩展」以清除对应的 Hooks。

-->

### 积分签到

按 `Ctrl+K` 搜索「签到」，添加 WorkBuddy、TRAE CN 或 Qoder CN 连接并开启「显示并自动采集」。主页的「每日签到」只列出已配置且开启显示的积分账户。没有符合条件的账户时，整个签到区域隐藏。

打开主页或在主页按 `F5` 会查询本轮签到状态。可逐个签到，或点「一键签到」领取可领积分。已签到、暂无可领和状态查询失败的账户会跳过，点击「暂无可领」或「重查状态」可重新查询。测试连接和刷新余额不会领取积分。

点击「定时签到」旁的时间可设置北京时间和星期，例如仅周日。开关默认关闭，预设为每天 10:05。Qoder CN 最早在北京时间 10:00 开放新一轮后执行。

应用在托盘运行时也会签到。错过时间后，当天启动或唤醒会补签，隔天不追补。本轮已签到的账户会跳过。每个可见账户每轮最多自动尝试一次，失败后可手动重试。最近一轮的签到结果保存在本机，重新授权后重置。

- WorkBuddy 沿用已保存的网页登录。TRAE CN 选择「浏览器授权…」，完成登录后回到连接页点击「验证并保存」。签到时，TokenMeter 从本机 TRAE CN 或 TRAE SOLO CN 客户端读取注册设备号。缺少设备号时仍可查看余额。
- Qoder CN 使用「设置 → 个人访问令牌」创建的 [PAT](https://docs.qoder.cn/cloud-agents/quickstart)。只领取符合[当期活动规则](https://docs.qoder.cn/events/100credits)的每日通用积分，不参与其他活动。
- 签到依赖各平台的活动接口，资格、设备限制和实际到账以平台为准。确认领取后自动刷新余额。若结果待确认，可先刷新并核对官方账户。

### 存储和隐私

- Rust 读取旧版数据目录，在独立的 `tokenmeter-v2.json` 和 `monitor-v2.db` 中记录设置与缓存。旧版 `usage.db` 单独只读查询。
- 仪表盘重开时可复用内存中的最近统计。开启本机日摘要时，`monitor-v2.db` 另存一份按天和工具汇总的用量、估算费用及活跃统计，不包含路径、工作区、会话名称或正文。重启后仅在同一天且来源和价格设置匹配时预览，并在后台重新核对。清除历史会清掉预览。
- Windows 凭据管理器保存密钥。新版编辑连接时使用独立的凭据记录。桌宠只接收展示信息。
- 迁移时请选择独立的空文件夹。下次启动时复制数据并校验 SQLite 数据库，保留原目录。1.x 继续使用原目录。
- 主程序按 GitHub Release 的发布时间检查更新。正式通道只接收正式版，开启预览通道后也会检查预览版。同版本热补丁按安装包 SHA256 判断。桌宠扩展单独更新。安装前请核对 SHA256。校验值与附件来自同一发布源，无法替代代码签名。
- 桌宠可按角色安装、更新、启用多个实例。鲸鱼娘素材仅限非商业使用。详见[桌宠开发说明](pet_host/README.md)和[来源与授权](pet_host/THIRD_PARTY_NOTICES.md)。

### 开发环境

主程序使用 Rust、Tauri 2、Vue 3 和 TypeScript，图表与悬浮窗使用本地 WebView2 渲染。可选桌宠使用独立的 C# 宿主。

Windows 和 Mac 首次启动 Vite 时都需要系统自带的 `tar`。[准备脚本](scripts/monitor-renderer.ts)会下载 [Token Monitor v0.111.0 固定提交](https://github.com/Javis603/token-monitor/tree/b260a6546c6abc75343c4a231e85f17b01216620)的源码归档，校验后只提取清单内的界面文件，应用[本地补丁](third_party/token-monitor/README.md)。后续构建复用 `build/token-monitor`，已打包的应用不下载界面源码。离线构建可提前复制该缓存，或设置 `TOKENMETER_MONITOR_TGZ` 指向对应的原始归档。

从源码运行还需要 Visual Studio C++ Build Tools、Windows SDK、Rust stable MSVC 和 Node.js 24。

```powershell
npm ci
npm run tauri -- dev
```

### Mac 源码版

Mac 版直接打开仪表盘，支持 Apple Silicon 和 Intel，范围为本机用量采集、同步、仪表盘和本机会话查看。Windows 的悬浮窗、账户服务、桌宠、明细导出和自动更新仍由 Windows 版提供。

在 Mac 上安装 Xcode 命令行工具、Rust stable 和 Node.js 24，在仓库根目录执行以下命令。首次构建会下载并校验当前架构的 [tokscale 固定版本](https://github.com/Javis603/token-monitor/blob/v0.111.0/scripts/vendor/tokscale.json)。

```sh
npm ci
npm run package:mac
open src-tauri/target/release/bundle/macos/TokenMeter.app
```

开发时可运行 `npm run tauri -- dev`。默认读取 `~/.codex`、`~/.claude` 等本机工具目录。在「采集与同步 → 本机日志目录」可关闭工具或更换目录，选择目录时可用 `⌘⇧.` 显示隐藏文件夹。设置和缓存位于 `~/Library/Application Support/TokenMeter/`。

### 测试和构建

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
npm run build
npm test
npm run audit:desktop
npm run tauri -- build --debug --no-bundle -- --locked
node scripts/package-desktop.mjs --smoke src-tauri/target/debug/TokenMeter.exe
```

Rust 测试使用合成响应和临时数据库。Playwright 测试使用本机 Chrome 和模拟的桌面调用，测试数据不会进入发布包。可执行文件的 `--smoke-test` 模式会验证主面板、悬浮窗和顶部任务浮层的渲染与事件回传，不加载真实用户配置，不访问平台账号。

性能和宿主联调测试需要单独运行。扫描测试自动生成 100 个文件、2 万次请求。宿主测试需要先执行 `python scripts/build_release.py --stage pet` 构建完整包，在临时目录逐个启动三个角色并验证退出。

```powershell
cargo test --release --manifest-path src-tauri/Cargo.toml scan_performance -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml packaged_host_roundtrip -- --ignored --nocapture
```

`npm run audit:desktop` 输出依赖树的公告，并检查哪些模块实际进入 WebView 产物。可另行执行 `npm audit` 检查完整开发依赖树。

运行 `npm run package` 构建优化版并使用 Inno Setup 6 打包。可以使用 `ISCC` 环境变量指定编译器。可执行文件输出到 `dist/TokenMeter/`，安装程序和 `SHA256SUMS.txt` 输出到 `dist-installer/`。GitHub Actions 分别使用主程序标签 `vX.Y.Z` 和桌宠标签 `pet-vX.Y.Z`。发布说明在 [release-notes/](release-notes/)。

### 连接与兼容性

主程序的运行和打包均无需 Python。独立的桌宠资源构建和可选的状态栏快照脚本仍使用 Python。1.x 的实现可在 Git 历史中查看。

- 多账户模式可以发现 CC Switch 托管的 Codex 账户。在设置中点击连接后，TokenMeter 尝试通过本机专用调试端口向 CC Switch 查询额度。已打开的 CC Switch 可能需要先从托盘退出，账户续期由 CC Switch 负责。
- MiMo、WorkBuddy 和 DeepSeek 提供独立的网页登录窗口。完成登录后在连接页点击验证并保存。会话无法直接验证时可手动填写。NayutoAI 使用手动授权。
- OpenAI API 可选「浏览器授权…」。登录后选择组织，等账单页显示余额，再回到连接页点击「验证并保存」。程序在本机保留独立的 WebView2 会话，刷新时读取账单页显示的余额。也可手动填写 Authorization 和 OpenAI-Organization。
- DeepSeek 峰谷时段使用北京时间。Codex 社区重置提示默认关闭，启用后从 tibo.cc 读取公开消息。个人额度以实际刷新为准。
- 在「设置 → 采集 → 采集与提醒 → 提醒规则」中开启额度消耗预测。Codex 按近一小时的本机 Token 用量和同期额度变化估算，需要至少 10 分钟的连续样本和至少 2 个百分点的降幅。
- Antigravity CLI（`agy`）为可选工具，需要单独安装并登录。

## 许可与致谢

TokenMeter 自有代码采用 [MIT License](LICENSE)。

小窗和仪表盘复用了 [Token Monitor](third_party/token-monitor/LICENSE) 的界面与组件。本机用量采集使用 [tokscale](third_party/tokscale/LICENSE)。感谢 Javis、Junho Yeo 和上游贡献者。

桌宠核心及默认角色、动画来源于 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)，感谢上游作者及贡献者。核心采用 [Apache-2.0](third_party/VPet/LICENSE)；角色与动画版权归虚拟主播模拟器制作组所有，适用单独授权，不属于本项目的 MIT 授权范围。详见 [第三方声明](pet_host/THIRD_PARTY_NOTICES.md)。
