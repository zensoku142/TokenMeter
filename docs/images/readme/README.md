# 产品截图与来源

2026-12-12 使用当前源码的 Qt 组件和合成数据，按默认的 460 像素面板宽度、两倍缩放采集。图中日期随采集时间变化。下载版与源码版的功能差异见[项目说明](../../../README.md)。

在已安装运行依赖的环境执行 `python scripts/render_site_localized_panels.py`，可在 `site/assets/` 生成简体中文、繁体中文、英文、日文和韩文的 WebP 截图。README 与官网直接共用这些文件。

- [Codex 浅色](../../../site/assets/panel-light.webp)与[深色](../../../site/assets/panel-dark.webp)展示剩余额度、近七天趋势和活动日历。
- [DeepSeek](../../../site/assets/panel-deepseek.webp)展示余额、费用和分时用量。
- [本机统计](../../../site/assets/panel-analytics.webp)与[输出速度](../../../site/assets/panel-token-speed.webp)使用合成的模型用量与请求时长。
- [轻底细环](../../../site/assets/light-ring.png)、[VPet](pet-vpet-current.png) 和 [小龙娘](../../../site/assets/pet-bailong.png) 来自之前的隔离演示截图。

## 桌宠素材声明

桌宠核心、默认角色和动画来源：[LorisYounger/VPet](https://github.com/LorisYounger/VPet)。默认角色与动画版权归虚拟主播模拟器制作组所有。核心代码使用 Apache License 2.0，角色、动画及图片另有授权，详见 [来源与授权](../../../pet_host/THIRD_PARTY_NOTICES.md) 及 [上游完整声明](../../../third_party/VPet/README.md)。这些素材不属于 TokenMeter 自有代码的 MIT 授权范围。

README 与官网展示的鲸鱼娘透明截图来自本仓库桌宠实测画面，原始动画与角色图片来源：[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)，固定素材提交 `a2993705466438f82954b9547f7b4f151e1f773f`。素材仅限非商业用途，详见同一份[来源与授权](../../../pet_host/THIRD_PARTY_NOTICES.md)。
