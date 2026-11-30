# 초코 아침 브리핑 · 경제 카드뉴스 대시보드

매일 아침 브리핑을 아이폰 홈 화면(PWA)에서 보는 개인 대시보드입니다.
빌드 도구 없이 순수 HTML/CSS/JS로 동작하고 GitHub Pages에 그대로 올라갑니다.

> 기존의 주제별 메모 기능은 노션 `🍫 초코의 노션`으로 옮겼고, 이 저장소는 **아침 브리핑 전용**으로 개편했습니다.
> 브리핑 내용은 `data.enc.json`(AES-256-GCM) 한 파일에만 담기고, 저장소에는 평문 개인 일정이 남지 않습니다.

## 화면 구성

| 탭 | 내용 |
| --- | --- |
| ☀️ 오늘 | 증평 날씨(현재·최저/최고·강수확률·습도·미세먼지/초미세먼지 + 새로고침), 오늘 챙길 것, 구글 캘린더 오늘 일정(+이번 주 예정) |
| 📈 미장 | 관심 4종목(`SOXL`·`IMVT`·`KORU`·`TQQQ`) 시세 카드 + 시세 새로고침, 밤사이 미 증시 주요 이슈 카드뉴스 |
| 🇰🇷 국장 | 관심 11종목 시세 카드 + 시세 새로고침, 직전 거래일 지수 요약 |
| 📰 이슈 | 주요 이슈·경제뉴스 카드뉴스(태그 필터 칩 + 좌우 스와이프/이전·다음) |

- **카드뉴스**: 좌우 스와이프, 이전/다음 버튼, 아래 점 표시와 `n / 전체` 카운터로 한 장씩 넘겨 봅니다.
- **±5% 알림**: 전일 대비 +5% 이상은 `🔥`, -5% 이하는 `❄️` 배지로 카드가 강조되고, 상단에 "±5% 변동 종목 N개" 배너가 뜹니다. (아이폰 정적 PWA는 앱이 닫힌 상태의 백그라운드 푸시를 받을 수 없어, 앱을 열었을 때의 시각 알림으로만 동작합니다.)

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 골격(잠금 화면·탭·설정 시트), iOS 홈 화면 메타태그 |
| `styles.css` | 라이트/다크 카드 UI, iPhone 안전영역 대응 |
| `app.js` | 패스코드 복호화, 탭/카드뉴스 렌더링, 날씨·시세·캘린더 새로고침 |
| `data.enc.json` | 브리핑 데이터(암호문) — 매일 아침 `scripts/build_data.py`로 다시 만든다 |
| `quotes.json` | 관심종목 시세 스냅샷(온라인 실시간 조회가 실패할 때 쓰는 대체 데이터) |
| `manifest.json`, `sw.js` | PWA 설치·오프라인(네트워크 우선 캐시) |
| `scripts/build_data.py` | 브리핑 JSON ↔ `data.enc.json` 암호화/복호화/검증 |
| `scripts/update_quotes.py` | 미장 4 · 국장 11 종목 시세를 받아 `quotes.json` 생성 |

## 새로고침은 각각 어떻게 동작하나

| 대상 | 방식 | 확인 |
| --- | --- | --- |
| 날씨 | **브라우저가 Open-Meteo를 직접 호출**(CORS 허용). `api.open-meteo.com`(기온·체감·강수·습도) + `air-quality-api.open-meteo.com`(PM10·PM2.5). 위치는 증평읍 36.7853, 127.5815 로 고정 | 카드의 `새로고침` 버튼 |
| 시세 | **브라우저가 실시간 직접 조회**: Yahoo 시세를 `r.jina.ai` 리더(공개 프록시, `Access-Control-Allow-Origin` 허용)를 거쳐 15종목 한 번에 받아옵니다. 실패하면 같은 저장소의 `quotes.json?t=Date.now()`로 대체합니다. 보내는 정보는 종목 티커뿐입니다(개인정보 없음) | 각 시장 탭의 `⟳ 시세 새로고침` |
| 캘린더 | 기본은 매일 아침 동기화된 암호화 데이터. 설정에 **Google OAuth Client ID**를 넣으면 그때부터 카드의 `캘린더 새로고침`이 브라우저에서 구글 캘린더 API를 직접 읽어 옵니다 | 카드의 버튼 |

- Yahoo Finance·네이버 증권 API를 **브라우저에서 곧바로** 부르는 것은 CORS로 막혀 있습니다(실측: `Access-Control-Allow-Origin` 헤더 없음, 네이버는 `Invalid CORS request 403`). 그래서 공개 리더 프록시를 한 단계 거칩니다. 프록시가 막히면 정적 `quotes.json` 기준으로 표시되고, 카드 아래에 기준시각이 나옵니다.
- `quotes.json`은 `python3 scripts/update_quotes.py`로 언제든 갱신할 수 있습니다(아침 브리핑 실행 때 함께 돌리면 됩니다). 같은 일을 GitHub Actions로 자동화하려면 `.github/workflows/update-quotes.yml`을 저장소에 넣으면 되는데, Pickle GitHub 연결(App)에는 `workflows` 권한이 없어 푸시가 거부됩니다. 파일은 `work/update-quotes.yml`에 준비해 두었습니다.
- **개인 캘린더 비공개 iCal URL을 외부 CORS 프록시에 태우는 방식은 쓰지 않습니다.** 캘린더는 (1) 매일 아침 암호화 데이터 동기화, (2) 사용자가 직접 넣은 OAuth Client ID로 브라우저에서 공식 API 호출 — 이 두 가지만 사용합니다.

## 매일 아침 브리핑 갱신 (초코용 절차)

브리핑을 만드는 쪽(아침 브리핑·모닝콜 실행)은 아래 순서만 지키면 됩니다.

```bash
# 1) 평문 JSON 작성 (저장소에 커밋 금지 — 작업 폴더 밖 임시 경로에 둔다)
#    스키마는 아래 "데이터 스키마" 참고
# 2) 암호화 (패스코드는 인자/환경변수로만 전달, 스크립트에 하드코딩 없음)
CHOCO_HUB_PASSCODE='<패스코드>' python3 scripts/build_data.py encrypt --in /tmp/brief.json
# 3) 검증 (방금 만든 파일을 같은 패스코드로 다시 열어 확인함)
CHOCO_HUB_PASSCODE='<패스코드>' python3 scripts/build_data.py verify --in data.enc.json
# 4) 반영
git add data.enc.json && git commit -m "brief: 2026-12-01" && git push
```

- 패스코드는 `memory/topics/topic-hub/TOPIC.md`에 기록된 값을 씁니다. 스크립트·저장소에는 절대 넣지 않습니다.
- `sw.js`의 `CACHE` 버전은 앱 껍데기(index/styles/app)를 바꿨을 때만 올리면 됩니다. 데이터·시세는 네트워크 우선이라 버전을 올리지 않아도 새 내용이 뜹니다.
- 시세는 따로 손대지 않아도 Actions가 갱신합니다. 수동으로 한 번 돌리려면 `python3 scripts/update_quotes.py`.

## 데이터 스키마 (`data.enc.json`의 평문 내용, v3)

```json
{
  "v": 3,
  "updated": "2026-12-01 00:30 (KST)",
  "headline": { "kicker": "12월 1일 화요일 · 매일 아침 브리핑", "title": "...", "line": "..." },
  "today": {
    "keyLine": "오늘의 한 줄",
    "picks": [
      { "time": "18:00", "emoji": "🍙", "title": "...", "note": "...", "tag": "중요", "tagClass": "hot" }
    ],
    "calendar": {
      "syncedAt": "2026-12-01 00:30 (KST)",
      "source": "Google Calendar · 매일 아침 자동 동기화",
      "note": "오늘은 등록된 일정이 없습니다.",
      "events": [
        { "start": "2026-12-01T18:00:00+09:00", "time": "18:00", "allDay": false, "title": "...", "memo": "..." }
      ],
      "upcoming": [ { "date": "12/4 (금)", "time": "18:30", "title": "대전 송년회" } ]
    }
  },
  "market": {
    "asOf": "...", "title": "...", "line": "...", "summary": "...",
    "indices": [ { "name": "다우", "value": "50,774.94", "pct": 1.18 } ],
    "news": [ { "tag": "증시", "tone": "up", "date": "11/27 마감", "title": "...", "body": "...", "points": ["..."], "foot": "출처" } ]
  },
  "krMarket": { "asOf": "...", "title": "...", "line": "...", "indices": [], "summary": "...", "news": [] },
  "econ": { "kicker": "...", "title": "...", "line": "...", "asOf": "...", "news": [ /* market.news와 같은 형식 */ ] },
  "watchlist": {
    "us": [ { "symbol": "SOXL", "name": "SOXL", "note": "반도체 3배" } ],
    "kr": [ { "symbol": "005930.KS", "name": "삼성전자", "note": "KOSPI 005930" } ]
  },
  "weather": { "lat": 36.7853, "lon": 127.5815, "label": "충북 증평군 증평읍" }
}
```

- `tone`: `up`(상승·호재) / `down` / `warn`(주의) / 빈 값(중립) — 카드 태그 색이 바뀝니다.
- `watchlist`의 `symbol`은 `quotes.json` 키와 같아야 카드에 시세가 붙습니다(국장은 `.KS`/`.KQ` 접미사 포함).
- `watchlist`가 없으면 `app.js`의 기본 목록(미장 4·국장 11)이 쓰입니다.

## 관심종목과 종목코드

| 시장 | 종목 | 심볼 |
| --- | --- | --- |
| 미장 | SOXL(반도체 3배) · IMVT(이뮤노반트) · KORU(한국 3배) · TQQQ(나스닥 3배) | `SOXL` `IMVT` `KORU` `TQQQ` |
| 국장 | 아이씨에이치 · 한올바이오파마 · 슈어소프트테크 · HL만도 · HK이노엔 · 엠플러스 · 에코프로비엠 · 비에이치 · 테크윙 · SK하이닉스 · 삼성전자 | `368600.KQ` `009420.KS` `298830.KQ` `204320.KS` `195940.KQ` `259630.KQ` `247540.KQ` `090460.KS` `089030.KQ` `000660.KS` `005930.KS` |

> 슈어소프트테크는 `298830.KQ`입니다. `298340`은 "PLUS 국채선물3년" ETF라 다른 종목입니다.

종목을 추가·삭제하려면 `scripts/update_quotes.py`의 `WATCHLIST`와 브리핑 JSON의 `watchlist`를 함께 고치면 됩니다.

## quotes.json 형식

```json
{
  "updated": "2026-12-01T00:27:00+09:00",
  "updatedKst": "12월 1일 00:27",
  "sessions": { "us": "정규장 중", "kr": "장 개시 전" },
  "quotes": {
    "005930.KS": { "price": 191100, "prevClose": 179100, "change": 12000, "pct": 6.7,
                   "currency": "KRW", "ts": 1796037623, "source": "naver", "name": "삼성전자", "market": "kr" }
  }
}
```

`source`는 `yahoo`(주 경로) · `naver`(국장 대체) · `nasdaq`(미장 대체) 중 하나입니다.

## 개인정보 보호

- 브리핑 내용은 **AES-256-GCM**, 키는 패스코드에서 **PBKDF2-SHA256 310,000회**로 유도합니다. 저장소가 공개여도 패스코드 없이는 내용이 보이지 않습니다.
- "이 기기에서 기억하기"를 켜면 패스코드가 그 기기 `localStorage`에만 남습니다.
- OAuth Client ID·GitHub 토큰도 `localStorage`에만 저장되고 저장소에 올라가지 않습니다. OAuth Client ID는 비밀이 아니지만, 토큰은 이 기기를 쓰는 사람이 볼 수 있으니 공용 기기에서는 넣지 마세요.
- 브리핑 평문 JSON은 저장소·커밋에 넣지 않습니다. `scripts/build_data.py`는 패스코드를 인자/환경변수로만 받습니다.

## 배포

`main` 브랜치 루트가 그대로 GitHub Pages에 올라갑니다(`https://happystoryofsean-eng.github.io/choco-topic-hub/`).
아이폰은 Safari에서 주소를 연 뒤 **공유 → 홈 화면에 추가**로 전체 화면 앱처럼 씁니다.

## 시세 워크플로우 메모

- `work/update-quotes.yml`(저장소에는 아직 들어가지 않음)은 국장(00:00~06:30 UTC)과 미장(13:00~22:00 UTC) 시간대에 10분 간격으로 돕니다. 값이 그대로면 커밋하지 않습니다(`--only-if-changed`).
- 이 파일을 저장소에 넣으려면 GitHub App(Pickle)의 `workflows` 권한이 필요합니다. 사용자가 직접 GitHub 웹에서 파일을 붙여넣어도 됩니다.
- Yahoo가 429를 주면 스크립트가 자동으로 네이버 증권(국장)·Nasdaq(미장)으로 넘어갑니다.
- 웹앱은 이 워크플로우 없이도 실시간 조회가 되므로, `quotes.json`은 오프라인·프록시 차단 시의 대체 데이터 역할입니다.
