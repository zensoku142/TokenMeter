# Token Monitor 界面依赖

本项目复用 [Token Monitor v0.111.0](https://github.com/Javis603/token-monitor/tree/b260a6546c6abc75343c4a231e85f17b01216620) 的界面，遵循 [MIT 许可](LICENSE)。主面板和仪表盘保留各自的模块加载顺序。项目没有引入 Electron 运行时。

## 文件归属

- `patches/files.txt` 逐行列出实际从 `@monitor` 引入的 191 个界面模块和模板。`widget.html` 对应上游 `electron/renderer/index.html`。
- `patches/**/*.rcs` 存放本地适配，使用标准 `diff -n` 格式。删除段记录原始行号与行数，新增段直接保存源码。
- `src` 保留本地仪表盘脚本、样式、图标和服务状态数据。`topologyBeams.js` 及其类型文件由本项目直接维护。
- [构建脚本](../../scripts/monitor-renderer.ts)验证归档和清单内容，缓存原文件至 `build/token-monitor/<提交号>`，应用补丁后输出到 `build/token-monitor/src`。Vite 通过 `@monitor` 引入。已生成的文件会在 Vite 下次启动时还原。

## 开发与离线构建

首次运行 `npm run dev` 或 `npm run build` 时自动下载约 49 MiB 的 [源码归档](https://codeload.github.com/Javis603/token-monitor/tar.gz/b260a6546c6abc75343c4a231e85f17b01216620)。后续只使用已核对的本地缓存。环境变量 `TOKENMETER_MONITOR_TGZ` 可指定已经下载的原始压缩包。也可以从已完成准备的机器复制 `build/token-monitor/b260a6546c6abc75343c4a231e85f17b01216620`，保留目录层次。npm、Cargo 和采集器各有独立的依赖与缓存。

修改适配时，在生成目录以外另存目标源码，统一为 LF。用 GNU diff 的 `diff -n 原版文件 目标文件` 生成同路径的 `.rcs`，退出码 1 表示存在差异。重启 Vite，复核输出并运行 `npm test -- messages.spec.ts` 及受影响界面测试。升级上游时同步检查提交、清单、两个摘要和补丁，避免用旧行号套用不同版本。
