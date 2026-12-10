const test = require('node:test');
const assert = require('node:assert/strict');

const { renderHaebitVideoProgressPage } = require('../utils/haebitVideoPage');

test('the video page always offers a way into the app, also when the video is gone', () => {
    assert.match(renderHaebitVideoProgressPage({ shareCode: 'abc123XY' }), /<a href="https:\/\/habitschool\.web\.app\/">해빛스쿨 열기<\/a>/);
});

test('renderHaebitVideoProgressPage polls status without starting generation', () => {
    const html = renderHaebitVideoProgressPage({
        shareCode: 'abc123XY',
        title: '어제와 오늘 해빛 영상'
    });

    assert.match(html, /id="percent">0%/);
    assert.match(html, /\/video\/' \+ encodeURIComponent\(shareCode\) \+ '\/status/);
    assert.match(html, /\/v\/' \+ encodeURIComponent\(shareCode\) \+ '\.mp4/);
    assert.doesNotMatch(html, /\/video\/' \+ encodeURIComponent\(shareCode\) \+ '\/start/);
    assert.doesNotMatch(html, /fetch\(startUrl/);
    assert.match(html, /채팅 명령에서 영상 만들기를 시작/);
    assert.match(html, /채팅방에서 !하루영상 을 다시 입력/);
    assert.match(html, /percent\.textContent = '.+?'/);
    assert.match(html, /job\.status === 'idle'/);
});

// 페이지 스크립트를 가짜 DOM 에서 돌려, 「완성」 뒤에 영상이 닫히면 플레이어가 안내로 돌아가는지 본다.
const vm = require('node:vm');

function runPageScript(statuses) {
    const html = renderHaebitVideoProgressPage({ shareCode: 'abc123XY', title: '해빛 영상' });
    const script = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

    const elements = new Map();
    let srcSets = 0;
    function element(id) {
        if (!elements.has(id)) {
            const attributes = new Map();
            const listeners = {};
            elements.set(id, {
                id,
                style: {},
                textContent: '',
                href: '',
                get src() { return attributes.get('src') || ''; },
                set src(value) { srcSets += 1; attributes.set('src', String(value)); },
                getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
                setAttribute: (name, value) => attributes.set(name, String(value)),
                removeAttribute: (name) => attributes.delete(name),
                addEventListener: (type, listener) => { listeners[type] = listener; },
                dispatch: (type) => listeners[type] && listeners[type](),
                pause() {},
                load() {}
            });
        }
        return elements.get(id);
    }

    // 응답 하나가 { fail: true } 면 HTTP 오류, { hold: true } 면 release() 할 때까지 응답이 오지 않는다.
    const queue = [...statuses];
    let fetchCount = 0;
    let held = null;
    // 가짜 시계: 걸린 타이머를 기록하고 tick() 으로 실행한다.
    let pending = null;
    let nextTimerId = 1;
    const context = {
        document: { getElementById: element },
        fetch: async () => {
            fetchCount += 1;
            const job = queue.length > 1 ? queue.shift() : queue[0];
            if (job.hold) {
                await new Promise((resolve) => { held = resolve; });
                return { ok: true, json: async () => job.then };
            }
            if (job.fail) return { ok: false, json: async () => ({}) };
            return { ok: true, json: async () => job };
        },
        setTimeout: (callback, ms) => {
            pending = { id: nextTimerId++, callback, ms };
            return pending.id;
        },
        clearTimeout: (id) => {
            if (pending && pending.id === id) pending = null;
        },
        Number,
        Math,
        Error,
        encodeURIComponent
    };
    vm.runInNewContext(script, context);
    return {
        element,
        fetches: () => fetchCount,
        srcSets: () => srcSets,
        pendingTimer: () => pending,
        async tick() {
            const due = pending;
            assert.ok(due, 'a status check should be scheduled');
            pending = null;
            due.callback();
            await flush();
        },
        async release() {
            held();
            await flush();
        }
    };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a finished video that is closed afterwards turns the player back into guidance', async () => {
    const page = runPageScript([
        { status: 'ready', progress: 100, message: '완성' },
        { status: 'idle', progress: 0 }
    ]);
    await flush();

    const video = page.element('video');
    assert.equal(video.getAttribute('src'), '/v/abc123XY.mp4');
    assert.equal(page.element('actions').style.display, 'grid');

    // 회원이 기록을 숨겨 서버가 영상을 지우면 mp4 요청은 진행 페이지로 돌아가 재생에 실패한다.
    video.dispatch('error');
    await flush();

    assert.equal(video.getAttribute('src'), null);
    assert.equal(video.style.display, 'none');
    assert.equal(page.element('placeholder').style.display, '');
    assert.equal(page.element('actions').style.display, 'none');
    assert.equal(page.element('download').getAttribute('download'), null);
    assert.equal(page.element('retry').style.display, 'grid');
    assert.match(page.element('status').textContent, /!하루영상 을 다시 입력/);
    assert.equal(page.element('percent').textContent, '0%');
});

test('a video the browser keeps failing to open stops asking after one recheck', async () => {
    const page = runPageScript([{ status: 'ready', progress: 100, message: '완성' }]);
    await flush();
    const video = page.element('video');

    video.dispatch('error');
    await flush();
    // 상태 API 가 다시 완성이라 해서 한 번 더 연다.
    assert.equal(video.getAttribute('src'), '/v/abc123XY.mp4');

    video.dispatch('error');
    await flush();
    assert.equal(video.getAttribute('src'), null);
    assert.equal(page.fetches(), 2);
    assert.match(page.element('status').textContent, /영상을 불러오지 못했어요/);
    assert.equal(page.element('retry').style.display, 'grid');

    // 사용자가 다시 확인을 누르면 처음부터 다시 연다. 실패 횟수도 처음부터 세서, 다음 실패에는 상태를 다시 묻는다.
    page.element('retry').dispatch('click');
    await flush();
    assert.equal(video.getAttribute('src'), '/v/abc123XY.mp4');
    video.dispatch('error');
    await flush();
    assert.equal(page.fetches(), 4);
    assert.equal(video.getAttribute('src'), '/v/abc123XY.mp4');
});

test('an error status also clears a player that was showing', async () => {
    const page = runPageScript([
        { status: 'ready', progress: 100, message: '완성' },
        { status: 'error', progress: 0, message: '잠시 후 다시 확인해 주세요.' }
    ]);
    await flush();
    page.element('video').dispatch('error');
    await flush();

    assert.equal(page.element('video').getAttribute('src'), null);
    assert.equal(page.element('actions').style.display, 'none');
    assert.equal(page.element('status').textContent, '잠시 후 다시 확인해 주세요.');
});

test('polling waits for each answer and stops at every final state', async () => {
    const page = runPageScript([
        { status: 'processing', progress: 20 },
        { status: 'processing', progress: 60 },
        { status: 'ready', progress: 100 }
    ]);
    await flush();
    assert.equal(page.fetches(), 1);
    assert.equal(page.pendingTimer().ms, 1200);
    await page.tick();
    assert.equal(page.element('percent').textContent, '60%');
    await page.tick();
    assert.equal(page.fetches(), 3);
    assert.equal(page.pendingTimer(), null, 'no more checks after ready');
    assert.equal(page.element('video').getAttribute('src'), '/v/abc123XY.mp4');

    for (const final of [{ status: 'idle', progress: 0 }, { status: 'error', progress: 0, message: '실패' }]) {
        const other = runPageScript([{ status: 'processing', progress: 20 }, final]);
        await flush();
        await other.tick();
        assert.equal(other.pendingTimer(), null, `no more checks after ${final.status}`);
        assert.equal(other.element('retry').style.display, 'grid');
    }
});

test('a slow status answer does not start a second check or reload the video', async () => {
    const page = runPageScript([{ hold: true, then: { status: 'ready', progress: 100 } }]);
    await flush();
    // 응답을 기다리는 동안에는 다음 확인을 잡지 않고, 다시 확인을 눌러도 겹쳐 보내지 않는다.
    assert.equal(page.pendingTimer(), null);
    page.element('retry').dispatch('click');
    await flush();
    assert.equal(page.fetches(), 1);

    await page.release();
    assert.equal(page.srcSets(), 1);
    assert.equal(page.element('video').getAttribute('src'), '/v/abc123XY.mp4');
});

test('tapping retry after a failed check resumes polling until the video is ready', async () => {
    const page = runPageScript([
        { status: 'processing', progress: 20 },
        { fail: true },
        { status: 'processing', progress: 60 },
        { status: 'ready', progress: 100 }
    ]);
    await flush();
    await page.tick();
    assert.equal(page.element('status').textContent, '영상 상태를 확인하지 못했어요.');
    assert.equal(page.pendingTimer(), null);

    // 예전에는 여기서 한 번만 묻고 60% 에서 멈췄다.
    page.element('retry').dispatch('click');
    await flush();
    assert.equal(page.element('percent').textContent, '60%');
    assert.equal(page.element('retry').style.display, 'none');
    await page.tick();
    assert.equal(page.element('video').getAttribute('src'), '/v/abc123XY.mp4');
});

test('an idle answer clears a showing player even without a video error', async () => {
    const page = runPageScript([
        { status: 'ready', progress: 100 },
        { status: 'idle', progress: 0 }
    ]);
    await flush();
    assert.equal(page.element('actions').style.display, 'grid');

    page.element('retry').dispatch('click');
    await flush();
    assert.equal(page.element('video').getAttribute('src'), null);
    assert.equal(page.element('video').style.display, 'none');
    assert.equal(page.element('actions').style.display, 'none');
    assert.equal(page.element('placeholder').style.display, '');
    assert.match(page.element('status').textContent, /!하루영상 을 다시 입력/);
});

test('a second ready answer does not restart a playing video', async () => {
    const page = runPageScript([{ status: 'ready', progress: 100 }]);
    await flush();
    page.element('retry').dispatch('click');
    await flush();
    assert.equal(page.fetches(), 2);
    assert.equal(page.srcSets(), 1);
});
