const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SERVER_REPLY_BODY = JSON.stringify({
    reply: 'SERVER_REPLY',
    followups: ['FOLLOWUP_REPLY']
});

// server: 서버가 돌려줄 상태 코드와 Jsoup 이 읽은 본문 글자(document.body().text()).
function loadMessengerbotScript(server = { status: 200, bodyText: SERVER_REPLY_BODY }) {
    const scriptPath = path.join(__dirname, '..', 'messengerbot_script.js');
    const source = fs.readFileSync(scriptPath, 'utf8');
    const requests = [];
    const logs = [];
    const timeouts = [];
    const ignoreHttpErrorsCalls = [];

    function Thread(callback) {
        this.callback = callback;
    }

    Thread.prototype.start = function start() {
        this.callback();
    };

    Thread.sleep = function sleep() {};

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
                Jsoup: {
                    connect() {
                        return {
                            header() {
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
                            post() {
                                // 진짜 Jsoup 처럼 2xx 가 아니면 ignoreHttpErrors(true) 없이는 예외를 던진다.
                                const ok = server.status >= 200 && server.status < 300;
                                if (!ok && ignoreHttpErrorsCalls.at(-1) !== true) {
                                    throw new Error(`HTTP error fetching URL. Status=${server.status}`);
                                }

                                return {
                                    body() {
                                        return {
                                            text() {
                                                return server.bodyText;
                                            }
                                        };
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
        logs,
        timeouts,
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
        replies[0].endsWith(`\n\n${SHORT_APP_URL} (첫 기록 200P)\n!안내`),
        `welcome should end with the app address and !안내, got ${JSON.stringify(replies[0])}`
    );
});

test('messengerbot script reads non-2xx server answers instead of throwing them away', () => {
    const { response, ignoreHttpErrorsCalls } = loadMessengerbotScript();
    const { replier } = createReplier();

    response('최석재', '!오늘', '테스트 사용자', true, replier);

    assert.deepEqual(ignoreHttpErrorsCalls, [true]);
});

test('messengerbot script posts nothing for error pages, rejections and empty answers', () => {
    const cases = [
        // Render 가 앱 대신 내는 HTML 오류 페이지
        { status: 500, bodyText: 'Internal Server Error' },
        { status: 502, bodyText: '' },
        // 키가 틀렸을 때 apiKeyAuth 의 답
        { status: 401, bodyText: JSON.stringify({ error: 'Authentication failed: invalid API key.' }) },
        // 키 없는 요청이 IP 제한에 걸렸을 때(카카오 형식이라 reply 가 없다)
        { status: 429, bodyText: JSON.stringify({ version: '2.0', template: { outputs: [] } }) },
        // 보낸 사람별 제한에서 안내를 이미 한 뒤의 빈 답
        { status: 200, bodyText: JSON.stringify({ reply: '' }) },
        { status: 200, bodyText: 'null' }
    ];

    for (const server of cases) {
        const { response, logs } = loadMessengerbotScript(server);
        const { replier, replies } = createReplier();

        assert.doesNotThrow(() => response('최석재', '!오늘', '테스트 사용자', true, replier));

        const label = JSON.stringify(server);
        assert.deepEqual(replies, [], `nothing should reach the room for ${label}`);
        assert.ok(
            !logs.some((log) => log.message.includes('서버 통신 에러')),
            `the answer should be read, not thrown, for ${label}`
        );
    }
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
