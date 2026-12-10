const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { createApiLimiter } = require('../utils/apiLimiter');
const { hasValidApiKey } = require('../utils/apiKeyAuth');
const { trustProxy } = require('../utils/trustedProxies');

const KEY = 'test-messenger-key';

function useMessengerKey(t, value) {
    const previous = process.env.MESSENGER_API_KEY;
    if (value === undefined) {
        delete process.env.MESSENGER_API_KEY;
    } else {
        process.env.MESSENGER_API_KEY = value;
    }
    t.after(() => {
        if (previous === undefined) {
            delete process.env.MESSENGER_API_KEY;
        } else {
            process.env.MESSENGER_API_KEY = previous;
        }
    });
}

// index.js 와 같이 /api/ 전체에 제한을 건다. 뒤의 경로는 제한을 통과했는지만 알려 준다.
// post() 는 상태 코드만, post.json() 은 상태 코드와 본문을 돌려준다.
async function startApp(t, limits = { max: 30 }) {
    const app = express();
    app.set('trust proxy', trustProxy);
    app.use(express.json());
    app.use('/api/', createApiLimiter(limits));
    // index.js 처럼 라우터를 붙인다. 그래서 대소문자·끝 슬래시가 다른 주소도 여기까지 온다.
    const messengerbot = express.Router();
    messengerbot.post('/', (req, res) => res.json({ reply: 'OK' }));
    app.use('/api/messengerbot', messengerbot);
    app.post('/api/chat', (req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const { port } = server.address();
    const send = (pathname, headers = {}, sender = '김해빛') => fetch(`http://127.0.0.1:${port}${pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ msg: '!오늘', sender })
    });
    const post = async (pathname, headers, sender) => {
        const response = await send(pathname, headers, sender);
        await response.arrayBuffer();
        return response.status;
    };
    post.json = async (pathname, headers, sender) => {
        const response = await send(pathname, headers, sender);
        return { status: response.status, body: await response.json() };
    };
    return post;
}

const KAKAO_LIMIT_BODY = {
    version: '2.0',
    template: { outputs: [{ simpleText: { text: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } }] }
};

test('the phone with the right key is not held to the per-IP limit; everyone else still is', async (t) => {
    useMessengerKey(t, KEY);
    const post = await startApp(t);

    // 단톡방 요청은 모두 폰 한 대의 IP로 온다. 키가 맞으면 31번째도 통과한다.
    for (let i = 1; i <= 31; i += 1) {
        assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }), 200, `keyed request ${i}`);
    }

    // 뺀 요청은 세지 않는다. 키 없는 요청은 30번까지 통과하고 31번째에 막힌다.
    for (let i = 1; i <= 30; i += 1) {
        assert.equal(await post('/api/messengerbot'), 200, `unkeyed request ${i}`);
    }
    assert.equal(await post('/api/messengerbot'), 429);

    // 틀린 키는 키 없는 요청과 같다.
    assert.equal(await post('/api/messengerbot', { 'x-api-key': 'wrong-key' }), 429);
    // 맞는 키라도 다른 경로는 그대로 IP 제한을 받는다.
    assert.equal(await post('/api/chat', { 'x-api-key': KEY }), 429);

    // 주소에 넣은 키는 키로 치지 않는다.
    assert.equal(await post(`/api/messengerbot?apiKey=${KEY}`), 429);

    // 폰은 계속 통과한다.
    assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }), 200);
});

test('nothing skips the per-IP limit when the server has no MessengerBot key', async (t) => {
    useMessengerKey(t, undefined);
    const post = await startApp(t);

    for (let i = 1; i <= 30; i += 1) {
        assert.equal(await post('/api/messengerbot', { 'x-api-key': 'undefined' }), 200, `request ${i}`);
    }
    assert.equal(await post('/api/messengerbot', { 'x-api-key': 'undefined' }), 429);
    assert.equal(await post('/api/messengerbot', { 'x-api-key': '' }), 429);
});

test('keyed phone requests share one overall cap whatever sender they name', async (t) => {
    useMessengerKey(t, KEY);
    const post = await startApp(t, { max: 3, keyedMax: 5 });

    // 보낸 사람은 본문 값이라 키를 아는 사람이 매번 바꿔 보낼 수 있다. 그래도 한 칸에 센다.
    for (let i = 1; i <= 5; i += 1) {
        assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, `회원${i}`), 200, `keyed request ${i}`);
    }
    const over = await post.json('/api/messengerbot', { 'x-api-key': KEY }, '회원6');
    assert.equal(over.status, 429);
    // IP 제한과 같은 카카오 형식이라 폰은 방에 올리지 않고 로그만 남긴다.
    assert.deepEqual(over.body, KAKAO_LIMIT_BODY);
    assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, '회원7'), 429);

    // 키 없는 요청과 다른 경로는 이 상한을 쓰지 않고 IP 한도(3)를 따로 쓴다.
    for (let i = 1; i <= 3; i += 1) {
        assert.equal(await post('/api/messengerbot'), 200, `unkeyed request ${i}`);
    }
    const ipOver = await post.json('/api/chat', { 'x-api-key': KEY });
    assert.equal(ipOver.status, 429);
    assert.deepEqual(ipOver.body, KAKAO_LIMIT_BODY);
});

test('keyed requests to case or trailing-slash variants of the path count in the same overall cap', async (t) => {
    useMessengerKey(t, KEY);
    const post = await startApp(t, { max: 3, keyedMax: 5 });
    const variants = ['/api/messengerbot/', '/api/MessengerBot', '/API/MESSENGERBOT/', '/api/messengerbot//'];

    // Express 는 이 주소들도 같은 라우터로 보낸다. IP 한도(3)를 넘겨도 통과하니 IP 제한이 아니라 상한에서 센다.
    assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, '회원1'), 200);
    for (const [i, pathname] of variants.entries()) {
        assert.equal(await post(pathname, { 'x-api-key': KEY }, `회원${i + 2}`), 200, pathname);
    }

    // 상한(5)을 다 쓴 뒤에는 정확한 주소든 다른 주소든 IP를 바꿔도 모두 막힌다.
    for (const [i, pathname] of ['/api/messengerbot', ...variants].entries()) {
        const over = await post.json(pathname, { 'x-api-key': KEY, 'x-forwarded-for': `203.0.113.${i + 1}` }, `회원${i + 6}`);
        assert.equal(over.status, 429, pathname);
        assert.deepEqual(over.body, KAKAO_LIMIT_BODY);
    }

    // 키 없는 요청의 IP 한도는 그대로 남아 있다.
    for (let i = 1; i <= 3; i += 1) {
        assert.equal(await post('/api/MessengerBot/'), 200, `unkeyed request ${i}`);
    }
    assert.equal(await post('/api/MessengerBot/'), 429);
});

test('the default overall cap leaves room for every member of the ~270-person room in one minute', async (t) => {
    useMessengerKey(t, KEY);
    // index.js 처럼 keyedMax 를 config 에서 받는다(기본 300).
    const post = await startApp(t, { max: 30 });

    // 방 사람 모두가 같은 1분에 명령을 하나씩 보내도 막히지 않는다.
    for (let i = 1; i <= 270; i += 1) {
        assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, `회원${i}`), 200, `member ${i}`);
    }
    for (let i = 271; i <= 300; i += 1) {
        assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, `회원${i}`), 200, `request ${i}`);
    }
    assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }, '회원301'), 429);
});

test('MESSENGERBOT_KEYED_RATE_MAX is read from the environment and falls back to 300', () => {
    const configPath = require.resolve('../config');
    const originalEnv = process.env.MESSENGERBOT_KEYED_RATE_MAX;
    const originalCache = require.cache[configPath];

    function load(value) {
        if (value === undefined) delete process.env.MESSENGERBOT_KEYED_RATE_MAX;
        else process.env.MESSENGERBOT_KEYED_RATE_MAX = value;
        delete require.cache[configPath];
        return require('../config').MESSENGERBOT_KEYED_RATE_MAX;
    }

    try {
        assert.equal(load(undefined), 300);
        assert.equal(load('600'), 600);
        assert.equal(load(''), 300);
        assert.equal(load('abc'), 300);
    } finally {
        if (originalEnv === undefined) delete process.env.MESSENGERBOT_KEYED_RATE_MAX;
        else process.env.MESSENGERBOT_KEYED_RATE_MAX = originalEnv;
        delete require.cache[configPath];
        if (originalCache) require.cache[configPath] = originalCache;
    }
});

test('hasValidApiKey accepts only the configured key, and only from the header', (t) => {
    useMessengerKey(t, KEY);

    assert.equal(hasValidApiKey({ headers: { 'x-api-key': KEY }, query: {} }), true);
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': ` ${KEY} ` }, query: {} }), true);
    assert.equal(hasValidApiKey({ headers: {}, query: { apiKey: KEY } }), false);
    assert.equal(hasValidApiKey({ headers: {}, query: { key: KEY } }), false);
    // 길이가 달라도, 글자 수는 같은데 바이트 수가 달라도 오류 없이 틀린 키다.
    for (const wrong of ['wrong-key', KEY.slice(1), `${KEY}x`, KEY.toUpperCase(), '가'.repeat(KEY.length), [KEY], undefined]) {
        assert.equal(hasValidApiKey({ headers: { 'x-api-key': wrong }, query: {} }), false);
    }
    assert.equal(hasValidApiKey({ headers: {}, query: {} }), false);

    process.env.MESSENGER_API_KEY = '';
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': '' }, query: {} }), false);
});
