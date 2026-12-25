# Lessons Learned

## 2026-03-23

### Git Rebase 시 --ours / --theirs 방향 주의
- **실수**: `git rebase origin/main` 중 충돌 해결할 때 `git checkout --theirs index.js` 사용
- **결과**: rebase에서 `--theirs`는 내 feature 브랜치의 커밋을 의미 → 모놀리식 index.js가 main에 들어감
- **올바른 규칙**:
  - rebase 중 `--ours` = 리베이스 대상(main/HEAD) ✅
  - rebase 중 `--theirs` = 내가 replay하려는 커밋 (feature)
  - merge 중에는 반대: `--ours` = 현재 브랜치, `--theirs` = 병합 대상
- **예방법**: 충돌 해결 후 반드시 `git diff HEAD..origin/main -- <file>` 로 의도한 방향인지 검증

### 루트 폴더 동기화 습관
- feature 브랜치 작업 중 main이 많이 앞서갈 수 있음
- 작업 시작 전 항상 `git fetch origin && git status` 로 로컬/원격 차이 확인
- 로컬 WIP 변경사항은 `git stash push -m "설명"` 으로 명시적 메시지와 함께 보관

### Worktree 브랜치 삭제 순서
- worktree가 살아있는 브랜치는 `git branch -d` 불가
- 반드시 `git worktree remove <path> --force` 먼저 → 그 다음 `git branch -d`
- 원격 삭제: `git push origin --delete <branch>`

### PR 작업 완료 후 정리 루틴
1. `git checkout main && git pull origin main`
2. `git worktree list` → 남은 worktree 제거
3. `git branch --merged main` → 머지된 로컬 브랜치 일괄 삭제
4. `git push origin --delete <merged-branches>`
5. `git stash list` → 오래된 stash 정리

## 2026-04-04

### Separate app repo assumption check
- Mistake: I assumed the Habits School app UI lived in this chatbot repository and added app-side profile UI here.
- Rule: Before editing app/frontend files for a cross-system feature, confirm whether the production app is in the same repository or a separate project/versioned codebase.
- Safer pattern: Split work into `chatbot-side changes in this repo` and `app-side changes in the app repo`, then implement each part only in the correct codebase.

### Social friendship must match the product rule, not the easiest data write
- Mistake: A one-way `friends` array update is easy to implement, but it does not satisfy a product flow where social challenges require both sides to recognize the friendship.
- Rule: When a social feature depends on mutual consent, model friendship as `request -> accept/decline -> active`, keep a dedicated source of truth like `friendships/{pairId}`, and treat `users.friends` as a cache only.
- Rollout rule: If legacy one-way friend data exists, reset or explicitly migrate it before turning on the new flow; do not mix old direct-array friendships with the new request/accept contract.

### Prefer one-tap product flows over copy-paste when app and chatbot can cooperate
- Mistake: I initially optimized the existing code-based linking flow instead of first asking whether the chatbot and app could complete the account connection through a direct handoff.
- Rule: For cross-system onboarding, check whether a bot-issued short-lived link plus in-app confirmation can replace manual copy/paste. If the app is logged in and both systems are under our control, default to `chat -> deep link -> in-app confirm` before settling on code entry UX.

### Shared invite links can serve both growth and social graph flows
- Mistake: I treated referral links and friend connections as separate UX paths even though the product already had a strong shared intent signal: one person explicitly sharing a personal invite link.
- Rule: When an app already has a durable personal invite link, evaluate whether that link should unify acquisition and social connection. For existing members, prefer `open link -> in-app confirm -> active friendship`; for new members, consider `signup attribution + friendship` in one flow if the consent signal is strong enough.

### Auth links and auth codes must never be emitted into shared rooms
- Mistake: I improved the one-tap connect flow, but I did not immediately re-check whether the transport channel was private. A short-lived auth link is still unsafe if the room itself is shared.
- Rule: Before shipping any login, registration, mapping, or account-link command, verify whether the response can appear in a group room. If yes, block the sensitive command there and require a direct 1:1 chat or an additional second-factor confirmation.

### Shared-room fallback messages must explain the next click path
- Mistake: After blocking `!연결` in shared rooms, I only told users to use a 1:1 chat and did not explain how to actually reach that 1:1 window from Kakao.
- Rule: When a secure command is blocked in a shared room, the warning must include the concrete navigation path to the private chat or channel window. "Use 1:1" alone is not enough if the platform flow is not obvious.

### Prefer the actual entry URL over procedural navigation when it already exists
- Mistake: I replaced an unsafe shared-room link with a safe but clumsy search instruction, even though the product already had a stable Kakao channel URL in the app.
- Rule: If a verified direct entry link already exists for the target flow, use that link in chatbot guidance instead of asking users to search or navigate manually.

### Do not trust MessengerBot's `isGroupChat` for account-link security
- Mistake: I assumed MessengerBot would reliably mark open chats as `isGroupChat=true`, then used that flag as the only gate for sensitive connect commands.
- Rule: In MessengerBot integrations, treat account linking and manual registration codes as unsafe in every room unless the transport is explicitly private and verified. Do not rely on `isGroupChat` alone for security decisions.

### Keep security warning copy as short as the user-requested interaction allows
- Mistake: I kept adding fallback and extra help text after the user had already provided the exact warning shape they wanted.
- Rule: When the user specifies the exact scope of a warning message, keep only that content unless extra text is required for correctness or safety.

### Fast command routes must bypass logging and model setup
- Mistake: I let fixed Kakao commands wait on `checkAndLogHabits()` before command routing, and I missed an explicit `!앱` route, so simple help messages became slow and could fall through to Gemini.
- Rule: In chat routers, handle deterministic commands like help/app/status before any logging, persistence, or model-session setup. Add route tests that prove `!앱` and `!도움말` do not call logging or Gemini code.

### Keepalive cadence needs margin over the platform sleep threshold
- Mistake: I matched the external keepalive almost exactly to Render's 15-minute idle cutoff. GitHub Actions schedule jitter left occasional gaps long enough for cold starts to return.
- Rule: When a host sleeps after N idle minutes, do not schedule keepalive at N-1. Leave several minutes of buffer for scheduler drift; for a 15-minute cutoff, prefer 10-minute cadence.

### App guidance should optimize for app usage, not the side workflow I just implemented
- Mistake: After adding a convenient `!연결` path, I let `!앱` guidance over-focus on 1:1 connection instead of the user's real goal: helping people use the Habits School web app well.
- Rule: For entry/help commands like `!앱`, center the primary product action. Mention account linking only as a secondary, task-specific step, and only when that command is explicitly about linking.

### Open-chat-bot onboarding triggers must use the real production welcome copy
- Mistake: I initially generalized the open-chat-bot welcome detector with broad keywords before confirming the exact production welcome message text.
- Rule: When a platform bot message is being used as a trigger, capture the real first-line production copy and match that concrete pattern before widening the detector. Prefer exact first-line matching over loose substring keywords when the goal is to react only to one specific automation message.

### Confirm existing in-app transition paths before proposing new CTA work
- Mistake: I suggested adding a simple-to-basic app transition CTA before confirming whether that path already existed in the app.
- Rule: Before proposing new onboarding or transition UI, verify whether the app already has that button or flow. If it already exists, prefer tightening external guidance copy instead of adding redundant navigation.

### Platform message-length limits must shape the final operating copy
- Mistake: I drafted reservation-message ideas before checking the real platform limit, and the final operating channel only allows about 30 characters.
- Rule: For bot automation or scheduled-message copy, confirm the channel's actual character limit first and optimize the final wording to fit the tightest real constraint. When command triggers already do the heavy lifting, keep the operator-entered copy minimal.

### Kakao BasicCard changes must be checked against schema-required fields
- Mistake: I accepted a frontend/app-side explanation for `!연결` failure without re-checking the chatbot's final Kakao payload shape, and the direct cause was a chatbot `basicCard` missing `thumbnail.imageUrl`.
- Rule: Whenever a Kakao response uses `basicCard`, verify required schema fields in the builder itself and add tests that assert those fields are present so console-only failures do not slip through.

### School-role products need explicit role-safe honorific rules
- Mistake: I let the AI prompt say users may call the assistant `코치님` without also forbidding the reverse, and the model started calling students `OOO 코치님`.
- Rule: In products with named roles like school/coach/classroom, explicitly pin both sides of the relationship. State who the assistant is, who the user is, and which honorifics are forbidden so the model never mirrors the assistant's title back onto the user.

### First-time onboarding help should prefer ordered steps over compressed summaries
- Mistake: I optimized `!도움말` for brevity, but new users could not easily tell how to join and start participating.
- Rule: When a help command is meant to start product participation, lead with a numbered click-by-click flow such as entry link -> login -> install -> first record. Keep shortcut summaries for secondary commands like `!앱`, not the main onboarding help.

### Social share flows need direct image delivery and bundled typography
- Mistake: I treated `!공유` like a thumbnail link card and relied on runtime font availability, which led to weak Kakao delivery and broken Korean text on the generated image.
- Rule: For chat share features, send the image itself first when the platform supports it, then follow with the invite CTA/link. For generated Korean visuals, bundle a known font in the repo and render text from that asset instead of assuming the server OS font stack will work.

### Square source thumbnails should stay square in social share cards
- Mistake: I redesigned the `!공유` card around wide media slots even though the underlying habit thumbnails are produced as 1:1 assets, which made the card feel cropped and less intentional.
- Rule: When a source media pipeline already emits square thumbnails, default the share layout to square frames too. Remove redundant explanatory header copy before sacrificing the native aspect ratio of the actual content.

### Revised preview images should use a fresh filename when the client may cache local media
- Mistake: I reused `share-card-preview.png` after changing the renderer, which made it easy for the chat client to keep showing an older cached preview and created confusion about whether the design actually changed.
- Rule: When showing before/after image revisions in the desktop app, write the new render to a uniquely named file and share that exact path so the visible preview cannot be a stale cache hit.

### Share images and share CTAs should not compete in the same first Kakao bubble
- Mistake: I initially bundled the `!공유` image and invite copy into one Kakao response, which made the first impression feel busy even after the image design itself improved.
- Rule: For Kakao share flows, let the first bot response be media-only when the goal is visual sharing. Send referral or app CTA text as a separate follow-up callback message so the shared image lands cleanly first.

### MessengerBot open-chat delivery has different constraints from Kakao skill delivery
- Mistake: I fixed the Kakao skill path for `!공유` first, but I did not re-check that the live open-chat room was actually using the MessengerBot webhook path, which still serialized everything into one text bubble.
- Rule: When a bot behavior is reported from the actual Kakao room, verify the transport first. If the room is powered by MessengerBot, shape the server response for MessengerBot's text-only relay constraints and update the local phone script when multi-message behavior is needed.

### Scheduled OpenChatBot commands must tolerate operator copy
- Mistake: I implemented weekly/monthly best commands assuming the scheduled message would be exactly the command, but real OpenChatBot reservations may use the first line as a trigger and include explanatory copy below it.
- Rule: For scheduled OpenChatBot posts, parse and test the first line/first token as the command and ignore follow-up copy. Add regression cases for both the current phone script's canonical forwarding and older scripts that forward the whole reservation body.

### Public share links should look like short links, not exposed auth tokens
- Mistake: I first exposed the Haebit public gallery as `/h/:token`, which made the link look like a bearer token and feel longer/less trustworthy even though the page was intentionally public.
- Rule: For no-login share pages, use a short, non-sequential public code in the shortest safe route, keep it distinct from auth/link tokens, and add rate limiting or equivalent brute-force friction on public code lookup routes.

### Long media generation needs an immediate progress surface
- Mistake: I linked directly to a dynamically rendered MP4, so the browser showed a blank white page while FFmpeg worked and users had no idea whether anything was happening.
- Rule: Any generation task that can take more than a few seconds must return an immediate HTML/status surface, start work asynchronously, expose meaningful stage-based progress, and only attach the final media after the job is ready. Chat copy must set a realistic wait-time expectation before the user opens the link.

### Montage media should be framed as product content, not raw letterboxed input
- Mistake: I padded photos and videos against black, which made mixed aspect ratios look like unfinished source footage instead of a designed Habits School story.
- Rule: For generated social video, place mixed-aspect media inside a branded scene with date/category context and intentional neutral framing. Treat letterbox space as layout, not empty black pixels.

### Balanced sampling can still hide later categories
- Mistake: I capped the three-day montage at nine items and selected each day's media by array position. Diet photos came first, so later strength-training videos were silently excluded even though the selection looked date-balanced.
- Rule: When a user asks for a complete multi-day story, do not use position-based sampling that favors earlier categories. Include every normal product record item, preserve date/category order, and shorten scene durations dynamically when the source count grows.

### Long journal text needs dedicated pagination and centered composition
- Mistake: I reused the generic left-aligned title slide for gratitude journals and truncated the text, causing the journal to look pushed left and leaving parts undisplayed.
- Rule: Give reflective long-form text its own centered card layout. Paginate the full text across multiple slides when needed instead of shrinking it excessively or truncating it.

### Public links must not trigger expensive media generation
- Mistake: The Haebit video status page started FFmpeg work when someone opened the shared link. Repeated opens, Render restarts, or cache expiry could turn ordinary viewing into repeated heavy generation.
- Rule: Expensive media work must be started by an authenticated or intentional command path, not by public link viewing. Public pages should poll status and serve/download completed output only; if no job exists, tell the user how to request generation again.

### Video generation must budget memory, not just duration
- Mistake: I treated a three-day montage as acceptable after shortening scene durations, but the service still had to download many source files, create many FFmpeg segments, synthesize BGM, and hold completed MP4 buffers in a small Render instance.
- Rule: For server-side media generation on constrained instances, cap the source window and media count conservatively, stream remote media to disk instead of buffering it in Node memory, keep completed-result caches small, and make generated clip duration obey the timeline budget.

### Ambiguous media sources must be resolved before designing storage logic
- Mistake: I interpreted "my videos" as Habits School record media even though the user meant external YouTube longform videos from other channels.
- Rule: When a request mentions "my video", "my image", or another broad media source, identify the source system first (app records, generated assets, YouTube playlist/channel, manual list) before planning schemas, privacy rules, or automation behavior.

## 2026-08-15

### Prove a config flag took effect, not just that it did not error
- `thinkingConfig.thinkingBudget = 0` was accepted by an SDK old enough to have dropped an unknown field silently, and a silently-dropped flag looks exactly like a working one: no error, plausible reply.
- Rule: when a setting is supposed to change behaviour, measure the behaviour. `thoughtsTokenCount` went 260 -> absent, which is proof; "it did not throw" is not.
- Rule: prefer a knob with an observable side effect over one you can only assume worked.

### When you cannot reproduce it, fix the source and guard the boundary
- Mistake pattern to avoid: six sampled API calls came back clean, which says nothing about an intermittent fault. Declaring it fixed because the happy path passed would have shipped nothing.
- Rule: for an intermittent fault you cannot trigger, remove the mechanism that produces it *and* add a guard where it would surface. Either alone leaves you unable to tell whether it is gone.
- Rule: build the guard from the real captured artifact. The test uses the exact string that leaked into the chat room, not an example I invented, so it fails if my mental model of the shape was wrong.

### A control character can break a regex with no error anywhere
- Real incident: patching `` into a regex literal wrote a literal backspace (0x08) into the file. `node --check` passed, the file looked right in an editor and in grep, and the regex simply never matched.
- Rule: when a regex silently fails to match text you can see matches it by hand, extract the literal from the file and inspect its bytes (`cat -A`, `JSON.stringify`) before rewriting the logic.
- Rule: write the test before the tricky edit. The behaviour test caught this instantly; syntax checks and code review could not.

### Suspect the verification command before the system
- Mistake: my curl check embedded `!` in a JSON body from bash and mangled the utterance, so production answered an unrelated question. It read exactly like a serious product bug, and I nearly reported one.
- Rule: when a check produces a result that makes no sense for the change you made, re-run it through a different path before drawing any conclusion. Here the same request built in Node returned correct answers, which located the fault in the check.
- Rule: a passing check built the same broken way would have been equally worthless. Fragile harnesses fail in both directions.

### Verify the platform's data before designing a filter around it
- Mistake: I built, tested, and "verified" a room-name allowlist without reading one real production log line. MessengerBot R v0.7.29a reports `room` as the notification title, which for this open chat is the *speaker's* nickname, so five people in one room produced five different `room` values. Every test passed because every fixture used room names I invented.
- Rule: For any filter over external data, read real samples first. Two log lines would have prevented the whole design.
- Rule: A green suite proves the comparison works, not that the input means what you assumed. Verify input semantics separately from gate behavior.
- Warning sign I ignored: the repo already recorded that `isGroupChat` is false for open-chat traffic. Untrustworthy metadata on one field should have made me suspect the others.
- Platform note: v0.7.29a has no `BotManager`/`Event` API, so no `channelId`. The legacy `response(room, msg, sender, isGroupChat, ...)` signature exposes no reliable room identifier at all. Room scoping on this version can only be operational.

### A dead constant reads as a working feature
- `GROUP_ROOM_NAME` sat in the phone script for months, declared and never referenced. It made the script look room-scoped, and a past session even "fixed" its value — which could not have changed anything, because nothing read it. It also made the owner reasonably believe rooms were filtered.
- Rule: Delete unused configuration rather than leaving it as documentation. A constant that looks like a setting is a claim about behavior; if nothing reads it, the claim is false.
- Rule: When someone says a filter "works", confirm the code path actually runs before agreeing. Here "it works" meant "nothing is filtered", which looks identical from inside the room.

### Firestore Timestamps do not survive `new Date(value)`
- Mistake: this repo read `chatbotLinkCodeExpiresAt` with `new Date(expiresAt)`, but the app writes it with `admin.firestore.Timestamp.fromDate(...)`. `new Date(<Timestamp>)` is Invalid Date, so every valid link code was judged expired and `!등록 <코드>` never once succeeded.
- Rule: When reading a field another system writes, grep the writer to see the actual type. Do not assume ISO strings.
- Rule: Normalize cross-system timestamps through one helper accepting Timestamp, `{seconds, nanoseconds}`, Date, epoch number, and ISO string, returning NaN otherwise.
- Rule: Write the regression test so it asserts the *broken* parse as a precondition. `assert.ok(Number.isNaN(new Date(timestamp).getTime()))` documents why the helper exists and fails loudly if the platform ever changes.

### A generic failure message hides a total outage
- Mistake pattern: the expiry bug returned the same "코드를 확인하지 못했어요" as a typo or a used code, so a feature that worked 0% of the time looked like ordinary user error for months.
- Rule: When a code path has several distinct failure causes, keep them distinguishable in logs even if the user-facing copy stays simple. Identical messaging for "wrong input" and "we are broken" delays discovery indefinitely.

### Match client timeouts to the host's cold-start time, not to a guess
- Mistake: the phone script used a 15s HTTP timeout while Render warns an idle instance needs 50s or more to wake. Every cold start surfaced as `SocketTimeoutException` and looked like the bot was down.
- Rule: When a client calls a service that can scale to zero, set the timeout above the documented cold-start ceiling, and remember that scheduled keepalives with sleep windows guarantee cold starts inside those windows.

### Verify the platform's data before designing around it
- Mistake: I built and "verified" a room-name allowlist without reading one real production log line. MessengerBot R v0.7.29a reports `room` as the notification title, which for this open chat is the *speaker's* nickname, so five people in one room produced five different `room` values. Every test passed because every fixture used room names I invented.
- Rule: For any filter over external data, read real samples first. Two log lines would have prevented the whole design.
- Rule: A green suite proves the comparison works, not that the input means what you assumed. Verify input semantics separately from gate behavior.
- Platform note: MessengerBot R v0.7.29a has no `BotManager`/`Event` API, so `channelId` is unavailable. The legacy `response(room, msg, sender, isGroupChat, ...)` signature exposes no reliable room identifier at all, and `isGroupChat` is false even for open-chat traffic. Room scoping on this version can only be operational, not enforced in code.

### Chat commands need the user's natural word order as aliases
- Mistake: I added `!영상추천` and `!유튜브추천`, but the user naturally typed `!추천영상`, which fell through to Gemini and produced an unrelated old recommendation.
- Rule: For Korean compound chat commands, include the likely reversed word order and user-used wording as deterministic aliases before allowing the message to reach freeform AI handling.

## 2026-09-24

### SDK가 넘긴 배열을 그대로 보관하는지 확인하기
- 실수: `model.startChat({ history: DEFAULT_CHAT_HISTORY })`에 공유 상수를 넘겼다. SDK는 그 배열을 그대로 `_history`로 쓰고 매 턴 push해서, 모든 회원이 대화 기록 하나를 공유했다(개인 기록 섞임 + 토큰 무한 증가).
- 규칙: 상태를 쌓는 SDK 객체에 기본값을 넘길 때는 항상 복사본(`structuredClone`)을 넘긴다. 세션이 분리되는지 테스트로 고정한다.
- 발견법: 서로 다른 세션인데 promptTokenCount가 호출마다 늘면 상태 공유를 의심한다.

### 매 요청에 붙는 큰 참조 목록은 토큰부터 재기
- 목록 전체(1.36만 토큰)를 시스템 지시문에 넣지 말고, 임베딩으로 후보 몇 개만 추려 프롬프트에 넣는다.

## 2026-10-07

### 이 환경의 Bash heredoc은 `\n` 이스케이프를 실제 줄바꿈으로 바꾼다
- 실수: `node - <<'EOF'` 안의 JS 문자열에 `'\n'`을 넣어 소스를 고쳤더니, 파일에 실제 줄바꿈이 들어가 문법 오류가 났다(두 번 반복).
- 규칙: 소스 파일 수정은 Edit 도구로 한다. 스크립트로 고쳐야 하면 이스케이프가 필요 없는 방식(파일에서 잘라 붙이기)만 쓰고, 끝나면 `git diff --stat`으로 파일 전체가 바뀌지 않았는지 확인한다.

## 2026-11-11

### 앱과 봇을 비교하기 전에 두 저장소 모두 원격과 맞춘다
- Mistake: 로컬 main 이 origin 보다 뒤처진 채로 "봇에 배지 코드가 없다"고 보고했다. 실제로는 한 달 전에 들어가 있었다. 같은 날 "`/simple` 은 낡은 주소"라고도 했는데 앱 코드에서 심플형은 살아 있었다.
- Rule: "없다"고 말하기 전에 `git fetch && git status -sb` 로 뒤처짐을 확인하고, 앱 쪽 주장은 폴더 유무가 아니라 라우팅 코드(`js/app-mode.js`)로 확인한다.

## 2026-12-04

### 앱 변화 점검의 주어는 챗봇이다. 앱 저장소 일은 따로 넘긴다
- 실수: "해빛스쿨 업데이트에 대해 수정·보완할 부분"을 정리하면서 계획 이름을 그냥 '개선 계획'으로 두고, 앱 저장소 일(CHANGELOG, 개인정보처리방침, 앱 푸시 트리거)을 챗봇 할 일 목록에 섞었다. 사용자는 해빛스쿨 개선 계획으로 읽었고, 원한 것은 "앱 변화에 맞춰 챗봇이 바뀌어야 할 부분"이었다.
- Rule: 챗봇 세션에서 앱 변화를 점검하면 항목마다 "앱 변화(버전) → 챗봇에서 생기는 문제 → 챗봇 변경"으로 쓰고, 문서 제목에도 그 범위를 적는다.
- Rule: 점검 중 나온 앱 저장소 일은 챗봇 계획에 섞지 않고, 해빛스쿨 세션에 넘길 전달 문서로 따로 만든다. 앱 저장소에는 직접 쓰지 않는다(다른 세션이 작업 중일 수 있다).

### 이 폴더의 체크아웃은 밖에서 main 으로 바뀐다. 브랜치 작업은 worktree 에서 한다
- 실수: 1차 리뷰 중 브랜치가 main 으로 바뀐 것을 리뷰 에이전트 탓으로 적었다. 그 뒤로도 reflog 에 `checkout: moving from <branch> to main`(07:55, 08:51, 08:59)과 `main to main` 이 내가 아무것도 하지 않을 때 찍혔다. 브랜치를 만들거나 커밋한 지 1분 안팎에 일어난다. Phase 2 1차 구현 때는 이 때문에 에이전트들이 커밋하지 못하고 작업을 작업 사본에 남겼다(한 에이전트는 따로 클론해서 커밋).
- Rule: 이 저장소에서 main 이 아닌 브랜치로 일할 때는 메인 폴더에서 브랜치를 바꾸지 말고 `git worktree add .claude/worktrees/<branch> <branch>` 로 따로 연다(node_modules 는 PowerShell `New-Item -ItemType Junction` 으로 연결). 메인 폴더는 main 그대로 둔다.
- Rule: 에이전트 프롬프트에는 작업할 worktree 경로를 적고, 시작할 때 `git branch --show-current` 가 기대와 다르면 커밋하지 말고 패치와 커밋 메시지를 스크래치에 남기라고 적는다(이번에 그렇게 해서 잃은 것이 없었다). 리뷰·검증 에이전트에게는 여전히 checkout/switch/stash/reset/restore/add/commit 과 저장소 쓰기를 금지한다.

### 이 저장소 작업 사본은 CRLF 일 수 있다. 스크립트 치환 전에 줄 끝을 맞춘다
- 실수: Node 스크립트로 여러 줄 문자열을 치환하려다 파일이 CRLF 라 일치하지 않았고, 고치려고 `node -e` 안에 `\r\n` 을 넣었다가 셸 이스케이프로 스크립트가 깨졌다.
- Rule: 여러 줄 치환은 Edit 도구로 한다. 스크립트를 써야 하면 읽은 뒤 `\r\n`→`\n` 으로 맞추고 쓸 때 되돌린다. 스크립트 파일 자체는 Edit 도구로 고친다(셸 안에서 이스케이프를 쌓지 않는다).

### "다른 매핑 = 옛 대화명"으로 보기 전에 플랫폼을 본다
- 실수(기존 코드): linkByCode 가 같은 앱 계정의 다른 키를 모두 옛 대화명으로 보고 지워서, 그룹방에서 코드를 쓰면 카카오 1:1 연결이 사라졌다. 운영 데이터에 실제로 한 건 있었다(previousIdentityKey 가 `kakao:`).
- Rule: 연결 정리·이관처럼 지우는 코드는 같은 플랫폼 안에서만 동작하게 하고, 다른 플랫폼 키가 남는지 테스트로 고정한다. 지표(KPI)는 운영 데이터 모양(지워진 옛 키, 실제 linkSource 값)으로 픽스처를 만든다.

### 앱 사실은 코드 상수에서 옮긴다
- 실수(계획 단계): B2 계획은 운동 포인트를 '근력(인증샷·영상)'이라고 적었다. 앱 서버(functions/points-utils.js getStrengthCandidates)는 운동 영상만 근력으로 세고, 인증샷은 걸음수·워치 운동과 같은 유산소 묶음이다. 앱 화면 문구도 「걸음수·인증샷 10+5P, 운동 영상 10+5P」다. 계획서·CHANGELOG·기억으로 옮겼으면 코치가 틀린 규칙을 200명 방에 말했을 것이다.
- Rule: 코치 프롬프트에 앱 숫자·조건을 넣을 때는 앱 서버 코드의 상수와 판정 함수를 읽고 옮긴다(화면 문구는 표현 확인용). 프롬프트 위 주석에 앱 커밋과 file:line 을 적어 다음 갱신 때 같은 자리를 다시 본다.
- Rule: 회원에게 하는 말은 앱 화면 이름(운동 인증샷·운동 영상, 첫걸음 배지)으로 쓴다. 코드 이름(cardio·strength, first)을 그대로 옮기지 않는다.

### 「옛 기록」 대체 판정은 앱의 쓰기 경로로 확인한다
- 실수(A4): 포인트 맵이 없는 daily_logs 는 옛 기록이라고 보고 사진·목록으로 판정했다. 실제로는 대부분 그저께 이전 날짜로 올린 최근 기록이었다(클라이언트가 awardedPoints 를 지우고, 규칙이 막고, 트리거는 그 날짜에 맵을 쓰지 않는다). 몰아 올린 회원이 !순위 1위가 될 수 있었다.
- Rule: 앱 데이터에 대체 판정을 둘 때는 그런 문서가 지금도 생기는지 앱의 쓰기 경로(클라이언트 저장 함수, firestore.rules, 서버 트리거)를 읽고 정한다. 앱 판정 함수가 대체 없이 false 를 돌려주면 봇도 그대로 따른다.

### 안전 문구는 실제 호출로, 실제 경로의 프롬프트 모양 그대로 확인한다
- 실수: 단톡방 길이 지시(250자, 2~3문장)가 응급 안내를 줄일 수 있다는 리뷰 지적을, 시스템 프롬프트에 「다른 모든 규칙보다 우선」이 있다는 이유로 반박된 것으로 두었다. 실제 단톡방 프롬프트로 「혈당 52」를 물었더니 150자로 줄며 「삼키지 못하면 입에 아무것도 넣지 말고 119」를 뺐다.
- Rule: 사용자 턴에 붙는 지시(길이, 형식)는 시스템 프롬프트의 우선순위 문장보다 세게 먹을 수 있다. 응급·의료 문구를 바꾸면 1:1과 단톡방 프롬프트 모양 그대로 실제 호출을 여러 번 돌려, 빠지면 안 되는 문장이 매번 남는지 본다. 빠지면 그 지시 쪽에 예외와 빠지면 안 되는 문장을 직접 적는다.

### 금지 문구를 넣으면 막으면 안 되는 비슷한 질문의 답도 다시 본다
- 실수(C1, 2026-12-09 단톡방 지적): 의료 안전선에 「진단하지 마세요」「약 질문은 답을 정하지 말고 담당 의사·약사에게」를 넣고, 실제 호출 점검은 위험 수치·저혈당 같은 응급 질문만 했다. 모델(flash-lite, 최소 사고)은 금지를 모든 건강 질문으로 넓혀 「유제품과 유방암」「디카페인 커피와 약 흡수」에 「단정하기 어려우니 전문의와 상의하세요」로만 답했고, 방에서 「성의없다」는 말이 나왔다.
- Rule: 금지·주의 문구를 넣거나 넓히면, 막으려는 질문(개인 진단·약 결정)과 막으면 안 되는 비슷한 질문(일반 건강 정보)을 모두 실제 호출로 이전 버전과 나란히 여러 번 돌려 본다. 반대로 허용 문구를 넣을 때는 개인 질문(내 수치 괜찮나요, 내 약과 영양제)에 안심 결론이 새지 않는지도 본다. 이번에도 첫 수정이 「130/85 걱정 안 하셔도 돼요」를 만들었다.
- Rule: 작은 모델은 괄호 속 예시를 규칙처럼 따른다. 예시는 막을 범위 전체를 대표하게 고르고(혈압약만이 아니라 먹는 약 전체), 허용 예시에 위험한 결론(괜찮다)을 넣지 않는다.

### 워크트리를 지우기 전에 node_modules 정션부터 뗀다
- 실수(2026-12-09): 워크트리 node_modules 를 본 폴더 node_modules 정션으로 연결해 두고 `git worktree remove` 를 했더니, 정션을 따라 본 폴더 node_modules 내용이 지워졌다(npm ci 로 복구, 커밋된 것은 영향 없음).
- Rule: 정션을 쓴 워크트리는 `cmd /c rmdir "<worktree>\node_modules"`(링크만 지움)로 정션을 먼저 떼고 나서 `git worktree remove` 한다. 지운 뒤 본 폴더 `ls node_modules | wc -l` 로 확인한다.

### 닫거나 막는 기능은 무엇을 지키고 무엇을 잃는지 먼저 적는다
- 실수(D14, 2026-12-10): 공유 링크가 끝없이 열리는 것을 문제로 적고, 앱 공유 카드가 30일이라는 이유로 만료를 만들어 권했다. 회원이 숨기거나 공유를 취소하면 링크는 이미 바로 닫히므로 새로 지키는 것이 거의 없었고, 앱으로 들어오는 길만 막았다. 사용자가 물어서야 닫힌 링크가 앱으로 가는 길 없는 화면이라는 것도 알았다.
- Rule: 만료·차단·숨김을 제안할 때는 지금 장치로 막지 못하는 실제 경우를 한 줄로 적는다. 적을 것이 없으면 만들지 않는다. 다른 곳과 값을 맞춘다는 것은 이유가 아니다.
- Rule: 챗봇의 링크는 회원이 앱으로 들어오는 길이다. 열 수 없는 화면에도 「해빛스쿨 열기」를 둔다.

### 한 화면에 뽑혀 나온 것을 전부로 보지 않는다
- 실수(2026-12-24): 게임 7개가 공개된 것을 확인하고도 `!게임` 에는 게임 사이트가 그날 뽑은 셋(늘 짧은 아케이드)만 넣었다. 새로 나온 해빛 식당, 정원, 등대섬, THIRDSUN 이 빠졌고, 여럿이 하는 기능(반, 1:1 코드)이 이미 있는 것도 보지 못했다.
- Rule: 다른 서비스의 내용을 방에 알릴 때는 공개 API 한 곳의 결과가 아니라 전체 목록과 각 기능의 코드를 먼저 보고, 사용자가 「새로 나왔다」고 한 것이 답에 들어갔는지 확인한다.

### 받는 쪽이 해 주는 일을 먼저 본다
- 실수(2026-12-25): 카카오톡이 사진과 함께 온 글을 버리는 것을, 글을 복사해 두었다가 사람이 붙여 넣는 두 단계로 풀었다. 사용자가 「OG 이미지로 하면 한 번에 되지 않나」라고 했고 그 말이 맞았다. 링크만 보내면 카카오톡이 사진을 스스로 붙인다.
- Rule: 공유 기능을 만들 때는 보내는 방법을 더하기 전에 받는 앱이 링크로 무엇을 보여주는지(미리보기 그림, 제목)부터 보고, 사람이 한 번 더 해야 하는 단계가 남으면 다른 방법이 있는지 다시 찾는다.
