<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

<h1 align="center">TokenMeter</h1>
<p align="center"><strong>适用于 Windows 的 AI 用量监控工具</strong></p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>下载 Windows 版</strong></a> ·
  <a href="https://zensoku142.github.io/TokenMeter/">产品官网</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases">发布说明</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">反馈与讨论</a>
</p>

在 Windows 桌面查看剩余额度、重置时间和 API 费用，按日期和模型对比 Token 用量。

<table>
  <tr>
    <td align="center" width="33%"><a href="site/assets/panel-light.webp"><img src="site/assets/panel-light.webp" alt="订阅额度" width="300"></a><br>订阅额度</td>
    <td align="center" width="33%"><a href="site/assets/panel-deepseek.webp"><img src="site/assets/panel-deepseek.webp" alt="API 费用" width="300"></a><br>API 费用</td>
    <td align="center" width="33%"><a href="site/assets/panel-analytics.webp"><img src="site/assets/panel-analytics.webp" alt="本机统计" width="300"></a><br>本机统计</td>
  </tr>
</table>

源码预览 · 演示数据 · 点击图片查看原图 · [截图与来源](docs/images/readme/README.md)

> 下载版本为 v1.17.3。新版竖向面板、胶囊和 Gemini 接入请使用源码版。

## 安装与配置

**Windows 10 / 11 x64** · TokenMeter **v1.17.3** · 桌宠扩展 **v0.3.2**

1. 从 [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest) 下载 `TokenMeter-Setup-vX.Y.Z-x64.exe`，安装后启动；校验文件为 `SHA256SUMS.txt`。
2. 点击悬浮球打开面板，在“设置”中点击“添加连接”或“管理连接”选择平台。Codex / Cursor 可读取本机登录。DeepSeek 填写凭据或可选 API Key，MiMo 可一键获取 Cookie，NayutoAI 使用其平台凭据。
3. 设置自动保存，默认每 60 秒刷新。主题在“外观”中调整，语言在“系统与数据 → 数据存储”中切换，启动与贴边选项位于“悬浮与桌宠 → 悬浮与启动”。

> 数据依赖平台接口与登录状态，接口变化或风控可能暂时影响获取。请仅使用自己的账户凭据。

## 支持平台

| 平台或数据来源 | 可查看的内容 |
| --- | --- |
| Codex · Claude Code · Cursor | 查看剩余额度和重置时间，可设置低额度提醒与恢复通知。 |
| DeepSeek · MiMo · NayutoAI | 查看余额、用量与费用趋势。DeepSeek 仅查余额时可使用官方 API Key。 |
| OpenAI API | 显示所选组织的美元可用余额，与 Codex 订阅额度分开计算。 |
| [WorkBuddy](docs/workbuddy.md) | 查看剩余积分、每日消耗与模型排行，切换今日或本月。 |
| [Gemini · Antigravity](docs/antigravity-statusline-2026-09-07.md) (源码版) | 在 Gemini 入口查看 Gemini CLI 与 Antigravity 各自的额度，按模型查看本机用量和估算费用。 |

### 本机统计与导出

按日期、项目和模型筛选 Codex、Claude Code、ZCode 的本机记录。日志无法确认账号归属，实际费用以平台账单为准。

- 在本机统计中打开「日志与导出」，可将筛选结果导出为 Excel，包含汇总和用量明细。
- [输出速度](site/assets/panel-token-speed.webp) · Codex 和 NayutoAI 可估算模型输出速度，包含首字等待时间。

### 桌面与提醒

用悬浮球查看当前读数，或把收藏的平台排成一列细环。长按图标拖动排序，按住 Ctrl 滚动滚轮调整宽度。源码版还支持横向胶囊。

- **多账户** 默认关闭。开启后可独立监控各账户。
- **CC Switch**：启用多账户及 CC 连接，自动发现并后台刷新托管 Codex OAuth 账号；CC 负责续期与查询，断连保留缓存。
- **采集与提醒** 支持后台同步、失败退避、离线缓存、峰谷提示与 Cookie 获取。可设置低额度和恢复提醒、静默时段、消耗预测与 Codex 公开重置消息提醒。
- **外观与集成**：明暗／系统主题、调色、透明度、五种语言，平台搜索与收藏、开机自启、自动更新和数据迁移。

速度样本不足时会显示未知。Codex 社区重置消息仅供参考，个人额度以实际刷新结果为准。

<details>
<summary>操作与连接说明</summary>

- 在主面板按 `Ctrl+K` 选择平台，按 `F5` 刷新，按 `Ctrl+,` 打开设置。
- 首次连接并保存后，TokenMeter 会在桌面端复用授权，无需浏览器扩展或常驻网页。登录被连续拒绝后才提醒，点击通知只进入对应设置。MiMo 直连失效时可短暂调用无界面的专用浏览器复核。DeepSeek 仅查余额可只填官方 API Key。
- 点击 Codex 或 Claude Code 近 7 天趋势图中的柱子或日历中有记录的日期，按模型查看当天的本机日志用量。本机记录无法确认账户归属，不代表订阅额度或账单。点击“恢复筛选”返回原筛选条件。
- 在“设置 → 悬浮与桌宠 → 悬浮与启动”选择“轻底细环”。细环自动显示收藏的平台，没有收藏时显示当前平台。已收藏平台下勾选后台采集的账户也会显示。拖动细环可移动，长按图标上下拖动可排序，按住 `Ctrl` 滚动滚轮可调整宽度。
- Codex Pro / Pro Lite 在「套餐到期」下方显示 API 余额。点击「设置」或「复查」可在面板内管理连接。点「手动填写」，在 `Authorization` 中填入已有的余额查询令牌。在 [OpenAI 组织设置](https://platform.openai.com/settings/organization/general) 切换到领取赠金的组织，将 General 中的 Organization ID 填入 `OpenAI-Organization`，再点「验证并保存」。也可点击「浏览器授权…」选择组织，看到余额后完成采集。验证成功后自动复用，默认 Codex 细环会显示组织的美元可用余额，可能包含赠金和充值。
- OpenAI API 细环显示组织的美元可用余额，圆环下缘的 `API` 随主题切换颜色。已配置并启用 Codex 时，点击该细环可打开 Codex 用量面板。
- 多账户和 CC 连接可分别关闭，重新开启沿用配置。CC 桥接依赖其内部命令；若已普通启动，请先从托盘完全退出一次再刷新。未配置 CC 时不提供独立多账号登录或续期。
- 消耗预测默认关闭，可在“设置 → 采集与提醒 → 提醒规则”开启。同一周期内至少需 3 个有效样本，跨度不少于 10 分钟。Codex 主面板按最近一小时内的本机 Token 用量和同期额度变化估算剩余 Token。额度至少消耗 2 个百分点才显示，5 小时和每周额度都可估算时取较小值。其他平台仍提示预计会在重置前最先耗尽的额度。
- 恢复提醒需先开启低额度提醒，并以实际刷新为准。提醒状态跨重启保留。删除平台连接会保留 CLI 登录和历史。

</details>

主面板和设置中的账户连接页共用品牌卡片选择器，支持名称搜索与已配置/常用筛选。Claude Code 默认只读本机 OAuth 登录，也可手动填写 Access Token。显式指定[状态栏快照文件](docs/provider-support-research-2026-09-05.md#个人订阅官方状态栏快照)仍优先使用快照。平台未提供的明细显示为不可用。本程序不自动续期或改写其他客户端的 OAuth 登录。

## 桌宠（可选）

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/images/readme/pet-vpet-current.png"><img src="docs/images/readme/pet-vpet-current.png" alt="萝莉斯（VPet）" width="160"></a><br>萝莉斯（VPet）</td>
    <td align="center" width="33%"><a href="site/assets/pet-whale-transparent.png"><img src="site/assets/pet-whale-transparent.png" alt="鲸鱼娘" width="160"></a><br>鲸鱼娘</td>
    <td align="center" width="34%"><a href="site/assets/pet-bailong.png"><img src="site/assets/pet-bailong.png" alt="小龙娘" width="160"></a><br>小龙娘</td>
  </tr>
</table>

在“设置 → 悬浮与桌宠 → 桌宠”下载角色并启用，无需另装 .NET。桌宠可替代悬浮球或与其同时显示，关闭后恢复悬浮球。

- **角色**：萝莉斯（VPet）待机、走动与互动；[鲸鱼娘](https://github.com/PC2005-cloud/dsh-pet)动作与额度反馈、余额卡片；[小龙娘](pet_host/bailong/README.md)含 35 段动画和自主移动。
- **交互**：拖动、Ctrl＋滚轮缩放、主题气泡及默认关闭的喝水／休息提醒；双击气泡打开面板。支持多开，各实例独立保存位置与显示账户。
- **管理**：角色可单独安装、删除或设为默认，扩展可独立更新（正式／体验通道）；删除最后一个角色卸载宿主，主程序退出时一同退出。

小龙娘尺寸 80–320，其余 160–320；桌宠菜单为中文。不含养成、投喂、工作、Steam、联机或 AI 对话；鲸鱼娘素材仅限非商业用途。[开发说明](pet_host/README.md) · [来源与授权](pet_host/THIRD_PARTY_NOTICES.md)。

## 数据、隐私与更新

- 数据默认保存在 `安装目录\data`，可在设置中迁移。旧版升级采用复制迁移，保留原目录；历史缓存在本地 SQLite。
- API Key、Bearer Token 与 Cookie 存入 Windows 凭据管理器，不写入配置或日志；桌宠只接收展示字段，不接收凭据。
- 更新包通过 SHA256 校验后安装，保留数据与快捷方式。默认卸载也保留 `data`，请确认不再需要后再手动删除。SHA256 校验不等同于发布签名。

## 从源码运行

需要 Python 3.12+。源码版与安装版共用单实例限制，请先退出已运行的 TokenMeter。

```powershell
git clone https://github.com/zensoku142/TokenMeter.git
cd TokenMeter
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade "pip>=26.1.2"
python -m pip install -r requirements.txt
python main.py
```

<details>
<summary>开发、测试与构建</summary>

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m ruff check .
python -m pyright
python -m pip install -r requirements-build.txt
python scripts/build_release.py
```

Qt 测试需要可用的 Windows 桌面会话；生成安装器需要 Inno Setup。桌宠构建需要 .NET SDK 8+，详见 [桌宠开发说明](pet_host/README.md)。

[项目结构](docs/PROJECT_STRUCTURE.md) · [配置示例](examples/config.example.py)（无需复制为 `config.py`）

</details>

## 常见问题

- 无窗口：检查系统托盘，并确认未重复启动。
- 凭据失效或请求受限：更新登录 / Cookie，或等待后再刷新。
- 数据异常：查看当前数据目录的 `TokenSpider.log`；提交反馈前请移除敏感信息。

## 许可与致谢

TokenMeter 自有代码采用 [MIT License](LICENSE)。

桌宠核心及默认角色、动画来源于 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)，感谢上游作者及贡献者。核心采用 [Apache-2.0](third_party/VPet/LICENSE)；角色与动画版权归虚拟主播模拟器制作组所有，适用单独授权，不属于本项目的 MIT 授权范围。详见 [第三方声明](pet_host/THIRD_PARTY_NOTICES.md)。
