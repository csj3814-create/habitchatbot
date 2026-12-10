// 공개 링크 라우트(routes/publicShare.js)를 실제 express 로 띄워 HTTP 로 확인한다.
// 앱 데이터와 영상 작업은 가짜로 넣고, 속도 제한은 끈다.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createPublicShareRouter } = require('../routes/publicShare');

const CODE = 'abc123XY';
const pass = (req, res, next) => next();
const NO_LIMITS = { share: pass, video: pass, status: pass };

async function serve(overrides) {
    const app = express();
    app.use(createPublicShareRouter({ limiters: NO_LIMITS, ...overrides }));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        get: (path, init) => fetch(base + path, { redirect: 'manual', ...init }),
        close: () => new Promise((resolve) => server.close(resolve))
    };
}

test('the record page is never cached and closes when the record is no longer public', async (t) => {
    let payload = { title: '오늘 기록' };
    let loads = 0;
    const app = await serve({
        getHaebitSharePagePayload: async (code) => {
            loads += 1;
            assert.equal(code, CODE);
            if (payload instanceof Error) throw payload;
            return payload;
        },
        renderHaebitSharePage: (data) => `<h1>${data.title}</h1>`
    });
    t.after(app.close);

    for (const path of [`/${CODE}`, `/h/${CODE}`]) {
        const response = await app.get(path);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.equal(await response.text(), '<h1>오늘 기록</h1>');
    }

    // 회원이 숨기거나 30일 보관에 들어가면 payload 가 없다.
    payload = null;
    const closed = await app.get(`/${CODE}`);
    assert.equal(closed.status, 404);
    assert.equal(closed.headers.get('cache-control'), 'private, no-store');
    const closedHtml = await closed.text();
    assert.match(closedHtml, /더 이상 공개하지 않는 기록이에요/);
    // 링크를 눌러 들어온 사람에게 앱으로 가는 길을 남긴다.
    assert.match(closedHtml, /<a href="https:\/\/habitschool\.web\.app\/">해빛스쿨 열기<\/a>/);

    payload = new Error('firestore down');
    const failed = await app.get(`/${CODE}`);
    assert.equal(failed.status, 500);

    // 공유 코드 모양이 아니면 앱 데이터를 읽지 않고 다음 라우트로 넘긴다.
    const before = loads;
    assert.equal((await app.get('/short')).status, 404);
    assert.equal((await app.get('/h/bad!code!!')).status, 404);
    assert.equal(loads, before);
});

test('the status API re-checks a finished video before calling it ready', async (t) => {
    const loadPayload = async () => null;
    let job = { status: 'ready', progress: 100, message: '완성' };
    let check = async () => {
        // 지금 공개 내용이 렌더할 때와 다르면 작업이 지워진다.
        job = { status: 'idle', progress: 0, message: '!하루영상 을 다시 입력해 주세요.' };
        return null;
    };
    let checks = 0;
    const app = await serve({
        getHaebitVideoPayload: loadPayload,
        getHaebitVideoJobStatus: () => job,
        getServableHaebitVideo: async (code, load) => {
            checks += 1;
            assert.equal(code, CODE);
            assert.equal(load, loadPayload);
            return check();
        }
    });
    t.after(app.close);

    const stale = await app.get(`/video/${CODE}/status`);
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('cache-control'), 'no-store');
    assert.equal((await stale.json()).status, 'idle');

    // 확인이 실패하면 완성이라 하지 않고, 작업도 그대로 둔다.
    job = { status: 'ready', progress: 100, message: '완성' };
    check = async () => { throw new Error('firestore down'); };
    const failed = await app.get(`/video/${CODE}/status`);
    assert.equal(failed.status, 200);
    assert.deepEqual(await failed.json(), { status: 'error', progress: 0, message: '잠시 후 다시 확인해 주세요.' });
    assert.equal(job.status, 'ready');

    // 아직 만드는 중이면 확인하지 않는다.
    const before = checks;
    job = { status: 'processing', progress: 40, message: '만드는 중' };
    assert.equal((await (await app.get(`/video/${CODE}/status`)).json()).status, 'processing');
    assert.equal(checks, before);

    check = async () => Buffer.from('mp4');
    job = { status: 'ready', progress: 100, message: '완성' };
    assert.equal((await (await app.get(`/video/${CODE}/status`)).json()).status, 'ready');
});

test('the mp4 is served only while it still matches what is public', async (t) => {
    let result = Buffer.from('fake-mp4-bytes');
    const app = await serve({
        // 매번 새로 확인한다(기억하는 시간은 아래 테스트에서 따로 본다).
        visibilityCheck: { ttlMs: 0 },
        getHaebitVideoPayload: async () => ({}),
        getServableHaebitVideo: async () => {
            if (result instanceof Error) throw result;
            return result;
        }
    });
    t.after(app.close);

    const ok = await app.get(`/v/${CODE}.mp4`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'video/mp4');
    assert.equal(ok.headers.get('cache-control'), 'private, max-age=300');
    assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), 'fake-mp4-bytes');

    result = null;
    const gone = await app.get(`/v/${CODE}.mp4`);
    assert.equal(gone.status, 302);
    assert.equal(gone.headers.get('location'), `/video/${CODE}`);

    result = new Error('firestore down');
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 503);
});

test('the start endpoint never starts a render from the web', async (t) => {
    let job = { status: 'idle', progress: 0 };
    const app = await serve({ getHaebitVideoJobStatus: () => job });
    t.after(app.close);

    const idle = await app.get(`/video/${CODE}/start`, { method: 'POST' });
    assert.equal(idle.status, 409);
    assert.match((await idle.json()).message, /!하루영상 을 다시 입력/);

    job = { status: 'processing', progress: 30 };
    assert.equal((await app.get(`/video/${CODE}/start`, { method: 'POST' })).status, 202);

    const page = await app.get(`/video/${CODE}`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
});

test('one visibility check serves the status API and the mp4 for a few seconds', async (t) => {
    let clock = 0;
    let checks = 0;
    let result = Buffer.from('mp4');
    let release = null;
    const app = await serve({
        visibilityCheck: { ttlMs: 5000, now: () => clock },
        getHaebitVideoPayload: async () => ({}),
        getHaebitVideoJobStatus: () => ({ status: 'ready', progress: 100 }),
        getServableHaebitVideo: async () => {
            checks += 1;
            if (release) await new Promise((resolve) => { const go = release; release = null; go(resolve); });
            if (result instanceof Error) throw result;
            return result;
        }
    });
    t.after(app.close);

    // 동시에 온 확인은 하나를 나눠 쓴다.
    release = (resolve) => setTimeout(resolve, 30);
    const [first, second] = await Promise.all([app.get(`/video/${CODE}/status`), app.get(`/video/${CODE}/status`)]);
    assert.equal((await first.json()).status, 'ready');
    assert.equal((await second.json()).status, 'ready');
    assert.equal(checks, 1);

    // 몇 초 안에는 영상 요청도 같은 결과를 쓴다.
    clock = 4999;
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 200);
    assert.equal(checks, 1);

    // 시간이 지나면 다시 확인한다. 회원이 숨겼으면 그때부터 닫힌다.
    clock = 5000;
    result = null;
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 302);
    assert.equal(checks, 2);
    // 못 내준다는 결과와 오류는 기억하지 않는다.
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 302);
    assert.equal(checks, 3);
    result = new Error('firestore down');
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 503);
    result = Buffer.from('mp4');
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 200);
    assert.equal(checks, 5);

    // 확인이 5초보다 오래 걸려도 그동안 온 영상 요청은 같은 확인을 기다리고, 시간은 끝난 뒤부터 센다.
    clock = 20000;
    release = (resolve) => { clock += 6000; setTimeout(resolve, 200); };
    const status = app.get(`/video/${CODE}/status`);
    while (checks < 6) await new Promise((resolve) => setTimeout(resolve, 5));
    const mp4 = app.get(`/v/${CODE}.mp4`);
    assert.equal((await (await status).json()).status, 'ready');
    assert.equal((await mp4).status, 200);
    assert.equal(checks, 6);
    clock = 26000 + 4999;
    assert.equal((await app.get(`/v/${CODE}.mp4`)).status, 200);
    assert.equal(checks, 6);
});
