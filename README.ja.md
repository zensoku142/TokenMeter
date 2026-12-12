<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

<h1 align="center">TokenMeter</h1>
<p align="center"><strong>Windows 向け AI 使用量モニター</strong></p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>Windows 版を入手</strong></a> ·
  <a href="https://zensoku142.github.io/TokenMeter/">製品サイト</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/releases">リリースノート</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">フィードバック</a>
</p>

Windows デスクトップで残りの利用枠、リセット時刻、API 料金を確認。ウィジェットを開くと、日別・モデル別のトークン使用量も比較できます。

<table>
  <tr>
    <td align="center" width="33%"><a href="site/assets/panel-light-ja.webp"><img src="site/assets/panel-light-ja.webp" alt="サブスクリプション枠" width="300"></a><br>サブスクリプション枠</td>
    <td align="center" width="33%"><a href="site/assets/panel-deepseek-ja.webp"><img src="site/assets/panel-deepseek-ja.webp" alt="API 料金" width="300"></a><br>API 料金</td>
    <td align="center" width="33%"><a href="site/assets/panel-analytics-ja.webp"><img src="site/assets/panel-analytics-ja.webp" alt="ローカル統計" width="300"></a><br>ローカル統計</td>
  </tr>
</table>

開発版の画面 · デモデータ · 画像をクリックして拡大 · [画面と出典](docs/images/readme/README.md)

> 配布版は v1.17.3 です。縦型パネル、横長ウィジェット、Gemini 連携は開発版で利用できます。

## インストールと設定

**Windows 10 / 11 x64** · TokenMeter **v1.17.3** · ペット拡張 **v0.3.2**

1. [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest) から `TokenMeter-Setup-vX.Y.Z-x64.exe` をダウンロードしてインストールします。チェックサムは `SHA256SUMS.txt` にあります。
2. フローティングウィジェットをクリックし、「設定」の「接続を追加」または「接続を管理」からサービスを選択します。Codex / Cursor はローカルのログイン情報を利用できます。DeepSeek は資格情報または任意の API Key、MiMo は Cookie 取得機能、NayutoAI は専用の資格情報を使用します。
3. 設定は自動保存され、既定の更新間隔は 60 秒です。テーマは「外観」、言語は「システムとデータ → ストレージ」、起動と画面端の動作は「フローティング表示とペット → デスクトップ」で変更できます。

> データはサービスの API とログイン状態に依存します。API やアクセス制限の変更で取得できなくなる場合があります。自分の資格情報のみを使用してください。

## 対応サービス

| サービス・データ元 | 確認できる内容 |
| --- | --- |
| Codex · Claude Code · Cursor | 利用枠の残りとリセット時刻を表示。残量低下時や回復時に通知できます。 |
| DeepSeek · MiMo · NayutoAI | 残高、使用量、料金の推移を確認できます。DeepSeek の残高照会には公式 API キーが使えます。 |
| OpenAI API | 選択した組織の利用可能残高を米ドルで表示します。Codex のサブスクリプション枠とは別に集計します。 |
| [WorkBuddy](docs/workbuddy.md) | 残りポイント、日別の消費量、今日・今月のモデル別ランキングを確認できます。 |
| [Gemini · Antigravity](docs/antigravity-statusline-2026-09-07.md) (開発版) | Gemini を選ぶと Gemini CLI と Antigravity の利用枠を個別に表示し、モデル別のローカル使用量と推定料金を確認できます。 |

### ローカル統計と出力

Codex、Claude Code、ZCode のログを日付、プロジェクト、モデルで絞り込めます。アカウントは特定できないため、実際の料金は各サービスの請求書でご確認ください。

- ローカル統計で絞り込んだ結果を、集計と明細を含む Excel ファイルに出力できます。
- [生成速度](site/assets/panel-token-speed-ja.webp) · Codex と NayutoAI では、最初のトークンを待つ時間を含めて生成速度を推定します。

### デスクトップと通知

フローティングボールで残量を確認したり、お気に入りのリングを縦に並べたりできます。長押ししてドラッグで並べ替え、Ctrl＋ホイールで幅を調整。開発版には横長の表示もあります。

- **複数アカウント**は既定でオフです。有効にすると、各アカウントを個別に監視できます。
- **CC Switch**：複数アカウントと CC 連携を有効にすると、管理下の Codex OAuth アカウントを検出・自動取得。トークン更新・照会は CC が担当し、切断時はキャッシュを保持します。
- **取得と通知**では、バックグラウンド同期、失敗時の間隔延長、キャッシュ、時間帯別料金ヒント、Cookie 取得に対応します。残量低下・回復の通知、消費予測、通知休止時間、Codex リセット情報の通知も設定できます。
- **外観と連携**：明暗・システムテーマ、色、透明度、5 言語、サービス検索・お気に入り、自動起動・更新、データ移行。

サンプルが不足すると速度は不明と表示されます。Codex のリセット情報は参考です。個人の利用枠は更新してご確認ください。

<details>
<summary>操作と接続の詳細</summary>

- メインパネルで `Ctrl+K` を押すとサービスを選択できます。`F5` で更新し、`Ctrl+,` で設定を開きます。
- 保存した接続で自動更新するため、拡張機能やページの常時表示は不要です。認証が続けて拒否された場合に通知し、クリックすると設定を開きます。MiMo は確認時に一時的にヘッドレスブラウザーを使うことがあります。DeepSeek の残高は公式 API キーだけで確認できます。
- Codex または Claude Code の直近 7 日間の棒グラフまたはカレンダーで記録のある日をクリックすると、その日のローカルログをモデル別に確認できます。ログからはアカウントを特定できず、契約の利用枠や請求額も確認できません。「絞り込みを戻す」で元の条件に戻ります。
- 「設定 → フロートとペット → デスクトップ」で「ライトリング」を選びます。お気に入りのサービスが自動で表示され、未登録の場合は現在のサービスが表示されます。お気に入りのサービスでバックグラウンド更新を有効にしたアカウントも表示されます。リングをドラッグして移動し、アイコンを長押しして上下にドラッグすると並べ替えられます。`Ctrl`＋ホイールで幅を調整できます。
- Codex Pro / Pro Lite の有効期限の下で「設定」または「再確認」を選びます。「手動入力」の `Authorization` に残高照会用のトークンを入力します。[OpenAI の組織設定](https://platform.openai.com/settings/organization/general) でクレジットを受け取った組織に切り替え、General の Organization ID を `OpenAI-Organization` に貼り付けて「確認して保存」を押してください。「ブラウザで認証…」で組織を選んで残高を取得する方法もあります。既定の Codex リングは保存済みの接続を使い、付与分と購入分を含む組織の利用可能な米ドル残高を表示します。
- OpenAI API のリングは組織の利用可能な米ドル残高を表示し、下端の `API` ラベルはテーマに合わせて色が変わります。Codex が設定済みで有効な場合、リングをクリックすると Codex の使用量パネルが開きます。
- 複数アカウントと CC 連携は個別に停止でき、設定は保持します。CC 連携は内部コマンドに依存し、通常起動済みの場合は一度トレイから完全終了してから更新してください。CC 未設定では独立した複数アカウントのログイン・更新はできません。
- 消費予測は既定でオフです。「設定 → 収集と通知 → 通知ルール」で有効にできます。同一周期内で 10 分以上にわたる有効なサンプルが 3 件以上必要です。Codex のメインパネルでは、直近 1 時間以内の端末上のトークン使用量と同期間の利用枠の変化から残りトークン数を推定します。残量が 2 ポイント以上減ると表示され、5 時間枠と週間枠の両方を推定できる場合は小さい方を表示します。ほかのサービスでは、リセット前に最も早く尽きる見込みの利用枠を表示します。
- 回復通知には残量低下通知の有効化と更新による回復の確認が必要です。通知状態は再起動後も保持し、接続を削除しても CLI ログインと履歴は残ります。

</details>

## デスクトップペット（任意）

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/images/readme/pet-vpet-current.png"><img src="docs/images/readme/pet-vpet-current.png" alt="Loris（VPet）" width="160"></a><br>Loris（VPet）</td>
    <td align="center" width="33%"><a href="site/assets/pet-whale-transparent.png"><img src="site/assets/pet-whale-transparent.png" alt="鯨の少女" width="160"></a><br>鯨の少女</td>
    <td align="center" width="34%"><a href="site/assets/pet-bailong.png"><img src="site/assets/pet-bailong.png" alt="小龍娘" width="160"></a><br>小龍娘</td>
  </tr>
</table>

「設定 → フローティング表示とペット → ペット」でキャラクターをダウンロードして有効にします。.NET は別途不要です。ウィジェットの代わりに表示するか併用でき、無効にすると元に戻ります。

- **キャラクター**：Loris（VPet）は待機・歩行・インタラクション、[鯨の少女](https://github.com/PC2005-cloud/dsh-pet)は利用枠減少の演出と残高カード、[小龍娘](pet_host/bailong/README.md)は 35 アニメーションと自律移動。
- **操作**：ドラッグ、Ctrl＋ホイールのサイズ変更、テーマ連動の利用枠バブル、既定でオフの水分補給・休憩通知。バブルをダブルクリックしてパネルを開き、複数起動時は位置と表示アカウントを個別保存します。
- **管理**：個別インストール・削除、既定の選択、安定版・プレビュー版の独立更新。最後のキャラクターを削除するとホストも削除し、本体終了時はペットも終了します。

サイズは小龍娘 80–320、ほかは 160–320。メニューは中国語です。育成・給餌・仕事・Steam・オンライン・AI チャットは含みません。鯨の少女の素材は非商用限定。[開発](pet_host/README.md) · [出典とライセンス](pet_host/THIRD_PARTY_NOTICES.md)。

## データ、プライバシー、更新

- データは既定で `インストール先\data` に保存され、設定から移行できます。旧版からの移行はコピー方式で元のディレクトリを保持し、履歴はローカル SQLite に保存します。
- API Key、Bearer Token、Cookie は Windows 資格情報マネージャーに保存し、設定ファイルやログには記録しません。ペットには表示用データのみを渡し、資格情報は渡しません。
- 更新は SHA256 検証後に適用し、データとショートカットを保持します。アンインストールでも `data` は残るため、不要と確認してから手動で削除してください。チェックサムはリリース署名とは異なります。

## ソースから実行

Python 3.12+ が必要です。ソース版とインストール版は同時に起動できないため、実行中の TokenMeter を先に終了してください。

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
<summary>開発・テスト・ビルド</summary>

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m ruff check .
python -m pyright
python -m pip install -r requirements-build.txt
python scripts/build_release.py
```

Qt テストには利用可能な Windows デスクトップセッション、インストーラー生成には Inno Setup が必要です。ペットのビルドには .NET SDK 8+ が必要です。[ペット開発ガイド](pet_host/README.md) を参照してください。

[プロジェクト構成](docs/PROJECT_STRUCTURE.md) · [設定例](examples/config.example.py)（`config.py` へのコピーは不要）

</details>

## トラブルシューティング

- ウィンドウがない：システムトレイと二重起動を確認してください。
- 資格情報の期限切れ・アクセス制限：ログインや Cookie を更新するか、時間を置いて再試行してください。
- データの問題：現在のデータディレクトリにある `TokenSpider.log` を確認し、報告前に機密情報を除去してください。

## ライセンスと謝辞

TokenMeter 独自のコードは [MIT License](LICENSE) で提供します。

ペットのコア、既定のキャラクター、アニメーションは [LorisYounger/VPet](https://github.com/LorisYounger/VPet) に由来します。作者と貢献者の皆様に感謝します。コアは [Apache-2.0](third_party/VPet/LICENSE) です。キャラクターとアニメーションの著作権は虚拟主播模拟器制作组に帰属し、別の利用条件が適用されるため、本プロジェクトの MIT ライセンスには含まれません。[第三者の権利に関する声明](pet_host/THIRD_PARTY_NOTICES.md) を参照してください。
