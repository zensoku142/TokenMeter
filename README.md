<h1 align="center">TokenMeter</h1>
<p align="center"><strong>适用于 Windows 的 AI 用量监控工具</strong></p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>下载 Windows 正式版</strong></a> ·
  <a href="https://zensoku142.github.io/TokenMeter/">产品官网</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases">发布说明</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">反馈与讨论</a>
</p>

## TokenMeter v2.1.0 正式版

在 Windows 桌面查看 AI 订阅额度、重置时间和 API 费用。收起面板后，用悬浮球查看当前额度，或用细环同时关注多个平台。

<table>
  <tr>
    <th width="33%">订阅额度与 Token 预估</th>
    <th width="33%">API 费用与分时用量</th>
    <th width="33%">本机统计与筛选</th>
  </tr>
  <tr>
    <td valign="top"><a href="site/assets/panel-light.webp"><img src="site/assets/panel-light.webp" alt="Codex 每周额度、剩余 Token 预估和年度热力图" width="320"></a></td>
    <td valign="top"><a href="site/assets/panel-deepseek.webp"><img src="site/assets/panel-deepseek.webp" alt="DeepSeek 当日费用、账户余额和分时用量" width="320"></a></td>
    <td valign="top"><a href="site/assets/panel-analytics.webp"><img src="site/assets/panel-analytics.webp" alt="本机统计按时间、项目和模型查看用量" width="320"></a></td>
  </tr>
</table>

<p align="center">以上为 2.0 界面与演示数据，点击可查看原图。另见 <a href="site/assets/panel-dark.webp">深色面板</a> · <a href="site/assets/panel-token-speed.webp">输出速度</a> · <a href="site/assets/ball-light.png">悬浮球</a> · <a href="site/assets/light-ring.png">细环</a></p>

[下载 2.1 正式版（Windows x64）](https://github.com/zensoku142/TokenMeter/releases/download/v2.1.0/TokenMeter-Setup-v2.1.0-x64.exe) · [查看发布说明和校验文件](https://github.com/zensoku142/TokenMeter/releases/tag/v2.1.0)

支持 Windows 10 / 11 x64，需要 Microsoft Edge WebView2 Runtime。升级前请先退出托盘程序，备份数据目录，再运行安装包。首次启动会尝试导入旧版设置。

### 使用方法

主程序与 1.x 共用单实例锁。首次运行会识别已配置的平台。没有可用连接时会显示引导页，可直接打开本机统计。连接后点击悬浮窗或系统托盘图标打开主面板。关闭面板后继续在托盘运行，右键托盘菜单可以退出。

- `Ctrl+K` 搜索和管理连接。打开「显示」后，已连接的账户会出现在顶部和细环并自动采集。关闭后停止采集，保留连接和历史记录。多账户分别控制。
- `Ctrl+,` 打开设置。可调整主题、语言、悬浮窗、启动项、提醒、桌宠和更新通道。
- `F5` 刷新当前平台或重新扫描本机日志。平台请求失败时显示对应账户的缓存和失败状态。
- 平台面板的用量历史默认长期保存在本机。DeepSeek 和 MiMo 按月补取最近 365 天的可用数据，其他平台保留历次获取的记录。
- 在「设置 → 系统与数据 → 数据存储」选择起止日期，可清除所有已缓存账户的面板记录。包含首尾两天，所选日期不会再次写入这些缓存。选中今天也会排除当天后续用量。平台账单、旧版历史及本机日志不受影响。
- 右键悬浮窗打开菜单。悬浮球用滚轮调整大小。拖动细环只移动窗口，贴近屏幕顶部或底部时横排，左右停靠或自由悬浮时竖排。按住 Ctrl 滚动滚轮可调整细环宽度。
- 右键细环选择「细环排序」，或打开「设置 → 悬浮与桌宠 → 账户一览 → 细环排序」。点击上下箭头或拖动手柄即可调整顺序，顶部平台顺序保持不变。
- 在「设置 → 悬浮与桌宠」选择细环后，可直接选择停靠位置、宽度和详情进度条样式。在「账户一览」里可以单独配色、切换显示或刷新已显示的账户。
- 悬停查看细环详情。进度条显示剩余额度，竖线表示当前周期剩余时间的比例。剩余额度低于竖线时，说明消耗快于均匀使用的节奏。仅在周期和重置时间有效时显示竖线。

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

本机统计支持 Codex、Claude Code、ZCode、Gemini CLI 和 Antigravity。按日期、项目、模型筛选，点击柱形查看分时明细，导出 Excel 汇总和明细。日志可能包含多个账户的请求，费用以平台账单为准。个人订阅和 API 计费不能混算。

### 用量总览

「总览」固定在主面板平台标签栏首位。点平台标签或总览中的账户行，会打开原有的平台详情页。

- **总览** 展示已开启显示的账户，按平台查看额度、余额和积分。Token 汇总覆盖含今天的近 1、7、30、365 天，支持按来源查看占比和切换按日、按周及累计活动图。仅有本机日志的来源近 30 天没有消耗时不单列，较早的记录仍参与年度统计。刷新只扫描本机日志并读取账单缓存。底栏异常数来自全部扫描来源，悬停可查看统计说明。
- Codex 优先使用与平台详情相同的账户每日用量缓存，整段没有可用账户日统计时才采用本机日志。总览标明来源与最后记录日期，账户数据可能有延迟。近一年只汇总近 365 天，详情页的累计 Token 则覆盖账户全部时间。本机日志可能含多个账户。Cursor、DeepSeek、MiMo、NayutoAI 使用已显示账户的日账单缓存，同一登录来源不重复相加。余额、积分和费用不折算成 Token。
- Token 活动默认放大并定位到最近一周，滚轮或拖动可查更早日期，「查看全年」可一次看全 53 周。
- **DeepSeek** 同一账户的 API 与 Harness 共用余额，总览只显示一个平台入口。每日 Token 优先采用账户账单，缺失日期用 Harness 本机记录补充，同日不重复相加。仅有本机记录时只显示用量。若 Harness 使用其他账号或第三方模型，本机记录可能与当前账单范围不同。

<!-- 任务监控暂停，恢复时与 tasks::AVAILABLE 一并开放。
### 多平台任务监控

在「设置 → 任务监控」顶部选择平台，分别设置监控、审批提醒和完成通知。各平台默认关闭，顶部细环汇集已开启平台的会话。仅提供账户账单的 API 连接可在用量总览中查看。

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

在「设置 → 任务监控」中选择 Codex 的「安装扩展」。TokenMeter 会向当前用户的 `$CODEX_HOME/hooks.json`（默认 `%USERPROFILE%\.codex\hooks.json`）追加四项 [Codex Hooks](https://developers.openai.com/codex/hooks/)，保留已有命令。适用于使用 PowerShell 的本机 Windows 会话。

1. 如果显示「需要更新」，点「更新钩子」。程序会原位更新旧配置、补齐缺项并去掉重复注册，保留其他工具的命令和手动修改过的组。
2. 看到「等待授权」后，在 Codex 输入框旁点「Review hooks」。若没有此入口，打开「设置 → Hooks」或在 CLI 输入 `/hooks`。查找名称为 TokenMeter 的四项。若客户端只显示编号，可对照任务监控页的事件和编号，展开核对命令，只信任指向当前 `TokenMeter.exe --codex-task-hook` 的四项。
3. TokenMeter 通过本机 Codex CLI 的 [hooks/list](https://developers.openai.com/codex/app-server/) 检查授权。首次安装时，四项都已信任并启用后，监控自动开启一次。更新钩子会保留原有开关，配置变化后可能需重新确认信任。若显示「无法检查」，请确认已安装支持该接口的 `codex.exe`，再点刷新。可按需开启「审批提醒」和「完成通知」，两者默认关闭并遵守免打扰时段。
4. 在顶部细环或主面板点击「任务」查看当前进展。顶部细环显示时，审批与完成提醒直接在细环旁展开。其他位置使用系统通知。能识别的自动审核不弹人工审批。连续 30 分钟没有新进展时移出当前任务，不触发完成提醒。

默认只提醒，审批仍在 Codex 处理。打开「审批提醒」后可另行选择「在顶部细环审批命令」。切换会更新 `PermissionRequest`，需在 Codex 中重新检查该钩子。只有在顶部细环可见、非免打扰、能关联本轮手动审核且命令符合展示条件时，才会提供「允许一次」「拒绝」「交给 Codex」。命令、理由和目录会在审批期间显示在屏幕上。自动审核、未能完整核对的请求、连接异常或等待超时均交回 Codex，不自动批准。

监控只在 TokenMeter 运行期间接收事件，各平台合计最多在内存中保留 50 条任务。通知会显示项目目录名。任务快照不保存提示词、完整路径、命令或回复正文。交互审批详情由独立临时通道按请求读取，不写入历史。关闭某个平台的监控会清空该平台的任务，保留提醒偏好。移动或卸载 TokenMeter 前，请在原位置点击「移除扩展」以清除对应的 Hooks。

-->

### 积分签到

按 `Ctrl+K` 搜索「签到」，添加连接并开启「显示」。打开积分面板或按 `F5` 会查询本轮签到状态。平台确认已领取时显示「已签到」，查询失败时可点「重查状态」。单账户可点「签到领积分」，多个账户可逐个签到或点「全部签到」。测试连接和刷新余额不会领取积分。

点击「自动签到」旁的时间，或打开「设置 → 采集与提醒 → 采集与统计」，可设置自动签到。开关默认关闭，预设为每天北京时间 10:05。可以自选时间和星期，例如仅周日。Qoder CN 最早在北京时间 10:00 开放新一轮后执行。

应用在托盘运行时也会签到。错过时间后，当天启动或唤醒会补签，隔天不追补。本轮已签到的账户会跳过。每个可见账户每轮最多自动尝试一次，失败后可手动重试。最近一轮的签到结果保存在本机，重新授权后重置。

- WorkBuddy 沿用已保存的网页登录。TRAE CN 选择「浏览器授权…」，完成登录后回到连接页点击「验证并保存」。签到时，TokenMeter 从本机 TRAE CN 或 TRAE SOLO CN 客户端读取注册设备号。缺少设备号时仍可查看余额。
- Qoder CN 使用「设置 → 个人访问令牌」创建的 [PAT](https://docs.qoder.cn/cloud-agents/quickstart)。只领取符合[当期活动规则](https://docs.qoder.cn/events/100credits)的每日通用积分，不参与其他活动。
- 签到依赖各平台的活动接口，资格、设备限制和实际到账以平台为准。确认领取后自动刷新余额。若结果待确认，可先刷新并核对官方账户。

### 存储和隐私

- Rust 读取旧版数据目录，在独立的 `tokenmeter-v2.json` 和 `monitor-v2.db` 中记录设置与缓存。旧版 `usage.db` 单独只读查询。
- Windows 凭据管理器保存密钥。新版编辑连接时使用独立的凭据记录。桌宠只接收展示信息。
- 迁移时请选择独立的空文件夹。下次启动时复制数据并校验 SQLite 数据库，保留原目录。1.x 继续使用原目录。
- 主程序与桌宠独立更新。安装前核对 SHA256。校验值与附件来自同一发布源，无法替代代码签名。
- 桌宠可按角色安装、更新、启用多个实例。鲸鱼娘素材仅限非商业使用。详见[桌宠开发说明](pet_host/README.md)和[来源与授权](pet_host/THIRD_PARTY_NOTICES.md)。

### 开发环境

主程序使用 Rust、Tauri 2、Vue 3 和 TypeScript，图表与悬浮窗使用本地 WebView2 渲染。可选桌宠使用独立的 C# 宿主。

从源码运行还需要 Visual Studio C++ Build Tools、Windows SDK、Rust stable MSVC 和 Node.js 24。

```powershell
npm ci
npm run tauri -- dev
```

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
- 在「设置 → 采集与提醒 → 提醒规则」中开启额度消耗预测。Codex 按近一小时的本机 Token 用量和同期额度变化估算，需要至少 10 分钟的连续样本和至少 2 个百分点的降幅。
- Antigravity CLI（`agy`）为可选工具，需要单独安装并登录。

## 许可与致谢

TokenMeter 自有代码采用 [MIT License](LICENSE)。

桌宠核心及默认角色、动画来源于 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)，感谢上游作者及贡献者。核心采用 [Apache-2.0](third_party/VPet/LICENSE)；角色与动画版权归虚拟主播模拟器制作组所有，适用单独授权，不属于本项目的 MIT 授权范围。详见 [第三方声明](pet_host/THIRD_PARTY_NOTICES.md)。
