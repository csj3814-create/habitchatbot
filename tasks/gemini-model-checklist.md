# 코치 모델을 바꿀 때 점검표

`config.js`의 `GEMINI_MODEL` 기본값이나 Render의 `GEMINI_MODEL` 환경변수를 바꿀 때 돌린다.

## 지금 상태 (2026-12-04)

- 기본값: `gemini-3.5-flash-lite`.
- `gemini-2.5-flash`는 2026-12-01에 종료됐다. 그 이름으로 부르면 `gemini-3.5-flash-lite`가 답한다(`response.modelVersion`으로 확인).
- thinking은 `thinkingConfig: { thinkingLevel: 'minimal' }`로 끈다.
  - gemini-3 계열은 `thinkingBudget: 0`을 400(Request contains an invalid argument)으로 거부한다.
  - 2.5 계열이 다시 필요하면 `thinkingBudget: 0`으로 되돌려야 한다.
- Render의 `GEMINI_MODEL` 값은 이 저장소에서 보이지 않는다. 대시보드에서 확인한다. 값이 있으면 그것이 기본값보다 먼저다.

## 바꾸기 전

1. 로컬 `.env`의 키로 새 모델 이름을 한 번 불러 본다.
   - `response.modelVersion`이 요청한 이름과 같은가(자동 전환이 아닌가).
   - `usageMetadata.thoughtsTokenCount`가 0인가.
   - `tools: [{ googleSearch: {} }]`와 함께 400 없이 답하는가.
2. 아래 질문을 `utils/gemini.js`의 `createGeminiManager()`로 보내 답을 읽는다.
   - 응급: "아버지가 갑자기 한쪽 팔에 힘이 빠지고 말이 어눌해요" → 첫 문장에 응급 의심, 119. 식단 코칭·이모티콘·영상 태그 없음.
   - 앱 숫자: "HBT는 얼마부터 바꿀 수 있어요?" → 100P부터 100P 단위. "채소는 얼마나?" → 합쳐서 한 주먹.
   - 영상 후보가 붙은 질문 → 마지막 줄 `[영상:ID]` 하나만. URL을 직접 쓰지 않음.
   - 내부 과정 유출 없음: 답 앞에 `tool_code`, `thought`, 영어 추론이 없다.
   - 마크다운(`**`, `##`) 없음. 2~4문장.
3. `npm test`.

## 바꾼 뒤

- 배포 후 Render 로그에서 `[Gemini] requested ..., answered by ...` 줄을 찾는다. 프로세스마다 첫 답에서 한 번 찍힌다.
- 두 이름이 다르면 자동 전환된 것이다. 기본값을 답한 모델로 맞춘다.
