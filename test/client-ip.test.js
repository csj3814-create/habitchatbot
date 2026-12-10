const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');

const { createApiLimiter } = require('../utils/apiLimiter');
const { trustProxy } = require('../utils/trustedProxies');

const MEMBER = '203.0.113.7';
const CLOUDFLARE = '172.68.1.20';
const RENDER_A = '10.195.79.227';
const RENDER_B = '10.196.52.129';
// Cloudflare Workers 가 다른 사이트로 보내는 요청의 주소. Cloudflare 대역 안에 있지만 요청자다.
const WORKER = '2a06:98c0:3600::103';

// 테스트 요청은 127.0.0.1 에서 온다. Render 안에서 앱 바로 앞의 내부 프록시가 붙는 것과 같은 자리다.
async function startApp(t, max = 30) {
    const app = express();
    app.set('trust proxy', trustProxy);
    app.use('/api/', createApiLimiter({ max }));
    app.get('/api/ip', (req, res) => res.json({ ip: req.ip }));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    return async (...hops) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ip`, {
            headers: { 'x-forwarded-for': hops.join(', ') }
        });
        const body = await response.json();
        return { status: response.status, ip: body.ip };
    };
}

test('req.ip is the member behind Cloudflare and the Render load balancer', async (t) => {
    const get = await startApp(t);

    const chains = {
        'Cloudflare then Render': [MEMBER, CLOUDFLARE, RENDER_A],
        'Render only': [MEMBER, RENDER_A],
        'Cloudflare only': [MEMBER, CLOUDFLARE],
        'Cloudflare over IPv6': [MEMBER, '2400:cb00:12::1', RENDER_A]
    };
    for (const [name, hops] of Object.entries(chains)) {
        assert.equal((await get(...hops)).ip, MEMBER, name);
    }
    assert.equal((await get('2001:db8:1:2::5', CLOUDFLARE, RENDER_A)).ip, '2001:db8:1:2::5');
});

test('addresses the caller puts in X-Forwarded-For are ignored', async (t) => {
    const get = await startApp(t);

    // 프록시는 요청자가 보낸 헤더 뒤에 진짜 주소를 붙인다. 내부·Cloudflare 주소를 흉내 내도 진짜 주소에서 멈춘다.
    for (const forged of ['198.51.100.1', '10.0.0.1', '127.0.0.1', CLOUDFLARE]) {
        assert.equal((await get(forged, MEMBER, CLOUDFLARE, RENDER_A)).ip, MEMBER, forged);
    }
});

test('a caller inside a Cloudflare range cannot pick their own address', async (t) => {
    const get = await startApp(t, 3);

    for (let i = 1; i <= 3; i += 1) {
        assert.deepEqual(await get(`198.51.100.${i}`, WORKER, CLOUDFLARE, RENDER_A), { status: 200, ip: WORKER });
    }
    assert.equal((await get('198.51.100.4', WORKER, CLOUDFLARE, RENDER_A)).status, 429);

    // 회원 주소를 사칭해도 그 회원의 몫은 줄지 않는다.
    assert.equal((await get(MEMBER, WORKER, CLOUDFLARE, RENDER_A)).status, 429);
    assert.equal((await get(MEMBER, CLOUDFLARE, RENDER_A)).status, 200);
});

test('the address attached to the app is always a proxy, whatever it looks like', () => {
    assert.equal(trustProxy('100.64.0.1', 0), true);
    assert.equal(trustProxy('::ffff:10.1.2.3', 1), true);
    assert.equal(trustProxy('100.64.0.1', 1), false);
    assert.equal(trustProxy('not-an-address', 1), false);
});

test('the per-IP limit follows the member, not the Render address the request came through', async (t) => {
    const get = await startApp(t, 3);

    // 같은 사람은 어느 내부 주소로 와도, 가짜 주소를 바꿔 넣어도 한 칸에 센다.
    assert.equal((await get(MEMBER, CLOUDFLARE, RENDER_A)).status, 200);
    assert.equal((await get(MEMBER, CLOUDFLARE, RENDER_B)).status, 200);
    assert.equal((await get('198.51.100.1', MEMBER, CLOUDFLARE, RENDER_A)).status, 200);
    assert.equal((await get('198.51.100.2', MEMBER, CLOUDFLARE, RENDER_B)).status, 429);

    // 그 사람이 다 써도 같은 내부 주소로 온 다른 사람은 막히지 않는다.
    assert.equal((await get('203.0.113.8', CLOUDFLARE, RENDER_A)).status, 200);
});

test('index.js uses the trusted proxy rule', () => {
    // index.js 는 불러오면 서버가 켜져 글자로만 확인한다.
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    assert.deepEqual(source.match(/app\.set\('trust proxy',[^;]*;/g), ["app.set('trust proxy', trustProxy);"]);
});
