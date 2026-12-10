const test = require('node:test');
const assert = require('node:assert/strict');

const { sanitizeModelText, SYSTEM_INSTRUCTION } = require('../utils/gemini');

// Captured from the 해빛스쿨 group chat: gemini-2.5-flash put its tool call and
// its English reasoning in front of the answer, and every member saw it.
const LEAKED_BUTTER = `tool_code
print(google_search.search(queries=['땅콩버터 건강 영향', '일반 버터 건강 영향', '땅콩버터 vs 일반 버터 영양 비교', '땅콩버터와 심혈관 건강', '버터와 포화지방']))
thought
The user, "건강을 위해님," is asking for a comparison of the health impacts of peanut butter and regular butter. I need to explain the key nutritional differences, focusing on fat types (saturated vs. unsaturated), protein content, and potential benefits/drawbacks of each. I should also continue to encourage the user's positive habits (consistent meal logging) and gently nudge towards areas for improvement (exercise and mindfulness).건강을 위해님, 땅콩버터와 일반 버터가 신체 건강에 어떤 영향을 미치는지 비교해서 궁금하시군요! 정말 좋은 질문이에요.`;

test('strips the tool_code and thought scaffolding, keeping the answer', () => {
    const cleaned = sanitizeModelText(LEAKED_BUTTER);

    assert.ok(cleaned.startsWith('건강을 위해님, 땅콩버터와'), `got: ${cleaned.slice(0, 60)}`);
    assert.doesNotMatch(cleaned, /tool_code/);
    assert.doesNotMatch(cleaned, /google_search/);
    assert.doesNotMatch(cleaned, /The user, /);
    assert.doesNotMatch(cleaned, /saturated/);
});

test('strips a tool_code block that has no thought block after it', () => {
    const cleaned = sanitizeModelText(
        `tool_code\nprint(google_search.search(queries=['버터 건강 영향', '버터 포화지방']))\n버터요? 고소하고 맛있죠!`
    );

    assert.equal(cleaned, '버터요? 고소하고 맛있죠!');
});

test('leaves an ordinary Korean answer completely untouched', () => {
    for (const answer of [
        '아이고, 버터요? 🧈 고소하고 정말 맛있죠! 😊\n\n버터를 아예 먹지 말아야 하는 건 아니에요.',
        '민수님 연결 완료!\n\n이제 사용할 수 있어요.\n- !내습관 : 내 기록 보기',
        '오늘도 기록 잘 하셨네요. 내일도 화이팅이에요!'
    ]) {
        assert.equal(sanitizeModelText(answer), answer.trim());
    }
});

test('never invents a reply when there is nothing to salvage', () => {
    assert.equal(sanitizeModelText(''), '');
    assert.equal(sanitizeModelText(null), '');
    assert.equal(sanitizeModelText(undefined), '');
});

test('a sentence that merely mentions the words is not treated as scaffolding', () => {
    // The guard is anchored to the start, so ordinary prose survives.
    const answer = '그 생각(thought)도 좋아요! tool_code 같은 건 신경쓰지 마세요.';
    assert.equal(sanitizeModelText(answer), answer);
});

test('the system prompt forbids leaking internal steps and states the service is real', () => {
    assert.match(SYSTEM_INSTRUCTION, /내부 과정 노출 금지/);
    assert.match(SYSTEM_INSTRUCTION, /tool_code/);
    // A leaked thought called 해빛스쿨 "a fictional entity for this persona".
    assert.match(SYSTEM_INSTRUCTION, /해빛스쿨은 실제 서비스입니다/);
});

test('each chat session gets its own history', () => {
    const { createGeminiManager, DEFAULT_CHAT_HISTORY } = require('../utils/gemini');
    const before = JSON.stringify(DEFAULT_CHAT_HISTORY);
    const { getChatSession } = createGeminiManager();

    const a = getChatSession('user-a');
    const b = getChatSession('user-b');
    a._history.push({ role: 'user', parts: [{ text: 'private' }] });

    assert.notEqual(a._history, b._history);
    assert.equal(b._history.length, DEFAULT_CHAT_HISTORY.length);
    assert.equal(JSON.stringify(DEFAULT_CHAT_HISTORY), before);
});

// 앱 v609~v616 기능. 회원이 물으면 지어내지 않고 이 숫자로 답해야 한다(habitschool CHANGELOG.md).
test('system instruction knows the current app features and their numbers', () => {
    assert.match(SYSTEM_INSTRUCTION, /\[해빛스쿨 앱 기능/);
    assert.match(SYSTEM_INSTRUCTION, /5개 모두 통과하면 S, 하나씩 빠질 때마다 A·B·C·D, 하나도 통과하지 못하면 F/);
    assert.match(SYSTEM_INSTRUCTION, /해빛 코칭: 자산 탭/);
    assert.match(SYSTEM_INSTRUCTION, /처음에는 300P, 다음부터는 500P/);
    assert.match(SYSTEM_INSTRUCTION, /첫 기록을 남기면 200P/);
    assert.match(SYSTEM_INSTRUCTION, /4주에 14번 채우면 500P/);
    assert.match(SYSTEM_INSTRUCTION, /지어내지 말고/);
    assert.match(SYSTEM_INSTRUCTION, /https:\/\/habitschool\.kr/);
});

// 앱 기준(habitschool functions/runtime.js): 채소는 11-22부터 「합쳐서 한 주먹」, HBT 전환은
// 100P부터 100P 단위. 1,000P는 웹에만 뜨는 안내 줄의 기준이라 전환 조건이 아니다(!HBT 와 같아야 한다).
test('system instruction uses the app rules for vegetables and HBT conversion', () => {
    assert.match(SYSTEM_INSTRUCTION, /합쳐 한 주먹/);
    assert.match(SYSTEM_INSTRUCTION, /김치·깍두기·단무지·장아찌 같은 절임은 빼요/);
    assert.doesNotMatch(SYSTEM_INSTRUCTION, /두 주먹/);

    assert.match(SYSTEM_INSTRUCTION, /100P부터 100P 단위로 HBT로 바꿀 수 있어요/);
    const sentences = SYSTEM_INSTRUCTION.split(/(?<=[.!?])\s+|\n/);
    assert.ok(sentences.some((sentence) => sentence.includes('런비커스 모임은 1,000P')));
    for (const sentence of sentences) {
        assert.ok(!(sentence.includes('1,000P') && sentence.includes('HBT')), sentence);
    }
});

test('the coach asks for the pinned model without thinking tokens', () => {
    const config = require('../config');
    const { createGeminiManager } = require('../utils/gemini');
    const { model } = createGeminiManager();

    // gemini-2.5-flash 는 2026-12-01 종료 후 gemini-3.5-flash-lite 로 자동 전환되고 있었다.
    assert.equal(model.model, `models/${config.GEMINI_MODEL}`);
    if (!process.env.GEMINI_MODEL) assert.equal(config.GEMINI_MODEL, 'gemini-3.5-flash-lite');
    // gemini-3 계열은 thinkingBudget 0 을 400으로 거부한다.
    assert.deepEqual(model.generationConfig.thinkingConfig, { thinkingLevel: 'minimal' });
});

// B2: 회원이 자주 묻는 '하루 몇 점', '워치 달리기도 돼요', '마음 공유 끄면 감사 포인트 없어요',
// '코칭이 왜 안 열려요'에 답할 근거. 숫자는 앱 코드 상수와 같아야 한다(출처는 utils/gemini.js 주석).
test('system instruction states the daily point rules from the app code', () => {
    assert.match(SYSTEM_INSTRUCTION, /하루 최대 80P\(식단 30P, 운동 30P, 마음 20P\)/);
    assert.match(SYSTEM_INSTRUCTION, /오늘과 어제 날짜 기록만 포인트/);
    // '6장까지'만 적혀 있으면 6×10P로 읽힌다. 6칸을 말하는 문장에 3장 상한이 같이 있어야 한다.
    const sentences = SYSTEM_INSTRUCTION.split(/(?<=[.!?요])\s+|\n/);
    const slotSentences = sentences.filter((sentence) => /6[칸장]/.test(sentence));
    assert.ok(slotSentences.length > 0);
    for (const sentence of slotSentences) {
        assert.match(sentence, /포인트는 3장까지 10P씩/, sentence);
    }
    assert.match(SYSTEM_INSTRUCTION, /워치 운동\(10분 이상\)/);
    assert.match(SYSTEM_INSTRUCTION, /걸음수 8,000보 이상/);
    assert.match(SYSTEM_INSTRUCTION, /첫 건 10P, 둘째 건 5P/);
    assert.match(SYSTEM_INSTRUCTION, /수면 사진이나 워치 수면, 둘 다 있어도 한 번/);
    assert.match(SYSTEM_INSTRUCTION, /마음 공유를 꺼도 감사일기를 쓰면 10P/);
});

test('system instruction knows the coaching condition, feature badges and the 런비커스 app', () => {
    assert.match(SYSTEM_INSTRUCTION, /최근 4주 중 기록한 날\(포인트를 받은 날\)이 7일 이상/);
    assert.match(SYSTEM_INSTRUCTION, /첫걸음 배지는 기록 3일, 무료/);
    assert.match(SYSTEM_INSTRUCTION, /습관 배지는 기록 7일, 100P/);
    assert.match(SYSTEM_INSTRUCTION, /2주 배지는 기록 14일, 200P/);
    assert.match(SYSTEM_INSTRUCTION, /런비커스 모임 14번을 채우거나 4주가 끝나야/);
    // 주간 미션은 앱 v601에서 없어졌다. 마일스톤 표도 넣지 않기로 했다.
    assert.doesNotMatch(SYSTEM_INSTRUCTION, /주간 미션/);
    assert.doesNotMatch(SYSTEM_INSTRUCTION, /마일스톤/);
});

// C1: 앱 4주 코칭 AI 의 '진단·약 이야기 금지'와 진료 권유 기준(habitschool functions/monthly-coaching.js)을
// 봇에도 둔다. 저혈당과 위험 수치는 앱에 없는 봇 자체 안전선이고, 다른 모든 규칙보다 앞서는 응급 블록 안에 있어야 한다.
test('the medical safety block follows the emergency block and the emergency block covers hypoglycemia', () => {
    const emergencyStart = SYSTEM_INSTRUCTION.indexOf('[응급 증상 대응');
    const safetyStart = SYSTEM_INSTRUCTION.indexOf('[의료 안전선');
    const coachingStart = SYSTEM_INSTRUCTION.indexOf('[전문 코칭 분야');
    assert.ok(emergencyStart > -1 && safetyStart > emergencyStart && coachingStart > safetyStart);

    const emergency = SYSTEM_INSTRUCTION.slice(emergencyStart, safetyStart);
    assert.match(emergency, /가슴을 누르거나 조이거나 짓누르는 듯 답답한 느낌/);
    const hypoglycemia = emergency.split('\n').find((line) => line.startsWith('저혈당 의심'));
    assert.ok(hypoglycemia, 'hypoglycemia line inside the emergency block');
    assert.match(hypoglycemia, /혈당측정기 값이 70 미만/);
    assert.match(hypoglycemia, /당뇨약이나 인슐린/);
    // 가슴 통증·마비가 같이 있으면 저혈당보다 119 안내가 첫 문장이다.
    assert.match(hypoglycemia, /가슴 통증[^.]*함께 있으면 첫 문장은 위의 119 안내로 하세요/);
    assert.match(hypoglycemia, /삼키지 못하거나[^.]*입에 아무것도 넣지 말고 바로 119에 전화하세요/);
    assert.match(hypoglycemia, /삼킬 수 있을 때만 지금 바로 당분/);
    assert.match(hypoglycemia, /15분 뒤에 다시 확인/);
    assert.match(hypoglycemia, /15분이 지나도 70 미만이거나 나아지지 않으면 119/);
    assert.match(hypoglycemia, /같은 양을 한 번 더/);

    // 숫자만 말해도, 한 번만 잰 값이어도 응급 블록이 안내하는 위험 수치.
    const dangerStart = emergency.indexOf('위험 수치(');
    assert.ok(dangerStart > emergency.indexOf('저혈당 의심'), 'danger numbers follow the hypoglycemia paragraph');
    assert.ok(dangerStart < emergency.indexOf('이런 답변은 짧고 분명하게'));
    const danger = emergency.slice(dangerStart);
    assert.match(danger, /한 번만 잰 값이어도 바로 안내/);
    assert.match(danger, /혈당 70 미만/);
    assert.match(danger, /혈당 300 이상이거나 혈당측정기에 HI가 뜨면/);
    assert.match(danger, /혈압 180\/120 이상\(둘 중 하나만 넘어도\)/);

    const safety = SYSTEM_INSTRUCTION.slice(safetyStart, coachingStart);
    // 일반 건강 정보 질문은 '전문의와 상의하세요'로 넘기지 않고 알려진 내용부터 답한다(2026-12-09).
    // 이 줄이 금지 줄보다 앞에 있어야 모델이 금지를 모든 건강 질문으로 넓히지 않는다.
    const safetyLines = safety.split('\n').filter((line) => line.startsWith('- '));
    assert.match(safetyLines[0], /^- 일반 건강 정보 질문/);
    assert.match(safetyLines[0], /첫 문장에서 지금까지 알려진 쪽으로 결론을 말하세요/);
    assert.match(safetyLines[0], /실천 방법\(무엇을, 얼마나, 어떻게\)/);
    assert.match(safetyLines[0], /"사람마다 다를 수 있다", "전문의와 상의하세요"로 답을 대신하지 마세요/);
    assert.match(safetyLines[0], /개인 상황[^.]*때만 마지막에 한 문장으로/);
    assert.doesNotMatch(safetyLines[0], /괜찮다/);
    // 회원 본인의 증상·수치·먹는 약에는 괜찮다고 결론 내지 않는다(일반 정보 줄이 넓어지지 않게).
    assert.match(safetyLines[1], /^- 단, 회원 본인의 증상, 잰 값, 지금 먹는 약[^.]*괜찮다·문제\(가\) 없다·걱정 안 해도 된다고 결론 내지 말고/);
    assert.match(safety, /이 회원에게 병이 있다·없다, 무슨 병이라고 진단하지 마세요/);
    assert.match(safety, /이 회원에게 약을 시작하거나 끊거나 용량을 바꾸라고 권하지 마세요/);
    assert.match(safety, /끊어도 되는지, 줄여도 되는지, 새 약을 먹어도 되는지\)은 처방한 담당 의사/);
    assert.match(safety, /내가 먹는 약도 그런지는 약사에게 확인해 보시라고/);
    assert.match(safety, /일반적인 상호작용이나 복용 요령[^.]*일반 정보로 설명하고/);
    assert.match(safety, /지금 먹는 약과 영양제·건강식품을 같이 먹어도 되는지는 먼저 먹기 전에 약사나 담당 의사에게 확인하시라고 하고[^.]*\. 먹어도 된다·문제없다·괜찮다는 쪽으로 결론 내지 마세요\(「일반적으로 큰 문제가 없다고 알려져 있다」도 괜찮다는 결론이에요\)/);
    const trend = safety.split('\n').find((line) => line.startsWith('- 한두 번 잰 값으로'));
    assert.ok(trend, 'trend line inside the medical safety block');
    assert.match(trend, /좋아졌다·나빠졌다고 흐름을 판정하지 마세요/);
    assert.match(trend, /위험 수치\(혈당 70 미만, 혈당 300 이상이나 HI, 혈압 180\/120 이상\)는 한 번만 재도 바로/);
    const clinic = safety.split('\n').find((line) => line.startsWith('- 여러 번 잰 값이나 평균'));
    assert.ok(clinic, 'clinic line inside the medical safety block');
    // 앱 4주 코칭(monthly-coaching.js:448)과 같은 기준이고, 둘 중 하나만 넘어도 권한다.
    assert.match(clinic, /공복혈당 126 이상/);
    assert.match(clinic, /수축기 140 이상 또는 이완기 90 이상\(둘 중 하나만 넘어도\)/);
    assert.match(clinic, /수면 5시간 미만/);
    assert.match(clinic, /정상이다·괜찮다고 말하지 말고/);
    // 공복혈당 100~125 는 경계 범위로 알리되 병이라고 단정하지 않는다.
    const borderline = safety.split('\n').find((line) => line.startsWith('- 공복혈당이 여러 번 100~125'));
    assert.ok(borderline, 'borderline glucose line inside the medical safety block');
    assert.match(borderline, /당뇨병 전단계 범위의 수치라고 알려 드리되 병이라고 단정하지 마세요/);
    assert.match(borderline, /다음 검진 때/);
    assert.doesNotMatch(safety, /135\/85/);
    assert.match(safety, /결과지 사진이 오면 수치를 읽거나 해석하지 마세요/);
    assert.match(safety, /혈액검사 결과지 분석/);
});

// D4: 검색 그라운딩 결과는 물은 사람에게만, Search Suggestion 과 함께, 고치지 않고 보여야 한다(약관).
// 봇은 답을 200명 방에 잘라서 올리므로 도구를 아예 끈다.
test('the coach has no Google Search grounding and sends weather questions to a weather app', () => {
    const { createGeminiManager } = require('../utils/gemini');
    const { model } = createGeminiManager();

    assert.ok(!model.tools || model.tools.length === 0, JSON.stringify(model.tools));
    assert.doesNotMatch(SYSTEM_INSTRUCTION, /구글 검색|검색 도구|googleSearch/);
    assert.match(SYSTEM_INSTRUCTION, /날씨 앱으로 날씨와 미세먼지를 먼저 확인/);
    assert.match(SYSTEM_INSTRUCTION, /날씨나 수치를 지어내지 마세요/);
    // 이미 끝낸 운동(!오운완 등)에까지 날씨 확인을 붙이지 않는다.
    const weather = SYSTEM_INSTRUCTION.split('\n').find((line) => line.includes('**날씨·미세먼지**'));
    assert.match(weather, /앞으로 실외 운동을 하려 하거나 날씨를 물을 때만/);
    assert.match(weather, /이미 끝낸 운동/);
});

// 같은 세션에는 한 번에 한 요청만 보내고, 줄 서서 기다린 시간도 그 요청의 시간에 들어간다.
test('a send queued behind another on the same session gets only what is left of its own budget', async () => {
    const { sendWithTimeout } = require('../utils/gemini');
    const sent = {};
    const sessionTaking = (ms) => ({
        sendMessage: (prompt, options) => {
            sent[prompt] = { at: Date.now(), timeout: options.timeout };
            return new Promise((resolve) => setTimeout(() => resolve({ response: { text: () => prompt } }), ms));
        }
    });
    const session = sessionTaking(200);
    const startedAt = Date.now();

    await Promise.all([
        sendWithTimeout(session, 'first', 1000),
        sendWithTimeout(session, 'second', 1000),
        sendWithTimeout(sessionTaking(10), 'elsewhere', 1000)
    ]);

    // 다른 세션은 기다리지 않는다(첫 요청은 200ms 걸린다).
    assert.ok(sent.elsewhere.at - startedAt < 100, `elsewhere sent after ${sent.elsewhere.at - startedAt}ms`);
    // 둘째 요청은 첫 요청이 끝난 뒤에 보내고, 기다린 만큼 줄어든 시간을 SDK 에 준다.
    // 마감은 startedAt 이후에 정해지므로 1000 - waited 아래로는 내려가지 않는다. 위로는 호출·측정 사이의 몇 ms 만 허용한다.
    const waited = sent.second.at - startedAt;
    assert.ok(waited >= 190, `second sent after ${waited}ms`);
    assert.ok(
        sent.second.timeout >= 1000 - waited && sent.second.timeout <= 1000 - waited + 30,
        `timeout ${sent.second.timeout}ms after waiting ${waited}ms`
    );
});

// 실제 SDK ChatSession 에 가짜 fetch 를 붙였다(밖으로 나가는 요청은 없다). 끊긴 요청이 조금 늦게 끝나도
// (응답 본문을 읽던 중 끊긴 경우 등) 다음 요청이 SDK 로부터 그 요청의 AbortError 를 넘겨받지 않아야 한다.
test('the next send on a session waits until a cut-off request has really ended', async (t) => {
    const realFetch = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = realFetch;
    });
    const questions = [];
    globalThis.fetch = async (url, options) => {
        if (!String(url).includes('generativelanguage.googleapis.com')) throw new Error(`unexpected request to ${url}`);
        const question = JSON.parse(options.body).contents.at(-1).parts[0].text;
        questions.push(question);
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, questions.length === 1 ? 1000 : 10);
            options.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                setTimeout(() => reject(new DOMException('This operation was aborted', 'AbortError')), 20);
            });
        });
        return new Response(JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: `answer to ${question}` }] }, finishReason: 'STOP' }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const { createGeminiManager, sendWithTimeout, isGeminiTimeout } = require('../utils/gemini');
    const session = createGeminiManager().getChatSession('kakao:queue-test');

    // 첫 요청은 fetch 에 닿기에 넉넉한 300ms 를 받고, 가짜 Gemini 가 1000ms 뒤에 답하기 전에 끊긴다.
    const first = sendWithTimeout(session, 'first', 300);
    const second = sendWithTimeout(session, 'second', 2000);
    await assert.rejects(first, (error) => isGeminiTimeout(error));
    assert.equal((await second).response.text(), 'answer to second');

    assert.deepEqual(questions, ['first', 'second']);
    const history = JSON.stringify(await session.getHistory());
    assert.doesNotMatch(history, /first/);
    assert.match(history, /answer to second/);
});

// 줄은 바로 앞 요청 하나가 아니라 앞선 요청 전부를 기다린다. 줄에서 기다리다 빠진 요청(Q2)은 자기 차례를 곧바로
// 풀지만, 그 뒤에 온 요청(Q3)은 아직 도는 Q1 이 끝나기 전에 SDK 로 가면 안 된다. SDK 는 Q3 를 Q1 뒤에 세워 두고,
// Q1 이 끝나면 이미 끊은 신호를 보지 못한 채 Q3 를 보내 그 답을 대화 기록에 넣는다.
test('a send behind one that gave up in the queue still waits for the request that is really running', async (t) => {
    const realFetch = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = realFetch;
    });
    const questions = [];
    let letFirstAnswer;
    const firstMayAnswer = new Promise((resolve) => {
        letFirstAnswer = resolve;
    });
    globalThis.fetch = async (url, options) => {
        if (!String(url).includes('generativelanguage.googleapis.com')) throw new Error(`unexpected request to ${url}`);
        const question = JSON.parse(options.body).contents.at(-1).parts[0].text;
        questions.push(question);
        await new Promise((resolve, reject) => {
            // Q1 은 테스트가 풀어 줄 때까지 답하지 않는다. 겹침을 시간에 맡기지 않으니 느린 컴퓨터에서도 같다.
            const timer = question === 'Q1' ? null : setTimeout(resolve, 10);
            if (question === 'Q1') firstMayAnswer.then(resolve);
            options.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('This operation was aborted', 'AbortError'));
            });
        });
        return new Response(JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: `answer to ${question}` }] }, finishReason: 'STOP' }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const { createGeminiManager, sendWithTimeout, isGeminiTimeout } = require('../utils/gemini');
    const session = createGeminiManager().getChatSession('kakao:queue-chain-test');

    const q1 = sendWithTimeout(session, 'Q1', 2000);
    // Q2 는 Q1 뒤에서 기다리다 시간이 다 돼 보내지 않고 빠진다.
    await assert.rejects(sendWithTimeout(session, 'Q2', 100), (error) => isGeminiTimeout(error));
    // Q1 이 아직 도는 동안 온 Q3 도 Q1 을 기다리다 빠진다. Q2 가 빠졌다고 먼저 가지 않는다.
    await assert.rejects(sendWithTimeout(session, 'Q3', 100), (error) => isGeminiTimeout(error));
    assert.deepEqual(questions, ['Q1']);

    letFirstAnswer();
    assert.equal((await q1).response.text(), 'answer to Q1');
    // getHistory 는 SDK 가 세워 둔 요청까지 끝난 뒤에 돌려준다. 그때도 Q1 만 Gemini 로 갔다.
    const history = JSON.stringify(await session.getHistory());
    assert.deepEqual(questions, ['Q1']);
    assert.match(history, /answer to Q1/);
    assert.doesNotMatch(history, /Q2|Q3/);
});

// 실제 SDK ChatSession 에 가짜 fetch 를 붙여 기록이 얼마나 남는지 본다.
test('a chat session keeps the greeting and only the latest turns', async (t) => {
    const config = require('../config');
    const { createGeminiManager, DEFAULT_CHAT_HISTORY } = require('../utils/gemini');
    const originalFetch = global.fetch;
    const originalKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = originalKey || 'test-key';
    t.after(() => {
        global.fetch = originalFetch;
        if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    });
    t.mock.method(console, 'log', () => {});

    const sentCounts = [];
    global.fetch = async (url, options) => {
        const { contents } = JSON.parse(options.body);
        sentCounts.push(contents.length);
        const question = contents.at(-1).parts[0].text;
        if (question === '질문 3') return new Response('{}', { status: 503, statusText: 'Service Unavailable' });
        return new Response(JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: `${question}의 답` }] }, finishReason: 'STOP' }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const session = createGeminiManager().getChatSession('user-a');
    const turns = config.CHAT_HISTORY_MAX_TURNS;
    for (let i = 1; i <= turns + 5; i += 1) {
        await session.sendMessage(`질문 ${i}`).catch((error) => assert.match(error.message, /503/));
    }

    const history = await session.getHistory();
    assert.equal(history.length, DEFAULT_CHAT_HISTORY.length + turns * 2);
    assert.deepEqual(history.slice(0, 2), DEFAULT_CHAT_HISTORY);
    assert.deepEqual(history.map(({ role }) => role), Array.from({ length: turns + 1 }, () => ['user', 'model']).flat());
    assert.equal(history[2].parts[0].text, `질문 ${6}`);
    assert.equal(history.at(-1).parts[0].text, `질문 ${turns + 5}의 답`);
    // 보내는 글도 더 늘지 않는다: 인사 2 + 지난 대화 + 이번 질문.
    assert.equal(Math.max(...sentCounts), DEFAULT_CHAT_HISTORY.length + turns * 2 + 1);
});
