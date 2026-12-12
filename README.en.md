<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

# TokenMeter — Windows AI Token Usage & Subscription Quota Monitor

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>Download latest</strong></a> ·
  <a href="https://github.com/zensoku142/TokenMeter/stargazers">Star the project</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">Feedback & discussions</a>
</p>

<p align="center">
  <strong>AI Token Usage, Cost & Balance Monitor for Windows</strong><br>
  <sub>Codex · Claude · Cursor · Gemini CLI · Antigravity · DeepSeek · MiMo · NayutoAI</sub>
</p>

TokenMeter is a lightweight AI usage monitor for Windows 10/11. Track subscription quotas, reset times, API costs, balances and history across multiple providers, with a floating widget, light ring or desktop pet.

<table>
  <tr>
    <td align="center" width="46%"><a href="docs/images/readme-hero.webp"><img src="docs/images/readme-hero.webp" alt="Product overview" width="440"></a><br>Product overview</td>
    <td align="center" width="46%"><a href="site/assets/panel-token-speed.png"><img src="site/assets/panel-token-speed.png" alt="Token speed" width="440"></a><br>Token speed</td>
    <td align="center" width="8%"><a href="site/assets/light-ring.png"><img src="site/assets/light-ring.png" alt="Light ring" width="42"></a><br>Light ring</td>
  </tr>
</table>

Actual component screenshots in Chinese with demo data; click to enlarge. [Images and sources](docs/images/readme/README.md).

Current version：**v1.17.3** · Pet **v0.3.2** · [GitHub Pages](https://zensoku142.github.io/TokenMeter/)

## Features

- **Quotas and balances**: Codex / Claude Code / Cursor quotas; WorkBuddy credits; DeepSeek / MiMo / NayutoAI costs, balances and history. Currencies, credits and tokens stay separate.
- **[Gemini and Antigravity](docs/antigravity-statusline-2026-09-07.md)** Choose Gemini to detect local sign-ins and Magpie snapshots. Quotas are shown separately alongside local token trends, model breakdowns and cost estimates.
- **Analytics and speed**: WorkBuddy monthly daily credits and per-model credit usage; Codex intraday usage; local Codex / Claude / ZCode statistics, filters and Excel export. Codex / NayutoAI also show model output speed.
- **Multiple accounts** are off by default. Enabling them lets you monitor each account independently.
- **CC Switch**: enable multi-account and the CC connection to discover and refresh managed Codex OAuth accounts. CC handles renewal and queries; disconnects retain cached quotas.
- **Floating displays**: quota/balance widget or light ring, with dragging, resizing and edge docking. The ring supports multiple providers/accounts, ordering, colors and width adjustment.
- **Refresh and alerts** include background sync, retry backoff, offline caching, peak/off-peak hints and Cookie collection. Enable quota forecasts, quiet hours, low-quota and recovery alerts, or Codex reset news.
- **Appearance and integration**: light/dark/system themes, colors, opacity, five languages, provider search/favorites, startup, automatic updates and data migration.

Local logs have unknown account attribution and are not quotas or bills. Speed estimates include first-token wait; insufficient data stays unknown. Community reset news does not confirm a personal reset.

<details>
<summary>Controls and connection details</summary>

- With the main panel active, press `Ctrl+K` to choose a provider, `F5` to refresh or `Ctrl+,` to open Settings.
- After setup, TokenMeter reuses saved connections without an extension or an open dashboard. Repeated authentication failures trigger a notification that opens settings. MiMo may briefly use a headless browser to verify a rejected session. For DeepSeek balances alone, an official API key is sufficient.
- For Codex or Claude Code, click a bar in the seven-day chart or a date with activity on the calendar to see local usage by model for that day. Local logs cannot identify the account or confirm subscription quotas or charges. Choose **Restore filters** to return to your previous filters.
- In **Settings → Widget and pets → Desktop**, select **Light rings**. Rings show your favorites, or the current provider if you have no favorites. Profiles selected for background refresh also appear under their favorited providers. Drag the ring to move it, hold an icon and drag vertically to reorder, or use `Ctrl` + mouse wheel to adjust the width.
- For Codex Pro and Pro Lite, **Settings** and **Retry** below plan expiry open the in-app connection page and check any saved authorization. For initial or expired access, click **Authorize in browser…**, select the organization that received your credits, and finish collection once its balance appears. The default Codex ring automatically adds the organization's available USD balance, which can include promotional and purchased credits.
- The OpenAI API ring shows the organization's available USD balance, with a theme-aware `API` label at the bottom of the ring. Click it to open the Codex usage panel when Codex is configured and enabled.
- Multi-account and CC connections can be disabled separately without losing configuration. The CC bridge uses internal commands; if CC is running without it, exit fully from the tray once before refreshing. Independent multi-account login/renewal requires CC setup.
- Quota forecasts are off by default. Enable them in **Settings → Collection and alerts → Alert rules**. Forecasts need at least three valid samples spanning 10 minutes or more in the same cycle. The Codex panel estimates remaining tokens from local usage and the corresponding quota change within the last hour. It requires a drop of at least two percentage points and shows the lower of the five-hour and weekly estimates when both are available. Other platforms flag the first quota expected to run out before its reset.
- Recovery alerts require low-quota alerts and a refresh confirming recovery. Alert state survives restarts. Removing a connection preserves CLI logins and history.

</details>

## Installation and setup

Requires Windows 10 / 11 and at least one supported account.

1. Download and run `TokenMeter-Setup-vX.Y.Z-x64.exe` from [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest). Checksums are in `SHA256SUMS.txt`.
2. Click the floating widget, open Settings and choose **Add connection** or **Manage connections** to select a provider. Codex / Cursor can read local login data. Enter DeepSeek credentials or an optional API key, use MiMo’s Cookie collection, or enter NayutoAI credentials.
3. Settings save automatically. The default refresh interval is 60 seconds. Change the theme under **Appearance**, the language under **System and data → Storage**, and startup and edge behavior under **Floating widget and pets → Desktop**.

> Data depends on platform endpoints and login state. API or risk-control changes may interrupt collection. Use only your own credentials.

## Desktop pet (optional)

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/images/readme/pet-vpet-current.png"><img src="docs/images/readme/pet-vpet-current.png" alt="Loris (VPet)" width="160"></a><br>Loris (VPet)</td>
    <td align="center" width="33%"><a href="site/assets/pet-whale-transparent.png"><img src="site/assets/pet-whale-transparent.png" alt="Whale Girl" width="160"></a><br>Whale Girl</td>
    <td align="center" width="34%"><a href="site/assets/pet-bailong.png"><img src="site/assets/pet-bailong.png" alt="Xiaolong" width="160"></a><br>Xiaolong</td>
  </tr>
</table>

Download and enable characters in **Settings → Floating widget and pets → Pet**. No separate .NET installation is needed. The pet can replace the floating widget or appear alongside it. Disabling the pet restores the widget.

- **Characters**: Loris (VPet) offers idle, walking and interactions; [Whale Girl](https://github.com/PC2005-cloud/dsh-pet) adds quota feedback and balance cards; [Xiaolong](pet_host/bailong/README.md) has 35 animations and autonomous movement.
- **Controls**: dragging, Ctrl + wheel resizing, theme-aware quota bubbles and water/break reminders (off by default). Double-click a bubble to open the panel; multiple pets save positions and display accounts independently.
- **Management**: install/remove characters separately, choose a default and update independently via stable/preview channels. Removing the last character removes the host; pets exit with the app.

Sizes: Xiaolong 80–320, others 160–320. Pet menus are in Chinese. No progression, feeding, work, Steam, online features or AI chat. Whale Girl assets are non-commercial only. [Development](pet_host/README.md) · [Sources and licensing](pet_host/THIRD_PARTY_NOTICES.md).

## Data, privacy, and updates

- Data defaults to `install directory\data` and can be moved in Settings. Legacy migration copies data and preserves the original directory; history is cached in local SQLite.
- API keys, Bearer tokens, and Cookies are stored in Windows Credential Manager, not configuration files or logs. The pet receives display fields only, never credentials.
- Updates verify SHA256 and preserve data and shortcuts. Uninstall also keeps `data`; remove it manually only when no longer needed. A checksum is not a release signature.

## Run from source

Requires Python 3.11+. Source and installed builds share a single-instance limit; exit any running TokenMeter first.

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
<summary>Development, tests, and builds</summary>

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m ruff check .
pyright
python -m pip install -r requirements-build.txt
python scripts/build_release.py
```

Qt tests need an available Windows desktop session; installer builds require Inno Setup. Pet builds require .NET SDK 8+; see [pet development](pet_host/README.md).

[Project structure](docs/PROJECT_STRUCTURE.md) · [Example configuration](examples/config.example.py) (do not copy it to `config.py`)

</details>

## Troubleshooting

- No window: check the system tray and avoid starting a second instance.
- Expired credentials or rate limits: renew the login / Cookie, or wait before refreshing.
- Data problems: inspect `TokenSpider.log` in the active data directory; remove sensitive information before reporting an issue.

## Versions

Main app: `1.17.3`; optional pet extension: `0.3.2`. See [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases) for changes and checksums.

## License and acknowledgments

TokenMeter's own code uses the [MIT License](LICENSE).

The pet core, default character, and animations come from [LorisYounger/VPet](https://github.com/LorisYounger/VPet). Thanks to its authors and contributors. The core uses [Apache-2.0](third_party/VPet/LICENSE); the character and animations are copyrighted by 虚拟主播模拟器制作组 and have separate terms, outside TokenMeter's MIT license. See the [third-party notices](pet_host/THIRD_PARTY_NOTICES.md).
