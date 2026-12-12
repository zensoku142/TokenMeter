<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

<h1 align="center">TokenMeter</h1>
<p align="center"><strong>AI usage monitor for Windows</strong></p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>Download for Windows</strong></a> ·
  <a href="https://zensoku142.github.io/TokenMeter/">Website</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases">Release notes</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">Discussions</a>
</p>

See remaining quotas, reset times and API spend on your Windows desktop. Open the widget to compare token usage by day and model.

<table>
  <tr>
    <td align="center" width="33%"><a href="site/assets/panel-light-en.webp"><img src="site/assets/panel-light-en.webp" alt="Subscription quota" width="300"></a><br>Subscription quota</td>
    <td align="center" width="33%"><a href="site/assets/panel-deepseek-en.webp"><img src="site/assets/panel-deepseek-en.webp" alt="API costs" width="300"></a><br>API costs</td>
    <td align="center" width="33%"><a href="site/assets/panel-analytics-en.webp"><img src="site/assets/panel-analytics-en.webp" alt="Local usage" width="300"></a><br>Local usage</td>
  </tr>
</table>

Source preview · Sample data · Select an image to enlarge · [Screenshots and sources](docs/images/readme/README.md)

> The v1.17.3 installer predates the portrait panel, pill and Gemini integration shown in the source build.

## Installation and setup

**Windows 10 / 11 x64** · TokenMeter **v1.17.3** · Pet extension **v0.3.2**

1. Download and run `TokenMeter-Setup-vX.Y.Z-x64.exe` from [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest). Checksums are in `SHA256SUMS.txt`.
2. Click the floating widget, open Settings and choose **Add connection** or **Manage connections** to select a provider. Codex / Cursor can read local login data. Enter DeepSeek credentials or an optional API key, use MiMo’s Cookie collection, or enter NayutoAI credentials.
3. Settings save automatically. The default refresh interval is 60 seconds. Change the theme under **Appearance**, the language under **System and data → Storage**, and startup and edge behavior under **Floating widget and pets → Desktop**.

> Data depends on platform endpoints and login state. API or risk-control changes may interrupt collection. Use only your own credentials.

## Platforms

| Platform or source | What you can see |
| --- | --- |
| Codex · Claude Code · Cursor | See remaining quota and reset times. Get notified when quota is low or recovers. |
| DeepSeek · MiMo · NayutoAI | Track balances, token usage and costs. A DeepSeek API key is enough for balance checks. |
| OpenAI API | Check the selected organization’s available USD balance separately from Codex subscription quotas. |
| [WorkBuddy](docs/workbuddy.md) | See remaining credits, daily spend and model rankings for today or this month. |
| [Gemini · Antigravity](docs/antigravity-statusline-2026-09-07.md) (Source build) | Choose Gemini to see Gemini CLI and Antigravity quotas separately, with local usage and estimated costs by model. |

### Local analytics and export

Filter Codex, Claude Code and ZCode logs by date, project or model. Logs cannot identify the account. Check the provider’s bill for actual charges.

- Export the filtered results from Local usage to an Excel workbook with summaries and individual records.
- [Speed](site/assets/panel-token-speed-en.webp) · Codex and NayutoAI show estimated output speed, including time to first token.

### Widgets and alerts

Use the floating ball for one reading or stack rings for your favorites. Drag an icon after a long press to reorder. Ctrl + scroll adjusts the width. The source build also offers a compact pill.

- **Multiple accounts** are off by default. Enabling them lets you monitor each account independently.
- **CC Switch**: enable multi-account and the CC connection to discover and refresh managed Codex OAuth accounts. CC handles renewal and queries; disconnects retain cached quotas.
- **Refresh and alerts** include background sync, retry backoff, offline caching, peak/off-peak hints and Cookie collection. Enable quota forecasts, quiet hours, low-quota and recovery alerts, or Codex reset news.
- **Appearance and integration**: light/dark/system themes, colors, opacity, five languages, provider search/favorites, startup, automatic updates and data migration.

Speed is unavailable when there are too few samples. Refresh your account to confirm a reset reported by the Codex community.

<details>
<summary>Controls and connection details</summary>

- With the main panel active, press `Ctrl+K` to choose a provider, `F5` to refresh or `Ctrl+,` to open Settings.
- After setup, TokenMeter reuses saved connections without an extension or an open dashboard. Repeated authentication failures trigger a notification that opens settings. MiMo may briefly use a headless browser to verify a rejected session. For DeepSeek balances alone, an official API key is sufficient.
- For Codex or Claude Code, click a bar in the seven-day chart or a date with activity on the calendar to see local usage by model for that day. Local logs cannot identify the account or confirm subscription quotas or charges. Choose **Restore filters** to return to your previous filters.
- In **Settings → Widget and pets → Desktop**, select **Light rings**. Rings show your favorites, or the current provider if you have no favorites. Profiles selected for background refresh also appear under their favorited providers. Drag the ring to move it, hold an icon and drag vertically to reorder, or use `Ctrl` + mouse wheel to adjust the width.
- For Codex Pro and Pro Lite, select **Settings** or **Retry** below plan expiry. Select **Enter manually** and enter your existing token with balance access in `Authorization`. In [OpenAI organization settings](https://platform.openai.com/settings/organization/general), select the organization that received the credits. Copy the Organization ID from **General** into `OpenAI-Organization`, then select **Verify and save**. Alternatively, select **Authorize in browser…**, choose the organization and finish collection once the balance appears. The default Codex ring reuses the verified connection to show the organization's available USD balance, including promotional and purchased credits.
- The OpenAI API ring shows the organization's available USD balance, with a theme-aware `API` label at the bottom of the ring. Click it to open the Codex usage panel when Codex is configured and enabled.
- Multi-account and CC connections can be disabled separately without losing configuration. The CC bridge uses internal commands; if CC is running without it, exit fully from the tray once before refreshing. Independent multi-account login/renewal requires CC setup.
- Quota forecasts are off by default. Enable them in **Settings → Collection and alerts → Alert rules**. Forecasts need at least three valid samples spanning 10 minutes or more in the same cycle. The Codex panel estimates remaining tokens from local usage and the corresponding quota change within the last hour. It requires a drop of at least two percentage points and shows the lower of the five-hour and weekly estimates when both are available. Other platforms flag the first quota expected to run out before its reset.
- Recovery alerts require low-quota alerts and a refresh confirming recovery. Alert state survives restarts. Removing a connection preserves CLI logins and history.

</details>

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

Requires Python 3.12+. Source and installed builds share a single-instance limit; exit any running TokenMeter first.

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
python -m pyright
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

## License and acknowledgments

TokenMeter's own code uses the [MIT License](LICENSE).

The pet core, default character, and animations come from [LorisYounger/VPet](https://github.com/LorisYounger/VPet). Thanks to its authors and contributors. The core uses [Apache-2.0](third_party/VPet/LICENSE); the character and animations are copyrighted by 虚拟主播模拟器制作组 and have separate terms, outside TokenMeter's MIT license. See the [third-party notices](pet_host/THIRD_PARTY_NOTICES.md).
