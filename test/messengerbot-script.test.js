const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SERVER_REPLY_BODY = JSON.stringify({
    reply: 'SERVER_REPLY',
    followups: ['FOLLOWUP_REPLY']
});

const PLACEHOLDER_KEY = 'PUT_YOUR_MESSENGER_API_KEY_HERE';

// server: 서버가 돌려줄 상태 코드와 Jsoup 이 받은 본문 그대로(res.body()). 배열이면 부를 때마다 차례로, 마지막 것은 계속.
// apiKey: 폰에서처럼 플레이스홀더 자리에 넣을 키(테스트용 가짜 값).
function loadMessengerbotScript(server = { status: 200, bodyText: SERVER_REPLY_BODY }, { apiKey } = {}) {
    const scriptPath = path.join(__dirname, '..', 'messengerbot_script.js');
    let source = fs.readFileSync(scriptPath, 'utf8');
    if (apiKey) {
        assert.ok(source.includes(`"${PLACEHOLDER_KEY}"`), 'the placeholder key should be in the script');
        source = source.replace(`"${PLACEHOLDER_KEY}"`, JSON.stringify(apiKey));
    }
    const requests = [];
    const headers = {};
    const methods = [];
    const logs = [];
    const timeouts = [];
    const sleeps = [];
    let inThread = false;
    const answers = [].concat(server);
    const ignoreHttpErrorsCalls = [];

    function Thread(callback) {
        this.callback = callback;
    }

    Thread.prototype.start = function start() {
        inThread = true;
        try {
            this.callback();
        } finally {
            inThread = false;
        }
    };

    Thread.sleep = function sleep(ms) {
        sleeps.push({ ms, inThread });
    };

    const context = {
        JSON,
        Log: {
            i(message) {
                logs.push({ level: 'info', message });
            },
            e(message) {
                logs.push({ level: 'error', message });
            }
        },
        java: {
            lang: {
                Thread
            }
        },
        org: {
            jsoup: {
                Connection: {
                    Method: { POST: 'POST', GET: 'GET' }
                },
                Jsoup: {
                    connect() {
                        return {
                            header(name, value) {
                                headers[name] = value;
                                return this;
                            },
                            requestBody(body) {
                                requests.push(JSON.parse(body));
                                return this;
                            },
                            ignoreContentType() {
                                return this;
                            },
                            ignoreHttpErrors(value) {
                                ignoreHttpErrorsCalls.push(value);
                                return this;
                            },
                            timeout(value) {
                                timeouts.push(value);
                                return this;
                            },
                            method(value) {
                                methods.push(value);
                                return this;
                            },
                            execute() {
                                const server = answers.length > 1 ? answers.shift() : answers[0];
                                if (server.error) throw new Error(server.error);
                                // 진짜 Jsoup 처럼 2xx 가 아니면 ignoreHttpErrors(true) 없이는 예외를 던진다.
                                const ok = server.status >= 200 && server.status < 300;
                                if (!ok && ignoreHttpErrorsCalls.at(-1) !== true) {
                                    throw new Error(`HTTP error fetching URL. Status=${server.status}`);
                                }

                                return {
                                    statusCode() {
                                        return server.status;
                                    },
                                    body() {
                                        return server.bodyText;
                                    }
                                };
                            }
                        };
                    }
                }
            }
        }
    };

    vm.runInNewContext(source, context, { filename: scriptPath });

    return {
        response: context.response,
        requests,
        headers,
        methods,
        logs,
        timeouts,
        sleeps,
        ignoreHttpErrorsCalls
    };
}

function createReplier() {
    const replies = [];

    return {
        replies,
        replier: {
            reply(message) {
                replies.push(message);
            }
        }
    };
}

test('messengerbot script only sends onboarding replies for open-chat bot welcome messages', () => {
    const { response, requests } = loadMessengerbotScript();
    const { replier, replies } = createReplier();

    response(
        '최석재',
        '식습관 운동습관 잠습관\n꼭 바꾸고 싶다\n이젠 진정한 치유의 길로\n들어서고 싶다\n그럼 한번 시작해 봅시다 ^^',
        '오픈채팅봇',
        false,
        replier
    );

    assert.equal(requests.length, 0);
    assert.equal(replies.length, 1);
    assert.match(replies[0], /새로 오신 분 환영합니다/);
    // 새로 온 분이 바로 누를 앱 주소와 참여 안내 명령을 끝에 붙인다(C5).
    // 폰 스크립트는 서버 코드를 못 읽으니 주소가 commands/guide.js 와 같은지 여기서 지킨다.
    const { SHORT_APP_URL } = require('../commands/guide');
    assert.ok(
        replies[0].endsWith(`\n\n${SHORT_APP_URL} (첫 기록 200P)\n사용법이 궁금하면 !안내`),
        `welcome should end with the app address and !안내, got ${JSON.stringify(replies[0])}`
    );
});

test('messengerbot script reads non-2xx server answers instead of throwing them away', () => {
    const { response, ignoreHttpErrorsCalls, methods } = loadMessengerbotScript();
    const { replier } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.deepEqual(ignoreHttpErrorsCalls, [true]);
    // execute() 는 method 를 정하지 않으면 GET 으로 보낸다.
    assert.deepEqual(methods, ['POST']);
});

test('messengerbot script posts nothing for error pages, rejections and empty answers, and logs them', () => {
    const phoneKey = 'test-phone-key-0123456789';
    const longPage = `<!DOCTYPE html>\n<html>\n<head><title>502 Bad Gateway</title></head>\n<body>${'x'.repeat(300)}</body></html>`;
    const cases = [
        // Render 가 앱 대신 내는 HTML 오류 페이지
        { status: 500, bodyText: 'Internal Server Error' },
        { status: 502, bodyText: '' },
        { status: 502, bodyText: longPage },
        // 키가 틀렸을 때 apiKeyAuth 의 답
        { status: 401, bodyText: JSON.stringify({ error: 'Authentication failed: invalid API key.' }) },
        // IP 제한이나 키가 맞는 요청 전체 상한에 걸렸을 때(카카오 형식이라 reply 가 없다)
        {
            status: 429,
            bodyText: JSON.stringify({
                version: '2.0',
                template: { outputs: [{ simpleText: { text: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } }] }
            })
        },
        // 보낸 사람별 제한에서 안내를 이미 한 뒤의 빈 답
        { status: 200, bodyText: JSON.stringify({ reply: '' }) },
        { status: 200, bodyText: JSON.stringify({ reply: '', followups: [] }) },
        { status: 200, bodyText: 'null' }
    ];

    for (const server of cases) {
        const { response, logs, headers } = loadMessengerbotScript(server, { apiKey: phoneKey });
        const { replier, replies } = createReplier();

        assert.doesNotThrow(() => response('최석재', '!오늘', '테스트 사용자', true, replier));

        const label = JSON.stringify(server).slice(0, 120);
        assert.equal(headers['x-api-key'], phoneKey);
        assert.deepEqual(replies, [], `nothing should reach the room for ${label}`);
        assert.ok(
            !logs.some((log) => log.message.includes('서버 통신 에러')),
            `the answer should be read, not thrown, for ${label}`
        );

        // 조용히 넘기지 않는다. 오류 로그 한 줄에 HTTP 상태와 본문 앞부분(최대 100자)을 남긴다.
        const errors = logs.filter((log) => log.level === 'error');
        assert.equal(errors.length, 1, `one error log for ${label}`);
        const prefix = `서버 답에 올릴 내용 없음 (HTTP ${server.status}): `;
        assert.ok(errors[0].message.startsWith(prefix), `status should be logged for ${label}: ${errors[0].message}`);
        const snippet = errors[0].message.slice(prefix.length);
        assert.ok(snippet.length <= 100, `body snippet should be at most 100 chars, got ${snippet.length}`);
        assert.ok(
            snippet === server.bodyText.replace(/\s+/g, ' ').trim().slice(0, 100),
            `the start of the body should be logged for ${label}: ${snippet}`
        );

        // 키는 어떤 로그에도 남기지 않는다.
        assert.ok(!logs.some((log) => log.message.includes(phoneKey)), `the API key must not be logged for ${label}`);
    }
});

test('messengerbot script does not log an error when it posts the reply', () => {
    const { response, logs } = loadMessengerbotScript();
    const { replier, replies } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.deepEqual(replies, ['SERVER_REPLY', 'FOLLOWUP_REPLY']);
    assert.deepEqual(logs.filter((log) => log.level === 'error'), []);
    assert.ok(logs.some((log) => log.level === 'info' && log.message.includes('HTTP 200')));
});

test('messengerbot script posts the reply text exactly as the server sent it', () => {
    // 본문을 HTML 문서로 고치지 않고 그대로 JSON으로 읽는다. HTML로 읽으면(document.body().text())
    // 겹친 공백이 하나로 줄고 &amp; 같은 글자가 바뀐다.
    const reply = '물 한 잔  &amp;  스트레칭\n!안내';
    const { response } = loadMessengerbotScript({ status: 200, bodyText: JSON.stringify({ reply }) });
    const { replier, replies } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.deepEqual(replies, [reply]);
});

test('messengerbot script still posts a reply the server sent with a non-2xx status', () => {
    const { response } = loadMessengerbotScript({
        status: 503,
        bodyText: JSON.stringify({ reply: '죄송해요. 일시적인 오류가 발생했어요.' })
    });
    const { replier, replies } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.deepEqual(replies, ['죄송해요. 일시적인 오류가 발생했어요.']);
});

test('messengerbot script header states the real 5 second welcome delay', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'messengerbot_script.js'), 'utf8');

    assert.match(source, /java\.lang\.Thread\.sleep\(5000\)/);
    assert.match(source, /5초 후 자기소개 유도/);
    assert.doesNotMatch(source, /10초 후/);
});

test('messengerbot script forwards open-chat bot scheduled !오늘 posts to the server', () => {
    const { response, requests } = loadMessengerbotScript();
    const { replier, replies } = createReplier();

    response(
        '최석재',
        '!오늘\n저녁 인증 체크 부탁드려요!',
        '오픈채팅봇',
        false,
        replier
    );

    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], {
        room: '최석재',
        msg: '오늘',
        sender: '오픈채팅봇',
        isGroupChat: false
    });
    assert.deepEqual(replies, ['SERVER_REPLY', 'FOLLOWUP_REPLY']);
});

test('messengerbot script forwards open-chat bot scheduled best-record posts as canonical commands', () => {
    const { response, requests } = loadMessengerbotScript();
    const { replier } = createReplier();

    response(
        '최석재',
        '!지난주 베스트\n지난 한 주의 베스트 3를 발표합니다.',
        '오픈채팅봇',
        false,
        replier
    );

    response(
        '최석재',
        '!월간베스트\n지난달 기록 성적입니다.',
        '오픈채팅봇',
        false,
        replier
    );

    assert.equal(requests.length, 2);
    assert.equal(requests[0].msg, '지난주베스트');
    assert.equal(requests[1].msg, '지난달베스트');
});

test('messengerbot script ignores non-command open-chat bot announcements that are not welcome messages', () => {
    const { response, requests } = loadMessengerbotScript();
    const { replier, replies } = createReplier();

    response(
        '최석재',
        '오늘 밤 9시에 공지가 올라갑니다.',
        '오픈채팅봇',
        false,
        replier
    );

    assert.equal(requests.length, 0);
    assert.equal(replies.length, 0);
});

test('the tracked phone script carries no real API key', () => {
    // The key lived in this tracked file and was therefore public. Anyone holding
    // it can POST to /api/messengerbot directly with any `sender` they choose,
    // which includes unlinking another member's account. Keep the repo copy a
    // placeholder and fill the real value in on the handset.
    const source = fs.readFileSync(
        path.join(__dirname, '..', 'messengerbot_script.js'),
        'utf8'
    );

    const match = source.match(/const\s+API_KEY\s*=\s*"([^"]*)"/);
    assert.ok(match, 'API_KEY assignment should exist');

    const value = match[1];
    assert.ok(
        /^[A-Z_]+$/.test(value),
        `API_KEY must stay a placeholder in the repo, found ${JSON.stringify(value)}`
    );
    assert.doesNotMatch(
        value,
        /^[0-9a-f]{16,}$/i,
        'API_KEY looks like a real secret'
    );
});

test('messengerbot script waits long enough for a Render cold start', () => {
    const { response, timeouts } = loadMessengerbotScript();
    const { replier } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.equal(timeouts.length, 1);
    // Render reports 50s or more to wake an idle instance. A 15s timeout failed
    // on every cold start.
    assert.ok(
        timeouts[0] >= 60000,
        `expected at least a 60s timeout, got ${timeouts[0]}ms`
    );
});

test('messengerbot script tries again when Render turns away the request that should wake the server', () => {
    const { response, requests, sleeps, logs } = loadMessengerbotScript([
        { status: 429, bodyText: 'Too Many Requests' },
        { status: 502, bodyText: '<html>Bad Gateway</html>' },
        { status: 503, bodyText: '' },
        { status: 200, bodyText: JSON.stringify({ reply: '오늘의 한 가지' }) }
    ]);
    const { replier, replies } = createReplier();

    response('오픈채팅봇', '!아침', '오픈채팅봇', false, replier);

    assert.deepEqual(replies, ['오늘의 한 가지']);
    assert.equal(requests.length, 4);
    assert.deepEqual(requests[3], requests[0]);
    // 다른 메시지를 막지 않게 모두 새 스레드에서 기다린다.
    assert.deepEqual(sleeps, [30000, 60000, 120000].map((ms) => ({ ms, inThread: true })));
    assert.deepEqual(logs.filter((log) => log.level === 'error'), []);
});

test('messengerbot script gives up quietly after the last try', () => {
    const { response, requests, sleeps, logs } = loadMessengerbotScript({ status: 429, bodyText: 'Too Many Requests' });
    const { replier, replies } = createReplier();

    response('오픈채팅봇', '!아침', '오픈채팅봇', false, replier);

    assert.deepEqual(replies, []);
    assert.equal(requests.length, 5);
    assert.deepEqual(sleeps.map(({ ms }) => ms), [30000, 60000, 120000, 240000]);
    assert.equal(logs.filter((log) => log.level === 'error').length, 1);
});

test("messengerbot script does not repeat a request our own server answered", () => {
    for (const server of [
        { status: 429, bodyText: JSON.stringify({ version: '2.0', template: { outputs: [] } }) },
        { status: 503, bodyText: JSON.stringify({ reply: '죄송해요.' }) },
        { status: 401, bodyText: JSON.stringify({ error: 'invalid API key' }) },
        { status: 500, bodyText: 'Internal Server Error' }
    ]) {
        const { response, requests } = loadMessengerbotScript(server);
        response('오픈채팅봇', '!아침', '오픈채팅봇', false, createReplier().replier);
        assert.equal(requests.length, 1, `HTTP ${server.status}`);
    }
});

test("messengerbot script does not repeat a member's own command", () => {
    const { response, requests } = loadMessengerbotScript({ status: 429, bodyText: 'Too Many Requests' });
    const { replier, replies } = createReplier();

    response('최석재', '!연결 123456', '테스트 사용자', true, replier);

    assert.equal(requests.length, 1);
    assert.deepEqual(replies, []);
});

test('messengerbot script posts the timeout notice only for the first try', () => {
    const timedOut = { error: 'Read timed out' };
    const first = createReplier();
    loadMessengerbotScript(timedOut).response('오픈채팅봇', '!아침', '오픈채팅봇', false, first.replier);
    assert.equal(first.replies.length, 1);

    const later = createReplier();
    const { response, logs } = loadMessengerbotScript([{ status: 429, bodyText: 'Too Many Requests' }, timedOut]);
    response('오픈채팅봇', '!아침', '오픈채팅봇', false, later.replier);
    assert.deepEqual(later.replies, []);
    assert.equal(logs.filter((log) => log.level === 'error').length, 1);
});

test('messengerbot script sends follow-up replies after the primary reply when the server returns them', () => {
    const { response } = loadMessengerbotScript();
    const { replier, replies } = createReplier();

    response(
        '최석재',
        '!공유',
        '테스트 사용자',
        false,
        replier
    );

    assert.deepEqual(replies, ['SERVER_REPLY', 'FOLLOWUP_REPLY']);
});
