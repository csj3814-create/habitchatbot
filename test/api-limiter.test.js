const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { createApiLimiter } = require('../utils/apiLimiter');
const { hasValidApiKey } = require('../utils/apiKeyAuth');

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

// index.js 와 같이 /api/ 전체에 IP 제한을 건다. 뒤의 경로는 제한을 통과했는지만 알려 준다.
async function startApp(t) {
    const app = express();
    app.use(express.json());
    app.use('/api/', createApiLimiter({ max: 30 }));
    app.post('/api/messengerbot', (req, res) => res.json({ reply: 'OK' }));
    app.post('/api/chat', (req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const { port } = server.address();
    return async (pathname, headers = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ msg: '!오늘', sender: '김해빛' })
        });
        await response.arrayBuffer();
        return response.status;
    };
}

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

    // 폰은 계속 통과한다.
    assert.equal(await post('/api/messengerbot', { 'x-api-key': KEY }), 200);
    assert.equal(await post(`/api/messengerbot?apiKey=${KEY}`), 200);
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

test('hasValidApiKey accepts only the configured key from the header or the query', (t) => {
    useMessengerKey(t, KEY);

    assert.equal(hasValidApiKey({ headers: { 'x-api-key': KEY }, query: {} }), true);
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': ` ${KEY} ` }, query: {} }), true);
    assert.equal(hasValidApiKey({ headers: {}, query: { apiKey: KEY } }), true);
    assert.equal(hasValidApiKey({ headers: {}, query: { key: KEY } }), true);
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': 'wrong-key' }, query: {} }), false);
    assert.equal(hasValidApiKey({ headers: {}, query: {} }), false);

    process.env.MESSENGER_API_KEY = '';
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': '' }, query: {} }), false);
});
