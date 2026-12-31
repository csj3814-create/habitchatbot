/**
 * 안드로이드 메신저봇R 앱 전용 스크립트입니다.
 *
 * [주의]
 * 1. 이 코드를 복사하여 메신저봇R 앱의 새 스크립트에 붙여넣으세요.
 * 2. 원활한 동작을 위해 Rhino 자바스크립트 엔진 버전을 사용하세요.
 * 3. 아래 'SERVER_URL' 부분을 ngrok 등 외부 접속이 가능한 노드 서버 주소로 변경하세요.
 *
 * [방 구분 없음 — 알고 쓰세요]
 * 이 스크립트는 방을 가리지 않습니다. '!'로 시작하는 메세지는 이 폰의 카카오톡이
 * 들어가 있는 '모든 방'에서 서버로 전달됩니다.
 * 메신저봇R v0.7.29a가 넘겨주는 room 값은 방 이름이 아니라 알림 제목(= 말한 사람의
 * 대화명)이라 방을 식별할 수 없고, isGroupChat도 오픈채팅에서 false로 옵니다.
 * 이 버전에는 BotManager/Event API가 없어 channelId도 없습니다.
 * 따라서 방 분리는 코드가 아니라 운영 약속입니다: 해빛스쿨은 '!', 해피닥터는 '~'.
 *
 * [v2 업데이트] 해빛스쿨 앱 연동 명령어 추가
 * !오늘, !내습관, !주간, !우리반, !등록, !도움말, !랭킹, !안내
 * 예약 집계: !지난주베스트, !지난달베스트
 *
 * [v4 업데이트] 신규 멤버 온보딩
 * 오픈채팅봇 환영 메세지 감지 → 5초 후 자기소개 유도 + 앱 사용방법 안내
 *
 * [v5 업데이트] 환영 답장 끝에 앱 주소와 !안내.
 * 서버가 2xx가 아닌 답(401, 429, Render 오류 페이지)을 줘도 예외로 버리지 않고 읽는다.
 * 올릴 답이 없으면 방에는 아무것도 올리지 않고, HTTP 상태와 본문 앞 100자를 오류 로그(Log.e)로 남긴다.
 *
 * [v6 업데이트] 잠든 서버에 보낸 예약 명령을 Render가 거절하면(429 등) 기다렸다가 다시 보낸다.
 */

const SERVER_URL = "https://habitchatbot.onrender.com/api/messengerbot";

// Render 인스턴스가 유휴 상태에서 깨어나는 데 50초 이상 걸릴 수 있어 60초로 잡는다.
const SERVER_TIMEOUT_MS = 60000;

// 잠든 서버에 온 요청을 Render가 기다리게 하지 않고 바로 429 "Too Many Requests"로 돌려보낼 때가 있다
// (2026-12-31 08:00 예약 !아침). 간격을 늘려 가며 다시 보낸다(모두 7분 30초).
// 예약 글만 다시 보낸다. 사람은 답이 없으면 스스로 다시 치므로, 함께 다시 보내면 같은 답이 여러 번 올라가고
// !연결처럼 한 번만 처리돼야 하는 명령이 두 번 갈 수 있다.
const RETRY_WAITS_MS = [30000, 60000, 120000, 240000];
const RETRY_STATUSES = [429, 502, 503];
const OPEN_CHAT_BOT_NAME = "오픈채팅봇";
const OPEN_CHAT_WELCOME_PREFIX = "식습관 운동습관 잠습관";
const OPEN_CHAT_AUTO_COMMANDS = {
    "오늘": "오늘",
    "지난주": "지난주베스트",
    "지난주베스트": "지난주베스트",
    "주간베스트": "지난주베스트",
    "지난달": "지난달베스트",
    "지난달베스트": "지난달베스트",
    "월간베스트": "지난달베스트"
};

// ⚠️ 폰에 붙여넣은 뒤 이 줄만 실제 값으로 바꾸세요.
// Render의 MESSENGER_API_KEY와 같은 값이어야 합니다.
//
// 실제 키를 이 파일에 커밋하지 마세요. 저장소에 들어간 키는 히스토리에 영구히 남고,
// 키를 아는 사람은 방에 없어도 /api/messengerbot에 직접 POST하면서 sender를 마음대로
// 지정할 수 있습니다(예: 남의 대화명으로 `!연결 해제`).
const API_KEY = "PUT_YOUR_MESSENGER_API_KEY_HERE";

function normalizeMessageText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
}

// 서버 답 본문을 JSON으로 읽는다. 오류 페이지(HTML)나 빈 본문처럼 JSON이 아니면 null.
function parseServerReply(text) {
    try {
        var parsed = JSON.parse(String(text));
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
        return null;
    }
}

function isOpenChatBotWelcomeMessage(sender, msg) {
    if (sender !== OPEN_CHAT_BOT_NAME) {
        return false;
    }

    var normalized = String(msg || "").trim();

    if (!normalized || normalized.charAt(0) === "!") {
        return false;
    }

    var firstLine = normalized.split(/\r?\n/)[0].trim();
    var normalizedFirstLine = normalizeMessageText(firstLine);

    return normalizedFirstLine === OPEN_CHAT_WELCOME_PREFIX;
}

function extractCommandMessage(msg, sender) {
    var trimmed = String(msg || "").trim();

    if (!trimmed || trimmed.charAt(0) !== "!") {
        return "";
    }

    var withoutBang = trimmed.substring(1).trim();

    if (sender !== OPEN_CHAT_BOT_NAME) {
        return withoutBang;
    }

    var firstLine = withoutBang.split(/\r?\n/)[0].trim();
    var firstToken = firstLine.split(/\s+/)[0].trim();

    var autoCommand = OPEN_CHAT_AUTO_COMMANDS[firstToken];
    if (autoCommand) {
        return autoCommand;
    }

    return withoutBang;
}

// 서버에 보내고 답을 방에 올린다. attempt는 지금까지 다시 보낸 횟수.
function sendToServer(postData, replier, attempt) {
    try {
        // 타임아웃 60초: Render 인스턴스가 유휴 상태에서 깨어날 때 50초 이상 걸릴 수 있다.
        // 15초로는 콜드 스타트마다 실패했다.
        var requestStartedAt = Date.now();
        // post() 대신 execute()를 쓴다. 상태 코드를 알 수 있고, 본문을 HTML로 고치지 않고 그대로 받는다.
        var res = org.jsoup.Jsoup.connect(SERVER_URL)
            .header("Content-Type", "application/json")
            .header("x-api-key", API_KEY)
            .requestBody(JSON.stringify(postData))
            .ignoreContentType(true)
            // 2xx가 아니어도 예외로 버리지 않고 본문을 읽는다. JSON에 reply가 있을 때만 방에 올린다.
            .ignoreHttpErrors(true)
            .timeout(SERVER_TIMEOUT_MS)
            .method(org.jsoup.Connection.Method.POST)
            .execute();

        var status = res.statusCode();
        var bodyText = String(res.body());
        // "수신" 로그 시각과 비교하면 지연이 서버인지 폰인지 바로 보인다.
        Log.i("서버 응답 " + (Date.now() - requestStartedAt) + "ms / HTTP " + status + " / 메시지: " + postData.msg);

        // 서버 응답 (JSON 형식: {"reply": "...", "followups": [...]})
        var responseJson = parseServerReply(bodyText);

        // JSON이 아니면 우리 서버가 아니라 Render가 낸 답이다. 우리 서버의 429는 JSON이라 다시 보내지 않는다.
        if (!responseJson && postData.sender === OPEN_CHAT_BOT_NAME
            && RETRY_STATUSES.indexOf(status) > -1 && attempt < RETRY_WAITS_MS.length) {
            retryLater(postData, replier, attempt);
            return;
        }

        if (!responseJson || (!responseJson.reply && !(responseJson.followups && responseJson.followups.length))) {
            // 올릴 답이 없다. 401(키 틀림: 폰의 API_KEY가 Render 값과 같은지 확인), 429(요청 많음),
            // Render 오류 페이지, 보낸 사람 제한 뒤의 빈 답 등. 방에는 아무것도 올리지 않고 상태와 본문 앞부분만 남긴다.
            // 키는 남기지 않는다.
            Log.e("서버 답에 올릴 내용 없음 (HTTP " + status + "): " + normalizeMessageText(bodyText).substring(0, 100));
            return;
        }

        if (responseJson.reply) {
            replier.reply(responseJson.reply);
        }

        if (responseJson.followups && responseJson.followups.length) {
            for (var index = 0; index < responseJson.followups.length; index++) {
                var followup = responseJson.followups[index];
                if (!followup) {
                    continue;
                }

                java.lang.Thread.sleep(150);
                replier.reply(followup);
            }
        }

    } catch (e) {
        Log.e("서버 통신 에러: " + e.message);
        // 타임아웃 등 에러 시 사용자에게 알림. 다시 보낸 것이면 몇 분 지난 뒤라 올리지 않는다.
        if (attempt === 0 && e.message && e.message.indexOf("timed out") > -1) {
            replier.reply("⏳ 서버 응답이 늦어지고 있어요. 잠시 후 다시 시도해주세요!");
        }
    }
}

// 기다리는 동안 다른 메시지를 막지 않게 새 스레드에서 기다린다.
function retryLater(postData, replier, attempt) {
    var waitMs = RETRY_WAITS_MS[attempt];
    Log.i("서버가 아직 안 깨어남. " + (waitMs / 1000) + "초 뒤 다시 보냄 / 메시지: " + postData.msg);
    new java.lang.Thread(function() {
        // 스레드 밖으로 나간 예외는 앱을 멈출 수 있어 여기서 잡는다.
        try {
            java.lang.Thread.sleep(waitMs);
            sendToServer(postData, replier, attempt + 1);
        } catch (e) {
            Log.e("다시 보내기 에러: " + e.message);
        }
    }).start();
}

function response(room, msg, sender, isGroupChat, replier, imageDB, packageName) {
    try {
        Log.i("수신 -> 방: " + room + " / 보낸분: " + sender + " / 메시지: " + msg);

        // ✅ 신규 멤버 입장 감지 (오픈채팅봇 환영 메세지 수신 시)
        // 오픈채팅방에서 "OOO님이 들어왔습니다" 시스템 메세지는 메신저봇R에 수신되지 않음
        // 대신 카카오 오픈채팅봇의 '환영/입장' 성격 메세지에만 반응한다.
        // 예약 알림은 `!오늘`처럼 명령으로 시작하면 서버로 그대로 전달된다.
        if (isOpenChatBotWelcomeMessage(sender, msg)) {
            new java.lang.Thread(function() {
                // 5초 후 일반 환영 + 자기소개 유도
                java.lang.Thread.sleep(5000);
                replier.reply("새로 오신 분 환영합니다 😊\n"
                    + "간단한 자기소개 부탁드려도 될까요?\n\n"
                    + "여러분, 환영해 주세요! 🎉\n\n"
                    + "https://habitschool.kr/ (첫 기록 200P)\n"
                    + "사용법이 궁금하면 !안내");
            }).start();
            return;
        }

        // '!'로 시작하는 메시지만 처리
        if (!msg.startsWith("!")) {
            return;
        }

        // '!' 이후의 텍스트 추출
        // 오픈채팅봇 예약 메세지는 `!오늘` 뒤에 안내 문구가 붙어도 첫 명령만 전달한다.
        var cleanMsg = extractCommandMessage(msg, sender);

        if (!cleanMsg) {
            return;
        }

        // 서버로 전송할 데이터 구성
        var postData = {
            room: room,
            msg: cleanMsg,
            sender: sender,
            isGroupChat: isGroupChat
        };

        sendToServer(postData, replier, 0);
    } catch (e) {
        Log.e("메시지 처리 에러: " + e.message);
    }
}
