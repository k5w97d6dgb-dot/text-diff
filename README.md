# 텍스트 비교기 · Diff Checker (`text-diff`)

두 텍스트의 차이를 줄 단위 – 글자 단위로 비교하는 100% 브라우저 로컬 처리 웹 도구입니다.
서버·백엔드·외부 라이브러리·CDN·분석 도구가 없습니다.

- 라이브(배포 후): https://k5w97d6dgb-dot.github.io/text-diff/
- 제작: 디지털 꿀팁 연구소 (Digital Tips Lab)

## 기능

- **줄 단위 Myers diff 직접 구현**: 전체 LCS 2차원 표를 만들지 않고 중간 스네이크(bisect) 분할로 O((N+M)·D) 시간·선형 메모리로 계산합니다.
- **입력 상한(칸별 기준)**: 각 입력 칸마다 **3,000줄 초과** 또는 **200,000자 초과**면 계산을 시작하지 않고 즉시 `{ error: 'TOO_LARGE', message: '입력이 너무 큽니다...' }`를 반환합니다. 두 칸 합산 최대 **6,000줄 · 400,000자**입니다. 화면에는 `role="alert"` 상자로 칸별 기준을 포함해 안내하며 탭이 멈추지 않습니다.
- **글자 단위 변경 강조**: 같은 개수로 대응하는 삭제·추가 묶음(1:1 포함)에서 `Intl.Segmenter('ko', { granularity: 'grapheme' })`로 글자를 나누고(미지원 시 코드 포인트 폴백) 글자 단위 Myers diff로 바뀐 구간만 강조합니다. `사과가 맛있다` → `사과는 맛있다` 이면 `가`↔`는`만 강조됩니다. 단일 줄 쌍의 두 줄 합이 2,000 grapheme을 넘는 긴 줄(`row.longLine` · `inlineLongLines`)은 글자 단위 강조를 생략하고 줄 전체를 변경으로 표시하며, **전체 인라인 강조 대상 합이 50,000자(`INLINE_MAX_TOTAL_CHARS`)를 넘으면** 남은 줄은 줄 단위 변경으로만 표시합니다. 두 생략을 합쳐 `inlineLimited`로 알리고 UI `#inlineLimitNote`·리포트에 사유별로 구분해 안내합니다.
- **줄바꿈 자동 정규화**: 비교 전 `\r\n`(윈도우)·`\r`(옛 맥)를 `\n`으로 바꿔 윈도우에서 붙여넣은 글도 전 줄이 변경으로 보이지 않게 합니다(`normalizeNewlines`). 줄 내용은 원문 그대로 유지합니다.
- **옵션 4종**: 공백 무시(연속 공백·탭을 1칸으로, 앞뒤 공백 제거), 빈 줄 무시, 대소문자 무시, **한글 정규화(NFC, 기본 켬)**. 맥의 NFD 한글과 윈도우의 NFC 한글을 비교할 때만 `str.normalize('NFC')`로 맞춰 비교하고 화면·저장본·복사본은 원문 그대로 유지합니다. 인라인 글자 강조에서도 정규화 키 ↔ 원문 grapheme 인덱스 매핑(`buildInlineUnits`)을 써서, 공백 무시 ON에서 접힌 공백은 변경으로 강조되지 않고 실제 의미가 바뀐 글자만 원문 위치 그대로 강조됩니다.
- **보기 모드 2종**: 나란히 보기(Side-by-side) / 합쳐 보기(Unified, 문맥 3줄 헝크).
- **차이 통계 4종**: 추가 줄 · 삭제 줄 · 변경 줄 · 동일 줄.
- **편의 기능**: 문서 예시 / JSON 예시 채우기, 두 입력 바꾸기(Swap), 전체 초기화, Unified 텍스트 복사, `.diff` 저장, `.txt` 리포트 저장, **HTML 리포트 내보내기**.
- 라이트/다크 자동(`prefers-color-scheme`) + 수동 전환, 반응형(390px 가로 넘침 0), 키보드 접근.

## 알고리즘

### 줄 단위 diff (Myers)

1. 두 입력을 줄 배열로 나누고(CRLF·CR 자동 정규화, 마지막 줄바꿈은 빈 줄로 세지 않음) 옵션에 따라 비교 키를 만듭니다.
2. `diffBlocks(a, b)`가 Myers 알고리즘의 정방향·역방향 탐색이 가운데에서 만나는 지점(`findSplit`)을 찾아 범위를 반으로 나눕니다. V 배열은 `Int32Array`로만 잡고, 전체 LCS 표(N×M)는 만들지 않습니다.
3. 같은 등호 구간 사이의 삭제·추가는 항상 `delete` 블록 → `insert` 블록 순서로 정리합니다.
4. 블록을 행(row)으로 바꿀 때 `delete` 바로 뒤의 `insert`와 줄 수가 같으면 1:1 **변경 줄**로 묶고 인라인 강조를 붙입니다. 줄 수가 다르면 겹치는 만큼만 변경 줄로 묶고 남는 줄은 삭제·추가로 셉니다.

### 글자 단위 강조 (grapheme)

- `segmentGraphemes`가 `Intl.Segmenter('ko', { granularity: 'grapheme' })`로 글자를 나눕니다. ZWJ 가족 이모지(`👨‍👩‍👧‍👦`), 국기(`🇰🇷`), 결합 문자(`e` + 악센트)가 한 글자로 묶입니다. `Intl.Segmenter`가 없으면 코드 포인트 단위 폴백을 씁니다.
- 두 줄의 grapheme 배열에 같은 `diffBlocks`를 돌려 바뀐 grapheme만 `del.seg`(옛 글자)·`ins.seg`(새 글자)로 남깁니다. 한글 정규화(NFC, 기본 켬)는 비교 키에만 적용하고 세그먼트 글자는 원문 grapheme을 그대로 출력합니다.
- 인라인 비교는 원문 grapheme을 바로 비교하지 않고 `buildInlineUnits`로 만든 정규화 키 단위(대소문자·NFC 적용, 공백 무시 ON이면 연속 공백을 키 `' '` 하나로 접고 앞뒤 공백은 키에서 제외)로 `diffBlocks`를 돌린 뒤, 바뀐 키 단위가 덮는 원문 grapheme 범위만 changed로 표시합니다. 그래서 `Hello   World x` → `hello world y`(공백·대소문자 무시 ON)에서는 남는 공백 2칸이 아니라 `x`↔`y`만 강조됩니다. 원문 텍스트는 그대로 표시됩니다.
- 아주 긴 줄(두 줄 grapheme 합이 2,000 초과)은 계산 시간을 지키기 위해 글자 단위 강조를 생략하고 줄 전체를 변경으로 표시합니다(`row.longLine` · `inlineLongLines`). 이 생략도 `inlineLimited`에 포함되어 `#inlineLimitNote`·텍스트/HTML 리포트에 긴 줄 수를 안내합니다.
- 전체 인라인 강조 대상 합이 50,000자를 넘으면 앞에서부터 50,000자까지만 인라인 강조하고 남은 변경 줄은 `row.inline = false`로 두어 줄 단위 변경(`del.seg-line`·`ins.seg-line`)으로만 표시합니다(`inlineSkipped`). 총량 상한과 긴 줄 생략이 함께 있으면 두 사유를 구분해 모두 안내합니다.

### 통계 정의

| 통계 | 뜻 |
| --- | --- |
| 추가 | 원본에 대응하는 줄 없이 새로 생긴 줄 |
| 삭제 | 수정본에 대응하는 줄 없이 사라진 줄 |
| 변경 | 같은 자리에서 줄 수가 같은 삭제·추가 묶음이 1:1로 대응한 줄 |
| 동일 | 양쪽에 똑같이 남은 줄 |

줄 번호는 비교 대상 기준 1부터 매기며, 빈 줄 무시를 켜면 빈 줄을 뺀 나머지 줄 기준으로 다시 매깁니다.

## 내보내기 형식

- **Unified 복사 / `.diff`**: `--- 원본` · `+++ 수정본` 머리말과 문맥 3줄짜리 `@@ -a,b +c,d @@` 헝크. 연속된 변경 줄 묶음은 표준처럼 삭제(`-`)를 먼저, 추가(`+`)를 나중에 둡니다.
- **`.txt`**: 제목·생성 시각·이름·옵션·통계 요약 + Unified diff.
- **HTML 리포트**: 자체 포함 CSS 한 파일. 모든 사용자 텍스트·이름·제목에서 `&`, `<`, `>`, `"`, `'` 다섯 글자를 `&amp;`, `&lt;`, `&gt;`, `&#34;`, `&#39;`로 이스케이프한 뒤 조립하며, 스크립트·외부 리소스가 없습니다.

## 보안·개인정보

- 화면 렌더링은 `document.createElement` + `textContent` + `appendChild`만 사용합니다. HTML 마크업 문자열을 DOM에 주입하는 API를 쓰지 않습니다.
- HTML 리포트는 문자열 조립 전에 모든 사용자 입력을 완전 이스케이프합니다(`escapeHtml`).
- 서버 전송·`fetch`·CDN·iframe·분석 도구·쿠키·브라우저 저장소 0건. 페이지를 새로 고치면 입력과 결과가 사라집니다.
- 저장소·페이지·커밋 어디에도 개인 식별 정보를 넣지 않았습니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 페이지 본문·SEO 메타·JSON-LD(`WebApplication` 1블록만, `FAQPage` 없음) |
| `style.css` | 디자인 시스템, 라이트/다크 자동, 반응형(diff 표 포함) |
| `calc.js` | `TextDiffCore` — 순수 diff·인라인·내보내기 로직 (DOM 의존 0) |
| `app.js` | 화면(DOM) 코드 — `calc.js`를 불러 씀 |
| `tests/text-diff.test.mjs` | `node --test` 단위 테스트 40개 |
| `tests/dom-smoke.mjs` | 가짜 DOM 스모크 테스트 109항목 (Node만으로 실행) |
| `tools/make_og.py` | 공유 이미지(1200×630) 생성 |
| `tools/measure_body.py` | 본문 텍스트 분량 실측(2,000자 기준) |
| `tools/static_check.py` | 정적 검사(태그·id·이스케이프·개인정보·카드 링크 등) |
| `og-image.png` | 공유 미리보기 이미지 (1200×630) |
| `robots.txt` / `sitemap.xml` | 검색 엔진용 |
| `README.md` | 이 문서 |

## 테스트

외부 의존성 없이 Node 내장 테스트 러너로 실행합니다(Node 22 기준).

```bash
cd projects/text-diff
node --test tests/text-diff.test.mjs   # 단위 테스트 40개
node tests/dom-smoke.mjs               # 가짜 DOM 스모크 109항목
python3 tools/measure_body.py          # 본문 글자 수 실측
python3 tools/static_check.py          # 정적 검사
```

- 단위 테스트는 빈 입력·동일 입력·추가·삭제·치환, 한글 조사 1자 강조(`가`↔`는`), 이모지 ZWJ·결합 문자 grapheme, 옵션 4종, `<script>alert(1)</script>` HTML 이스케이프, 3,001줄·200,001자 상한 차단(칸별 기준 문구 포함), 무작위 150쌍의 Myers 최소성(LCS 기준 대조), 2,000줄 5% 변경 성능 벤치마크, **CRLF↔LF 동일 처리**, **한글 NFC/NFD(옵션 ON=동일 · OFF=다름)**, **인라인 강조 총량 상한 50,000자**, **무시 옵션 ON에서 원문 유지·강조 위치 일치**, **최악 grapheme 1줄(1,000+1,000=2,000자 전부 다름) 실행 시간**, **긴 줄(`row.longLine`) `inlineLimited`·안내 문구(#1037)**, **공백 무시 ON 접힌 공백 비강조(#1038)**를 확인합니다.
- DOM 스모크는 `index.html`의 id 요소를 가짜 DOM으로 만들어 초기 렌더·인라인 강조·보기 전환·옵션 4종(NFC 기본 켬 포함)·상한 `role="alert"`·인라인 상한 안내 `#inlineLimitNote`(총량 상한·긴 줄 둘 다)·복사·`.diff`/`.txt`/HTML 저장·주입 시도 이스케이프를 확인합니다.
- 실제 브라우저(Playwright Chromium)에서 화면 렌더·390px 가로 넘침 0·콘솔 오류 0을 별도로 확인했습니다.

## 셋톡 팀 사전검수 반영 기록 (2026-12-26)

- 셋톡 `#1031`–`#1033` 조건을 반영했습니다: 인라인 강조 총량 상한 50,000자, CRLF→LF 정규화, 한글 NFC/NFD 정규화 옵션(기본 켬) + FAQ, 입력 상한 칸별 기준 문구, 무시 옵션 ON 강조 위치 테스트, 최악 grapheme 1줄 실측.
- GitHub `k5w97d6dgb-dot/text-diff` 공개 배포 및 허브(`13가지`→`14가지`, 카드 14개, `sitemap.xml` 15 URL)·기존 13개 도구 `.more-tools`·프로필 README 동기화를 마쳤습니다.

## 셋톡 팀 지적 수정 기록 (2026-12-27)

- `#1037`(부이) — 두 줄 합 2,000 grapheme 초과 긴 줄(`row.longLine`)에서 `inlineLimited`가 false로 남아 `#inlineLimitNote` 안내가 뜨지 않던 문제: `inlineLongLines`를 세어 `inlineLimited`에 포함하고, `inlineLimitReasons`로 총량 상한(50,000자) 초과와 긴 줄 생략을 구분해 UI·텍스트/HTML 리포트에 안내합니다.
- `#1038`(키링) — 공백 무시 ON에서 접힌 원문 공백이 변경으로 강조되던 문제: 정규화 키 단위 ↔ 원문 grapheme 인덱스 매핑(`buildInlineUnits`)을 추가해 `Hello   World x` → `hello world y`에서 `x`↔`y`만 강조하고 접힌 공백은 강조하지 않습니다. 원문 텍스트는 그대로 표시합니다.
- 회귀 테스트 2건을 추가했습니다(`단위 38→40개`, `DOM 스모크 102→109항목`).
