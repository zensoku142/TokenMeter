<p align="center">
  <a href="./README.md">简体中文</a> |
  <a href="./README.en.md">English</a> |
  <a href="./README.zh-TW.md">繁體中文</a> |
  <a href="./README.ja.md">日本語</a> |
  <a href="./README.ko.md">한국어</a>
</p>

# TokenMeter — Windows AI Token 사용량 및 구독 한도 모니터

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/zensoku142/TokenMeter?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/zensoku142/TokenMeter/total?style=flat-square"></a>
  <a href="https://github.com/zensoku142/TokenMeter/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zensoku142/TokenMeter/ci.yml?branch=master&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://github.com/zensoku142/TokenMeter/releases/latest"><strong>최신 버전 다운로드</strong></a> ·
  <a href="https://github.com/zensoku142/TokenMeter/stargazers">Star로 응원하기</a> ·
  <a href="https://github.com/zensoku142/TokenMeter/discussions">피드백 및 토론</a>
</p>

<p align="center">
  <strong>Windows용 AI Token 사용량, 비용 및 잔액 모니터</strong><br>
  <sub>Codex · Claude · Cursor · Gemini CLI · Antigravity · DeepSeek · MiMo · NayutoAI</sub>
</p>

TokenMeter는 Windows 10/11용 경량 AI 사용량 모니터입니다. 여러 플랫폼의 구독 한도, 초기화 시간, API 비용, 잔액과 기록을 플로팅 위젯, 라이트 링 또는 데스크톱 펫으로 확인할 수 있습니다.

<table>
  <tr>
    <td align="center" width="46%"><a href="docs/images/readme-hero.webp"><img src="docs/images/readme-hero.webp" alt="제품 개요" width="440"></a><br>제품 개요</td>
    <td align="center" width="46%"><a href="site/assets/panel-token-speed.png"><img src="site/assets/panel-token-speed.png" alt="Token 속도" width="440"></a><br>Token 속도</td>
    <td align="center" width="8%"><a href="site/assets/light-ring.png"><img src="site/assets/light-ring.png" alt="라이트 링" width="42"></a><br>라이트 링</td>
  </tr>
</table>

중국어 UI와 데모 데이터를 사용한 실제 컴포넌트 화면입니다. 클릭하면 확대됩니다. [이미지와 출처](docs/images/readme/README.md).

현재 버전：**v1.17.3** · 펫 **v0.3.2** · [GitHub Pages](https://zensoku142.github.io/TokenMeter/)

## 기능

- **한도와 잔액**: Codex / Claude Code / Cursor 구독 한도, WorkBuddy 크레딧과 DeepSeek / MiMo / NayutoAI 비용·잔액·기록. 통화·크레딧·Token은 구분합니다.
- **[Gemini 및 Antigravity](docs/antigravity-statusline-2026-09-07.md)** Gemini를 선택하면 로컬 로그인과 Magpie 스냅샷을 자동으로 감지합니다. 소스별 한도와 로컬 토큰 추이, 모델별 사용량, 예상 비용을 확인할 수 있습니다.
- **통계와 속도**: WorkBuddy 월간 일별 크레딧과 모델별 크레딧 사용량, Codex 시간대별 사용량, Codex / Claude / ZCode 로컬 통계·필터·Excel 내보내기. Codex / NayutoAI는 모델 출력 속도도 표시합니다.
- **다중 계정**은 기본적으로 꺼져 있습니다. 켜면 각 계정을 개별적으로 모니터링할 수 있습니다.
- **CC Switch**: 다중 계정과 CC 연결을 켜면 관리 중인 Codex OAuth 계정을 찾아 자동 수집합니다. 토큰 갱신·조회는 CC가 처리하고 연결이 끊겨도 캐시를 유지합니다.
- **플로팅 표시**: 기존 한도·잔액 위젯과 라이트 링. 드래그·크기 조절·가장자리 이동을 지원하고, 링은 여러 플랫폼·계정과 순서·색상·너비를 설정할 수 있습니다.
- **수집과 알림** 기능은 백그라운드 동기화, 실패 시 간격 증가, 오프라인 캐시, 시간대별 요금 안내와 Cookie 수집을 지원합니다. 한도 부족·회복 알림, 소진 예측, 방해 금지 시간과 Codex 초기화 소식 알림도 설정할 수 있습니다.
- **모양과 통합**: 라이트·다크·시스템 테마, 색상, 투명도, 5개 언어, 플랫폼 검색·즐겨찾기, 시작 시 실행, 자동 업데이트와 데이터 이전.

로컬 통계는 계정 소속을 알 수 없어 한도나 청구액으로 사용할 수 없습니다. 속도는 첫 토큰 대기를 포함한 추정치로, 데이터가 부족하면 알 수 없음입니다. 커뮤니티 소식은 개인 한도 회복을 보장하지 않습니다.

<details>
<summary>조작 및 연결 안내</summary>

- 메인 패널에서 `Ctrl+K`로 공급자를 선택하고 `F5`로 새로 고칩니다. `Ctrl+,`를 누르면 설정이 열립니다.
- 연결을 저장하면 확장 프로그램이나 열린 웹 페이지 없이 자동으로 갱신됩니다. 인증이 연속으로 거부되면 알림을 표시하며 클릭하면 설정만 열립니다. MiMo는 재확인 시 헤드리스 브라우저를 잠시 사용할 수 있습니다. DeepSeek 잔액은 공식 API 키만으로 확인할 수 있습니다.
- Codex 또는 Claude Code의 최근 7일 차트의 막대나 달력에서 기록이 있는 날짜를 클릭하면 해당 날짜의 로컬 로그 사용량을 모델별로 볼 수 있습니다. 로컬 로그로는 계정이나 구독 한도, 청구액을 확인할 수 없습니다. **필터 복원**을 누르면 이전 조건으로 돌아갑니다.
- **설정 → 플로팅 위젯 및 펫 → 바탕 화면**에서 **라이트 링**을 선택합니다. 링에는 즐겨찾는 플랫폼이 자동으로 표시되며, 즐겨찾기가 없으면 현재 플랫폼이 표시됩니다. 즐겨찾는 플랫폼에서 백그라운드 갱신을 선택한 계정도 표시됩니다. 링을 드래그해 이동하거나 아이콘을 길게 누른 뒤 위아래로 드래그해 순서를 바꿉니다. `Ctrl`을 누른 채 마우스 휠을 돌리면 너비가 조절됩니다.
- Codex Pro / Pro Lite의 플랜 만료일 아래에서 설정 또는 재확인을 누르면 앱 내 연결 페이지에서 저장된 인증으로 잔액을 조회합니다. 처음 연결하거나 인증이 만료된 경우 ‘브라우저에서 인증…’을 누르고 크레딧을 받은 조직을 선택한 후 잔액이 표시되면 수집을 완료하세요. 기본 Codex 링에 자동으로 추가되는 조직의 USD 잔액에는 지급된 크레딧과 구매한 크레딧이 모두 포함될 수 있습니다.
- OpenAI API 링은 조직의 사용 가능 USD 잔액을 표시하며, 링 하단의 `API` 글자색은 테마를 따릅니다. Codex를 설정하고 활성화한 경우 이 링을 클릭하면 Codex 사용량 패널이 열립니다.
- 다중 계정과 CC 연결은 각각 끌 수 있으며 설정은 유지됩니다. CC 연결은 내부 명령에 의존합니다. 일반 실행 중이면 트레이에서 완전히 종료한 뒤 새로 고치세요. CC 설정 없이는 독립적인 다중 계정 로그인·갱신을 제공하지 않습니다.
- 한도 소진 예측은 기본적으로 꺼져 있습니다. **설정 → 수집 및 알림 → 알림 규칙**에서 켤 수 있습니다. 같은 주기 안에서 10분 이상에 걸쳐 수집한 유효 표본이 3개 이상 필요합니다. Codex 메인 패널은 최근 1시간 이내의 로컬 토큰 사용량과 같은 기간의 한도 변화를 바탕으로 남은 토큰 수를 추정합니다. 한도가 2%포인트 이상 줄어야 표시되며, 5시간 한도와 주간 한도를 모두 추정할 수 있으면 더 작은 값을 표시합니다. 다른 플랫폼은 초기화 전에 가장 먼저 소진될 것으로 예상되는 한도를 표시합니다.
- 회복 알림은 한도 부족 알림을 켜고 실제 갱신으로 회복을 확인한 뒤 보냅니다. 알림 상태는 재시작 후에도 유지되고, 연결을 삭제해도 CLI 로그인과 기록은 남습니다.

</details>

## 설치 및 설정

Windows 10 / 11과 지원되는 계정이 하나 이상 필요합니다.

1. [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases/latest)에서 `TokenMeter-Setup-vX.Y.Z-x64.exe`를 다운로드하여 설치합니다. 체크섬은 `SHA256SUMS.txt`에 있습니다.
2. 플로팅 위젯을 클릭하고 설정에서 **연결 추가** 또는 **연결 관리**를 눌러 공급자를 선택합니다. Codex / Cursor는 로컬 로그인 정보를 읽을 수 있습니다. DeepSeek 자격 증명 또는 선택적 API Key를 입력하거나, MiMo Cookie 수집 기능 또는 NayutoAI 자격 증명을 사용합니다.
3. 설정은 자동 저장되며 기본 갱신 간격은 60초입니다. 테마는 **모양**, 언어는 **시스템 및 데이터 → 저장소**, 시작 및 가장자리 동작은 **플로팅 위젯 및 펫 → 바탕 화면**에서 변경합니다.

> 데이터는 플랫폼 API와 로그인 상태에 의존합니다. API 또는 접근 제한 정책이 바뀌면 수집이 중단될 수 있습니다. 본인 계정의 자격 증명만 사용하세요.

## 데스크톱 펫 (선택 사항)

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/images/readme/pet-vpet-current.png"><img src="docs/images/readme/pet-vpet-current.png" alt="로리스 (VPet)" width="160"></a><br>로리스 (VPet)</td>
    <td align="center" width="33%"><a href="site/assets/pet-whale-transparent.png"><img src="site/assets/pet-whale-transparent.png" alt="고래 소녀" width="160"></a><br>고래 소녀</td>
    <td align="center" width="34%"><a href="site/assets/pet-bailong.png"><img src="site/assets/pet-bailong.png" alt="샤오룽" width="160"></a><br>샤오룽</td>
  </tr>
</table>

**설정 → 플로팅 위젯 및 펫 → 펫**에서 캐릭터를 다운로드하고 켭니다. .NET은 별도로 필요하지 않습니다. 위젯을 대신하거나 함께 표시할 수 있으며, 끄면 위젯으로 돌아갑니다.

- **캐릭터**: 로리스(VPet)는 대기·걷기·상호작용, [고래 소녀](https://github.com/PC2005-cloud/dsh-pet)는 한도 차감 효과와 잔액 카드, [샤오룽](pet_host/bailong/README.md)은 35개 애니메이션과 자율 이동을 제공합니다.
- **조작**: 드래그, Ctrl＋휠 크기 조절, 테마 연동 한도 말풍선과 기본으로 꺼진 물 마시기·휴식 알림. 말풍선을 두 번 클릭하면 패널이 열립니다. 여러 펫의 위치와 표시 계정은 각각 저장됩니다.
- **관리**: 개별 설치·삭제·기본 지정과 정식·미리 보기 채널의 독립 업데이트. 마지막 캐릭터를 삭제하면 호스트도 제거되고 앱 종료 시 펫도 종료됩니다.

크기는 샤오룽 80–320, 나머지 160–320이며 메뉴는 중국어입니다. 육성·먹이 주기·작업·Steam·온라인·AI 채팅은 없습니다. 고래 소녀 소재는 비상업적 용도로만 사용하세요. [개발](pet_host/README.md) · [출처 및 라이선스](pet_host/THIRD_PARTY_NOTICES.md).

## 데이터, 개인정보 및 업데이트

- 데이터는 기본적으로 `설치 디렉터리\data`에 저장되며 설정에서 이전할 수 있습니다. 구버전 데이터는 복사하여 이전하고 원본 디렉터리를 보존합니다. 기록은 로컬 SQLite에 저장합니다.
- API Key, Bearer Token, Cookie는 설정 파일이나 로그가 아닌 Windows 자격 증명 관리자에 저장합니다. 펫에는 표시용 필드만 전달하며 자격 증명은 전달하지 않습니다.
- 업데이트는 SHA256 검증 후 설치하며 데이터와 바로 가기를 유지합니다. 제거 시에도 `data`가 남으므로 필요 없음을 확인한 후 수동으로 삭제하세요. 체크섬은 릴리스 서명과 다릅니다.

## 소스에서 실행

Python 3.11+가 필요합니다. 소스 버전과 설치 버전은 동시에 실행할 수 없으므로 실행 중인 TokenMeter를 먼저 종료하세요.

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
<summary>개발, 테스트 및 빌드</summary>

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m ruff check .
pyright
python -m pip install -r requirements-build.txt
python scripts/build_release.py
```

Qt 테스트에는 사용 가능한 Windows 데스크톱 세션이, 설치 파일 생성에는 Inno Setup이 필요합니다. 펫 빌드에는 .NET SDK 8+가 필요합니다. [펫 개발 안내](pet_host/README.md)를 참고하세요.

[프로젝트 구조](docs/PROJECT_STRUCTURE.md) · [설정 예제](examples/config.example.py) (`config.py`로 복사할 필요 없음)

</details>

## 문제 해결

- 창이 없음: 시스템 트레이와 중복 실행 여부를 확인하세요.
- 자격 증명 만료 또는 요청 제한: 로그인 / Cookie를 갱신하거나 잠시 기다린 후 다시 시도하세요.
- 데이터 문제: 현재 데이터 디렉터리의 `TokenSpider.log`를 확인하고 문제를 보고하기 전에 민감한 정보를 제거하세요.

## 버전

메인 앱 `1.17.3`, 선택적 펫 확장 `0.3.2`. 변경 기록과 체크섬은 [GitHub Releases](https://github.com/zensoku142/TokenMeter/releases)에서 확인하세요.

## 라이선스 및 감사의 말

TokenMeter 자체 코드는 [MIT License](LICENSE)를 따릅니다.

펫 코어, 기본 캐릭터와 애니메이션은 [LorisYounger/VPet](https://github.com/LorisYounger/VPet)에서 가져왔습니다. 원작자와 기여자에게 감사드립니다. 코어는 [Apache-2.0](third_party/VPet/LICENSE)를 따릅니다. 캐릭터와 애니메이션의 저작권은 虚拟主播模拟器制作组에 있으며 별도 조건이 적용되므로 TokenMeter의 MIT 라이선스에 포함되지 않습니다. [제3자 고지](pet_host/THIRD_PARTY_NOTICES.md)를 확인하세요.
