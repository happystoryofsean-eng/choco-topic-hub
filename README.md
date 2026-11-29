# 초코 주제별 허브

아이폰 홈 화면에 추가해서 쓰는 주제별 정리 웹앱(PWA). 빌드 도구 없이 순수 HTML/CSS/JS로 동작하고, GitHub Pages에 그대로 올릴 수 있습니다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 골격, iOS 홈 화면 메타태그 |
| `styles.css` | 라이트/다크 카드 UI, iPhone 안전영역 대응 |
| `app.js` | 잠금 해제·복호화, 주제/메모 렌더링, AI 연동, GitHub 보관 |
| `data.enc.json` | 주제 데이터 (AES-GCM 암호문) |
| `manifest.json`, `sw.js` | PWA 설치·오프라인 |
| `icon-*.png`, `apple-touch-icon.png` | 아이콘 |

## 개인정보 보호

- 주제 내용은 **AES-256-GCM**으로 암호화되어 있고, 키는 패스코드에서 **PBKDF2-SHA256(310,000회)** 로 유도합니다. 저장소가 공개여도 패스코드 없이는 내용이 보이지 않습니다.
- 웹앱은 첫 화면에서 패스코드를 받고, "이 기기에서 기억하기"를 켜면 `localStorage`에 보관해 다음부터 바로 열립니다.
- AI API 키와 GitHub 토큰은 브라우저 `localStorage`에만 저장되며 저장소에 올라가지 않습니다.
- GitHub로 보내는 메모는 같은 패스코드 키로 암호화해 `inbox.enc.jsonl` 한 줄로 덧붙입니다. 공개 저장소에 평문이 남지 않습니다.

## AI 연동

- 주제 화면의 **ChatGPT 앱 / Claude 앱 / Gemini 앱** 버튼을 누르면 그 주제의 요약·할 일·지난 자료·메모(+입력한 질문)가 클립보드에 복사되고, `chatgpt://` `claude://` `googlegemini://` 스킴으로 앱이 열립니다. 앱이 없으면 아래 작은 링크로 웹을 엽니다.
- API 직접 호출(**AI에게 묻기**)은 설정의 키가 필요해 기본 화면에서 `고급 · API 키로 바로 묻기` 접이식 영역으로 내렸습니다.
- 키가 없어도 위 앱 버튼만으로 맥락을 그대로 넘겨 쓸 수 있습니다.
- Anthropic 호출에는 `anthropic-dangerous-direct-browser-access: true` 헤더를 사용합니다. 모델 이름은 설정에서 바꿀 수 있습니다.

## 지난 대화 자료 (아카이브)

- 각 주제에 `archives` 배열을 두고 **📚 지난 대화 자료 · 링크** 섹션에서 접기/펼치기 카드로 보여 줍니다. 제목·날짜·요약·외부 링크·본문(목록·비교표)까지 한 번에 열립니다.
- 상단 검색창은 주제 항목·아카이브 제목·본문·링크 URL·메모를 함께 검색합니다.

## 배포 (GitHub Pages)

```bash
# 이 폴더 내용을 저장소 루트에 push
git init && git add . && git commit -m "choco topic hub"
git branch -M main
git remote add origin https://github.com/<owner>/choco-topic-hub.git
git push -u origin main

# Pages 활성화 (main 브랜치 루트)
gh api -X POST repos/<owner>/choco-topic-hub/pages \
  -f 'source[branch]=main' -f 'source[path]=/'
```

주소는 `https://<owner>.github.io/choco-topic-hub/` 입니다.

## 아이폰 홈 화면 추가

Safari에서 주소를 연 뒤 **공유 → 홈 화면에 추가**. 전체 화면(standalone)으로 열리고, 한 번 열면 오프라인에서도 앱 껍데기와 마지막으로 받은 데이터가 뜹니다.

## 데이터 갱신

`data.enc.json`은 패스코드로 암호화된 파일입니다. 내용을 고치려면 평문 JSON을 준비한 뒤 같은 방식(PBKDF2 310,000회 → AES-GCM)으로 다시 암호화해 교체하고, `sw.js`의 `CACHE` 버전을 올려 주세요.
