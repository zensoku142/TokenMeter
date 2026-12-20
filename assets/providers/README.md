# Provider brand assets

Except for WorkBuddy and the generic mark described below, the SVG marks in this directory are vendored from [Lobe Icons](https://github.com/lobehub/lobe-icons),
an MIT-licensed AI brand icon collection. They are identification marks for the named services,
not TokenMeter logos or an assertion of affiliation. Brand names and trademarks belong to their
respective owners; the upstream software license does not grant trademark rights.

Source revision: [`4aaf4ee1fb2678a7f989ea570f0f6ce14a9abf75`](https://github.com/lobehub/lobe-icons/tree/4aaf4ee1fb2678a7f989ea570f0f6ce14a9abf75).
Retrieved 2026-09-05. The SVG files are unchanged copies from the upstream
[`packages/static-svg/icons`](https://github.com/lobehub/lobe-icons/tree/4aaf4ee1fb2678a7f989ea570f0f6ce14a9abf75/packages/static-svg/icons)
directory. The complete upstream copyright and license notice is retained in
[`LICENSE.lobe-icons`](LICENSE.lobe-icons).

| File | Displayed brand / product |
| --- | --- |
| `deepseek-color.svg` | DeepSeek |
| `xiaomimimo.svg` | Xiaomi MiMo |
| `codex.svg` | Codex |
| `cursor.svg` | Cursor |
| `claude-color.svg` | Claude / Claude Code |
| `gemini-color.svg` | Gemini / Antigravity / Code Assist |
| `bailian-color.svg` | Alibaba Cloud Bailian (asset prepared for future support) |
| `openai.svg` | Codex / OpenAI API |
| `trae-color.svg` | TRAE CN |
| `qoder.svg` | Qoder CN |
| `workbuddy.svg` | WorkBuddy; official website icon, with its own source noted below |

The renderer preserves the SVG viewBox proportions and literal brand colors/gradients.
Upstream monochrome `currentColor` marks use the application's light/dark foreground color.
Icons are rendered at multiple pixel densities and loaded
only from local bundled files; no provider website is contacted to display them.

`workbuddy.svg` comes from the icon directly referenced by [WorkBuddy's official website](https://www.workbuddy.cn/):
[`assets/logo.svg`](https://assets.workbuddy.cn/web/workbuddy/ef3f61071769c4eb251eaf348beccaa512218f3d/assets/logo.svg).
The original geometry, viewBox, gradients and fallback colors are retained. Redundant `style`
attributes are removed because Qt SVG does not support the `display-p3` CSS values and otherwise
drops the green background. This official brand asset is separate from the Lobe Icons collection.

`generic.svg` is an original, neutral connection symbol created for TokenMeter under the project's
license. It is deliberately **not a NayutoAI brand logo**. A verifiable redistributable NayutoAI mark
was not available during this update, so NayutoAI and unknown providers use this generic symbol
with their text name. Missing or damaged files fall back to the application's generic usage icon.

The reference project [CodexBar](https://github.com/steipete/CodexBar) was reviewed for provider and
switching behavior; no CodexBar artwork or implementation is included in this directory.

The Vue application bundles the icons and displays these notes and the upstream license in Settings.
Adding an SVG asset alone does not enable a provider.
