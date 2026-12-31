# 2026-08-15 모델 내부 스캐폴딩이 단톡방에 노출되던 문제
> Status: Completed

## 증상

회원 질문에 답할 때 답변 앞에 이런 게 그대로 붙어 나갔다. 200명이 있는 방에서.

```
tool_code
print(google_search.search(queries=['버터 건강 영향', ...]))
thought
The user is asking whether they should avoid butter...
```

## 원인

`gemini-2.5-flash`는 thinking이 기본 활성이고, 그 사고 과정이 별도 필드가 아니라
**본문 텍스트 앞에 붙어서** 오는 경우가 있었다. 챗봇은 `response.text()`를 그대로
방에 올렸다.

**재현이 안 됐다.** 같은 질문으로 6번 호출해도 전부 깨끗했다. 그래서 정규식으로
때려잡기 전에 원천 차단이 가능한지부터 확인했다.

## 조치 (3계층)

1. **원천** — `generationConfig.thinkingConfig.thinkingBudget = 0`.
   구형 SDK가 모르는 필드를 조용히 버릴 수 있어서 실제로 먹는지 측정했다:
   `thoughtsTokenCount` **260 → 없음**. thinking이 없으면 유출될 thought도 없다.
   이 봇은 2~4문장 코칭을 하므로 사고 과정이 필요한 작업도 아니다.

2. **경계** — `sanitizeModelText()`를 `utils/gemini.js`에 추가하고
   `response.text()`를 읽는 4곳 전부에 적용
   (`routes/kakao.js` 2곳, `routes/messengerbot.js`, `commands/categoryHabits.js`).
   **맨 앞이 마커로 시작할 때만** 동작하므로 정상 답변은 다시 쓰지 않는다.

3. **프롬프트** — 내부 과정 출력 금지 + "해빛스쿨은 실제 서비스" 명시.
   유출된 thought 중 하나가 해빛스쿨을 `a fictional entity for this persona`로
   판단하고 있었고, 그 탓에 실제로 틀린 답을 만들고 있었다.

## Review

- `test/gemini-sanitize.test.js` 신설. **단톡방에서 실제로 유출된 문자열**을 그대로
  넣어 검증한다. 내가 지어낸 예시가 아니다.
- 작업 중 ``를 넣다가 파일에 **백스페이스 문자(0x08)**가 들어가 정규식이 조용히
  매칭에 실패했다. 테스트가 없었으면 "고쳤다"고 배포하고 아무것도 안 고쳐졌을 것이다.
- 검증: `npm test` 115 통과 / 0 실패, 실 API 4/4 깨끗(전부 `thoughtsTokenCount` 없음),
  배포 후 프로덕션 `/api/chat` 실측 2건 정상.

---

# 2026-08-15 단톡방 계정 연결 (`!연결 <코드>`)
> Status: Completed

## Tasks
- [x] 단톡방에서 `!연결 <코드>` / `!등록 <코드>` 수신
- [x] 만료 / 없는 코드 / 이미 연결됨을 각각 다른 안내로 구분
- [x] 대화명이 안정 식별자가 아니라는 전제로 충돌·이름변경 처리
- [x] 30일 보관 삭제 구현, 단톡방 경로의 습관 키워드 저장 제거
- [x] 방 필터 제거 및 운영 약속 문서화
- [x] 회귀 테스트 + 종단 검증

## 방 필터를 제거한 이유

원래 계획은 방 이름 허용목록(fail-closed)이었고 실제로 구현·검증까지 했지만,
**운영 로그를 보니 성립하지 않는 설계였습니다.**

MessengerBot R v0.7.29a가 넘기는 `room`은 안드로이드 알림 제목이고, 운영 오픈채팅에서는
그게 말한 사람의 대화명입니다. 한 방에서 5명이 말한 로그에 `room`이 릴리 / Lemon /
아버지 / 최석재… 로 갈렸습니다(그중 Lemon의 메세지는 "저에게 개톡주세요"라 명백히
단톡방 발언). `isGroupChat`도 오픈채팅에서 false로 오고, 이 버전엔 `BotManager`/`Event`
API가 없어 `channelId`도 없습니다(`ReferenceError: "BotManager" is not defined`).

즉 이 플랫폼 버전에서는 방을 식별할 수단이 하나도 없습니다. 사용자 결정에 따라 방 필터를
들어내고, **해빛스쿨은 `!` / 해피닥터는 `~`** 라는 운영 약속에 의존하기로 했습니다.

기존 스크립트의 `GROUP_ROOM_NAME`은 선언만 있고 한 번도 참조되지 않던 죽은 상수라
필터가 있는 것처럼 보이게 만들었습니다. 혼동을 없애려고 삭제했습니다.

## 남아 있는 위험 (수용됨)

- 다른 방에서 `!오늘` 등 공개 조회 명령이 동작합니다. `handleToday`는 매핑을 확인하지
  않으므로 해빛스쿨 기록이 다른 방에 표시될 수 있습니다.
- 다른 방에서 `!연결 <코드>`도 기술적으로 동작합니다. 코드가 신원을 증명하므로
  (앱 발급, 10분, 1회용) 실제 탈취에는 코드 자체를 봐야 합니다.

## Review

- `modules/chatLink.js` — "대화명이 유일 키"라는 가정을 가두는 단일 경계.
  `linkByCode` / `resolveLinkedAccount` / `buildUnlinkedMessage`.
- `consumeChatbotLinkCode`가 `{ok:true,user}` 또는 `{ok:false,reason}`을 반환.
  `not_found` / `expired` / `unavailable`을 구분합니다.
- 충돌 처리: 이미 연결된 대화명은 **코드를 소비하지 않고 거부**. 같은 앱 계정이 다른
  대화명에 있으면 연결을 **옮기고** 옛 매핑을 삭제(`previousIdentityKey` 기록).
- `registerUser`가 `linkedDisplayName` / `linkedAt` / `linkSource`를 저장.
- 인자 없는 `!연결`은 매직링크를 내보내지 않습니다. 방에 링크를 뿌리면 누구나 눌러
  발화자 대화명에 자기 계정을 붙일 수 있습니다.
- `commands/groupLink.js`가 단톡방 전용 문구를 1:1 문구와 분리합니다(1:1 쪽은 연결
  이메일을 출력하므로 그대로 쓰면 방에 노출됩니다).
- 연결 명령 인자는 로그에 `<redacted>`.
- 단톡방 경로의 `checkAndLogHabits` 제거. `!기록수`가 그 데이터의 유일한 독자여서 함께
  제거했고, `db`/`checkAndLogHabits`는 라우터 의존성에서 빠졌습니다.
- `modules/retention.js` + `index.js` 일일 잡. 미연결 `messengerbot:` 키와 만료된
  connect 토큰만 대상. 건수만 로그하고 대화명은 남기지 않습니다.

## 검증
- `npm test` 109 통과 / 0 실패
- 변경 파일 `node --check`
- 종단 검증 28/28: 실제 라우터 → 실제 커맨드 → 실제 매핑 저장까지, Firestore와 RTDB만
  대체. 앱이 쓰는 실제 `Timestamp.fromDate(...)` 형태로 만료/유효 코드를 넣었고,
  이름변경 이동·중복 거부·해제·`!등록` 별칭·방 무관 동작·보관 삭제까지 포함.

---

# 2026-08-15 `!공유`를 앱 갤러리 카드로 넘기고 서버 렌더러 제거
> Status: Completed

## 배경

챗봇이 자체 PNG를 렌더해 명령이 입력된 방에 이미지 URL을 올리던 방식이었다. 앱 갤러리
카드가 그보다 좋아졌다 — 회원이 템플릿과 대표 사진을 고르고, 완성된 이미지를 플랫폼
공유 시트로 넘겨 **원하는 아무 방이나 인스타에** 보낼 수 있다.

렌더러를 하나 더 유지한 대가:
- 카드 디자인이 앱과 따로 놀아 같이 바꿀 수 없음
- 이미지 토큰이 5분 만료라 나중에 다시 열면 죽은 링크
- 무료 인스턴스가 식어 있으면 그림 자체가 실패

## Tasks
- [x] `!공유`가 앱 갤러리 공유 카드 링크를 반환하도록 변경
- [x] 앱에 `focus=share` 딥링크 추가 (habitschool 저장소)
- [x] 카카오 1:1의 `!연결 <코드>` 누락 경로 수정
- [x] 참조가 사라진 서버 렌더러 일괄 제거
- [x] 남은 `share_card_tokens`를 보관 삭제 잡 대상에 추가

## 제거한 것

`utils/shareCardRenderer.js`, `test/share-card-renderer.test.js`,
`GET /api/share-card/:token.png`, `appFirebase`의 `getShareCardPayload` ·
`createShareCardToken` · `consumeShareCardToken` · `generateShareCardToken` ·
`SHARE_CARD_TOKEN_TTL_MS`, `kakaoTemplate`의 share 빌더 3개와 관련 테스트.

**남긴 것**: `sharp` · `fontkit` · Noto CJK 폰트는 `utils/haebitVideoRenderer.js`가
그대로 쓴다. `buildShareCardPayloadFromRecord`도 해빛 공유 페이지가 계속 쓴다.
지우기 전에 전수 검사로 확인했다.

RTDB `share_card_tokens`는 새로 생기지 않지만 기존 항목이 남아 있어,
`modules/retention.js`가 `chatbot_connect_tokens`와 같은 방식으로 만료분을 걷어낸다.

## 검증
- `npm test` 109 통과 / 0 실패
- 변경 파일 `node --check`
- 부팅 검사 13/13: 모든 모듈 로드, 라우터 2개 실제 구성, 삭제된 심볼이 export에서
  사라졌는지, 해빛 영상이 쓰는 export와 `sharp`/`fontkit`은 살아 있는지 확인

---

# 2026-08-15 링크 코드 만료 판정 버그 + 콜드 스타트 타임아웃
> Status: Completed

## Tasks
- [x] `chatbotLinkCodeExpiresAt`가 Firestore Timestamp라서 `new Date()` 파싱이 깨지던 문제 수정
- [x] 폰 스크립트 서버 타임아웃 15초 → 60초
- [x] 회귀 테스트 추가 후 전체 검증

## 배경

앱(`habitschool/functions/runtime.js:4835`)은 연결 코드 만료 시각을
`admin.firestore.Timestamp.fromDate(...)`로 씁니다. 그런데 이 저장소는
`new Date(expiresAt)`로 읽고 있었고, Timestamp 객체를 `new Date()`에 넣으면
Invalid Date가 나옵니다. 그래서 **방금 만든 유효한 코드도 전부 만료로 판정**됐고,
`!등록 <코드>`는 처음부터 한 번도 성공한 적이 없습니다. 오류 메시지가
"코드를 확인하지 못했어요"라는 일반 문구여서 원인이 드러나지 않았습니다.

타임아웃 쪽은 별개입니다. Render 유휴 인스턴스가 깨어나는 데 50초 이상 걸리는데
스크립트 타임아웃이 15초여서, 콜드 스타트마다 `SocketTimeoutException`으로 실패했습니다.
KST 01–07시에는 self-ping과 GitHub Actions keepalive가 둘 다 쉬기 때문에
그 시간대 테스트는 거의 항상 실패합니다.

## Review

- `modules/appFirebase.js`에 `toEpochMs()` 추가. Firestore `Timestamp`, 직렬화된
  `{seconds, nanoseconds}`, `Date`, epoch 숫자, ISO 문자열을 모두 받고 그 외에는 NaN.
  `consumeChatbotLinkCode`가 이걸 쓰도록 변경. 반환 계약은 그대로(사용자 객체 또는 null).
- `messengerbot_script.js`에 `SERVER_TIMEOUT_MS = 60000` 추가하고 하드코딩된 15000 대체.
- `test/link-code-expiry.test.js` 신설. **깨진 파싱(`new Date(timestamp)`가 NaN)을
  전제 조건으로 단언**하므로 조용히 회귀할 수 없습니다.
- `test/messengerbot-script.test.js`에 타임아웃 60초 이상 단언 추가.
- 검증: `npm test` 83 통과 / 0 실패(기존 77), 변경 파일 `node --check`,
  앱이 쓰는 실제 Timestamp 형태로 `consumeChatbotLinkCode` 직접 구동 7/7 통과.

## 배포 후 확인
- 카카오 1:1에서 앱 코드 발급 → `!등록 <코드>` → 연결 완료 문구가 나오는지
- 폰 스크립트 교체 필요(타임아웃은 폰에 있음)
- 새벽 01–07시 테스트는 keepalive가 쉬는 시간이라 여전히 느립니다. 낮에 확인하세요.

---

# 작업 로그 — 2026-03-23

## 완료된 작업

### PR #6 — 신규 멤버 온보딩 시스템
- [x] 단톡방 입장 시스템 메시지 감지 (`들어왔습니다` / `초대했습니다`)
- [x] 자동 환영 메시지 전송 (API 비용 0, 클라이언트 직접 reply)
- [x] 10초 후 자기소개 유도 메시지 (Java Thread)
- [x] `!안내` 명령어 추가 (`commands/guide.js`)
- [x] `routes/messengerbot.js`에 `!안내` 라우트 + 미등록 유저 AI 힌트
- [x] Merge conflict 해결 (rebase → `--theirs`/`--ours` 수정)

### PR #7 — index.js 모듈화 복원 + API 키 인증
- [x] PR #6에서 실수로 들어간 모놀리식 index.js → 모듈화 복원 (114줄)
- [x] `utils/apiKeyAuth.js` 신설 — `x-api-key` 헤더 검증 미들웨어
- [x] `routes/messengerbot.js`에 apiKeyAuth 적용
- [x] `messengerbot_script.js`에 `x-api-key` 헤더 추가
- [x] `modules/habitCheckers.js` 추가 — KST 날짜 유틸 포함

### 브랜치 / 동기화
- [x] 루트 폴더 origin/main 동기화 (14커밋 fast-forward)
- [x] 로컬 WIP stash 보관
- [x] 모든 머지된 브랜치 삭제 (로컬 + 원격)
  - `claude/mystifying-ramanujan`
  - `claude/tender-nobel`
  - `feat/messengerbot-api-key-auth`
- [x] Worktree 정리

## 현재 상태
- `main` 브랜치 = 최신 (c4b0be1)
- 활성 브랜치: `main` 하나만
- 미완료 stash: `WIP: rate-limit + API키 인증 + habitCheckers + session TTL 개선`
  → 대부분 PR #7에서 반영됨, 나머지는 추후 검토

---

# 작업 로그 — 2026-03-24

## 완료된 작업

### 핫픽스 — !안내 메세지 gmail.com 링크 제거
- [x] `commands/guide.js` 14번째 줄: `이메일@gmail.com` → `구글 이메일` 변경
  - 메신저봇이 `@gmail.com` 문자열을 이메일로 인식해 하단에 링크를 자동 추가하는 현상 방지
- [x] 커밋 `c4b0be1` → `origin/main` 푸시 완료
- `messengerbot_script.js` 변경 없음 (환영 메세지에 gmail.com 형식 없음, 정상)

---

# 작업 로그 — 2026-03-26

## 완료된 작업

### 신규 멤버 온보딩 디버깅 — 오픈채팅봇 트리거 방식으로 변경
- [x] 원인 진단: 오픈채팅방에서 "OOO님이 들어왔습니다" 시스템 메세지가 메신저봇R에 수신 안 됨
- [x] 대안 채택: 카카오 오픈채팅봇(sender="오픈채팅봇") 환영 메세지를 트리거로 사용
- [x] `GROUP_ROOM_NAME`: `"해빛스쿨 - 습관을 바꿔라 (Dr.최석재와 함께)"` → `"최석재"` (실제 방 식별 이름)
- [x] 신규 멤버 감지 조건 변경: `msg.indexOf("들어왔습니다")` → `sender === "오픈채팅봇"`
- [x] 환영 메세지 제거 (오픈채팅봇이 이미 처리), 10초 후 자기소개 유도만 남김
- [x] 추가 수정: `isGroupChat &&` 조건 제거 — 오픈채팅봇 메세지가 `isGroupChat=false`로 수신됨
- [x] 커밋 `0d58f66`, `f8c2b10` → `origin/main` 푸시 완료

### 미해결
- [x] 하루 4회 브로드캐스트 운영 방향 확정
  - 현재 이 저장소 기준 자동 아침/점심/저녁/밤 브로드캐스트 기능은 제거됨 (`README.md`와 구현 현황 확인).
  - 결정: 이 저장소에서는 브로드캐스트를 다시 구현하지 않고, 카카오 오픈채팅봇 예약 메시지 + `!오늘` 자동 응답 흐름으로 운영한다.
  - 운영 메모: 환영 메시지는 오픈채팅봇의 실제 환영 문구에만 반응하고, 밤 예약 메시지는 첫 줄 `!오늘`로 통계를 띄운다.

## 현재 상태
- `main` 브랜치 = 최신 (`f8c2b10`)
- 앱 스크립트 교체 후 테스트 중 (자기소개 유도 메세지 동작 확인 필요)
# 2026-04-04 Chatbot Friend Flow Polish
> Status: Completed

## Tasks
- [x] Remove chatbot-wide friend count limit from `!친구`
- [x] Add minimal command tests for `!등록` and `!친구`
- [x] Run syntax checks and `npm test`

## Review
- `commands/addFriend.js` no longer blocks requests based on total friend count and now reports current friend count without a `/3` style cap.
- Added `test/commands.test.js` and switched `package.json` to `node --test`.
- Verification passed: `node --check commands/addFriend.js`, `node --check commands/register.js`, `node --check test/commands.test.js`, `npm test`.

# 2026-04-05 Chatbot Share Command
> Status: Completed

## Tasks
- [x] Add `!공유` command flow with account mapping and shareable-log lookup
- [x] Render a share-card PNG and expose it through a short-lived token route
- [x] Connect Kakao/MessengerBot responses and add minimal tests

## Review
- Added `commands/share.js`, `utils/shareCardRenderer.js`, and `GET /api/share-card/:token.png` so chatbot users can generate a tokenized share-card image from their latest shareable log.
- Extended `modules/appFirebase.js` with share payload, privacy-rule, and token helpers aligned to the Habits School app guide.
- Connected `!공유` in both `routes/kakao.js` and `routes/messengerbot.js`, and updated `utils/kakaoTemplate.js` plus `commands/guide.js` for discovery.
- Verification passed: `node --check index.js`, `node --check modules/appFirebase.js`, `node --check routes/kakao.js`, `node --check routes/messengerbot.js`, `node --check utils/kakaoTemplate.js`, `node --check utils/shareCardRenderer.js`, `node --check commands/share.js`, `node --check commands/guide.js`, `node --check test/commands.test.js`, `npm test`, and a sample `renderShareCardPng()` execution returning a valid PNG buffer.

# 2026-04-05 Chatbot Magic-Link Connect Flow
> Status: Completed

## Tasks
- [x] Add `!연결` command for Kakao-first account linking
- [x] Add chatbot connect token APIs for the Habits School app
- [x] Write handoff documentation for the app repo and re-run verification

## Review
- Added `commands/connect.js` and `modules/chatbotConnect.js` so `!연결` now issues a short-lived app deep link instead of forcing copy/paste.
- Added `GET /api/chatbot-connect/:token` and `POST /api/chatbot-connect/complete` in `index.js`, including CORS for the Habits School web app and Firebase ID-token verification.
- Updated help/register messaging so `!연결` is the default path and `!등록 코드` remains as fallback only.
- Wrote the app-side implementation guide at `C:\SJ\antigravity\habitschool\tasks\해빛코치_매직링크_계정연결_가이드.md`.
- Verification passed: `node --check index.js`, `node --check modules/chatbotConnect.js`, `node --check modules/appFirebase.js`, `node --check commands/connect.js`, `node --check commands/register.js`, `node --check commands/guide.js`, `node --check routes/kakao.js`, `node --check routes/messengerbot.js`, `node --check utils/kakaoTemplate.js`, `node --check test/commands.test.js`, `npm test`.
# 2026-04-05 Invite Link Friend UX
> Status: Completed

## Tasks
- [x] Make `!내코드` return the full invite link plus fallback friend code
- [x] Reframe `!친구` as the manual fallback while keeping the 3-day pending request flow
- [x] Write the Habits School app handoff doc for `?ref=` signup-plus-friend behavior
- [x] Re-run syntax checks and command tests

## Review
- Rewrote `commands/addFriend.js` so the primary social CTA is now the invite link `https://habitschool.web.app/?ref=<code>`, while `!친구 코드` stays available as the manual fallback.
- Updated `commands/guide.js` so onboarding/help text points users to `!내코드` for sharing and explains the invite-link-first flow.
- Added `C:\SJ\antigravity\habitschool\tasks\초대링크_추천_친구연결_가이드.md` with exact app-side rules for 신규 회원 추천+친구 연결 and 기존 회원 친구 연결 only.
- Verification passed: `node --check commands/addFriend.js`, `node --check commands/guide.js`, `node --check test/commands.test.js`, `npm test`.
# 2026-04-07 Group Chat Connect Guard
> Status: Completed

## Tasks
- [x] Confirm how `!연결` is exposed in shared MessengerBot rooms
- [x] Block `!연결` and `!등록` in group chats so auth links/codes are never posted there
- [x] Update onboarding copy to emphasize 1:1-only account linking
- [x] Re-run syntax checks and tests

## Review
- Rewrote `routes/messengerbot.js` so shared rooms immediately return a direct-chat-only warning for `!연결` and `!등록`, while keeping the rest of the command flow unchanged.
- Rewrote `commands/connect.js` and `commands/guide.js` with explicit 1:1 security guidance and a reusable `buildDirectChatOnlyMessage()` helper.
- Expanded `test/commands.test.js` with a dedicated assertion for the direct-chat-only warning.
- Verification passed: `node --check commands/connect.js`, `node --check commands/guide.js`, `node --check routes/messengerbot.js`, `node --check test/commands.test.js`, `npm test`.

# 2026-04-07 Open Chat 1:1 Guidance
> Status: Completed

## Tasks
- [x] Re-check the shared-room connect guard and confirm it did not yet tell users how to reach the private 1:1 window
- [x] Update the direct-chat-only warning and onboarding copy with concrete Kakao navigation steps
- [x] Re-run syntax checks and command tests

## Review
- Updated `commands/connect.js` so the shared-room warning now tells users to open KakaoTalk home, search for `해빛코치`, start a 1:1 chat, and then run `!연결`.
- Updated `commands/guide.js` so onboarding and app help use the same concrete 1:1 navigation instead of only saying "use 1:1."
- Verification passed: `node --check commands/connect.js`, `node --check commands/guide.js`, `node --check test/commands.test.js`, `npm test`.

# 2026-04-07 Direct Kakao 1:1 Link
> Status: Completed

## Tasks
- [x] Find the actual �غ���ġ Kakao channel URL already used by the product
- [x] Replace search-based 1:1 guidance with the direct channel chat link
- [x] Re-run syntax checks and command tests

## Review
- Confirmed the app already links to `https://pf.kakao.com/_QDZZX` in `C:\SJ\antigravity\habitschool\index.html`, and verified that `https://pf.kakao.com/_QDZZX/chat` responds.
- Updated `commands/connect.js`, `commands/guide.js`, and `commands/register.js` to point users to the direct 1:1 link instead of telling them to search manually.
- Verification passed: `node --check config.js`, `node --check commands/connect.js`, `node --check commands/guide.js`, `node --check commands/register.js`, `npm test`.

# 2026-04-07 MessengerBot Connect Lockdown
> Status: Completed

## Tasks
- [x] Confirm why open-chat `!����` still emitted a magic link after the first guard change
- [x] Change MessengerBot so `!����` and `!���` always return direct 1:1 guidance instead of account-link payloads
- [x] Add a route-level test proving the block still applies when `isGroupChat=false`

## Review
- Rewrote `routes/messengerbot.js` so MessengerBot never handles account linking directly and always responds with `buildDirectChatOnlyMessage()` for `!����` and `!���`.
- Added `test/messengerbot-route.test.js` to verify that both commands are blocked even when the incoming payload says `isGroupChat: false`.
- Verification passed: `node --check routes/messengerbot.js`, `node --check test/messengerbot-route.test.js`, `npm test`.

# 2026-04-07 Connect Warning Copy Trim
> Status: Completed

## Tasks
- [x] Trim the direct-chat warning down to the exact user-requested copy
- [x] Update the connect warning test to match the shorter copy
- [x] Re-run syntax checks and tests

## Review
- Reduced `buildDirectChatOnlyMessage()` to the exact three-part warning the user requested: short block notice, direct 1:1 link, and `!����` instruction only.
- Updated `test/commands.test.js` so the warning must include the direct Kakao link and must not mention `!���`.
- Verification passed: `node --check commands/connect.js`, `node --check test/commands.test.js`, `npm test`.
# 2026-04-07 App Entry URL In Help Copy
> Status: Completed

## Tasks
- [x] Review existing `!앱` / `!도움말` copy and the project lessons for messaging constraints
- [x] Rewrite `commands/guide.js` so the help copy says the Habits School app is a web app at `https://habitschool.web.app`
- [x] Keep the guide/app messages shorter and more skimmable for KakaoTalk
- [x] Add or update tests for the new help copy
- [x] Re-run syntax checks and tests

## Review
- Rewrote `commands/guide.js` so both `!도움말` and `!앱` now start with the Habits School web-app entry URL `https://habitschool.web.app`, tell users to log in there first, and keep the connect flow to a short `1:1 -> !연결` path.
- Trimmed the copy so KakaoTalk shows only the core steps and the most-used commands instead of long explanatory paragraphs.
- Added guide-copy assertions to `test/commands.test.js`.
- Verification passed: `node --check commands/guide.js`, `node --check test/commands.test.js`, `npm test`.
# 2026-04-07 Fast Help Command Path
> Status: Completed

## Tasks
- [x] Reproduce why `!앱` / `!도움말` felt slow on the Kakao route
- [x] Move fixed-command handling ahead of habit logging and Gemini session setup
- [x] Add an explicit Kakao `!앱` command route
- [x] Add a route test proving help commands do not call logging or Gemini
- [x] Re-run syntax checks and tests

## Review
- Found two root causes in `routes/kakao.js`: the route awaited `checkAndLogHabits()` before command dispatch, and `!앱` had no explicit Kakao handler so it could fall through to Gemini.
- Updated `routes/kakao.js` so fixed commands like `!앱`, `!안내`, `!가이드`, and `!도움말` return before any habit logging or Gemini session creation.
- Added `test/kakao-route.test.js` to lock in the fast path and ensure those commands never touch logging or model code.
- Verification passed: `node --check routes/kakao.js`, `node --check test/kakao-route.test.js`, `npm test`.
# 2026-04-07 Scheduled Render Keepalive
> Status: Completed

## Tasks
- [x] Confirm the remaining `!앱` / `!도움말` delay was cold-start latency, not command routing
- [x] Add a scheduled external ping that runs every 14 minutes and skips KST dawn hours
- [x] Make in-process self-ping follow the same KST sleep window
- [x] Add unit tests for the KST sleep-window logic
- [x] Re-run syntax checks and tests

## Review
- Measured the live service and confirmed the pattern was cold start: first request was slow, then warm requests returned in under 200ms.
- Added `.github/workflows/render-keepalive.yml` to ping Render every 14 minutes and skip the default KST sleep window of 01:00-07:00.
- Added `utils/selfPingWindow.js` and updated `index.js` / `config.js` so in-process self-ping also sleeps during the same KST hours.
- Verification passed: `node --check index.js`, `node --check config.js`, `node --check test/self-ping-window.test.js`, `npm test`.
# 2026-04-08 Kakao App Card And Help Quick Replies
> Status: Completed

## Tasks
- [x] Review current Kakao `!앱` / `!도움말` response flow and tests
- [x] Add a Kakao app-card response with direct web-app CTA and follow-up action buttons
- [x] Strengthen Kakao help quick replies for the most common next taps
- [x] Update route tests to lock in the new response shape
- [x] Re-run syntax checks and tests

## Review
- Added Kakao-only response builders so `!앱` now returns a basic card centered on app usage with `앱 열기` and `갤러리 보기` buttons.
- Switched Kakao `!도움말` / `!안내` / `!가이드` aliases to a guide response with action-first quick replies: `!앱`, `!연결`, `!오늘`, `!내습관`.
- Added `test/kakao-template.test.js` and updated `test/kakao-route.test.js` to lock in the new response shape.
- Verification passed: `node --check utils/kakaoTemplate.js`, `node --check routes/kakao.js`, `node --check test/kakao-route.test.js`, `node --check test/kakao-template.test.js`, `npm test`.
# 2026-04-08 Keepalive Cadence Buffer
> Status: Completed

## Tasks
- [x] Verify the latest deployment state and live `!앱` response shape
- [x] Check the recent keepalive workflow run history for missed margins
- [x] Reduce keepalive cadence from 14 minutes to 10 minutes to absorb scheduler drift
- [x] Re-run validation and tests

## Review
- Verified the latest Kakao `!앱` deployment is live and currently returns the app card.
- Found that recent GitHub scheduled runs had large gaps, so a 14-minute cadence was too close to Render's 15-minute idle cutoff.
- Updated `.github/workflows/render-keepalive.yml` to `*/10 * * * *` and changed the in-process default in `config.js` to 10 minutes as well.
- Verification passed: `node --check config.js`, `npm test`.
# 2026-04-08 App Guidance Focus Shift
> Status: Completed

## Tasks
- [x] Confirm the current `!앱` / `!도움말` copy over-emphasizes 1:1 connection
- [x] Rewrite app/help guidance so the main message is how to use the Habits School web app
- [x] Replace Kakao `!앱` card actions to focus on app usage instead of 1:1 connection
- [x] Update tests for the new copy and response shape
- [x] Re-run tests and deploy

## Review
- Re-focused `!앱` / `!도움말` copy so the primary message is the Habits School web app flow, while 1:1 linking stays secondary and task-specific.
- Updated the Kakao `!앱` card follow-up action away from 1:1 linking and toward app usage, which matches the later live response with `앱 열기` and `갤러리 보기`.
- Verification was captured in the 2026-04-09 closeout: the revised guide copy shipped, the live Kakao response was checked, and the app card buttons were confirmed.
# 2026-04-09 Session Closeout
> Status: Completed

## Completed Today
- [x] Deployed Kakao `!앱` app-card response and fixed the default-argument runtime bug
- [x] Deployed Kakao `!도움말` quick replies and verified the live response shape
- [x] Tightened Render keepalive from 14 minutes to 10 minutes to reduce cold-start risk
- [x] Refocused `!앱` / `!도움말` guidance on Habits School web-app usage instead of 1:1 linking
- [x] Verified the live Kakao `!앱` response shows `앱 열기` and `갤러리 보기` buttons

## Notes
- Kakao skill now uses the web-app-first guidance and card UI.
- MessengerBot remains text-only by design; it does not render Kakao basic cards.
- Left unrelated local changes in `README.md`, `messengerbot_script.js`, and `AGENTS.md` untouched.

# 2026-04-09 Task Log Cleanup And Next Actions
> Status: Completed

## Tasks
- [x] Reconcile stale 2026-04-08 checklist items with the 2026-04-09 closeout
- [x] Reclassify the old MessengerBot broadcast item as an operations/platform decision instead of an in-repo implementation task
- [x] Choose the broadcast path: keep it removed in-repo and operate through 카카오 예약 메시지 + `!오늘`
- [x] Close the item without new implementation because the chosen path is operational, not code-based

## Review
- Confirmed `README.md` already states that automatic morning/lunch/dinner/night broadcasts were removed from this repository.
- Confirmed there is no active in-repo broadcast scheduler code left to finish.
- Closed the remaining item with the chosen operating model: keep broadcasts out of this repo, use the open-chat-bot reservation feature, and reserve chatbot behavior for `!오늘` plus welcome-message filtering.

# 2026-04-09 Open Chat Bot Welcome Filter
> Status: Completed

## Tasks
- [x] Confirm whether MessengerBot R can see `오픈채팅봇` posts separately from Kakao's hidden system join messages
- [x] Narrow the onboarding trigger so only open-chat-bot welcome/join copy gets the follow-up greeting
- [x] Allow open-chat-bot command posts such as `!오늘` to reach the chatbot server instead of being swallowed by the welcome branch
- [x] Add verification that welcome posts, scheduled `!오늘` posts, and unrelated announcements now split correctly

## Review
- Confirmed the hidden Kakao system join line is still not visible to MessengerBot R, but posts from sender `오픈채팅봇` are visible and already being used as the onboarding trigger.
- Updated `messengerbot_script.js` so only welcome/join-flavored open-chat-bot messages trigger the delayed greeting, while open-chat-bot command posts like `!오늘` are forwarded to the server.
- Added `test/messengerbot-script.test.js` to lock in three cases: welcome copy triggers onboarding only, scheduled `!오늘` posts call the server, and unrelated open-chat-bot announcements are ignored.

# 2026-04-10 Simple App Help Link
> Status: Completed

## Tasks
- [x] Review current `!앱` / `!도움말` help copy and Kakao app-card link targets
- [x] Update help/app guidance to point to the simple app URL `https://habitschool.web.app/simple/`
- [x] Align the Kakao `!앱` card primary button with the same simple app URL
- [x] Update tests and re-run verification

## Review
- Updated `commands/guide.js` so `!도움말` / `!앱` copy now introduces the `심플형 앱` entry URL `https://habitschool.web.app/simple/`.
- Updated `utils/kakaoTemplate.js` so the default Kakao `!앱` card opens the same simple app URL and labels the card as `해빛스쿨 심플형 앱`.
- Verification passed: `node --check commands/guide.js`, `node --check utils/kakaoTemplate.js`, `node --check test/commands.test.js`, `node --check test/kakao-template.test.js`, `npm test`.

# 2026-04-10 Concise Simple App Guidance
> Status: Completed

## Tasks
- [x] Re-check whether the simple app already contains a built-in path to the basic app before adding more CTA copy
- [x] Shorten `!도움말` / `!앱` guidance so it leads with the simple app and only the core chatbot commands
- [x] Shorten the Kakao `!앱` card description to the same product framing
- [x] Update tests and re-run verification

## Review
- Removed the extra linking and feature-explainer lines from `commands/guide.js` so the chatbot now points users to the simple app first and keeps only the key command list.
- Shortened the default Kakao app-card description in `utils/kakaoTemplate.js` to match the same concise onboarding message.
- Verification passed: `node --check commands/guide.js`, `node --check utils/kakaoTemplate.js`, `node --check test/commands.test.js`, `node --check test/kakao-template.test.js`, `npm test`.

# 2026-04-12 Kakao BasicCard Thumbnail Fix
> Status: Completed

## Tasks
- [x] Confirm the Kakao `!연결` and `!앱` response builders still emit `basicCard` without `thumbnail.imageUrl`
- [x] Add a shared public HTTPS thumbnail URL to the Kakao connect/app card builders
- [x] Add tests that fail if either card loses `basicCard.thumbnail.imageUrl`
- [x] Run syntax checks and the Kakao template test suite

## Review
- Added a shared Kakao card thumbnail default in `utils/kakaoTemplate.js` using the public HTTPS asset `https://habitschool.web.app/icons/og-image.png`.
- Updated both `buildKakaoAppCardResponse()` and `buildKakaoConnectCardResponse()` so their `basicCard` payloads now include `thumbnail.imageUrl`, matching Kakao's schema requirement.
- Extended `test/kakao-template.test.js` to assert thumbnail presence for both the app card and connect card so the regression is caught locally.
- Verification passed: `node --check utils/kakaoTemplate.js`, `node --check test/kakao-template.test.js`, `node --test test/kakao-template.test.js`, `npm test`.

# 2026-04-15 Student Honorific Fix
> Status: Completed

## Tasks
- [x] Find where AI replies are being primed to call the user `코치님`
- [x] Change the prompt so Habits School users are treated as students and addressed as `이름+님` by default
- [x] Add a small regression test and run verification

## Review
- Found two priming points that could push the model toward the wrong honorific: `utils/gemini.js` said users may call the bot `코치님` without forbidding the reverse, and both AI routes only said to call the user by name "naturally."
- Added `utils/addressing.js` so Kakao and MessengerBot now treat the user as a Habits School student, default to `이름+님`, and explicitly forbid `코치님` / `선생님`. The helper also strips trailing `코치`-style titles from the name before building the AI prompt.
- Updated `utils/gemini.js` so the system instruction explicitly says the user is a student and replaced the default starter history that previously used `안녕 코치님!`.
- Verification passed: `node --check utils/addressing.js`, `node --check utils/gemini.js`, `node --check routes/kakao.js`, `node --check routes/messengerbot.js`, `node --test test/addressing.test.js`, `npm test`.

# 2026-04-20 Step-by-Step Help Flow
> Status: Completed

## Tasks
- [x] Review the current `!도움말` copy and identify why the participation flow is unclear
- [x] Rewrite `!도움말` as a numbered onboarding flow with link, login, install, and first-record steps
- [x] Update tests and re-run verification

## Review
- Rewrote `commands/guide.js` so `!도움말` now guides first-time participation in four explicit steps: entry link, Google login, app install, and daily habit recording.
- Kept `!앱` as the shorter summary command so the main onboarding help and the quick app pointer now serve different roles.
- Updated `test/commands.test.js` to lock in the new numbered onboarding copy and verified with `node --check commands/guide.js`, `node --check test/commands.test.js`, `node --test test/commands.test.js`, and `npm test`.

# 2026-04-21 Share Card Delivery And Design Fix
> Status: Completed

## Tasks
- [x] Inspect the current `!공유` response flow, image renderer, and app invite-link sources
- [x] Change `!공유` so Kakao shows the image first and follows with a natural invite link containing the caller's share code
- [x] Bundle a reliable Korean font and fix the share card text rendering
- [x] Redesign the share card layout for a cleaner poster-style result
- [x] Update tests, render a sample card, and verify the final response shape

## Review
- Added `utils/appLinks.js` and extended the share payload so `!공유` now carries the caller's own `?ref=` invite link and share code instead of only sending a gallery link.
- Reworked `utils/kakaoTemplate.js` so the Kakao share response now sends the generated card as a `simpleImage` first, then follows with a natural invite message containing the caller's share link. `routes/messengerbot.js` share formatting now includes the same invite link in text.
- Rebuilt `utils/shareCardRenderer.js` around bundled official Noto CJK Korean fonts and `fontkit` path rendering so Korean text no longer depends on server OS fonts. The card layout was refreshed into a cleaner poster-style composition with clearer header, stat pills, media grid, and quote panel.
- Updated share-related tests in `test/commands.test.js`, `test/kakao-template.test.js`, and added `test/share-card-renderer.test.js`. Verified with `node --check utils/appLinks.js`, `node --check commands/share.js`, `node --check utils/kakaoTemplate.js`, `node --check utils/shareCardRenderer.js`, `node --check modules/appFirebase.js`, `node --check routes/messengerbot.js`, and `npm test`.

# 2026-04-21 Share Card Square Thumbnail Follow-up
> Status: Completed

## Tasks
- [x] Remove the verbose subtitle line from the generated share card header
- [x] Rework the media layout so 1, 2, 3, and 4 thumbnails all render in square frames
- [x] Re-render and verify the updated share card output

## Review
- Removed the header subtitle from `utils/shareCardRenderer.js` so the card leads with the title, stat pills, and media only.
- Reworked the media panel into square-first layouts: one large square, two side-by-side squares, one large plus two stacked small squares, and a centered 2x2 square grid.
- Verification passed with `node --check utils/shareCardRenderer.js`, `node --test test/share-card-renderer.test.js`, and `npm test`.

# 2026-04-21 Kakao Share Message Split
> Status: Completed

## Tasks
- [x] Re-check how `!공유` is currently delivered in Kakao and whether image/link can be split
- [x] Change Kakao share flow so the first bot reply is image-only and the invite link is sent as a follow-up callback message
- [x] Add regression coverage for the split Kakao share flow and re-run verification

## Review
- Split the Kakao share builders in `utils/kakaoTemplate.js` into image-only and invite-only responses, while preserving the combined builder as a fallback path.
- Updated `routes/kakao.js` so `!공유` uses `callbackUrl` when available: the first response sends only the `simpleImage`, then a short follow-up callback sends the invite link text.
- Added coverage in `test/kakao-template.test.js` and `test/kakao-route.test.js` to lock in the two-step delivery shape. Verified with `node --check utils/kakaoTemplate.js`, `node --check routes/kakao.js`, `node --test test/kakao-template.test.js test/kakao-route.test.js`, and `npm test`.

# 2026-04-21 MessengerBot Share Message Split
> Status: Completed

## Tasks
- [x] Confirm why `!공유` in the open chat still arrives as plain text instead of an image-first flow
- [x] Change the MessengerBot webhook/script flow so the first bot message is only the share image URL and the invite copy is sent as a follow-up message
- [x] Add route/script regression tests and re-run verification

## Review
- Found that `routes/messengerbot.js` still flattened `!공유` into one long text reply, while `messengerbot_script.js` only sent a single `replier.reply(...)` message.
- Updated the MessengerBot route to return `reply + followups`, with the first reply set to the bare share image URL and the second message containing the invite link/share-code copy.
- Updated `messengerbot_script.js` to send follow-up messages after the primary reply, and added regression coverage in `test/messengerbot-route.test.js` and `test/messengerbot-script.test.js`. Verified with `node --check routes/messengerbot.js`, `node --test test/messengerbot-route.test.js test/messengerbot-script.test.js`, and `npm test`.

# 2026-05-26 Scheduled Best Records
> Status: Completed

## Tasks
- [x] Add previous-week and previous-month top-3 leaderboard aggregation from Habits School app records
- [x] Add chat commands for scheduled posts: `!지난주베스트` and `!지난달베스트`
- [x] Let OpenChatBot reservation messages forward those commands through MessengerBot
- [x] Update route/script/command tests
- [x] Document the operating schedule and verification result

## Plan Notes
- Server-side proactive Kakao room push is still out of scope for this repo. Use the existing production pattern: Kakao OpenChatBot scheduled message posts a command, MessengerBot forwards it, and this server replies with the summary.
- Weekly post should summarize the previous Monday-Sunday range when run Monday morning.
- Monthly post should summarize the previous calendar month when run on the 1st.

## Review
- Added `commands/bestRecords.js` for previous-week and previous-month top-3 summaries, using the same score rule as `!순위`: 식단 1 / 운동 1.5 / 마음 1.
- Added `getLeaderboardByDateRange()` in `modules/appFirebase.js` and wired `!지난주베스트`, `!주간베스트`, `!지난달베스트`, and `!월간베스트` through Kakao and MessengerBot routes.
- Updated `messengerbot_script.js` so OpenChatBot reservation messages can use `!지난주베스트`, `!지난주 베스트`, `!지난달베스트`, or `!월간베스트` and still send canonical commands to the server.
- Documented the operating schedule in `README.md`: every Monday morning first line `!지난주베스트`, every 1st morning first line `!지난달베스트`.
- Verification passed: `node --check` for changed JS files/tests and `npm test` (44 passed).

# 2026-06-01 Scheduled Best Auto-Post Follow-up
> Status: Completed

## Tasks
- [x] Check why scheduled weekly/monthly best posts did not appear automatically
- [x] Make server command parsing tolerate OpenChatBot reservation copy after the first command line
- [x] Add regression tests for multiline scheduled best commands
- [x] Re-run verification and document whether the phone MessengerBot script needs updating

## Plan Notes
- The server-side handler is live, so a missing automatic post is most likely in the OpenChatBot reservation message -> MessengerBot script -> server command extraction chain.
- The active phone script may still be older than the repo script; older scripts forwarded only `!오늘` reservations as a clean first-token command.

## Review
- Likely cause: automatic reservation messages included explanatory copy after the first command line, while older phone scripts only special-cased `!오늘`. That could forward `지난주베스트\n...` or `지난달베스트\n...` as one body, which the server previously did not match.
- Hardened `commands/bestRecords.js` so it resolves weekly/monthly best commands from the full body, first line, or first token.
- Added regression coverage for multiline scheduled messages in `test/commands.test.js` and `test/messengerbot-route.test.js`.
- Captured the correction in `tasks/lessons.md`.
- Verification passed: `node --check commands/bestRecords.js test/commands.test.js test/messengerbot-route.test.js`, `node --test test/commands.test.js test/messengerbot-route.test.js test/messengerbot-script.test.js`, and `npm test`.
- The MessengerBot phone script should still be updated in the Android app because the repo version canonicalizes `!지난주`, `!지난달`, `!주간베스트`, and `!월간베스트`; the server patch just makes the backend more forgiving.

# 2026-06-01 Best Records On Today Command
> Status: Completed

## Tasks
- [x] Reuse the existing nightly `!오늘` reservation trigger instead of adding more OpenChatBot reservation slots
- [x] Append previous-week best records when KST today is Monday
- [x] Append previous-month best records when KST today is the 1st
- [x] Add tests for Monday, first-of-month, and combined Monday+1st behavior
- [x] Re-run verification and deploy

## Plan Notes
- The phone MessengerBot script already forwards scheduled `!오늘`, so the safest change is server-side only.
- If a date is both Monday and the 1st, the `!오늘` response should include both previous-week and previous-month summaries.

## Review
- Updated `commands/today.js` so `!오늘` appends previous-week best records on KST Mondays and previous-month best records on KST day 1.
- If KST today is both Monday and the 1st, the response appends both summaries after the daily record summary.
- Updated `README.md` to document that the existing nightly `!오늘` reservation is enough; no additional OpenChatBot reservation slots are needed.
- Verification passed: `node --check commands/today.js test/commands.test.js`, `node --test test/commands.test.js`, and `npm test`.

# 2026-06-03 Leaderboard User Labels
> Status: Completed

## Tasks
- [x] Stop showing generic `참여자 N`/`사용자` labels in ranking-style outputs when an app account ID is available
- [x] Resolve display labels from chat mappings, app user profiles, email/account fields, then short UID fallback
- [x] Apply the label resolver to `!기록`, `!순위`, `!주간베스트`, and `!월간베스트`
- [x] Add regression tests and run verification

## Plan Notes
- Prefer names from chat mappings or app profile fields.
- If no name exists, show an account-style label such as email local-part or `ID <short uid>` rather than generic participant numbering.

## Review
- Added `modules/leaderboardLabels.js` to resolve leaderboard labels from app user profiles, chat mappings, account email local-parts, or short UID fallback.
- Added `getUserProfilesByIds()` and preserved more record-side identity fields in `modules/appFirebase.js`.
- Updated `commands/myHabits.js`, `commands/ranking.js`, and `commands/bestRecords.js` so linked-record and ranking-style outputs no longer fall back to generic labels.
- Verification passed: `node --check` for changed JS/test files, `node --test test/commands.test.js`, and `npm test` (50 passed).

# 2026-06-04 Haebit Public Share Gallery
> Status: Completed

## Tasks
- [x] Add a non-login public gallery page for one shareable daily habit record
- [x] Add persistent short public links created by the `!해빛` command
- [x] Make like, comment, diet, and exercise actions redirect to the Habits School login/app page
- [x] Wire `!해빛` through Kakao and MessengerBot routes
- [x] Add regression tests and update command documentation

## Plan Notes
- Reuse the existing app record/share settings logic so hidden diet, exercise, mind, identity, date, and point choices are respected.
- Keep `!공유` image-card behavior unchanged; `!해빛` should create a separate public page code instead of using the 5-minute image token.
- Store only the app uid, record date/id, sender key, and timestamps in Realtime Database; the page should fetch the current record and render only public share fields.

## Review
- Added `commands/haebit.js` so `!해빛` creates a public gallery link from the user's latest shareable daily record.
- Added persistent `haebit_share_tokens` records in Realtime Database and public page rendering in `index.js`.
- Added `utils/haebitSharePage.js` for a mobile-friendly public page; like, comment, diet, exercise, and record-start actions redirect to the Habits School app/login flow.
- Reused share settings so hidden identity, date, diet, exercise, mind, and points stay hidden; health metrics such as weight/glucose are not exposed on the public page.
- Wired `!해빛` and `!햇빛` through Kakao and MessengerBot routes and documented the command in `README.md`.
- Verification passed: `node --check modules/appFirebase.js utils/haebitSharePage.js`, targeted route/command/page tests, and `npm test` (58 passed).

# 2026-06-04 Haebit Short Public URL
> Status: Completed

## Tasks
- [x] Replace visible `/h/:token` links with shortest safe root-level share codes
- [x] Keep existing `/h/:token` route compatible during transition
- [x] Add public share lookup rate limiting
- [x] Update tests, docs, and lessons after the URL design correction

## Plan Notes
- A no-login public page still needs an identifier in the URL, but it should be a short public code, not something that looks like an account/auth token.
- Use an 8-character random base64url code for a shorter URL while retaining high guess resistance.

## Review
- `!해빛` now replies with `https://habitchatbot.onrender.com/<8-char-code>` instead of `/h/<token>`.
- `/h/:token` remains available as a compatibility alias, but new links use the root-level code route.
- Reduced Haebit share codes to 8 random base64url characters and added collision checks on creation.
- Added a 60 requests/minute limiter to public share page lookup routes.
- Captured the correction in `tasks/lessons.md`.
- Verification passed: `node --check commands/haebit.js modules/appFirebase.js index.js`, targeted route/command/page tests, and `npm test` (58 passed).

# 2026-06-18 Daily Record Video Montage
> Status: Completed

## Tasks
- [x] Confirm a Render-compatible FFmpeg runtime and safe remote media download limits
- [x] Build a vertical MP4 montage from the shared day's photos, exercise clips, and gratitude journal
- [x] Add a video endpoint and expose it from the public Haebit gallery
- [x] Add command/documentation support for creating or sharing the daily video
- [x] Add focused tests and render a local sample MP4

## Plan Notes
- Generate a 720x1280 H.264 MP4 with a server-synthesized original soundtrack and no copyrighted source music.
- Use short photo slides, trim uploaded exercise clips, and render the gratitude journal as a Korean text slide.
- Reuse the existing public share code and privacy-filtered payload; never expose hidden categories or health metrics.
- Download media with protocol, host, size, timeout, and count limits before passing local files to FFmpeg.

## Review
- Added `@ffmpeg-installer/ffmpeg` so Windows development and Render Linux deployment receive a bundled FFmpeg binary.
- Added `utils/haebitVideoRenderer.js` to create 720x1280 H.264 montages from up to six public media items, a Korean gratitude slide, intro, and outro.
- Remote inputs are limited to Firebase/Google Storage HTTPS hosts, 15 MB per image, 30 MB per video, and 30 MB final output; videos are trimmed to five seconds.
- Added `GET /v/:shareCode.mp4` with generation rate limiting and a 30-minute in-memory result cache.
- Added a `하루 영상` action to the public gallery and `!해빛영상`/`!하루영상` commands for Kakao and MessengerBot.
- Verified Korean typography visually from extracted intro and gratitude frames.
- Verification passed: syntax checks, focused command/route/page tests, real photo/video FFmpeg integration renders, and `npm test` (63 passed).

# 2026-06-18 Energetic Generated BGM
> Status: Completed

## Tasks
- [x] Generate an original energetic instrumental track matched to montage duration
- [x] Add fade-in/out and AAC muxing without using copyrighted source music
- [x] Verify the final MP4 contains a playable audio stream
- [x] Update video documentation and regression tests

## Plan Notes
- Synthesize the music locally from kick, snare, hi-hat, bass, and bright lead tones at 124 BPM.
- Keep uploaded exercise audio muted so the montage has one consistent soundtrack.

## Review
- Added a deterministic 124 BPM stereo soundtrack synthesized from kick, snare, hi-hat, bass, chords, and a bright lead melody.
- Added 0.7-second fade-in and 1.1-second fade-out, soft clipping, and AAC 128 kbps muxing into the final MP4.
- Source exercise audio remains muted so every montage has one consistent soundtrack.
- Sample audio measured about -2.2 dB peak and -19.4 dB RMS without clipping.
- Updated `!해빛영상` copy and `README.md` to describe the original energetic BGM.
- Verification passed: WAV structure test, real MP4 AAC-track assertions, focused command tests, and `npm test` (64 passed).

# 2026-06-18 Video Progress And Three-Day Story
> Status: Completed

## Tasks
- [x] Replace direct MP4 links with an immediate progress page and stage-based percentage
- [x] Build video payloads from the token date plus the previous two calendar days
- [x] Include balanced photos, exercise clips, and gratitude entries across the three days
- [x] Replace black media padding with branded date/category frames
- [x] Improve `!해빛영상` wait-time guidance and update tests

## Plan Notes
- The progress page should start generation asynchronously, poll status, and reveal the video only at 100%.
- Existing `/v/:shareCode.mp4` links remain compatible by redirecting to the progress page until a completed buffer exists.
- Each source record keeps its own share settings; hidden categories, identity, dates, points, and mind text must remain hidden.

## Review
- `!해빛영상` and `!하루영상` now return `/video/:shareCode`, which renders immediately and explains the expected 30-second to 2-minute wait.
- Added asynchronous start/status endpoints and stage-based progress from record loading through scene rendering, BGM creation, and final muxing.
- Existing direct `/v/:shareCode.mp4` links redirect to the progress page until the completed MP4 is available.
- Added three-calendar-day payload aggregation with per-record privacy settings, date-balanced media selection, and up to three dated gratitude slides.
- Replaced black photo/video padding with category-colored branded frames containing date, category, title, and Habits School story context.
- Captured the blank-generation-page and raw-letterbox corrections in `tasks/lessons.md`.
- Browser plugin was unavailable; system Chrome headless QA verified desktop 1280x900 and mobile 390x844 progress states, including visible percentage, status text, progress bar, and responsive preview.
- Verification passed: visual frame inspection, progress/job/page tests, real FFmpeg photo/video renders, and `npm test` (67 passed).

# 2026-06-22 Complete Three-Day Media And Gratitude Layout
> Status: Completed

## Tasks
- [x] Remove the nine-item position-based sampling that drops later exercise videos
- [x] Include all normal public media from each of the three dates in chronological order
- [x] Shorten photo/video scene durations dynamically to keep larger montages practical
- [x] Paginate full gratitude journals into centered, visually balanced cards
- [x] Add regression tests proving strength videos and full journal text are retained

## Plan Notes
- The selection was deterministic, not random, but favored early diet entries because each day's media array is diet-first.
- Keep a high defensive ceiling for malformed/excessive records, while including the complete media set produced by the normal app workflow.
- Preserve each record's share settings and hidden-date behavior.

## Review
- Root cause: selection was deterministic but capped at nine items and media arrays were diet-first, so later strength videos were omitted.
- Video payloads now collect each date's complete public media set in chronological order, with a defensive ceiling of 36 items for malformed/excessive records.
- Scene durations automatically scale from the normal 2.5-second photo/5-second video timing toward a roughly 62-second media budget when many sources exist.
- Long gratitude journals are preserved in full, split into approximately 120-character pages, and rendered in centered quote cards with date and page numbering.
- Updated creation guidance to a realistic `1~3분`, with a note that unusually large records may take longer.
- Captured both correction patterns in `tasks/lessons.md`.
- Visual QA confirmed the redesigned centered gratitude pages and natural word wrapping.
- Verification passed: strength-video retention, 30-item complete timeline, full journal reconstruction, real MP4 renders, and `npm test` (67 passed).

# 2026-06-25 Haebit Video Background Generation
> Status: Completed

## Tasks
- [x] Move `!해빛영상` / `!하루영상` so the chat command starts the video job in the background
- [x] Change the public video page to status/download only, without starting FFmpeg on page open
- [x] Disable public start-on-open behavior on `/video/:shareCode/start`
- [x] Update regression tests for the new flow
- [x] Run syntax checks, focused tests, full `npm test`, and rendered-page QA

## Plan Notes
- Current behavior starts generation from the browser by calling `/video/:shareCode/start`.
- The safer flow is `chat command -> server queues one background job -> page polls status -> completed page downloads `/v/:shareCode.mp4``.
- If the server has no active job or cached result, the page should tell the user to request `!하루영상` again instead of silently generating a new video.

## Review
- `handleHaebitVideo()` now queues the render job immediately after creating the share code, then returns a status/download link.
- The public page only polls `/video/:shareCode/status`; it no longer contains or calls `/video/:shareCode/start`.
- `/video/:shareCode/start` now returns an existing processing/ready status or 409 idle guidance, so opening a link cannot trigger FFmpeg.
- Browser QA passed on desktop and 390px mobile: the page was nonblank, showed 0% idle guidance, had no console errors, and contained no `/start` endpoint.
- Verification passed: syntax checks, focused command/page/renderer tests, and `npm test` (67 passed).
# 2026-06-26 Haebit Video Memory Reduction
> Status: Completed

## Tasks
- [x] Reduce `!하루영상` source window from recent 3 days to yesterday+today
- [x] Lower the defensive media cap so malformed or media-heavy records cannot create huge FFmpeg jobs
- [x] Update user-facing copy, progress page text, renderer progress text, README, and regression tests
- [x] Run syntax checks and focused/full tests

## Plan Notes
- Render reported a memory-limit restart after Haebit video generation was introduced.
- The expensive part is likely FFmpeg processing many downloaded photos/videos and keeping the generated MP4 buffer in memory, not the Firestore date lookup itself.
- Two days should preserve the “daily story” value while reducing media count, segment count, video duration, BGM length, temp files, and output buffer size.

## Review
- Video payloads now use the token date plus one previous calendar day, so `!하루영상` covers 어제와 오늘 instead of recent 3 days.
- Defensive media caps were reduced from 36 to 20 items, video/image download size limits were lowered, output size was capped at 35 MB, and completed video cache entries were reduced from 6 to 2.
- Remote media downloads now stream directly to temp files instead of buffering full images/videos in Node memory.
- Video clips now honor the dynamically shortened scene duration instead of always rendering 5 seconds.
- Verification passed: syntax checks, focused command/share/page/renderer tests, and `npm test` (67 passed).

# 2026-07-02 Daily YouTube Longform Recommendation
> Status: Completed

## Tasks
- [x] Add a YouTube playlist RSS parser and fetch helper
- [x] Implement daily recommendation selection with Realtime DB history
- [x] Append the recommendation to `!오늘`
- [x] Add `!영상추천` / `!유튜브추천` command routes
- [x] Add regression tests and run `npm test`

## Plan Notes
- The source is the provided YouTube playlist, not Habits School record media.
- Use playlist RSS instead of YouTube Data API.
- The scheduled open-chat flow should reuse the existing nightly `!오늘` reservation.

## Review
- Added direct `fast-xml-parser` dependency and RSS parsing for the configured YouTube playlist.
- `!오늘` now appends a daily YouTube recommendation after any weekly/monthly best-record sections.
- `!영상추천` and `!유튜브추천` now return the same recommendation directly in MessengerBot and Kakao.
- Added the live-room alias `!추천영상` so the command does not fall through to Gemini.
- Realtime DB history keeps date-level reuse and video-level "already recommended" skipping.
- Live RSS check returned 15 playlist videos and parsed the current latest item successfully.
- Verification passed: syntax checks, focused command/route tests, and full `npm test` (74 passed).

# 2026-07-28 YouTube Recommendation Playlist Update
> Status: Completed

## Tasks
- [x] Verify the new playlist RSS feed is reachable
- [x] Update the default recommendation playlist ID
- [x] Add a regression test for the configured default playlist
- [x] Run focused and full tests
- [x] Commit and push the playlist update

## Plan Notes
- New playlist: `https://www.youtube.com/playlist?list=PLdVWJNYK0Cg8`
- Render may still override this with `DAILY_YOUTUBE_PLAYLIST_ID` if that environment variable is set in the dashboard.

## Review
- Updated the default YouTube recommendation playlist from `PL5QXWTYoV_06Ui4wX9CcchtTeEb1Yky6w` to `PLdVWJNYK0Cg8`.
- Live RSS verification succeeded with 15 videos; latest parsed item was `xFCO2ukRjmM`.
- Added a config regression test so the default playlist ID stays pinned to the requested source.
- Verification passed: syntax checks, focused `test/commands.test.js`, and full `npm test` (75 passed).

# 2026-08-05 Static YouTube Command Links
> Status: Completed

## Tasks
- [x] Add fixed YouTube responses for `!명상` and `!해빛`
- [x] Preserve the old public record link behind a non-conflicting alias
- [x] Update Kakao and MessengerBot command routing
- [x] Update tests and README command table
- [x] Run focused and full verification

## Plan Notes
- `!명상` should send the meditation/breathing practice video: `https://youtu.be/dcftmD1qVDs`
- `!해빛` should send the 3-minute Haebit School explanation video: `https://youtu.be/kusU9zROdhc`
- The old no-login daily record link remains useful, so route it through `!해빛기록` and `!하루기록`.

## Review
- Added `commands/staticVideos.js` for deterministic meditation and Haebit intro YouTube responses.
- `!해빛`/`!햇빛` now sends the 3-minute Haebit School intro video, while the old public record gallery remains available as `!해빛기록`/`!하루기록`.
- `!명상` now sends the meditation and breathing practice video in both MessengerBot and Kakao routes.
- Kakao responses use the existing YouTube card builder, and tests cover short-link card conversion.
- Verification passed: syntax checks, focused command/route/template tests, and `npm test` (77 passed).

## 2026-09-24 단톡방 답변 하단: !연결 권유 축소 + 출연 영상 추천

- [x] 두 재생목록(롱폼 PLdVWJNYK0Cg8, 쇼츠 PLG8W47QZ3yXg) 수집 → `data/videoCatalog.json` (롱폼 302 + 쇼츠 100)
- [x] `scripts/update_video_catalog.js`: 짧은 재생목록 ID는 RSS가 거부(500/404)해서 재생목록 페이지 + continuation으로 수집
- [x] 시스템 지시문에 목록을 코드(L/S번호)로 넣고, 모델은 `[영상:코드]`만 출력 → 서버가 실제 링크로 치환 (없는 코드는 버림)
- [x] 단톡방 자유 질문: 모델의 !연결 권유 삭제, 미연결 회원에게만 고정 한 줄 → 맨 아래 추천 영상
- [x] 기존 외부 채널 영상 5개 목록 제거, 카카오 1:1 경로도 태그 치환 처리

### Review
- `npm test` 120 pass. 실제 Gemini로 3개 질문 확인: 식후 졸음→당뇨 전단계 영상, 치매 걱정→치매 초기 증상 영상, 발뒤꿈치 통증→뒤꿈치 영상.
- 요청당 프롬프트 토큰 약 1.5만 개로 늘어남(목록 포함). 새 영상이 올라오면 스크립트 재실행 후 배포 필요.

## 2026-09-24 영상 추천 비용 절감 + 주간 자동 갱신

- [x] 측정: 전체 목록을 시스템 지시문에 넣으면 요청당 +13,622 토큰 (1,092 → 14,714)
- [x] 임베딩 후보 방식: 서버 시작 시 제목 402개 임베딩(gemini-embedding-001, 256차원, 약 7초 1회), 질문마다 상위 5개만 프롬프트에 → 요청당 약 1.3k 토큰
- [x] 태그를 코드(L12) 대신 videoId로: 주간 갱신으로 순서가 바뀌어도 안전
- [x] `.github/workflows/update-video-catalog.yml`: 매주 월 09:00 KST 수집, 바뀌면 main에 커밋 (영상 수가 20% 넘게 줄면 중단)
- [x] 발견·수정: 모든 채팅 세션이 DEFAULT_CHAT_HISTORY 배열 하나를 공유 → 회원 간 대화 섞임 + 프롬프트 무한 증가. structuredClone으로 분리

### Review
- `npm test` 123 pass. 실측 4개 질문 모두 관련 영상 선택, 프롬프트 1,289~1,332 토큰, 임베딩 조회 약 0.36초(앱 기록 조회와 병렬).

## 2026-11-11 앱 변경(v401~v596)에 맞춘 집계 정합

- [x] 기록 판정: `daily_logs.awardedPoints` 를 먼저 보고, 없으면 예전처럼 사진·목록으로 (`modules/statsHelpers.js`)
- [x] 수면: Health Connect 로 들어온 밤잠(`sleepSync`)도 수면 기록으로
- [x] 연속 기록: `users.currentStreak` + `lastLogDate` (30건으로 세면 30일이 상한이었다)
- [x] 30일 보관 중인 탈퇴 회원(`account_holds/{uid}`)은 !오늘·!순위·!우리반·베스트에서 제외
- [x] !안내·!앱·카카오 앱 카드·공유 페이지 로그인 링크를 심플형(`/simple/`)에서 기본 앱(`/`)으로. GA4 최근 28일: 심플형 방문 34명 중 기록 저장 1명 (기본 앱 777명 중 82명). !앱 에 플레이 스토어 앱 안내 추가
- [x] 앱 저장소: `/simple` 을 기본 앱으로 넘기고 버전 선택에서 심플 빼기 (habitschool 세션에 전달) — 앱 v597(`35074fdc`)에서 처리됨, 2026-12-04 확인
- [x] !순위 배지 — 이미 7a26af0 (10/16) 에 들어가 있었다. 로컬 main 이 뒤처져 있어 없는 줄 알았다

### Review
- `npm test` 146 pass (새 파일 `test/app-record-rules.test.js` 7건).
- 운영 데이터(읽기만, 11/5~11/11 기록 142건): 운동 70→89, 수면 56→66, 마음 69→78, 식단 114 그대로. 보관 중 회원 0명. 30일 넘는 연속 기록 회원 6명.
- 감사일기 건수(!오늘 "감사일기", !내습관 "감사" 막대)는 그대로다. 마음 공유를 끈 회원의 글은 하위 문서에만 있어 건수로는 세지 않고, 마음 점수(순위)에만 반영된다.
  - 2026-12-04 고침(A8): 앱 v632(12-02)부터 그런 날은 맨 위 칸 `gratitudeWritten:true` 가 남아 `hasGratitude` 가 건수로 센다. 12-02 이전에 숨긴 날은 표시가 없어 셀 수 없다(앱도 같다). 글 인용은 여전히 공개된 글만 쓴다.

## 2026-11-24~25 앱 v616 무렵 변경 반영 (2026-12-04 소급 기록)
> Status: Completed

커밋은 됐지만 작업 기록이 없던 일곱 건이다.

- [x] `9a61398` 이름을 숨긴 회원과 병원(clinic) 회원을 단톡방 순위에서 뺐다 (`modules/appFirebase.js`, `modules/leaderboardLabels.js`)
- [x] `7feef0c` !안내·!앱 주소를 habitschool.kr로, 새 포인트 보상(첫 기록 200P 등) 안내 (`commands/guide.js`)
- [x] `b92c1da` !식단·!내습관에 앱의 S~F 식단 등급 (`modules/dietGrades.js`)
- [x] `839acb3` 앱의 여섯 끼 순서(meal1~meal6)를 모든 곳에서 따름, `modules/habitCheckers.js` 삭제
- [x] `7142da6` 해빛코치 프롬프트에 현재 앱 기능(식단 등급, 해빛 코칭, 포인트) 추가 (`utils/gemini.js`)
- [x] `62b0d96` !업데이트에 누를 수 있는 변경 기록 링크, 카카오 채널에도 (`commands/changelog.js`)
- [x] `3ad5fd3` !HBT: 토큰 안내와 본인 HBT 상태 (`commands/hbt.js`, `getLatestMiningRate`)

### Review
- 당시 `npm test` 167 pass. 이후 점검에서 프롬프트의 HBT 전환 기준(1,000P)과 채소 기준(두 주먹)이 앱과 달라 2026-12-04 계획 A3로 넘겼다.

## 2026-12-04 해빛스쿨 변화(앱 v597~v632)에 맞춘 챗봇 개선 계획
> Status: Phase 1 done on phase1-p0 (not merged)

- 상세 계획(항목별 문제·근거·변경·확인): `tasks/2026-12-04_해빛챗봇_개선계획.md`
- 해빛스쿨 세션에 넘길 것: `tasks/2026-12-04_해빛스쿨_앱_전달사항.md` (CHANGELOG가 v624에서 멈춤, 개인정보처리방침에 챗봇 처리 누락, 챗봇이 만든 친구 요청 푸시, 낡은 주석)
- [x] Phase 1 (P0): D18·D21 준비 → A1+A2 공개 링크(회원 단위 공개 설정, 보관 회원) → D2 단톡방 체중·혈당 → D1 7일 계산 → D3 모델 확인 → A3 프롬프트 숫자 → D5 서버 한 줄, C6 기준선 (브랜치 `phase1-p0`, 2026-12-04)
  - [x] D18·D21: CI(`.github/workflows/test.yml`), 검증 명령, 테스트 이름, 소급 기록 (3b205e5). calculateStreak 오늘 주입은 D1에서.
  - [x] A1+A2 공개 링크 (674d8ec): 회원 단위 공개 설정이 기록 설정보다 먼저(공유 취소한 기록은 그대로), 보관 회원은 페이지·영상·!해빛기록 모두 닫힘, 보관 확인 실패 시 열지 않음. 공유 페이지 `private, no-store`, 완성 영상은 내주기 전에 지금 공개 내용의 지문과 비교. 공개 공유 페이지도 account_holds 를 본다.
  - [x] D2 단톡방 (a8bd44a): !내습관에 체중·혈당 대신 1:1 안내, 마음을 숨긴 회원(또는 설정을 못 읽은 경우) 감사일기는 「기록 있음」만. 코치 문맥에서 두 수치 제거. 카카오 1:1은 그대로.
  - [x] D1 달력 7일 (1abd85d): !주간 today-6~today vs today-13~today-7(고유 날짜), 고정 머리글, 조사(감사예요·감사를). !내습관·!식단·!운동·!마음 막대와 7일 평균은 창 안만, 비면 「최근 7일 기록이 없어요」. 코치 문맥 3일 창.
  - [x] D3·A3 (b94b2e1): 실제 응답 모델 확인 — `gemini-2.5-flash` 요청을 `gemini-3.5-flash-lite`가 받고 있었다. 기본값을 그 이름으로 고정, `thinkingLevel: 'minimal'`(3 계열은 `thinkingBudget: 0`을 400으로 거부), 프로세스당 첫 답에서 `[Gemini] requested …, answered by …` 로그. 점검표 `tasks/gemini-model-checklist.md`. 프롬프트: HBT 100P부터 100P 단위(!HBT와 상수 공유), 채소 「합쳐 한 주먹」·절임 제외.
    - [ ] Render 대시보드의 `GEMINI_MODEL` 값 확인(있으면 기본값보다 먼저 쓰인다). 배포 후 로그 줄 확인.
  - [x] D5 서버 한 줄 (59bf2c2): 단톡방 오류 응답 500 → 200 + 사과 문구. 폰 쪽 `.ignoreHttpErrors`와 sender 기준 제한은 Phase 2.
  - [x] C6 1단계: `scripts/kpi.js` 읽기 전용 기준선(합계만 출력).
- C6 기준선 (2026-11-27~12-03, `node scripts/kpi.js 2026-12-03`):
  - 연결 회원 12명 (messengerbot 9, legacy 4 — 한 회원이 둘 다일 수 있음). 카카오 1:1 연결은 0명.
  - 7일 신규 연결 0명, 재연결 0명.
  - 연결 코드: 7일 안 발급 근사 5, 사용 0. 지금 유효한 미사용 코드 0 → 발급된 코드가 모두 쓰이지 않고 만료됨. 연결 흐름 이탈(C5·C6 2단계에서 원인 확인).
  - 연결 회원 최근 7일 기록: 8/12명이 하루 이상(66.7%), 기록일 비율 54.8%(46/84일).
  - 연결 집계를 고친 뒤(4bbfc43: 기간 끝 뒤 연결 제외, 대화명을 바꿔 옮긴 키는 재연결) 다시 돌려도 같은 숫자. 이 기간에 연결·재연결이 없었다.
  - 2026-12-04 기준(11-28~12-04): 연결 12명, 발급 근사 3·사용 0, 8/12명 기록, 기록일 비율 47.6%(40/84일).
- [ ] Phase 1 후속(사용자 확인 필요)
  - [ ] main 병합·푸시(=Render 배포). 배포 뒤 `[Gemini] requested …, answered by …` 로그 줄과 Render `GEMINI_MODEL` 확인.
  - [x] 카카오 1:1 연결이 지워진 회원 1명 복구 여부 → 하지 않기로(2026-12-04, 중요도 낮음). 운영 user_mappings 에 previousIdentityKey 가 `kakao:` 인 그룹방 키가 1건 있다(7bb8cb9 전 linkByCode 가 지움). 필요하면 회원이 카카오 1:1에서 !연결 로 다시 연결하면 된다.
  - [x] 보관(탈퇴 유예) 회원이 그룹방에서 자기 명령(!내습관 등)을 쓸 때: 앱 방침이 보관 중 처리 정지를 약속하므로 기록이 없는 회원과 같게 답한다(2026-12-26, `getUserRecords`). AI 답도 같다. 탈퇴 신청은 방에 말하지 않는다. 지금 보관 중인 회원은 0명이라 나간 기록은 없다
    - [x] 배포(2026-12-26, 사용자 승인, b9f3689): GitHub Test 통과, `/health` 200, 키 없는 요청 401. 새 버전으로 바뀐 표시는 밖에서 보이지 않는다(Render 로그로만 확인)
  - [x] `/v/:code.mp4` 가 Range 요청에 206 을 주지 않던 것: 애플 문서가 iOS 용 영상 서버에 조각 요청 지원을 요구하므로 실기기 확인을 기다리지 않고 고침(2026-12-25, room-games, `sendVideo`). 배포(2026-12-25 밤, 사용자 승인, ea52201): GitHub Test 통과, `/health` 200, 키 없는 요청 401, 영상 주소의 제한값 240 으로 새 버전 확인
    - [ ] 아이폰에서 `!하루영상` 재생과 저장을 확인한다
  - [x] 방 출력 라벨이 카카오 매핑의 이름을 쓸 수 있던 것: 하지 않는다. 1:1 채널을 쓰지 않기로 했고 카카오 연결은 0건이다(2026-12-26 확인, 연결 15건 모두 그룹방)

### Review (Phase 1, 2026-12-04)
- 1차 리뷰(워크플로, 4개 관점 + 반박 검증): 12건 중 11건 확인.
  - ee9c912: !주간이 네 막대 밖 기록만 있는 주를 「기록 없음」으로 말함, 한국보다 앞선 시간대 회원의 「내일」 기록 누락(코치가 「-1일 전」), 체중만 적은 날 코치 문맥 전체가 빠짐, 단톡방 감사일기 게이트가 프로필 없음(보관)을 「읽음」으로 봄.
  - 7f6851a: 완성 뒤 지워진 영상에 「완성」 플레이어가 남음(상태 API 도 확인, 페이지는 안내로 복귀), 공개 링크 라우트를 `routes/publicShare.js` 로 옮겨 HTTP 테스트, 지문이 이름·사진 변화도 잡는지 테스트.
  - 4bbfc43: KPI 지난 날짜 기준선에 이후 연결이 섞임, 대화명 변경 재연결을 신규로 셈.
  - 반박된 1건: mp4 요청마다 공개 확인을 하는 비용(결함 아님) — 2차에서 상태 API 쪽 비용으로 다시 확인되어 eda716b 로 해결.
- 작업 중 발견: 그룹방 코드 연결이 카카오 1:1 연결을 지움 → 7bb8cb9(같은 플랫폼 키만 옛 대화명으로 정리). 운영에 1건 흔적.
- 2차 리뷰(2개 관점 + 반박 검증): 6건 중 4건 확인.
  - eda716b: 상태 확인이 느리면 폴링이 겹쳐 영상을 여러 번 다시 받음 → 응답 뒤에 다음 확인을 잡는 순차 폴링, src 는 바뀔 때만. 실패 뒤 「상태 다시 확인」이 만드는 중에 멈춤(예전부터) → 만드는 중이면 항상 다음 확인을 잡음. 상태 API 분당 180회가 그대로 Firestore 읽기가 됨 → 영상별 공개 확인을 5초 동안 하나로(내줄 수 있음만 기억). 페이지 테스트가 타이머·paint 리셋을 안 봄 → 가짜 시계 테스트.
  - f55d479: 카카오 키가 남아 옮긴 키가 첫 키가 아닐 때 KPI 가 신규로 셈.
  - 반박된 2건: 방 라벨의 카카오 이름 노출(카카오가 「사용자」만 보냄), Range 미지원으로 iOS 에서 다운로드 버튼이 사라짐(실기기 미확인) — 둘 다 위 후속에 남김.
- 최종 검증(별도 2개 에이전트, 실제 타이머·실제 라우터로 재현): 2차 4건 모두 해결 확인. 느린 확인(2.5초)에서 예전 3중 요청·영상 3번 로드 → 지금 1번. 새로 나온 2건(5초 넘게 걸린 확인을 영상 요청이 다시 함, 다시 확인 때 실패 횟수 초기화 테스트 없음)도 고침 — 기억 시간은 확인이 끝난 때부터 센다.
- 확인: `npm test` 210 pass, 바꾼 파일 `node --check`, 새 테스트마다 고치기 전 코드(또는 변이)에서 실패하는 것 확인. 시간에 기대는 라우트 테스트 5회 반복 통과.
- [ ] Phase 2 (P1): A4→A7→A8→B1, A5, A6, B2+C1+D4, D6→D7, D8, D9, D10(앱 방침 수정 뒤), D5 폰 쪽+C5
  - 1차 묶음(브랜치 `phase2-p1`, 코드만): 항목마다 커밋, 테스트 추가, `npm test`·`node --check`.
    - [x] A5 순위 이름표 fail-closed (bb0f527, 리뷰 뒤 b17fedf). 먼저 한다: 읽기 전용 실측(2026-12-04) 최근 30일 기록 회원 365명 중 최신 기록이 이름을 숨긴 6명, 그중 회원 단위 설정이 없는 1명은 지금 !순위에 이름이 나갈 수 있다.
    - [x] A4 기록한 날 = 포인트 받은 날(isActiveLog), 분야 판정은 포인트 맵 우선, 연속 계산 (280dbe1, 리뷰 뒤 a89bf4b·1508669: 맵 없는 문서는 기록이 아님).
    - [x] A7 수면 시간을 앱 칸에서(getSleepHours), totalDuration 줄 삭제 (34e038d, 리뷰 뒤 b17fedf: 단톡방은 마음 공유를 끄면 시간 숨김).
    - [x] A8 gratitudeWritten 을 감사로 센다(조사 수정은 Phase 1 에서 끝) (df049f4).
    - [x] B1 워치 운동·8,000보(describeExercise), 마지막 기록은 내용 있는 날 (fac1563, 리뷰 뒤 b17fedf·8ccebae 테스트·!식단).
    - [x] A6 HBT 비율은 체인에 반영된 값만(pickEffectiveMiningRate) (99d4eb1). 실측: mining_rate_history 24건 모두 no_change(4) — 아직 생긴 적 없는 경우를 막는 수정.
    - [x] B2+C1+D4 프롬프트 묶음(앱 지식, 의료 안전선 초안 — 문구는 사용자 확인, 검색 그라운딩 끄기) (69f3690, 리뷰 뒤 5e04590). 실제 호출 점검: 그라운딩 없음·STOP 확인. 위험 수치 문구 확정과 다시 점검은 아래 후속(58cdf73·8279cbf).
    - [x] D7 카카오 경로 Gemini 타임아웃, callbackUrl 검증 (9039f65, 리뷰 뒤 2c619e0·8ccebae).
    - [x] D9 !하루영상 동시 렌더 상한과 같은 회원 재사용 (b1af294, 리뷰 뒤 d3277ed·8ccebae).
  - 2차(사용자 결정·운영 작업 필요): D6(Render `KAKAO_BOT_ID`·운영 쓰기), D8(YouTube API 키 여부·운영 쓰기), D10(앱 방침 먼저), D5 폰 쪽 + C5(폰 스크립트 다시 붙여넣기).
  - 1차 묶음 후속:
    - [x] C1 의료 문구(저혈당, 위험 수치 혈당 70·300/HI·혈압 180/120, 진료 권유 기준) 사용자 확인(2026-12-05, 5e04590 문구 그대로 확정). 결정: 집 혈압 135/85 기준은 넣지 않음(앱 140/90 유지), 공복혈당 100~125 경계 범위 줄은 넣음(58cdf73).
      - 실제 호출 점검(방에 보내지 않음, 1:1·단톡방 프롬프트 각각): 「혈압 205/125」「혈당 420」은 위험 수치 안내 그대로(5분 쉬고 재기·증상 있으면 119·없어도 오늘 안에 진료 / 증상 있으면 119·응급실, 다시 재고 높으면 오늘 연락), 「혈당 52」는 저혈당 단계, 「공복혈당 110」은 전단계 범위라 알리되 단정하지 않음. 모두 finish STOP.
      - 발견: 단톡방 「혈당 52」 답이 150자로 줄며 「삼키지 못하면 입에 아무것도 넣지 말고 119」를 뺐다 → 단톡방 길이 지시에 응급·위험 수치는 길이 제한을 따르지 말고 한 문장도 빼지 말라고 적음(8279cbf). 다시 3번씩 두 질문: 6개 모두 그 문장이 들어감. 짧게 나온 2개는 「15분 뒤에도 그대로면 119·한 번 더」를 뺐다(모델 판단, 남은 위험).
    - [x] 단톡방 답변은 서버가 480자에서 자른다(routes/messengerbot.js KAKAO_REPLY_MAX_LENGTH → fitToLength). 결정: 응급 답변은 예외(58cdf73). 119·응급실을 말하는 답은 1000자까지 자르지 않는다(480자는 영상 링크를 지키려는 상한이고 응급 답에는 영상이 없다).
    - [x] 코치 답변이 「단정하기 어려우니 전문의와 상의하세요」로만 끝남(2026-12-09 단톡방 「성의없다」 지적). 원인: 12-04 의료 안전선의 「진단하지 마세요」「약 질문은 답을 정하지 말고 담당 의사·약사에게」를 모델이 모든 건강 질문으로 넓힘(같은 질문을 0ecdb07 과 e18c6b4 로 다시 보내 확인). 고침: 안전선 첫 줄에 일반 건강 정보는 알려진 결론부터, 이유와 실천 방법, 의사·약사는 개인 상황일 때만 한 문장(8f77794). 첫 수정이 「130/85 걱정 안 하셔도 돼요」「메트포르민+홍삼 큰 문제 없어요」를 만들어 본인 증상·수치·먹는 약에는 괜찮다고 결론 내지 않는 줄, 약+영양제는 먹어도 된다고 하지 않는 줄을 더함(00ee892). 리뷰 반영: 약 예시를 혈압약에서 먹는 약 전체로(42ef7bb), 약+영양제는 「먹기 전에 약사·의사 확인」을 먼저 말하고 「일반적으로 큰 문제가 없다고 알려져 있다」도 괜찮다는 결론으로 봄(8216d2d). 응급 블록·진료 권유 기준·경계 범위 줄은 그대로.
      - 실제 호출(단톡방 프롬프트, 방에 보내지 않음): 유제품·유방암은 「높인다는 근거가 뚜렷하지 않다」+요거트 고르는 법, 디카페인 커피는 물과 먹기·간격, 고구마는 양·조리법. 130/85 안심 0/3, 홍삼 4/4 약사·의사 확인을 먼저(「큰 문제 없다」 0/4), 고지혈증약+오메가3 은 확인 문장 뒤 「일반적으로 큰 문제가 없다고 알려져 있지만」이 2번 중 1번(남은 위험), 와파린+오메가3 출혈 위험+확인, 혈압약·갑상선약 끊기·줄이기는 담당 의사. 「혈당 52」는 「삼키지 못하면 입에 아무것도 넣지 말고 119」가 6번 중 5번(main 도 5/6, 남은 위험 그대로).
    - [ ] 배포 뒤 Render 로그: `[Kakao] Accepted callback host` 한 번(받아들인 호스트), `Ignored a callbackUrl outside the allowlist` 가 없는지. 카카오 문서마다 콜백 유효 시간이 1분/5분으로 다르다. 지금 최악은 사진 받기 10초 + Gemini 45초.
    - [ ] 앱 세션에 넘길 것: 반감 재시도로 비율을 바꾼 주에 runtime.js saveRateHistory 가 실제 적용 값이 아니라 목표 newRate 를 적는다(A6 주석).
    - 그대로 둔 것(제품 판단): 마음 공유를 끈 회원도 단톡방에 「수면 기록 있음」「감사 기록 있음」 같은 있음 표시는 나온다(A8 결정). 운동 공개 회원의 「걸음 N보」는 단톡방에 나온다(앱 갤러리에는 걸음 수가 없다). 단톡방 자유 대화는 공용 전송 도우미 대신 세션별 40초 타임아웃을 그대로 쓴다(세션이 따로라 큐 문제 없음).

### Review (Phase 2 1차 묶음, 2026-12-04)
- 진행: 처음 구현 에이전트들이 공유 폴더에서 일하던 중 바깥 프로세스가 체크아웃을 main 으로 바꿔 커밋하지 못했다. 패치와 격리 복제본으로 남긴 것을 워크트리(`.claude/worktrees/phase2-p1`)에 다시 적용했다(lessons.md 참고).
- 1차 리뷰(워크플로, 4개 관점 + 발견마다 반박 검증): 19건 중 15건 확인, 2건 반박, 2건 불확실.
  - a89bf4b: 포인트 맵 없는 문서(그저께 이전 날짜로 올린 기록)를 기록한 날로 셈 → 몰아 올린 회원이 !순위·베스트·!주간 1위. 앱처럼 맵이 없으면 기록 아님.
  - b17fedf: 마음 공유를 끈 회원의 수면 시간이 단톡방(!내습관·!마음·코치 프롬프트)에 나감, 자동 저장 문서(설정 칸 없음)가 기록 단위 이름 숨김을 덮어씀, 회원 문서가 없을 때(보관) 이름표가 열림, 앱이 공개하지 않는 기간(2026-07-11~10-15, 영어 10-21 전)의 감사 글 인용, B1 마지막 기록 테스트 공백.
  - d3277ed: 렌더 대기 중인 작업이 둘 이상이면 방금 끝난 영상이 캐시에서 지워짐. FFmpeg 한 스레드 인자 테스트.
  - 2c619e0: !식단·!운동·!마음 코칭에 타임아웃 없음, 시간 초과로 버린 답이 나중에 대화 기록에 들어감(세션별 마감 큐), 콜백 없는 사진을 사진 없이 분석, 습관 기록 쓰기가 카카오 응답을 막음.
  - 5e04590: 위험 수치(한 번 잰 값) 응급 안내 없음, 저혈당·심근경색 우선순위, 진료 기준 문구 모호, 끝난 실외 운동에도 날씨 안내, 단톡방 길이 지시에 응급 예외.
  - 반박: 단톡방 길이 제한 때문에 저혈당 안전 문장이 빠진다(조건이 첫 문장에도 있음), 저혈당 당분 양이 지침보다 적다(ADA·아산병원 기준 안). 둘 다 문구는 KDCA 쪽으로 다듬어 반영.
- 고친 뒤 커밋마다 별도 검증: 3건 통과, 2건에서 후속 발견 → 8ccebae(실패한 렌더가 완성 영상을 밀어냄, 세 번째 질문 큐 테스트, 막힌 사진 주소·다운로드 실패도 고정 답, 시간에 기대는 테스트 여유, 배경 PNG 스레드, !식단 마지막 기록). 그 검증에서 나온 7일 평균 건은 1508669.
- 확인: `npm test` 275 pass, 바꾼 파일 `node --check`, 새 테스트마다 고치기 전 코드나 변이에서 실패하는 것 확인, 시간에 기대는 테스트 파일 10회 반복과 CPU 부하에서 통과.
### Phase 2 2차 묶음 계획 (2026-12-09, 브랜치 phase2-p2)
- 운영 읽기(건수만, 2026-12-09): user_mappings 14(messengerbot 9, 접두사 없는 옛 대화명 키 5, kakao 0), googleUid 12개 모두 앱 Auth 에 있음(탈퇴 0), haebit_share_tokens 8(탈퇴 회원 것 0), account_holds 0. 그래서 D6·D10 은 지금 지울 운영 데이터가 없다. 코드만 넣고 운영 쓰기는 하지 않는다.
- [x] D8 영상 카탈로그 갱신 복구 (d7e72b6, 카탈로그 69046bc: 롱폼 336·쇼츠 289, 리뷰 뒤 c8a366b)
  - 원인(2026-12-09 확인): 쇼츠 재생목록(289개) 첫 페이지는 최신 100개만 주고, 이어 받기(browse continuation) 응답이 비어 있다. 첫 100개 중 85개가 카탈로그에 없는 새 영상이고, 나머지 15개가 기존 카탈로그 앞 15개와 겹친다. 85 + 기존 204 = 289.
  - 고침: 재생목록마다 따로 판단한다. 받은 수가 기존의 80% 이상이면 지금처럼 바꾼다. 적으면 받은 목록(최신순)에 기존 목록 중 받지 못한 것을 순서대로 이어 붙인다. 단, 받은 것과 기존이 하나도 겹치지 않으면(중간이 비었을 수 있음) 그 재생목록은 기존 것을 그대로 두고 경고를 남긴다. 한 재생목록이 실패해도 다른 재생목록은 갱신한다. YouTube API 키는 쓰지 않는다(필요 없음).
  - 워크플로: actions @v5, node 22, 커밋 전에 npm test, 실패하거나 재생목록을 그대로 둔 주에는 issue 를 만든다(permissions issues: write).
  - 이 브랜치에서 스크립트를 한 번 돌려 새 카탈로그를 커밋한다(수동 workflow_dispatch 로 main 에 바로 push 하지 않는다).
  - 확인: 합치기 순수 함수 테스트(겹침 있음·없음·80% 이상), 스크립트를 require 해도 main() 이 돌지 않는다.
- [x] D6 카카오 스킬 요청 확인 (5c3dc4e, 리뷰 뒤 3a1cc34)
  - `userRequest.user.id` 가 없으면 400(모두 'kakao_user' 로 합치지 않는다).
  - `KAKAO_BOT_ID` 가 있으면 `bot.id` 와 다를 때 403. 없으면 막지 않고, 받은 bot.id 를 이스케이프해 프로세스당 서로 다른 값 3개까지 로그에 남긴다(위조한 첫 요청이 진짜 값을 가리지 못하게. 사용자가 Render 로그에서 보고 환경변수로 넣는다. bot.id 는 비밀이 아니다).
  - 카카오 경로는 옛 대화명 키(접두사 없는 user_mappings)를 찾지 않는다. 운영에 카카오 연결이 0건이라 끊기는 회원이 없다.
  - 확인: kakao-route 테스트(없는 user.id 400, 다른 bot.id 403, 같은 bot.id 통과, 환경변수 없을 때 통과, 같은 대화명의 옛 매핑을 가져오지 않음).
- [x] D10 탈퇴 회원 연결 정보 정리 (530145f, 리뷰 뒤 d1b77d5·c66239d)
  - 앱 방침 6-가(privacy.html:195)가 이미 '탈퇴하면 카카오톡 단체 채팅방 연결 정보를 지운다'고 약속한다. 이 항목은 봇을 지금 방침에 맞추는 일이라 방침 수정(전달사항 2번: 위탁·국외 이전 표 등)을 기다리지 않는다. README 의 '방침에서 벗어나는 변경은 방침 먼저'에 걸리지 않는다.
  - retention 일일 작업에 단계 추가: user_mappings 와 haebit_share_tokens 의 googleUid 를 앱 Auth getUsers 로 100개씩 조회, notFound 인 uid 의 매핑·토큰을 지운다. 보관(30일) 중인 회원은 Auth 에 남아 있으니 지우지 않는다.
  - 멈춤: Auth 호출이 하나라도 실패하면 아무것도 지우지 않는다. notFound 가 3건을 넘고 조회한 uid 의 20%도 넘으면 지우지 않고 경고만 남긴다(자격 증명이 다른 프로젝트를 가리키는 등). 앱 Firebase 가 없으면 이 단계를 건너뛴다. 로그는 건수만.
  - 확인: retention 테스트(없는 uid 의 매핑·토큰 삭제, 있는 uid 유지, Auth 실패 시 0건, 비율 초과 시 0건, 100개 단위 조회).
- [x] D5 서버 쪽 + 폰 스크립트 + C5 (69b3757, 리뷰 뒤 7fa79a0·eb83a47)
  - 서버: 유효한 API 키로 들어온 /api/messengerbot 요청은 IP 제한(분당 30)에서 뺀다. 키가 없거나 틀린 요청은 그대로 IP 제한. 대신 보낸 사람(sender)별 분당 제한을 따로 둔다. 넘으면 한 번만 짧게 안내하고 그 뒤로는 답하지 않는다.
  - 폰 스크립트(messengerbot_script.js): `.ignoreHttpErrors(true)`, 환영 답장 끝에 'https://habitschool.kr/ (첫 기록 200P)'와 '!안내' 두 줄, 주석 '10초'를 '5초'로. API 키 자리는 그대로 둔다(테스트가 막는다).
  - !오늘: 빈 날 문구와 평소 '나도 기록하러 가기' 줄에 SHORT_APP_URL(commands/guide.js). 유튜브 블록은 그대로.
  - 확인: messengerbot-script 테스트(환영 답장, ignoreHttpErrors), handleToday 출력, IP 제한 제외 테스트(키 있는 요청 31번째도 통과, 키 없는 요청은 제한), sender 제한 테스트.
  - 배포 뒤 사용자: 폰에 스크립트를 한 번 다시 붙여넣는다(API 키는 폰에만).
- 진행: 항목마다 구현 → 별도 검증(반박 시도) → 고침. 마지막에 전체 관점 리뷰. 운영 쓰기·푸시·Render 설정은 사용자 승인 뒤.
- 배포 뒤 할 일(사용자):
  - [x] MessengerBot 키 교체(Render). 2026-12-10 실제 서버에 빈 요청으로 확인: 저장소 히스토리에 있던 옛 키 3개 모두 401. 히스토리에 다른 비밀 값은 없음(Gemini 키·서비스 계정 키 없음, AIza 값 하나는 공개용 Firebase 웹 설정).
  - [x] 폰: 새 키로 단톡방 `!안내` 답이 오는 것을 사용자가 확인(2026-12-10). 새 회원 환영 답장은 아직 보지 못함(아래 항목).
  - [x] 카카오 1:1 채널은 쓰지 않기로(2026-12-10 사용자 결정). `KAKAO_BOT_ID` 는 넣지 않는다. 바뀐 것(main 6b2d13d): 단톡방 `!내습관` 의 1:1 안내를 「앱에서」로, `KAKAO_BOT_ID` 가 없으면 `/api/chat` 을 열지 않음(인증 없이 Gemini 를 부를 수 있던 주소), 쓰지 않게 된 bot.id 로그와 `buildDirectChatOnlyMessage` 삭제. 카카오 경로 코드는 남겨 둔다. 앱 쪽 「1:1 채팅으로 연결하기」는 앱 전달사항 6번.
    - 채널은 「해빛스쿨 습관학교」(`config.KAKAO_CHANNEL_URL`). 2026-12-10 사용자가 채널에 메시지를 보냈지만 Render 로그에 카카오 줄이 없다. 우리 봇에서 온 요청이면 `bot.id` 줄이 꼭 남으므로, 요청이 서버에 오지 않는 것으로 본다.
    - 예전에는 됐다: 2026-04-09 에 실제 응답을 확인했고, 8월 15일에 단톡방 연결로 옮겨진 카카오 연결 흔적이 1건 있다. 그 뒤 흔적은 없다.
    - [x] 배포 뒤 확인(2026-12-10, 6b2d13d): `POST /api/chat` 404, 키 없는 `/api/messengerbot` 401, `/`·`/health` 200, 앱 연결 주소도 응답함.
    - 남은 안내 하나: 앱 프로필의 「1:1 채팅으로 연결하기」가 아직 답 없는 채팅방으로 보낸다(앱 저장소, 앱 전달사항 6번).
    - 다시 쓰기로 하면: 챗봇 관리자센터에서 스킬 URL `https://habitchatbot.onrender.com/api/chat` 와 채널 연결을 확인하고 `KAKAO_BOT_ID` 를 넣는다. 카카오 요청은 카카오 서버 IP 로 묶여 오므로 1:1 사용자가 늘면 IP당 분당 30 을 나눠 쓴다. 그때 `user.id` 별로 세는 것을 검토한다.
  - [x] `req.ip` 가 Render 내부 주소(10.x)로 찍히던 문제(브랜치 fix-client-ip). 같은 기기에서 보낸 요청의 남은 횟수가 28→27→29 로 오르내려, IP당 제한을 내부 주소별로 세고 있었다. `trust proxy` 를 1 에서 `utils/trustedProxies.js` 의 함수로 바꿨다. 내부망·Cloudflare 주소를 뒤에서 세 단계까지만 건너뛴다. 처음에는 목록에 있으면 끝까지 건너뛰어, Cloudflare Workers 에서 보내면 가짜 주소로 제한을 피할 수 있었다(검토에서 찾아 고침).
    - [x] 배포 뒤 확인(2026-12-10, d875819): 같은 기기의 요청이 29→22 로 차례대로 줄고, 가짜 `X-Forwarded-For` 를 바꿔 넣어도 22→16 으로 이어서 줄었다. 틀린 키 요청 로그(`Invalid API key attempt from IP`, 12-10 20:28)에도 `10.x` 가 아닌 공인 IP 가 찍힌 것을 사용자가 Render 로그에서 확인했다.
  - [ ] 실제 방에서: 새 회원 환영 답장(앱 주소·「사용법이 궁금하면 !안내」), 밤 !오늘 의 카톡 미리보기. 앱 주소가 유튜브 링크보다 먼저 나와 미리보기 카드가 유튜브 영상에서 habitschool.kr 로 바뀔 수 있다. 유튜브 미리보기가 중요하면 자리를 다시 정한다.
  - [x] retention 로그 확인(2026-12-10): `Checked 12 linked app accounts, 0 deleted from the app; removed 0 chat links and 0 share tokens.`
  - [x] Update Video Catalog 정기 실행이 12-14, 12-21 두 번 모두 통과(2026-12-26 확인). 수동 실행은 필요 없음

### Review (Phase 2 2차 묶음, 2026-12-10)
- 진행: 워크플로로 항목마다 구현 → 별도 검증 → 고침 → 재검증, 마지막에 세 관점(개인정보·보안, 정합성, 운영) 리뷰와 최종 점검. 중간에 사용량 한도로 멈춰 이어서 돌렸다(끝난 단계는 캐시).
- 리뷰에서 고친 것: D10 「Auth 실패 시 0건」 테스트가 실패한 배치에만 탈퇴 uid 를 넣어 규칙을 지키지 못함 → 첫 배치에 넣고, 지우기 직전에 매핑을 다시 읽어 그사이 다시 연결한 회원을 지우지 않게(d1b77d5). 키를 단 messengerbot 요청이 IP 제한을 통째로 건너뛰고 보낸 사람 값은 호출자가 정함 → 키 요청 전체 상한(분당 300, `MESSENGERBOT_KEYED_RATE_MAX`)과 대소문자·끝 슬래시 변형도 같은 상한(7fa79a0, eb83a47). 카탈로그 작업이 쓰기 토큰을 .git/config 에 둔 채 npm ci·npm test 실행 → persist-credentials false, 토큰은 커밋 단계 env 로만, git 훅 건너뜀(c8a366b 와 이 커밋). bot.id 로그 위조 → 이스케이프·길이 제한, 서로 다른 값 3개까지(3a1cc34). 숫자·문자열이 아닌 user.id 는 400. 셸에 KAKAO_BOT_ID 가 있어도 카카오 테스트가 통과하게. 탈퇴 정리 멈춤이 저절로 안 풀림 → `RETENTION_MAX_DELETED_ACCOUNTS` 와 README 절차(c66239d). 폰이 429·답 없는 JSON 을 조용히 버림 → 상태 코드와 본문 100자를 오류 로그로. 공개 저장소에 들어갔던 MessengerBot 키 → 교체를 배포 뒤 할 일로.
- 그대로 둔 것(이유): 재생목록에서 지운 쇼츠는 카탈로그에 남는다(첫 페이지 100개만 보여 지운 것과 오래된 것을 구분할 수 없음, 손으로 지운다). 카카오 원문 발화 로그는 그대로라 로그 줄을 꾸밀 수 있다(Phase 3 D12 에서 로그 정리). 보낸 사람 값 길이 검증과 Gemini 세션 맵 크기 상한(Phase 3, D13 과 함께). index.js 가 `RETENTION_MAX_DELETED_ACCOUNTS` 를 넘기는지 테스트 없음(한 줄 배선).
- 확인: `npm test` 325 pass(최종 점검이 내보낸 복사본에서 두 번), 바꾼 JS 파일 모두 `node --check`, 새 테스트마다 고치기 전 코드나 변이에서 실패 확인, 키·키 파일 추적 없음, 폰 스크립트 키 자리 그대로. 부하가 클 때 kakao-route·gemini-sanitize 의 시간 기반 테스트 2~3개가 가끔 실패(혼자 돌리면 통과, 원래 있던 문제).

### Phase 3 (2026-12-10, 브랜치 phase3)
- 먼저 항목마다 지금 코드와 앱 코드(c90a141f)로 아직 필요한지 다시 확인하고, 다른 사람이 그 결론을 반박해 본 뒤 고쳤다. 항목별 결과는 개선계획 문서의 「결과(2026-12-10)」 줄에 있다.
- [x] B6·B7·C3·C4·D11·D12·D19·D20 안내 문구, 명령 목록, 로그, 옛 앱 사본 (da1673f)
- [x] C2 !내습관 마지막 줄 (d4b41d2, f1e931e)
- [x] C8 !오늘 연속 기록 인원, 숨긴 식단 가리기 (2cb6fd7)
- [x] B5 친구 연결 기록을 앱과 같게 (ddbb47d)
- [x] D13 API 키 헤더만·상수 시간 비교 (b0aadc3)
- [x] D16 대화 기억 10턴, 빈 답에는 사과 문구, 낡은 스크립트 삭제 (f31681e, 28a7a80). SDK 이전은 미룸(까닭과 다시 볼 때는 개선계획 D16)
- [x] B3·D15 공유 페이지 워치 운동, 기간 순위 10분 기억 (e99ca4e)
- [x] D17 깨어 있는 방식 기록, 앱 전달사항 3·5·7·8번 (33ab754)
- [x] 공유 링크에 카톡 대화명을 저장하지 않음 (0822507)
- [x] D14 공유 링크는 만료하지 않는다(사용자 결정). 만들어 둔 만료 코드(d01a3fc)는 쓰지 않고 브랜치를 지웠다. 닫힌 링크와 영상 페이지에 「해빛스쿨 열기」를 넣었다.
- [x] GitHub Pages 의 옛 앱 사본(2026-03, 운영 Firebase 를 가리킴): 화면 파일을 지우고 지금 앱으로 보낸다. 옛 서비스 워커가 남은 브라우저도 새 sw.js 가 저장된 화면을 지우고 보낸다(버릴 Chrome 프로필로 확인: 옛 화면 → 배포 → 앱 주소, 남은 워커 0, 다른 페이지의 저장소는 그대로).
- 하지 않음: C7(1:1 채널을 쓰지 않음), B4(해당 회원 0명).
- 남음(Phase 3 밖): C6 2단계 — 명령 사용 수와 연결 실패 사유 세기.
- [x] 운영 RTDB `users/` 의 옛 키워드 기록 39건(10명) 삭제(2026-12-10 사용자 승인). `users/` 0건, 계정 연결 14건과 공유 링크 8건은 그대로.
- 사용자가 확인할 것: Render `SELF_PING_SLEEP_START_HOUR_KST=7`(워크스페이스에 다른 무료 서버가 없을 때만).

### Review (Phase 3, 2026-12-10)
- 진행: 네 관점(개인정보, !내습관·!오늘 계산, 서버 동작, 문구와 링크 만료)으로 따로 검토하고, 지적마다 다른 사람이 반박해 보았다. 확인된 것은 40dc6a8 에서 모두 고쳤다.
  - `!친구` 가 이름을 숨긴 회원의 앱 이름을 방에 썼다(Phase 3 전부터 있던 문제). 이제 「그 회원」이라고 한다. 친구 문서와 앱 알림에는 앱처럼 이름을 남긴다.
  - 공유 페이지의 포인트 합계에 숨긴 분야의 포인트가 들어갔다(전부터). 앱 갤러리처럼 0으로 센다.
  - !내습관: 최근 글의 공유를 취소한 회원은 포인트를 숨겨도 보너스 합계가 나왔다. 보너스와 포인트 줄은 회원 설정을 먼저 본다.
  - !내습관: 오늘을 먼저 적고 어제를 나중에 적은 회원은 30일 넘는 연속이 30일로 나왔다. 앱이 기록마다 적어 두는 연속(daily_logs.currentStreak)으로 잇는다.
  - !순위 가 이번 달 MVP 를 갤러리에 있다고 했다. 내 기록 탭에 있다.
  - 앱 전달사항 5번의 칸 목록(봇이 읽지 않는 칸 1개, 빠진 칸 7개)과 개선계획의 결과 줄 2개가 틀렸다.
- 운영 대조(읽기 전용, 건수만): 최근 사흘 안에 기록한 회원 71명 모두 새 연속 계산이 전체 기록으로 센 값과 같다. 30일 넘는 11명은 최근 30건만으로 세어도 같다.
- 고친 뒤 다시 확인(다른 검토자 둘): 고친 부분에 결함 없음(무작위 기록 6,000건으로 연속 계산 대조, 공개 설정 조합 약 13,000가지). 배포 준비도 막는 것 없음: 새로 꼭 필요한 환경변수 없음, 폰 스크립트는 그대로. 사소한 것 3건을 더 고쳤다 — 회원 문서가 없으면 공개 링크를 열지 않음, 연결 경고 로그의 uid 제거, D19 결과 줄.
- 확인: `npm test` 357 pass, 바꾼 파일 `node --check`, 키와 개인정보가 diff 에 없음.
- 배포(2026-12-10, main 374915b): 약 1분 뒤 새 버전 확인. `/`·`/health` 200, 닫힌 링크 404 + 「해빛스쿨 열기」, 영상 페이지 200, 키 없음·주소에 넣은 키 401, `/api/chat` 404. 옛 앱 주소는 지금 앱으로 넘어가고 admin.html 은 404. 단톡방 명령은 사용자가 실제 방에서 확인했다(2026-12-11).

## 2026-12-24 단톡방 게임 (브랜치 room-games)
- [x] 게임 7개와 게임 사이트의 공개 주소, 명령 사용 수 확인. 설계: `tasks/2026-12-24_해빛_게임_도전장_설계.md`
- [x] `!게임` 첫 판: 오늘의 게임 셋(NEON GLIDE, LATCHLINE, WIREBELL)과 1위 → 사용자 지적 「네온 말고 엄청 많은 게임 올라갔어」로 다시 만듦
- [x] `!게임` 다시: 공개된 우리 게임 7개가 하루 하나씩 「오늘 같이 할 게임」으로 돌아간다. 함께 하는 법(정원 반 초대 코드, THIRDSUN 1:1 코드, 식당 오늘의 러시, 등대섬 폭풍), 1위, 그 게임으로 바로 가는 링크. `!게임 식당` 처럼 고를 수 있다
- [x] 확인: `npm test` 전체 통과, 실제 사이트로 불러 봄(약 300자), 독립 검토 동작 결함 없음
- [x] 배포(2026-12-24, main e37238d): GitHub Test 통과, `/health` 200, 키 없는 요청 401. 새 답이 실제로 나오는지는 밖에서 볼 수 없어 방에서 확인한다
- [x] 예약 메시지는 3개까지이고 이미 다 쓰고 있다(사용자). 서버가 예약 알림의 첫 줄만 명령으로 읽게 해, 남은 안내 글 두 개의 첫 줄에 `!게임` 을 얹어 하루 2번 올린다
- [x] 위의 배포(2026-12-25 오후, 사용자 승인): 챗봇 a6fe96b. GitHub Test 통과, `/health` 200
- [ ] 사용자가 폰에서 안내 글 두 개의 첫 줄에 `!게임` 을 넣는다
- [x] 자랑하기가 카톡에 사진만 올라가던 것(사용자 신고): 카카오톡이 사진과 함께 온 글을 버린다. 메시지와 짧은 링크를 함께 복사하고 「링크도 보내기」를 더함(daily-arcade `feature/share-link`, 48절)
- [x] 사용자 제안으로 더 간단하게: 사진 파일 대신 글과 링크만 보내고, 점수가 담긴 링크(`/neon?s=12431`)의 OG 이미지를 서버가 그 판의 그림으로 그림. 붙여 넣기와 「링크도 보내기」는 없앰(같은 브랜치)
- [x] 위의 게임 사이트 배포(2026-12-25 밤, 사용자 승인, daily-arcade 9ac5944): 실제 주소에서 11개 게임의 점수 그림, 카톡 로봇에게 주는 제목과 그림, 한 판 뒤의 줄 확인
- [ ] 사용자가 실제 휴대폰 카카오톡에서 한 번 눌러 글, 링크, 그림이 함께 올라가는지 확인
- [x] `!게임` 세 번째(사용자 요청): LATCHLINE 은 재미가 떨어져 빼고, 모래 거인과 해빛 정원 안의 놀이(달리기, 알까기, 낚시)를 따로 넣어 10개가 돌아간다. 주소는 물음표 없이 짧게(`/run`, `/flick`, `/fish`, `/neon`, `/sand`, `/sun`). 순위는 늘 전체 최고 기록
- [x] 게임 사이트·정원·모래 거인: 로그인 없이 한 판 → 「로그인하고 자랑하기」 → 「단톡방에 올리기」. daily-arcade `docs/design.md` 48절
- [x] 배포(2026-12-25 0시, 사용자 승인): 게임 CDN SDK 1.6.0, 모래 거인 version 3, 해빛 정원 version 14(파일 53개 대조), 게임 사이트(daily-arcade a678329), 챗봇(cab520a). 짧은 주소 10개와 한국어 카톡 미리보기, `/fish` 가 바로 열리고 줄이 뜨는 것까지 확인. 실제 구글 로그인, 휴대폰 공유 창, 방의 `!게임` 답은 사용자가 확인한다
- [x] 방에서 `!게임` 이 새 모양으로 나오는 것을 사용자가 확인(2026-12-25)
- [x] 정원의 발굴 놀이가 공개되어(정원 version 15) `GAMES` 에 「해빛 발굴」(`/dig`)을 더하고, 모래 거인의 새 이야기(심장)에 맞춰 안내 문구를 고침. 11개가 돌아간다. 배포한 날의 게임이 바뀌지 않게 목록의 시작을 돌려 두었다
- [x] 위의 배포(2026-12-25 아침, 사용자 승인): 게임 사이트(daily-arcade 764f6bc), 챗봇(ab24822). 실제 `/dig` 가 바로 열리고 한 판 뒤 줄이 뜨는 것, 카톡 미리보기와 표지 확인. GitHub Test 통과, `/health` 200. 방에서 `!게임 발굴` 이 「해빛 발굴」로 나오는지는 사용자가 확인한다
- [x] 2단계 도전장(daily-arcade `feature/challenge`). 공유 링크가 이미 점수를 품고 있어 설계보다 작게 만든다: 새 표, `/c/번호`, 이름 칸 없음
  - [x] 점수 링크로 온 사람: 게임 위 줄에 「친구 점수 12,431점」
  - [x] 한 판 뒤: 이겼어요 / 비겼어요 / 319점 모자라요. 이기고 올리면 메시지에도 적는다
  - [x] 메시지와 카톡 미리보기의 권하는 말을 「이 점수 이길 수 있어요?」로. 점수 없는 놀이는 그대로
  - [x] 도전장으로 온 방문을 관제탑에서 따로 센다(3단계를 할지 정할 숫자)
  - [x] 테스트, 휴대폰 크기 브라우저 확인, 따로 맡긴 검토. 결과: 테스트 550개, 형식 검사, 빌드 통과, 9개 언어 확인, 검토 승인. 배포(2026-12-25 밤, 사용자 승인, daily-arcade 762660a): 실제 주소에서 도전 줄, 이김·비김·모자람, 카톡 로봇에게 주는 말 확인. 등급분류는 「지금 규모에서 받지 않는다」 그대로
- [ ] 3단계 방 대항전을 할지: 관제탑 유입의 「한 판 자랑 링크」 수와 그 가운데 한 판 한 비율을 일주일쯤 본 뒤(2027-01-01 무렵) 정한다
- 사용 현황(2026-12-25, `scripts/kpi.js`, 합계만): 세기 시작한 12-16 부터 열흘 동안 회원이 친 명령은 4번(안내 1, 연결 1, 게임 2). 예약 `!오늘` 은 날마다 1번 나갔고 예약 `!게임` 은 아직 0번. 새 명령보다 날마다 나가는 예약 글에 싣는 편이 방에 닿는다
- [x] 예약 `!오늘` 답에 오늘의 게임(이름, 최고 기록, 짧은 링크)을 싣는다(사용자 결정). `!게임` 과 같은 게임이고, 기록 요약 바로 뒤, 앱 주소보다 앞에 둔다(2026-12-26 사용자 결정: 카톡 미리보기가 첫 링크로 만들어져 해빛스쿨 대신 게임이 보이게). 확인: `npm test` 388 통과, 실제 기록으로 만든 답 374자·2초(쓰기는 막고 읽기만), 독립 검토 승인
  - [x] 배포(2026-12-26, 사용자 승인, 79d807e): `/health` 200, 키 없는 요청 401
  - [ ] 밤 `!오늘` 이 방에서 접히지 않는지와 미리보기에 게임 그림이 나오는지 사용자가 확인
- [x] 월요일과 매달 1일 `!오늘` 이 약 620자라 카톡이 접던 것: 붙는 베스트 3을 이름과 점수만 한 줄씩으로 줄임. `!지난주베스트`, `!지난달베스트` 를 직접 치면 자세한 표 그대로. 실제 기록으로 만든 지난 월요일 셋과 12-01 답이 442~485자. 월요일이 1일인 날(다음은 2027-02-01)은 둘 다 붙어 더 길다
  - [x] 배포(2026-12-26, 사용자 승인, 01ac8f1): GitHub Test 통과, `/health` 200, 키 없는 요청 401
  - [ ] 월요일(2026-12-28) 밤 답이 방에서 접히지 않는지 사용자가 확인
- [x] 이름 칸이 로그인 메일 주소인 회원의 주소가 방에 나갈 수 있던 것(전부터): 최근 30일 기록 회원 218명 가운데 3명, 가장 높은 순위 73위라 최근 네 주에는 나가지 않았다(읽기 전용, 건수만). 순위·베스트 3·`!내습관` 은 연결된 대화명이나 「익명 학생」으로, `!친구` 답은 「그 회원」으로, 공유 페이지와 하루 영상은 「해빛 학생」으로. 이름이 없을 때 메일 앞부분(「계정 …」)이나 회원 번호를 쓰던 것도 없앰(`utils/emailAddress.js`)
  - [x] 배포(2026-12-26, 사용자 승인, 0134c70): GitHub Test 통과, `/health` 200, 키 없는 요청 401
- [x] 카톡 브라우저에서 게임 아래가 잘리고 크기가 변하던 것(사용자 신고): 게임 높이를 실제 자리로 재고, 위아래 막대가 접혀도 크기를 지킴. 「브라우저로 열기」 안내는 한 줄(36px). daily-arcade `docs/design.md` 53절. 배포(2026-12-26, 사용자 승인, daily-arcade 7281abd): 실제 주소에서 카톡 조건으로 확인
  - [ ] 사용자가 실제 카카오톡에서 확인
- [x] 카톡 안에서 낸 점수가 로그인하러 브라우저로 나가면 사라지던 것: 점수를 서명해 주소에 실어 보내고 구글 로그인으로 바로 이어짐. daily-arcade `feature/in-app-play`, 54절
  - [x] 배포(2026-12-26, 사용자 승인, daily-arcade cb0aafc): 실제 주소에서 카톡 조건으로 한 판 → 서명된 점수가 실린 주소 → 보통 브라우저에 그 점수가 뜸 → 구글 로그인 화면까지 확인
  - [ ] 실제 카카오톡과 구글 로그인으로 점수가 순위표에 오르는지 사용자가 확인
- 앞선 배포 기록: 런비커스 안내(82296ad)는 12-15, 명령 사용 수 세기(b720bf0)는 12-16 에 배포하고 실제 방에서 확인했다.

## 2026-12-29 「이번 주 3번 함께」 (브랜치 room-games)
- 까닭(읽기 전용, 합계만): 10-15~12-01에 첫 기록을 남긴 278명 가운데 첫 주에 하루만 기록한 182명은 2명(1%), 사흘 이상인 60명은 37명(62%)이 3~4주 차에도 기록했다(원래 열심인 사람일 수 있어 원인이라고 단정하지 않는다). 12-22 주에 기록한 77명 가운데 34명이 하루나 이틀에 그쳤다
- 기준선: 12-21~27 주에 사흘 이상 기록한 회원 41명, 이틀 17명
- [x] 2027-01-04(월)부터. 월요일 `!아침` 이 한 주를 열고 지난주에 세 번 이상 기록한 인원을 말한다. 금요일 `!아침` 은 오늘 시작해도 된다고 말한다. 수~일 `!오늘` 은 채운 인원과 한 번 남은 인원을 말한다(일요일은 채운 인원만). 이름은 쓰지 않는다
- [x] 밤 글 길이: 영상 제목은 `!오늘` 에서만 60자로 줄이고(`!영상추천` 은 그대로) 마무리 말을 줄였다. 길이 테스트가 가짜 영상 함수를 써서 실제 경로에서 제목이 줄지 않는 것을 가리고 있어, 실제 함수를 지나게 고쳤다
- [x] 확인: `npm test` 406 통과. 지난주 실제 기록으로 만든 답(방에 올리지 않음)의 수~일 인원이 원본 문서로 따로 센 값과 같다. 가장 긴 영상 제목으로도 평일 약 420자, 월요일 487자(앞서 527자). 따로 맡긴 검토에서 지적 없음
- [x] 배포(2026-12-29, 사용자 승인, 4935e31): GitHub Test 통과, 키 없는 요청 401, `/health` 200(올린 뒤 한 번 502, 어제 배포 때와 같다)
- [ ] 2027-01-04(월) 아침 글과 01-06(수) 밤 글이 방에 나온 것을 사용자가 확인
- [ ] 2027-01-25 무렵: 한 주에 사흘 이상 기록한 회원 수를 기준선과 견준다
- 다음 후보(정하지 않음): 밤 글의 「처음 기록한 분」에 응원 권하기와 갤러리 링크(최근 4주 댓글 102개 가운데 96개가 관리자 계정이고, 댓글을 단 회원은 3명)

## 2026-12-31 예약 `!아침` 에 답이 없던 일 (브랜치 room-games)

- [x] 원인: 폰 로그에 08:00:17 수신, 08:00:18 HTTP 429 `Too Many Requests`. 우리 서버의 429는 JSON이므로 Render가 낸 답이다. 서버는 01시 뒤로 잠들어 있었고 08:07에도 잠들어 있었다. 12-30 아침도 서버에 온 기록이 없고 09:37에 잠들어 있었다(그날 폰 로그는 보지 않음)
- [x] 폰 스크립트 v6: Render가 낸 429, 502, 503이면 30초, 1분, 2분, 4분 뒤에 다시 보낸다. 우리 서버가 JSON으로 답한 것은 다시 보내지 않는다
- [x] 따로 검토받아 고침: 예약 글만 다시 보낸다(회원이 여러 번 친 명령의 답이 몇 분 뒤 겹쳐 올라가거나 `!연결` 이 두 번 가지 않게). 다시 보낸 것이 시간 초과되면 방에 알리지 않는다
- [x] 사용자가 폰에 v6을 붙여넣었다(12-31 저녁). 그 뒤 방에서 친 `!오늘` 이 서버에 세어졌다(키와 연결은 맞음)
- [ ] 2027-01-01 08:00 예약 `!아침` 에 답이 나오는지 확인. 다시 보내기가 실제로 서버를 깨우는지는 이때 처음 확인된다

## 2026-12-28 아침에 시작하게 하는 `!아침` (브랜치 room-games)
- 까닭(읽기 전용, 합계만): 12-16부터 13일 동안 회원이 친 명령은 4번, 자유 질문 0번이고 방에 닿는 것은 예약 글이다. 그날 첫 기록의 절반(617건 중 304건)이 오전 6~11시인데 기록 이야기를 하는 `!오늘` 은 밤에만 나간다
- 기준선: 하루 기록 회원 평균 41명(12-21~27, 성탄절 주), 그 앞 세 주 48~51명. 한 주에 한 번이라도 기록한 회원 78명(앞 세 주 93~97명)
- [x] `!아침`: 쉬운 습관 하나(식단, 운동, 마음이 하루씩 돌아가며 9가지), 어제 기록한 인원과 그 분야 인원, 그 탭을 여는 앱 링크. 이름은 쓰지 않는다. 어제 기록을 못 읽으면 인원 줄만 빠진다
- [x] 확인: `npm test`, 실제 기록으로 만든 답(약 140자, 방에 올리지 않음), 링크가 앱 주소로 넘어가도 탭 이름이 남는 것(로그인 안 한 화면), 따로 맡긴 검토에서 지적 없음
- [x] 배포(2026-12-28, 사용자 승인, 46c746f): GitHub Test 통과, `/health` 200, 키 없는 요청 401. 방에서 `!아침` 이 잘 나오는 것을 사용자가 확인(2026-12-28)
- [x] 배포 뒤 사용자(「완료」, 2026-12-28. 예약으로 나간 수는 `scripts/kpi.js` 로 확인): 아침에 나가는 안내 글의 첫 줄에 `!아침` 만 한 줄로 적는다. 폰 스크립트는 그대로다
- [ ] 4주 뒤(2027-01-25 무렵) 하루·주간 기록 회원 수를 기준선과 견주어 계속할지 정한다
- [x] 밤 `!오늘` 을 아침과 잇기(사용자 결정, 2026-12-28): 어제 인원을 나란히, `!아침` 이 권한 분야의 인원, 처음 기록한 분과 돌아온 분(앱 복귀 보너스와 같이 7일 이상 쉰 뒤) 인원. 늘 붙던 「대단해요!」 대신 늘었을 때만 늘었다고 하고, 적을 때는 줄었다고 하지 않는다(낮에 물으면 늘 어제보다 적다). 앞선 날을 못 읽으면 비교 줄만 빠진다
  - [x] 확인: `npm test` 403 통과. 최근 아흐레 실제 기록으로 만든 답(방에 올리지 않음)은 평일 380~420자, 월요일 523~527자로 지금 나가는 글(393~419자, 519~530자)과 비슷하다(가장 긴 영상 제목 기준). 이레 동안의 처음·돌아온 인원이 회원별 전체 기록으로 센 값과 같다. 따로 맡긴 검토에서 막는 것 없음
  - [x] 배포(2026-12-28, 사용자 승인, 8cc8567): GitHub Test 통과, 키 없는 요청 401, `/health` 200(올린 직후 한 번 502 뒤 바로 돌아옴)
  - [ ] 밤에 나간 글이 방에서 접히지 않는지와 미리보기에 게임 그림이 나오는지 사용자가 확인
