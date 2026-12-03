const test = require('node:test');
const assert = require('node:assert/strict');

const { renderHaebitVideoProgressPage } = require('../utils/haebitVideoPage');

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
                set src(value) { attributes.set('src', String(value)); },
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

    const queue = [...statuses];
    let fetchCount = 0;
    const context = {
        document: { getElementById: element },
        fetch: async () => {
            fetchCount += 1;
            const job = queue.length > 1 ? queue.shift() : queue[0];
            return { ok: true, json: async () => job };
        },
        setInterval: () => 1,
        clearInterval: () => {},
        Number,
        Math,
        Error,
        encodeURIComponent
    };
    vm.runInNewContext(script, context);
    return { element, fetches: () => fetchCount };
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

    // 사용자가 다시 확인을 누르면 처음부터 다시 연다.
    page.element('retry').dispatch('click');
    await flush();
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
