# GOIS News: 언론 기고 모음 페이지

gois.kr/news/ 에 들어가는 게이트 페이지입니다. 기사 URL만 `data/news.json`에 추가하면 썸네일, 제목, 날짜, 작성자, 언론사가 자동으로 채워집니다. 카드를 누르면 언론사 원문이 새 창으로 열립니다.

## 파일 구성 (Cloudflare Pages 사이트 루트 기준)

```
news/index.html        ← 페이지 (gois.kr/news/)
data/news.json         ← 기사 URL 목록 (여기만 수정하면 됨)
functions/api/news.js  ← gois.kr/api/news : 기사 메타데이터 자동 추출 API
```

세 폴더를 기존 gois.kr 사이트 루트에 그대로 복사하고 배포하세요.
- GitHub 연동 배포라면 커밋/푸시만 하면 됩니다. `functions/` 폴더는 Cloudflare가 자동으로 인식합니다.
- 대시보드에 파일을 끌어다 올리는 방식으로 배포 중이라면 `functions/`가 적용되지 않습니다. `npx wrangler pages deploy <사이트폴더>`로 배포하거나 GitHub 연동으로 바꿔야 합니다.
- 기존 홈페이지 메뉴에 `<a href="/news/">News</a>` 링크를 하나 추가하세요.

## 기사 추가하는 법

`data/news.json`의 `articles` 배열 **맨 위**에 아래 형식으로 추가하고 커밋하세요. 화면에서는 어차피 최신 날짜순으로 정렬되지만, 맨 위에 추가하면 파일 관리가 편합니다. 반영까지는 1~2분 걸립니다.

```json
{
  "url": "https://기사주소",
  "author": "원종호 (John)",
  "keywords": ["로컬브랜딩", "바스크", "사회연대경제", "공동체", "몬드라곤"],
  "description": "(선택) 한 줄 요약",
  "en": {
    "title": "Local Branding Is Identity, Not a Product",
    "author": "John Won (GOIS)",
    "publisher": "Social Impact News",
    "description": "One-line summary in English",
    "keywords": ["Local Branding", "Basque Country", "Social & Solidarity Economy", "Community", "Mondragon"]
  }
}
```

- **url만 있어도 됩니다.** 썸네일, 제목, 날짜, 언론사는 자동으로 채워집니다.
- **keywords (기사당 5개)**: 카드에 `#태그`로 표시되고, 주제 필터와 검색에 쓰입니다.
- **en**: KO/EN 전환 시 영문 제목, 요약, 작성자, 언론사, 키워드를 보여 줍니다. `en.keywords`는 `keywords`와 **같은 순서**로 적어야 한국어·영문 태그가 짝지어집니다. 그래서 "바스크"와 "Basque"는 같은 필터로 묶이고, 어느 쪽 언어로 검색해도 찾을 수 있습니다.
- **EN 화면에서 기사를 누르면** 구글 번역 영문본이 열리고, 옆의 "Korean original" 링크로 원문에 갈 수 있습니다. 공식 영문 기사가 따로 있으면 `en.url`에 그 주소를 넣으세요.
- **description**: 언론사 요약문이 연재 소개문처럼 기사와 맞지 않을 때 직접 적습니다.
- 줄 끝 쉼표에 주의하세요. 마지막 항목 뒤에는 쉼표가 없어야 합니다.

### 그 밖의 선택 항목 (자동 추출값을 덮어씀)

| 항목 | 용도 |
|---|---|
| `date` | 기고 날짜 `"2026-12-01"` |
| `title`, `image`, `publisher` | 자동 추출이 안 되거나 틀릴 때 |
| `hidden` | `true`로 두면 목록에서 숨김 |

## 동작 방식

1. 페이지가 `/api/news`를 호출합니다.
2. API가 `news.json`의 각 URL에 접속해 `og:title`, `og:image`, `article:published_time`, 작성자 메타태그, JSON-LD를 읽습니다. 한국 언론사의 EUC-KR 인코딩도 처리합니다.
3. 결과는 기사별로 7일, 목록 전체는 30분 동안 캐시됩니다. `news.json`이 바뀌면 목록 캐시는 즉시 새로 만들어집니다.
4. 기사 정보를 강제로 다시 읽으려면 `https://gois.kr/api/news?refresh=1`에 한 번 접속하세요.

## 문제 해결

- **카드에 제목 대신 URL이 보이는 경우**: 해당 언론사가 외부 접속을 막아 정보를 못 읽은 것입니다. 그 항목에 `title`, `date`, `author`, `image`, `publisher`를 직접 적어 주세요.
- **썸네일이 안 보이는 경우**: 언론사가 외부 사이트에서 이미지를 표시하지 못하게 막은 경우입니다. 이때는 언론사 이름이 들어간 GOIS 기본 썸네일이 자동으로 표시됩니다. 원하는 이미지가 있으면 `image`에 이미지 주소를 넣으면 됩니다.
- **작성자가 기자 이름으로 나오는 경우**: `author`를 직접 지정하세요.
- 기사를 한 번에 30개 이상 추가하면 첫 방문 때 일부가 잠시 미완성으로 보일 수 있습니다. 다음 방문 때 채워집니다.

## 페이지 기능

- 최신순 기본 정렬, 그 외 오래된순·작성자순·언론사순·제목순
- 통합 검색: 제목, 요약, 작성자, 언론사, 주제, 키워드
- 작성자, 언론사, 주제 필터. 드롭다운에 건수가 표시됩니다.
- 목록형과 카드형 보기 전환, 12건씩 더 보기
- 필터 상태가 주소에 남습니다. 예: `gois.kr/news/?author=원종호`를 그대로 공유할 수 있습니다.
- KO/EN 전환 (사이트 공통 `setLang` 방식), 모바일 대응
- 로컬 파일로 열면 샘플 데이터로 미리보기가 표시됩니다. gois.kr 실서버에서는 샘플이 절대 표시되지 않습니다.
