<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

# TokenMeter — Windows AI Token 用量與訂閱額度監控工具

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>下載最新版</strong></a> ·
  <a href="https://github.com/zensoku142/TokenMeter/stargazers">如果有幫助，請點 Star</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">意見與討論</a>
</p>

<p align="center">
  <strong>Windows AI Token 用量、費用與餘額監控工具</strong><br>
  <sub>Codex · Claude · Cursor · Gemini CLI · Antigravity · DeepSeek · MiMo · NayutoAI</sub>
</p>

TokenMeter 是適用於 Windows 10/11 的輕量級 AI 用量監控工具，支援 多個平台的訂閱額度、重設時間、API 費用、餘額與歷史趨勢，可透過懸浮球、輕底細環或桌寵常駐查看。

<table>
  <tr>
    <td align="center" width="46%"><a href="docs/images/readme-hero.webp"><img src="docs/images/readme-hero.webp" alt="產品總覽" width="440"></a><br>產品總覽</td>
    <td align="center" width="46%"><a href="site/assets/panel-token-speed.png"><img src="site/assets/panel-token-speed.png" alt="Token 速度" width="440"></a><br>Token 速度</td>
    <td align="center" width="8%"><a href="site/assets/light-ring.png"><img src="site/assets/light-ring.png" alt="輕底細環" width="42"></a><br>輕底細環</td>
  </tr>
</table>

真實元件截圖，使用簡體中文介面與示範資料；點擊查看原圖。[截圖與來源](docs/images/readme/README.md)。

目前版本：**v1.17.2** · 桌寵 **v0.3.2** · [GitHub Pages](https://zensoku142.github.io/TokenMeter/)

## 功能

- **額度與餘額**：Codex / Claude Code / Cursor 訂閱額度，DeepSeek / MiMo / NayutoAI 費用、餘額與歷史趨勢；幣別、積分和 Token 分開顯示。
- **[Gemini 與 Antigravity](docs/antigravity-statusline-2026-09-07.md)** 選擇「Gemini」即可自動辨識本機登入和 Magpie 快照，分開顯示各來源的額度。支援本機 Token 趨勢、模型明細和費用估算。
- **統計與速度**：Codex 今日分時，Codex / Claude / ZCode 本機日誌統計、篩選與 Excel 匯出；Codex / NayutoAI 支援模型輸出速度。
- **多帳戶**預設關閉。開啟後可獨立監控各帳戶。
- **CC Switch**：啟用多帳戶及 CC 連線，自動發現並在背景更新託管 Codex OAuth 帳號；CC 負責續期與查詢，斷線保留快取。
- **懸浮顯示**：原有額度／餘額懸浮球與輕底細環，支援拖曳、縮放和貼邊；細環可顯示多平台、多帳號，並調整順序、顏色與寬度。
- **擷取與提醒**支援背景同步、失敗退避、離線快取、峰谷提示與 Cookie 取得。可設定低額度和恢復提醒、靜默時段、消耗預測及 Codex 公開重設消息提醒。
- **外觀與整合**：明暗／系統主題、調色、透明度、五種語言，平台搜尋與收藏、開機啟動、自動更新和資料遷移。

本機統計帳戶歸屬未知，不代表訂閱額度或帳單；速度估算含首字等待，資料不足時顯示未知；社群重設消息不代表個人額度已恢復。

<details>
<summary>操作與連線說明</summary>

- 在主面板按 `Ctrl+K` 選擇平台，按 `F5` 更新，按 `Ctrl+,` 開啟設定。
- 儲存連線後，桌面端會自動沿用授權，無需瀏覽器擴充功能或常駐網頁。連續驗證失敗才提醒，點選通知只開啟設定。MiMo 直連失效時可能短暫使用無介面的專用瀏覽器複核。DeepSeek 只查餘額可僅填官方 API Key。
- 點選 Codex 或 Claude Code 近 7 天趨勢圖中的長條或日曆中有紀錄的日期，可依模型查看當天的本機日誌用量。本機紀錄無法確認帳戶歸屬，不代表訂閱額度或帳單。點選「還原篩選」可回到原本的篩選條件。
- 在「設定 → 懸浮與桌寵 → 懸浮與啟動」選擇「輕底細環」。細環會自動顯示收藏的平台，沒有收藏時顯示目前的平台。已收藏平台中勾選背景更新的帳戶也會顯示。拖曳細環可移動視窗，長按圖示上下拖曳可排序，按住 `Ctrl` 捲動滾輪可調整寬度。
- Codex Pro / Pro Lite 方案到期日下方的「設定」與「複查」會開啟內嵌連線頁，沿用已儲存的授權查詢餘額。首次連線或授權失效時，點選「瀏覽器授權…」，選擇領取贈金的 API 組織，看到餘額後完成擷取。預設 Codex 的細環會自動加入該組織的美元可用餘額，可能包含贈金與儲值。
- OpenAI API 細環顯示組織的美元可用餘額，圓環下緣的 `API` 隨主題切換顏色。已設定並啟用 Codex 時，點擊該細環可開啟 Codex 用量面板。
- 多帳戶和 CC 連線可分別關閉，重新開啟沿用設定。CC 橋接依賴其內部命令；若已一般啟動，請先從系統匣完全結束一次再更新。未設定 CC 時不提供獨立多帳號登入或續期。
- 消耗預測預設關閉，可在「設定 → 擷取與提醒 → 提醒規則」開啟。同一週期內至少需 3 個有效樣本，時間跨度至少 10 分鐘。Codex 主面板依最近一小時內的本機 Token 用量和同期額度變化估算剩餘 Token。額度至少消耗 2 個百分點才顯示，5 小時和每週額度都可估算時取較小值。其他平台仍提示預計會在重設前最先耗盡的額度。
- 恢復提醒需先開啟低額度提醒，並以實際更新為準。提醒狀態跨重啟保留。移除平台連線會保留 CLI 登入與歷史。

</details>

## 安裝與設定

需要 Windows 10 / 11 和至少一個支援的平台帳戶。

1. 從 [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest) 下載並安裝 `TokenMeter-Setup-vX.Y.Z-x64.exe`；校驗檔為 `SHA256SUMS.txt`。
2. 點擊懸浮球，在「設定」中點選「新增連線」或「管理連線」選擇平台。Codex / Cursor 可讀取本機登入。DeepSeek 填寫憑據或選用的 API Key，MiMo 可一鍵取得 Cookie，NayutoAI 使用其平台憑據。
3. 設定自動儲存，預設每 60 秒更新。主題在「外觀」中調整，語言在「系統與資料 → 資料儲存」中切換，啟動與貼邊選項位於「懸浮與桌寵 → 懸浮與啟動」。

> 資料依賴平台介面與登入狀態，介面變更或風控可能暫時影響取得。請只使用自己的帳戶憑據。

## 桌寵（選用）

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/images/readme/pet-vpet-current.png"><img src="docs/images/readme/pet-vpet-current.png" alt="蘿莉斯（VPet）" width="160"></a><br>蘿莉斯（VPet）</td>
    <td align="center" width="33%"><a href="site/assets/pet-whale-transparent.png"><img src="site/assets/pet-whale-transparent.png" alt="鯨魚娘" width="160"></a><br>鯨魚娘</td>
    <td align="center" width="34%"><a href="site/assets/pet-bailong.png"><img src="site/assets/pet-bailong.png" alt="小龍娘" width="160"></a><br>小龍娘</td>
  </tr>
</table>

在「設定 → 懸浮與桌寵 → 桌寵」下載角色並啟用，無需另裝 .NET。桌寵可取代懸浮球或與其同時顯示，停用後恢復懸浮球。

- **角色**：蘿莉斯（VPet）待機、走動與互動；[鯨魚娘](https://github.com/PC2005-cloud/dsh-pet)動作與額度回饋、餘額卡片；[小龍娘](pet_host/bailong/README.md)含 35 段動畫和自主移動。
- **互動**：拖曳、Ctrl＋滾輪縮放、主題氣泡及預設關閉的喝水／休息提醒；按兩下氣泡開啟面板。支援多開，各執行個體獨立保存位置與顯示帳戶。
- **管理**：角色可單獨安裝、移除或設為預設，擴充套件可獨立更新（正式／體驗通道）；移除最後一個角色時解除安裝宿主，主程式結束時一同結束。

小龍娘尺寸 80–320，其餘 160–320；桌寵選單為簡體中文。不含養成、餵食、工作、Steam、連線或 AI 對話；鯨魚娘素材僅限非商業用途。[開發說明](pet_host/README.md) · [來源與授權](pet_host/THIRD_PARTY_NOTICES.md)。

## 資料、隱私與更新

- 資料預設存於 `安裝目錄\data`，可在設定中遷移。舊版升級採複製遷移，保留原目錄；歷史快取於本機 SQLite。
- API Key、Bearer Token 與 Cookie 存入 Windows 認證管理員，不寫入設定或記錄檔；桌寵只接收顯示欄位，不接收憑據。
- 更新套件通過 SHA256 驗證後安裝，保留資料與捷徑。預設解除安裝也保留 `data`，請確認不再需要後再手動刪除。SHA256 驗證不等同於發布簽章。

## 從原始碼執行

需要 Python 3.11+。原始碼版與安裝版共用單一執行個體限制，請先結束已執行的 TokenMeter。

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
<summary>開發、測試與建置</summary>

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m ruff check .
pyright
python -m pip install -r requirements-build.txt
python scripts/build_release.py
```

Qt 測試需要可用的 Windows 桌面工作階段；產生安裝程式需要 Inno Setup。桌寵建置需要 .NET SDK 8+，詳見 [桌寵開發說明](pet_host/README.md)。

[專案結構](docs/PROJECT_STRUCTURE.md) · [設定範例](examples/config.example.py)（無需複製為 `config.py`）

</details>

## 常見問題

- 無視窗：檢查系統匣，並確認未重複啟動。
- 憑據失效或請求受限：更新登入 / Cookie，或稍後再更新資料。
- 資料異常：查看目前資料目錄的 `TokenSpider.log`；回報問題前請移除敏感資訊。

## 版本

主程式 `1.17.2`，選用桌寵擴充套件 `0.3.2`。更新記錄與校驗檔見 [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases)。

## 授權與致謝

TokenMeter 自有程式碼採用 [MIT License](LICENSE)。

桌寵核心及預設角色、動畫來自 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)，感謝上游作者及貢獻者。核心採用 [Apache-2.0](third_party/VPet/LICENSE)；角色與動畫著作權歸虚拟主播模拟器制作组所有，適用單獨授權，不屬於本專案的 MIT 授權範圍。詳見 [第三方聲明](pet_host/THIRD_PARTY_NOTICES.md)。
