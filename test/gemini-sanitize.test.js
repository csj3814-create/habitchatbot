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
