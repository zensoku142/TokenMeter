# Token Monitor 素材与许可

小窗和仪表盘由 TokenMeter 的 [Vue 小窗](../../src/widget/Panel.vue) 和 [Vue 仪表盘](../../src/dashboard/Workspace.vue) 渲染。开发、测试和生产构建直接使用仓库文件。旧版的源码下载、模板注入、补丁和界面脚本不再参与构建。

## 保留的来源

[Token Monitor v0.111.0](https://github.com/Javis603/token-monitor/tree/b260a6546c6abc75343c4a231e85f17b01216620) 使用 [MIT 许可](LICENSE)。保留原始版权和许可说明。

- 工具、模型和平台图标在 [assets/icons](assets/icons)，界面操作和设备图标在 [src/electron/renderer/icons](src/electron/renderer/icons)。这些静态文件沿用原路径。平台图标用途不改变相应商标的归属。
- [服务状态提供方数据](src/electron/serviceStatusProviders.json) 是 [原生状态检查](../../src-tauri/src/service_status.rs) 的编译期输入。
- 现有界面设计、译文、配色、部分样式和兼容行为沿用上述来源。译文见 [主页](../../src/widget/labels.ts)、[设置](../../src/widget/settingsLabels.json) 与 [仪表盘](../../src/dashboard/labels.json)。应用内许可页继续展示原始说明。

自托管同步服务和本机采集由 TokenMeter 实现。保留的协议与价格数据见[同步服务说明](../../sync-hub/README.md)和[采集兼容说明](../tokscale/README.md)。
