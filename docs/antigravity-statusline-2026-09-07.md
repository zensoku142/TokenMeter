# Gemini 与 Antigravity 额度接入

## 只需选择一个连接

1. 打开 Antigravity（反重力）桌面版，登录你的 Google 账号并保持程序运行。已登录的用户不需要再安装 CLI 或添加 Magpie。
2. 打开 TokenMeter，按 `Ctrl+K` 搜索「Gemini」或「反重力」，选择 **Gemini**。默认自动识别，无需选择具体客户端或粘贴令牌。在「设置 → 账户连接」中可以直接测试连接。
3. 主卡优先显示 Antigravity 的 Gemini 额度，其次是 Gemini Web、Gemini CLI。点「全部额度」可查看所有已连接来源的模型、周期与剩余量。不同来源分别显示，按 `F5` 一起刷新。

Google 的 [usage 说明](https://antigravity.google/docs/cli/commands/usage/) 将 Gemini 和 Claude/GPT 分组计量。同组模型共用限制，各组额度不相加。只有周限制时只显示周额度。仅有剩余次数时显示原值，不推算百分比。细环的内外圈和悬停卡始终对应同一模型组。主面板以剩余量为准，另列已用比例。

**仍有独立 Code Assist 配额的用户**可直接沿用 [Gemini CLI](gemini-quota-2026-09-05.md)，默认只读本机的 Gemini CLI OAuth 登录，按模型展示。Google 于 2026 年 6 月 18 日停止向个人免费版、AI Pro 和 Ultra 提供原 [Gemini CLI 服务](https://docs.cloud.google.com/gemini/docs/release-notes)。遇到迁移提示时打开并登录反重力桌面版后刷新即可。两个客户端可能登录不同账号，TokenMeter 不在它们之间转用凭据。以上入口不覆盖 AI Studio API Key 和 Vertex AI 账单。

## Gemini Web 和 Antigravity 共用 Magpie

在 [Magpie](https://github.com/yetone/magpie) 中连接对应账号。TokenMeter 分别读取同一个 `~/.config/magpie/quotas.json` 中的 `gemini-web` 和 `antigravity` 条目。两者共用 **Gemini** 入口。每个平台只有一个账号时可以留空。存在多个账号时，在「高级设置」中填写对应的 Magpie 账号名。快照必须由 Magpie 在最近 15 分钟内更新。按 F5 重新读文件，不会替 Magpie 更新登录或向远端网关发送请求。

「高级设置」只在需要指定账号、快照或项目时展开。Antigravity 按以下顺序选择数据来源。先检查手动填写的状态栏文件和 Magpie 账号，然后检查正在运行的桌面版、本机 CLI、默认状态栏文件和 Magpie 自动发现。已安装 CLI 且希望使用 Magpie 时填写账号名。若 Magpie 提供同账号、同模型组的 `quota-history.json`，细环悬停卡展示最近的剩余额度曲线。额度周期内的路由用量优先采用 Magpie 提供的明细。Magpie 全局调用汇总可能含其他账号，不计入某个账号的统计。

## 本机活动和费用

- 主面板沿用订阅额度、账户、近 7 天趋势和活动日历。趋势图可切换到模型用量。点击有记录的柱子或日期，可查看当天的本机明细。只有本机记录时，额度显示未知，仍可点“用量详情”。
- 详情按今日、近 7 天、近 30 天及全部汇总 Token、调用次数和估算费用。模型排行显示前 10 个模型和用量最高的 3 个会话。会话以日期和短指纹标识，避免在截图、缓存和导出中泄露会话名称。按设备合计，无法确认本机记录属于哪个登录账号。
- Antigravity 只读 `~/.gemini` 下 `antigravity`、`antigravity-ide`、`antigravity-cli`、`antigravity-acp` 的 `conversations/*.db`。用生成记录和步骤时间归集，按响应标识去重，不保存对话正文。旧版 `.pb`、缺少生成计量的请求不计入。Gemini CLI 支持 `~/.gemini/tmp/*/chats` 内的 JSON、JSONL 和子代理 JSONL。Gemini Web 不借用 CLI 统计。
- 费用按 [Gemini](https://ai.google.dev/gemini-api/docs/pricing) 和 [Claude](https://platform.claude.com/docs/en/about-claude/pricing) 公开文本 API 标准价估算，实际订阅费用以平台为准。当前覆盖 Gemini 4 Neon、Carbon、Argon、Hydrogen、3.8 Flash、3.1 Pro Preview、2.5 Pro 和 Flash，以及 Claude Opus 5.5 和 Sonnet 5.5 的明确模型标识。混有未知价格、缓存写入或无法核对总量的记录时，该组不标价格。不会把额度百分比换算为 Token 或金额。

## 数据来源与排查

- 桌面版连接仅在本机运行。TokenMeter 校验进程和监听端口的归属，通过桌面应用的本机服务查询额度。该接口属于客户端内部实现，版本变化可能影响兼容性。手动指定状态栏文件或 Magpie 账号后，先清空相应字段才能恢复自动识别。
- 桌面版未运行时可使用 [Antigravity CLI](https://antigravity.google/docs/cli/commands/usage/) 1.5.22 或更高版本。程序检查 Windows 的 `%LOCALAPPDATA%\agy\bin`、`~/.local/bin` 和 PATH 中的 `agy.exe`，调用 `agy usage --json` 查询额度。
- 桌面版和 CLI 的额度响应都没有稳定的账号标识，实时读数不写入账号历史，不用于跨会话缓存、消耗预测或托盘低额度提醒。切换回该平台会重新获取。

## 可选的状态栏快照

1. 准备 Python 3.12，以及项目中的 `scripts/antigravity_statusline.py` 和同目录的 `scripts/claude_statusline.py`。后者只提供共用的原子文件写入函数，两份文件需要保留在同一目录。
2. 在 `~/.gemini/antigravity-cli/settings.json` 的现有配置中设置 `statusLine`，按实际路径修改：

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "python \"E:\\github\\TokenSpider\\scripts\\antigravity_statusline.py\""
     }
   }
   ```

3. 在 Antigravity CLI 中打开 `/usage`，使 CLI 更新额度。状态变化时会调用采集脚本。
4. 在「Gemini → 高级设置」的快照文件框填写 `~/.gemini/antigravity-cli/tokenmeter-usage.json`。未安装 CLI 的机器可留空读取此默认位置。

已有自定义状态栏时，可将快照写入集成进现有脚本，或采用上面的额度状态栏。该命令仅消费 CLI 传入的 JSON，不调用 `agy -p`，也不发送提示词。

自定义快照位置可给采集命令增加 `--output "D:\\data\\antigravity-quota.json"`，并在 TokenMeter 的 Antigravity 设置中填写相同路径。路径含空格时保留引号。JSON 配置中的反斜杠按 JSON 规则转义。

## 数据含义与边界

- 只读取 `quota` 中各项剩余份额或次数及重置时间。已禁用的额度不显示，未知周期沿用原始标识。
- 快照显示 `local_snapshot` 来源及导出时间。导出时间不是服务端采集时间；CLI 自身保留旧额度时，应在 CLI 中执行 `/usage` 更新。
- 超过 15 分钟未导出的快照返回过期提示。无额度时写入空快照，清除上一会话的读数；异常桶不会影响同次输入中的其他有效桶。
- 默认用 CLI 提供的邮箱计算不可逆账号指纹，快照不包含原始邮箱、登录令牌、对话、工作目录或 transcript 路径。
- 若 CLI 未提供账号字段，允许显示当前快照，但禁用跨会话缓存和低额度通知。可使用 `--account-scope` 指定非敏感账号别名，换账号时需同步更新该别名。
- 删除 Antigravity 配置只停止 TokenMeter 监控并清除自定义路径，不删除 CLI 登录或快照文件；从“全部平台”显式选择后可重新启用。

## 调研依据（2026-12-12）

- [AG‑Vario 桌面服务客户端](https://github.com/Staaaying/ag-vario/blob/main/src/main/rpc-client.js) 用于核对本机服务的发现方式和额度查询方法。TokenMeter 只请求额度摘要，不获取登录资料或会话正文。
- [Magpie Pulse 的本机缓存读取](https://github.com/jae-jae/magpie-pulse/blob/main/internal/magpie/local.go)、[用量字段](https://github.com/jae-jae/magpie-pulse/blob/main/internal/model/types.go)和[测试样例](https://github.com/jae-jae/magpie-pulse/blob/main/internal/magpie/client_test.go)说明了共享快照、分组周期、路由用量与历史曲线的来源。
- [AG‑Vario](https://github.com/Staaaying/ag-vario/blob/main/src/main/sqlite-reader.js) 从本机 SQLite 获取会话用量。[CodeBurn](https://github.com/getagentseal/codeburn/blob/main/docs/providers/antigravity.md) 记录了各客户端目录、生成记录字段和去重边界。[Gemini CLI 的聚合逻辑](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/usageAggregator.ts)用于核对缓存与总量的关系。
- [CodexBar](https://github.com/steipete/CodexBar/blob/main/docs/antigravity.md) 区分模型组和周期，缺少某一项时不借用其他组的读数。TokenMeter 采用同样的展示原则。
- [AI Usage Hub](https://github.com/hfatih/ai-usage-hub) 将 Antigravity 与 Gemini CLI 作为独立来源，便于区分个人账户和 Code Assist 项目。
- [T3 Code 的 CLI 样例](https://github.com/pingdotgg/t3code/blob/2e0447e88a9d3f0529adca146104f1cf6b56311f/apps/server/src/provider/antigravityUsageLimits.test.ts) 用于核对结构化字段和未开始计时的占位值。Google 的[状态栏文档](https://antigravity.google/docs/cli/statusline/)说明快照中的额度字段。

## 验证

自动化测试使用模拟桌面服务、CLI 输出、OAuth 响应和临时快照。Windows 上使用 Antigravity 桌面版 2.38.0 验证了「测试连接」、主面板周额度与重置时间。其他版本可对照同一登录下的桌面版模型额度或 `agy usage` 检查。不要将原始命令输出或登录文件附在公开问题中。
