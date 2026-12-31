<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/assets/app-icon-dark.svg">
    <img src="site/assets/app-icon.png" alt="" width="44" align="absmiddle">
  </picture>
  TokenMeter
</h1>

<p align="center">
  在桌面查看 Codex、Claude Code 等工具的剩余额度，按项目追踪 Token 用量。
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?label=Release&amp;color=245bf5"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="累计下载量" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?label=Downloads&amp;color=138675"></a>
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat&amp;label=Stars&amp;color=526886"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/download/v0.71.0/TokenMeter-Setup-v0.71.0-x64.exe"><img src=".github/assets/windows.svg" alt="下载 Windows x64 安装包" height="34"></a>
  <a href="#mac-源码版"><img src=".github/assets/mac-source.svg" alt="Mac 源码版构建说明" height="34"></a>
</p>

<p align="center">
  <a href="#快速上手">快速上手</a> · <a href="#使用指南">使用指南</a> · <a href="https://zensoku142.github.io/TokenMeter/">产品官网</a> · <a href="https://github.com/zensoku142/TokenMeter/discussions">反馈</a>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset=".github/assets/compact-dark.webp">
    <source media="(max-width: 540px)" srcset=".github/assets/compact.webp">
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset=".github/assets/desktop-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset=".github/assets/desktop.webp">
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/tour-dark.webp">
    <img src=".github/assets/tour.webp" width="100%" alt="TokenMeter 桌面预览，查看今日 Token 用量、输出速度和贴边额度条上的剩余额度">
  </picture>
  <br>
  <sub>演示数据 · 仪表盘原图　<a href=".github/assets/desktop.webp">浅色</a> / <a href=".github/assets/desktop-dark.webp">深色</a></sub>
</p>

## 快速上手

**[下载 Windows v0.71.0](https://github.com/zensoku142/TokenMeter/releases/download/v0.71.0/TokenMeter-Setup-v0.71.0-x64.exe)**　支持 Windows 10 / 11 x64，需要 Microsoft Edge WebView2 Runtime。[发布说明](https://github.com/zensoku142/TokenMeter/releases/tag/v0.71.0) · [SHA256 校验](https://github.com/zensoku142/TokenMeter/releases/download/v0.71.0/SHA256SUMS.txt)

1. **看本机用量**　从小窗左下角或托盘打开「仪表盘」，直接查看本机日志统计，无需先连接平台账户。
2. **查剩余额度**　按 `Ctrl+K`，点「添加账户」选择[支持的平台](#数据来源)。开启「显示」后，在主页点开账户看[重置时间和近 7 天用量](.github/assets/compact-dark.webp)。按 `F5` 刷新。
3. **把读数留在桌面**　按 `Ctrl+,` 打开「设置 → 窗口」。开启「悬浮额度条」查看多个账户，或开启[悬浮球](site/assets/ball-light.png)查看当前账户。关闭当前悬浮窗后，仍可从托盘打开小窗。

升级前请先从托盘退出程序并备份数据目录。首次启动会尝试导入旧版设置。

> [Mac 仪表盘](#mac-源码版)需从源码构建。

## 桌面额度

**小窗**把订阅额度、API 余额和积分签到放在一起。把鼠标移到屏幕边缘的**悬浮额度条**上，就能看到本轮还剩多少额度、多久重置。点「固定」可以让详情留在桌面。

<p align="center">
  <a href=".github/assets/widget.webp"><img src=".github/assets/widget.webp" width="372" alt="浅色小窗汇总 Codex、Claude 额度和 DeepSeek 余额，下方可为 WorkBuddy 和 TRAE CN 签到"></a>
  <a href=".github/assets/rail.webp"><img src=".github/assets/rail.webp" width="372" alt="深色额度条展开 Codex 的 5 小时和每周额度、重置倒计时、近期会话及输出速度"></a>
</p>

**怎么看进度条？** 彩条代表剩余额度，竖线代表周期内剩余时间的比例。彩条比竖线短，说明额度消耗偏快。开启「显示近期会话」后，还能从额度条打开 Codex 或 Claude Code 的本机会话记录。

## 查看用量

在「总览 → 实时流向」沿着连线从工作区找到会话。[这张流向图](.github/assets/desktop-dark.webp)里，TokenMeter 项目用了约 769 万 Token，来自「优化日志扫描」和它的两个子代理。切到 3D 或 2D 热力图，可以查看近 12 个月的活跃情况。

打开「趋势」，按工具或模型拆分用量。把鼠标移到柱子上，就能看出当天哪个工具用得最多。下图中，12 月 11 日的 2,666 万 Token 里，约 1,782 万来自 Codex。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/trends-dark.webp">
    <img src=".github/assets/trends.webp" width="100%" alt="近 30 天的 Token 用量趋势，悬停查看 12 月 11 日各工具的用量，下方列出每日用量和估算费用">
  </picture>
</p>

需要导出时，在 Windows 选择「本机明细与导出」。日志可能包含多个账户的请求，费用为估算值，实际支出以平台账单为准。

## 数据来源

**本机用量**来自 Codex、Claude Code、OpenCode、Antigravity、Gemini CLI、ZCode、WorkBuddy 和 DeepSeek Harness 的本机记录。在「设置 → 本机用量」选择要统计的工具，或在「本机日志目录」更换路径。

**账户额度和余额**需要连接对应平台。各平台可查询的内容如下。

| 来源 | 支持的读数 |
| --- | --- |
| Codex、Claude Code、Cursor | 本机登录、额度、重置时间，部分平台支持活动趋势 |
| Gemini | Gemini CLI、Antigravity 桌面与 CLI、状态栏快照、Magpie |
| DeepSeek、MiMo | 余额、费用和 Token 用量，DeepSeek 官方 API Key 可单独查余额 |
| OpenAI API | 指定组织的美元余额，与 Codex 订阅分开 |
| WorkBuddy | 积分余额、每日消耗、模型排行和签到 |
| TRAE CN | 可用积分、总量、已用积分和签到 |
| Qoder CN | 个人套餐、附加积分和每日通用积分领取 |

## 使用指南

<details id="窗口与快捷键">
<summary><strong>窗口与快捷键</strong> · 账户显示、悬浮球、额度条排序和托盘</summary>

主程序与 1.x 不能同时运行。首次启动会识别已配置的平台。没有可用连接时，可从「额度账户」添加平台，或直接打开仪表盘。

点击悬浮窗打开主面板。默认情况下，点击窗口外、点 × 或最小化会收起面板，在原位置恢复悬浮球或额度条。「仅托盘」模式保持隐藏。要退出程序，右键点击托盘图标并选择退出。

- `Ctrl+K` 搜索和管理连接。开启「显示」后会自动采集已连接的账户。关闭后停止采集，保留连接和历史记录。在「设置 → 主画面」调整主页的额度显示、平台顺序和统计时段。
- `Ctrl+,` 打开设置，直接输入「额度条」「多账户」「签到」等关键词，按回车进入第一项。按 Esc 返回搜索结果，再按 Esc 清空搜索。
- `F5` 刷新当前平台或重新扫描本机日志。平台请求失败时显示对应账户的缓存和失败状态。支持测速的平台在空闲时保留上次速度。
- 在「设置 → 额度账户 → 刷新与提醒」调整账户刷新间隔和提醒规则。
- 右键悬浮窗打开菜单。悬浮球用滚轮调整大小。拖动额度条只移动窗口，贴近屏幕顶部或底部时横排，左右停靠或自由悬浮时竖排。按住 Ctrl 滚动滚轮可调整额度条宽度。
- 右键额度条选择「额度条排序」，点击上下箭头或拖动手柄即可调整顺序，不影响小窗中的平台排序。
- 在「设置 → 窗口 → 悬浮额度条」选择停靠位置、宽度和详情进度条样式。打开「额度条图标、颜色与排序」，点账户旁的「更换图标」，可选择平台原图、Q 版角色或上传 PNG、JPG、WebP 图片。缩略图只保存在本机。同一平台的不同账户可以各自设置。
- 开启「贴边时自动收起」后，支持的平台会显示 Q 版角色。鼠标移入时展开，移开后收起。角色的动态省略号表示运行中，感叹号表示等待输入，睡眠标记表示空闲。状态来自本机已启用的会话来源，无法确认时不显示标记。
- 打开「收起时显示额度环和余额水位」后，在「额度条图标、颜色、排序与水位」里按账户设置上限。WorkBuddy 基础额度为 500 的免费账户使用动态参考，付费账户以套餐基础积分总量为上限，签到奖励只计入可用余额。余额超过上限时显示满格，展开可看实际余额。
- 没有平台总量时，默认使用本机每天 08:00 后的首个有效读数，也可选 07:00 或当天首次读取。余额增加时会自动更新参考值，也可以在额度条详情中点击「重置水位」，以当前余额为满格。选择自定义上限后始终按设定值显示。
- 悬停查看额度条详情，点详情卡空白处或「固定」保留卡片，按 Esc 或点右上角 × 收起。点击已连接平台的圆环会在主面板中打开对应入口。进度条显示剩余额度，竖线表示当前周期剩余时间的比例。剩余额度低于竖线时，说明消耗快于均匀使用的节奏。仅在周期和重置时间有效时显示竖线。
- 在「设置 → 窗口」的「悬浮球」和「托盘」中分别选择读数。默认保留原有球读数和应用图标。托盘图标悬停可看单位，右键「仪表盘」可打开或恢复原来的大窗。
- 在「设置 → 窗口 → 悬浮额度条」中打开「显示近期会话」，可从 Codex、Claude Code 详情进入近 7 天的会话记录。默认关闭。每个工具最多显示三场，仅显示脱敏编号、时间与用量，不区分账户，不表示任务状态。没有快照时可先在仪表盘刷新。

</details>

<details id="积分签到">
<summary><strong>积分签到</strong> · 授权、一键签到和定时补签</summary>

按 `Ctrl+K`，点「添加账户」并搜索「签到」。选择 WorkBuddy、TRAE CN 或 Qoder CN，连接时开启「显示并自动刷新」。主页的「每日签到」只列出已配置且开启显示的积分账户。没有符合条件的账户时，整个签到区域隐藏。

打开主页或在主页按 `F5` 会查询本轮签到状态。可逐个签到，或点「一键签到」领取可领积分。已签到、暂无可领和状态查询失败的账户会跳过，点击「暂无可领」或「重查状态」可重新查询。测试连接和刷新余额不会领取积分。

在首页或「设置 → 额度账户」中，点击「定时签到」旁的时间可设置北京时间和星期，例如仅周日。开关默认关闭，预设为每天 10:05。Qoder CN 最早在北京时间 10:00 开放新一轮后执行。

应用在托盘运行时也会签到。错过时间后，当天启动或唤醒会补签，隔天不追补。本轮已签到的账户会跳过。每个可见账户每轮最多自动尝试一次，失败后可手动重试。最近一轮的签到结果保存在本机，重新授权后重置。

- WorkBuddy 沿用已保存的网页登录。TRAE CN 选择「浏览器授权…」，完成登录后回到连接页点击「验证并保存」。签到时，TokenMeter 从本机 TRAE CN 或 TRAE SOLO CN 客户端读取注册设备号。缺少设备号时仍可查看余额。
- Qoder CN 使用「设置 → 个人访问令牌」创建的 [PAT](https://docs.qoder.cn/cloud-agents/quickstart)。只领取符合[当期活动规则](https://docs.qoder.cn/events/100credits)的每日通用积分，不参与其他活动。
- 签到依赖各平台的活动接口，资格、设备限制和实际到账以平台为准。确认领取后自动刷新余额。若结果待确认，可先刷新并核对官方账户。

</details>

<details id="连接与兼容性">
<summary><strong>连接与兼容性</strong> · 多账户、浏览器授权和额度预测</summary>

主程序的运行和打包均无需 Python。独立的桌宠资源构建和可选的状态栏快照脚本仍使用 Python。1.x 的实现可在 Git 历史中查看。

- 多账户模式可以发现 CC Switch 托管的 Codex 账户。在设置中点击连接后，TokenMeter 尝试通过本机专用调试端口向 CC Switch 查询额度。已打开的 CC Switch 可能需要先从托盘退出，账户续期由 CC Switch 负责。
- MiMo、WorkBuddy 和 DeepSeek 提供独立的网页登录窗口。完成登录后在连接页点击验证并保存。会话无法直接验证时可手动填写。
- OpenAI API 可选「浏览器授权…」。登录后选择组织，等账单页显示余额，再回到连接页点击「验证并保存」。程序在本机保留独立的 WebView2 会话，刷新时读取账单页显示的余额。也可手动填写 Authorization 和 OpenAI-Organization。
- DeepSeek 峰谷时段使用北京时间。Codex 社区重置提示默认关闭，启用后从 tibo.cc 读取公开消息。个人额度以实际刷新为准。
- 在「设置 → 额度账户 → 刷新与提醒」开启「显示额度消耗预测」。Codex 按近一小时的本机 Token 用量和同期额度变化估算，需要至少 10 分钟的连续样本和至少 2 个百分点的降幅。
- Antigravity CLI（`agy`）为可选工具，需要单独安装并登录。

</details>

### 存储和隐私

用量统计默认保存在本机。查询额度或余额会连接对应平台，检查更新会访问 GitHub Releases。Windows 凭据管理器保存密钥。开启日摘要后，摘要只保留汇总数据，不含对话原文。

<details>
<summary><strong>管理本机数据</strong> · 暂停记录、清除历史、迁移和更新</summary>

- Rust 读取旧版数据目录，在独立的 `tokenmeter-v2.json` 和 `monitor-v2.db` 中记录设置与缓存。旧版 `usage.db` 单独只读查询。
- 仪表盘重开时可复用内存中的最近统计。开启本机日摘要时，`monitor-v2.db` 另存一份按天和工具汇总的用量、估算费用及活跃统计，不包含路径、工作区、会话名称或正文。重启后仅在同一天且来源和价格设置匹配时预览，并在后台重新核对。清除历史会清掉预览。
- Windows 凭据管理器保存密钥。新版编辑连接时使用独立的凭据记录。桌宠只接收展示信息。
- 迁移时请选择独立的空文件夹。下次启动时复制数据并校验 SQLite 数据库，保留原目录。1.x 继续使用原目录。
- 平台用量历史保存在本机。可在「设置 → 常规 → 系统与数据 → 数据存储」暂停保留 Codex 日摘要。摘要不含对话原文。
- 额度实测保留近 14 天。历史清除入口暂时关闭。桌宠会自动清理内容相同的重复动画缓存，不动原始素材、布局或用量记录。
- 主程序按 GitHub Release 的发布时间检查更新。正式通道只接收正式版，开启预览通道后也会检查预览版。同版本热补丁按安装包 SHA256 判断。桌宠扩展单独更新。安装前请核对 SHA256。校验值与附件来自同一发布源，无法替代代码签名。
- 桌宠可按角色安装、更新、启用多个实例。鲸鱼娘素材仅限非商业使用。详见[桌宠开发说明](pet_host/README.md)和[来源与授权](pet_host/THIRD_PARTY_NOTICES.md)。

</details>

### 多设备同步

Windows 和 Mac 可通过自建的 [TokenMeter Hub](sync-hub/README.md) 合并每日用量，也可连接已有的 [Token Monitor Hub](https://github.com/Javis603/token-monitor/blob/v0.115.0/docs/API.md)。仪表盘可切换全部设备或单台设备。项目、会话、原始日志和账户凭据保留在本机。

<details>
<summary><strong>连接两台电脑</strong> · 部署、同步范围、离线和删除</summary>

已有 Hub 时直接从第 2 步开始，同一台机器无需另跑采集代理。

1. 没有 Hub 时，在一台常开的电脑或 NAS 上按[启动说明](sync-hub/README.md)设置地址和密钥，再运行 `npm run sync:hub`。也可用 Docker Compose 启动。
2. Windows 打开「设置 → 多设备同步」。Mac 打开仪表盘右上角的设置，点「采集与同步」。分别取名，在两台机器上填写同一个地址和密钥，点「连接并同步」。
3. 等待下次自动同步，或在先连上的机器上点「立即同步」。在仪表盘左上角选择「全部设备」或单台设备，总览、趋势和热力图一起切换。Windows 小窗显示合计，明细和导出仍是本机数据。

**同步范围**　每台设备按自己的本地日历汇总已启用的采集目录，发送随机设备 ID、显示名称、系统类型、版本、时间、各工具的 Token 分量和估算费用，以及可用的每日消息数、活跃时间。模型名和用量需要单独勾选。项目、会话、分时记录、原始日志、账户凭据、额度和账单不上传。同一账户的账单不会在设备之间相加。不要让两台设备采集同一份复制的日志。

**掉线和换机**　客户端每分钟检查一次，在用量变化时按设备替换快照。离线时显示上次成功结果，重连后按仍在本机的日志补传。最近 370 天保留按日明细，更早的日期保留日合计。Hub 单次上传上限为 2 MiB，过大时先省略按日模型明细。断开同步只移除本机保存的连接和其他设备的本地缓存，Hub 上的统计会保留。新设备连到同一个 Hub 后，可以查看仍保留的旧设备统计。当前同步不恢复本机完整历史、登录信息和设置。

同步密钥保存在 Windows 凭据管理器或 macOS 钥匙串，其他设备的统计缓存保存在本机 `monitor-v2.db`。密钥持有者可以读写该 Hub 的数据，只应在自己的受信设备之间共享。

</details>

<!-- 任务监控暂停，恢复时与 tasks::AVAILABLE 一并开放。
### 多平台任务监控

在「设置 → 窗口 → 任务监控」顶部选择平台，分别设置监控、审批提醒和完成通知。各平台默认关闭，顶部额度条汇集已开启平台的会话。仅提供账户账单的 API 连接可在用量总览中查看。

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
4. 在顶部额度条或主面板点击「任务」查看当前进展。顶部额度条显示时，审批与完成提醒直接在额度条旁展开。其他位置使用系统通知。能识别的自动审核不弹人工审批。连续 30 分钟没有新进展时移出当前任务，不触发完成提醒。

默认只提醒，审批仍在 Codex 处理。打开「审批提醒」后可另行选择「在顶部额度条审批命令」。切换会更新 `PermissionRequest`，需在 Codex 中重新检查该钩子。只有在顶部额度条可见、非免打扰、能关联本轮手动审核且命令符合展示条件时，才会提供「允许一次」「拒绝」「交给 Codex」。命令、理由和目录会在审批期间显示在屏幕上。自动审核、未能完整核对的请求、连接异常或等待超时均交回 Codex，不自动批准。

监控只在 TokenMeter 运行期间接收事件，各平台合计最多在内存中保留 50 条任务。通知会显示项目目录名。任务快照不保存提示词、完整路径、命令或回复正文。交互审批详情由独立临时通道按请求读取，不写入历史。关闭某个平台的监控会清空该平台的任务，保留提醒偏好。移动或卸载 TokenMeter 前，请在原位置点击「移除扩展」以清除对应的 Hooks。

-->

## 开发环境

<a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="持续集成" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&amp;label=CI"></a>

主程序使用 Rust、Tauri 2、Vue 3 和 TypeScript。Windows 使用 WebView2 渲染界面，可选桌宠使用独立的 C# 宿主。

小窗和仪表盘由仓库内的 Vue 组件直接构建。前端开发、测试和打包无需另行下载 Token Monitor 的界面源码。离线时仍需提前准备 npm、Cargo 和对应平台的采集器依赖。[保留素材与许可](third_party/token-monitor/README.md)。

### Windows 源码版

安装 Visual Studio C++ Build Tools、Windows SDK、Rust stable MSVC 和 Node.js 24，在仓库根目录运行以下命令。

```powershell
npm ci
npm run tauri -- dev
```

### Mac 源码版

Mac 版直接打开仪表盘，仅支持 Apple Silicon（M 系列芯片），范围为本机用量采集、同步、仪表盘和本机会话查看。Windows 的悬浮窗、账户服务、桌宠、明细导出和自动更新仍由 Windows 版提供。

在 Mac 上安装 Xcode 命令行工具、ARM64 版 Rust stable 和 Node.js 24，在仓库根目录执行以下命令。本机用量采集随主程序一起编译。

```sh
npm ci
npm run package:mac
open src-tauri/target/release/bundle/macos/TokenMeter.app
```

开发时可运行 `npm run tauri -- dev`。默认读取 `~/.codex`、`~/.claude` 等本机工具目录。在「采集与同步 → 本机日志目录」可关闭工具或更换目录，选择目录时可用 `⌘⇧.` 显示隐藏文件夹。设置和缓存位于 `~/Library/Application Support/TokenMeter/`。

<details id="测试和构建">
<summary><strong>测试和构建</strong> · Rust、Playwright、桌面自检和 Windows 打包</summary>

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

</details>

## 许可与致谢

TokenMeter 自有代码采用 [MIT License](LICENSE)。

小窗和仪表盘的界面设计、部分文案与图标来自 [Token Monitor](third_party/token-monitor/README.md)。本机用量采集由 TokenMeter 的 [Rust 读取器](src-tauri/src/usage/collector/mod.rs)完成，保留 [tokscale 兼容说明和离线价表来源](third_party/tokscale/README.md)。感谢 Javis、Junho Yeo 和上游贡献者。

桌宠核心及默认角色、动画来源于 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)，感谢上游作者及贡献者。核心采用 [Apache-2.0](third_party/VPet/LICENSE)；角色与动画版权归虚拟主播模拟器制作组所有，适用单独授权，不属于本项目的 MIT 授权范围。详见 [第三方声明](pet_host/THIRD_PARTY_NOTICES.md)。
