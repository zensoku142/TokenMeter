# 离线价表与采集兼容

[本机采集](../../src-tauri/src/usage/collector/mod.rs)由 TokenMeter 的 Rust 代码执行。启动、开发、常规测试和打包均不需要安装或下载 tokscale。

历史版本使用 [tokscale 定制构建](https://github.com/Javis603/tokscale/commit/6e969ad0347b04d5c3e7ea3a17a162f284e0e00c)，对应 [通用版 4.26.1](https://github.com/junhoyeo/tokscale/tree/v4.26.1)。本项目参考了其日志格式、分类和行为，保留原有 [MIT 许可](LICENSE)与版权信息。旧报表用 `tokscale` 标记按会话、模型和本地日期分组的快照。为了兼容已有报表和来源说明，当前沿用这个标识。

三个压缩文件只包含 2026-12-26 保存的公开模型价格数据，按每 Token 美元计。原数据来自 [LiteLLM](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json)、[OpenRouter](https://openrouter.ai/api/v1/models) 和 [models.dev](https://models.dev/api.json)，原快照由上述工具整理。TokenMeter 直接读取这些本地数据，[按请求计价](../../src-tauri/src/usage/pricing/catalog.rs)，同时支持用户覆盖价格。
