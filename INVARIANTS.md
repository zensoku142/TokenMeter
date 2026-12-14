# TokenMeter 桌面端可验证的行为约束

## 适用范围

本文给出局部推导、反例和可重复运行的检查。推导以已排序的日志、合法窗口尺寸、整数运算未溢出为前提。界面、操作系统及外部服务的行为仍需分别验证。历史提交按已迁移的行为归类，未对每条旧版修复建立一一对应的性质测试。

## 主面板与悬浮位置

令 F 为独立悬浮窗的物理坐标，M 为主面板的物理坐标。固定显示器、工作区、缩放和悬浮样式，排除直接拖动悬浮窗、自动收边及配置变化。

- 展开执行 `(F, M) → (F, place_panel(F))`。
- 主面板拖动或自适应高度执行 `(F, M) → (F, M')`。
- 收起只改变可见性，悬浮窗继续使用 F。细环重新布局时，已吸附位置的水平边距为 0，自由位置的左右边距均大于吸附阈值，纵坐标已在可用区间内。宽高不变时再次吸附和限位都得到原坐标。

每一步的第一分量均为 F。由操作次数归纳，任意多次展开、拖动、收起后 F 不变。位置变化只由悬浮窗自己的拖动或布局规则决定。超出工作区时允许重新限位。

**实测反例**　旧的双向对齐在悬浮窗为 44 × 308、位置为 (40, 140) 时，主面板移动 (200, 75) 后将悬浮窗移到了 (240, 215)。同一测试在去掉反向对齐后通过，另测了 88 × 88 悬浮球。原生测试以设置真实窗口坐标模拟拖动终点，鼠标拖动手势由 Playwright 单独覆盖。

## 日期索引与分页

令 D 为一天的毫秒数，t 为 UTC 毫秒时间戳，o(t) 为该时刻本地时区偏移，有 −D < o(t) < D。将筛选起止日期的零时按 UTC 表示为 a、b。对任意应入选记录，

    a ≤ t + o(t) < b + D
    ⇒ a − D < t < b + 2D

因此在时间有序的记录上用两次二分保留 [a − D, b + 2D) 不会漏掉匹配记录。对该区间重新计算本地日期并使用原谓词，排除多取记录。推导允许逐条偏移不同，未假设每个本地日都恰有 24 小时。无界或非标准边界不参与对应方向的二分。超出四位年份的记录回退至完整筛选。

令 S 为精筛后的有序序列。统计、导出使用 S，第 p 页记录使用 reverse(S) 从 50p 开始的至多 50 条。同一快照内各页在反序序列中的区间不相交，并集为全部记录。模型和项目候选项按平台从完整快照生成，行索引变化时清空缓存。检查覆盖闰日、边界前后 1 毫秒、反向区间、空条件、项目子串、无结果和极大页号。

## 使用量与预测

- 同日非负分量增量 n 分到 k ≥ 1 个时段。写作 n = qk + r，0 ≤ r < k。前 r 段分配 q + 1，其余分配 q，总和为 r(q + 1) + (k − r)q = n。命中、未命中、输出分别满足等式，相加后仍守恒。浮点费用使用误差界测试。
- 每个模型的有效请求满足耗时 dᵢ > 0，均速 1000 Σ输出ᵢ / Σdᵢ 等于各速度以 dᵢ / Σdᵢ 为权重的凸组合，故介于最小速度与峰值之间。时段宽度和输入顺序不改变该比值。末次请求按时间选取，时间相同的请求不主张顺序无关。
- 同一 Claude 事件的重放保留最大有效总量。最大值运算满足交换、结合、幂等，故重放次数及顺序不改变该事件的总量。相同总量但字段不同的记录不能由此推出所有字段相同。
- 预测只使用最后一段连续样本。时间倒退、间隔超过 900 秒或额度回升会切断样本。Codex 还要求至少 3 个样本、时间跨度至少 600 秒、下降至少 2 个百分点，达到这些条件才访问本机日志。多个窗口都有有效结果时取最小值。

## 反例与回归入口

| 条件或历史问题 | 可执行检查 |
| --- | --- |
| 时间序列 100、200、800、300、900 在回拨后错误带回 800 | `clock_rollback_cannot_resurrect_future_samples` |
| 非数百分比绕过大小比较、离散样本跨段拼接 | `forecast_uses_only_the_continuous_suffix` |
| 其他产品先使用同一请求 ID，WorkBuddy 2.5 积分漏计 | `workbuddy_replay_is_independent_of_other_products` |
| 5620b1b　隐藏 Codex 后点击余额细环误开面板 | `e2e/desktop.spec.ts` 的 OpenAI 余额环测试 |
| 4eaeca9、b9d0eca、b05e015　筛选缓存、分页及项目过滤 | `date_index_matches_full_scan`、`scan_changes_invalidate_options`、统计页筛选恢复测试 |
| 8f88f65、03aac3d　异常日志污染下一次用量差分 | `codex_rejects_invalid_records_without_losing_the_next_delta` |
| 00e6288、404c0d3　模型速度和分时汇总 | `e2e/properties.spec.ts` 的 1 至 60 分钟粒度测试 |
| 950e3f6　重复额度下悬浮球持续运动 | `e2e/desktop.spec.ts` 的可见、隐藏、恢复测试 |
| 更新通道、桌宠和主程序隔离，缓存超时 | `channels_do_not_mix_main_and_pet`、`automatic_update_cache_expires_and_rejects_clock_rollback` |

## 性能复测

使用 release 优化的测试二进制和同一批 365 × 400 条合成记录。每组 10 次，首次单列，其余 9 次取中位数。下表单位为毫秒，仅计 Rust 报表构造，排除目录遍历、日志解析、IPC 和绘制。

| 场景 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 单日首次查询，包含新索引初始化 | 78.256 | 7.385 |
| 单日重复查询 | 74.991 | 0.491 |
| 七日重复查询 | 74.128 | 1.665 |
| 全历史重复查询 | 101.272 | 86.312 |

```powershell
$env:TOKENMETER_E2E_DISABLE_CREDENTIALS='1'
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked dragging_main_preserves_floating_position -- --ignored --test-threads=1
cargo test --release --manifest-path src-tauri/Cargo.toml --locked performance -- --ignored --nocapture --test-threads=1
npm.cmd test
```
