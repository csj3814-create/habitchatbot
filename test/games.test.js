const test = require('node:test');
const assert = require('node:assert/strict');

const { handleGames, isGameCommand, GAMES } = require('../commands/games');

const DAY_MS = 86400000;
const LIVE = { games: GAMES.map(({ slug }) => ({ slug, id: `id-${slug}` })) };
const LINEUP = { slots: [{ slug: 'neon-glide' }, { slug: 'latchline' }, { slug: 'lighthouse' }] };
const BOARD = { top: [{ name: '해빛이', best: 12431 }, { name: '둘째', best: 3 }] };

/** 주소에 든 말로 답을 고른다. 함수면 부르고, 없으면 500. */
function fakeFetch(answers) {
    const asked = [];
    const fetchImpl = async (url) => {
        asked.push(url);
        const key = Object.keys(answers).find((part) => url.includes(part));
        const value = key && answers[key];
        if (typeof value === 'function') return value();
        return { ok: Boolean(value), status: value ? 200 : 500, json: async () => value };
    };
    return { fetchImpl, asked };
}

const site = (more = {}) => fakeFetch({ '/api/recommend': LIVE, '/api/daily': LINEUP, '/api/leaderboard': BOARD, ...more });

test('every live game of ours takes its day, and the day turns at 9 in Korea', async () => {
    const { fetchImpl } = site();
    const start = Date.parse('2026-12-24T00:00:00Z');
    const titleAt = async (now) => (await handleGames('', { fetchImpl, now })).match(/^🎮 오늘 같이 할 게임: (.+)$/m)[1];

    const week = [];
    for (let day = 0; day < GAMES.length; day += 1) week.push(await titleAt(start + day * DAY_MS));
    assert.deepEqual([...week].sort(), GAMES.map(({ title }) => title).sort());
    assert.equal(await titleAt(start + DAY_MS - 1), week[0]);
});

test('every reply fits before the KakaoTalk fold, has one link and speaks of no prizes', async () => {
    const longName = { top: [{ name: '가'.repeat(30), best: 123456789 }] };
    for (const lineup of [LINEUP, { slots: GAMES }, { slots: [] }]) {
        const { fetchImpl } = site({ '/api/daily': lineup, '/api/leaderboard': longName });
        for (const { names, title } of GAMES) {
            const reply = await handleGames(names[0], { fetchImpl });
            assert.ok(reply.startsWith(`🎮 ${title}\n`), title);
            assert.equal(reply.match(/https?:\/\/\S+/g).length, 1);
            for (const other of GAMES) assert.ok(reply.includes(other.title), `${title} should name ${other.title}`);
            assert.ok(reply.length < 480, `${title}: ${reply.length}`);
            assert.doesNotMatch(reply, /포인트|HBT|\dP\b|상금|상품|undefined|null|false/);
        }
    }
});

test("a game in today's lineup opens the shared round and shows today's leader", async () => {
    const { fetchImpl, asked } = site();
    const reply = await handleGames('네온', { fetchImpl });
    assert.match(reply, /👑 오늘 1위 해빛이 12,431점\n/);
    assert.match(reply, /모두 같은 판이에요/);
    assert.match(reply, /\/neon-glide\?lang=ko&daily=1&utm_source=haebit-room\n/);
    assert.doesNotMatch(reply, /둘째/);
    assert.ok(asked.some((url) => url.includes('gameId=id-neon-glide&board=today')));
});

test('other games show the best record and how to play together', async () => {
    const { fetchImpl, asked } = site();
    const reply = await handleGames('THIRDSUN', { fetchImpl });
    assert.match(reply, /👑 최고 기록 해빛이 12,431점\n/);
    assert.match(reply, /「친구 부르기」/);
    assert.match(reply, /\/third-sun\?lang=ko&utm_source=haebit-room\n/);
    assert.ok(asked.some((url) => url.includes('gameId=id-third-sun&board=all')));
});

test('the lighthouse has no round of the day even when it is in the lineup', async () => {
    const { fetchImpl } = site();
    const reply = await handleGames('등대섬', { fetchImpl });
    assert.match(reply, /👑 최고 기록/);
    assert.doesNotMatch(reply, /daily=1|모두 같은 판이에요/);
});

test('an empty board: today asks for the first player, a game without scores says nothing', async () => {
    const { fetchImpl } = site({ '/api/leaderboard': { top: [] } });
    assert.match(await handleGames('네온', { fetchImpl }), /👑 오늘 1위 자리가 비어 있어요/);
    assert.doesNotMatch(await handleGames('정원', { fetchImpl }), /👑/);
});

test('a board that cannot be read is left out, not called empty', async () => {
    for (const board of [undefined, { unexpected: true }, () => { throw new Error('timeout'); }]) {
        const { fetchImpl } = site({ '/api/leaderboard': board });
        assert.doesNotMatch(await handleGames('네온', { fetchImpl }), /👑/);
    }
});

test('a nickname cannot become a link or break the lines, and automatic names are not shown', async () => {
    const named = (name) => site({ '/api/leaderboard': { top: [{ name, best: 1 }] } });
    assert.match(await handleGames('네온', named('evil.com\n공지')), /👑 오늘 1위 evil com 공지 1점\n/);
    assert.match(await handleGames('네온', named('p0123456789ab')), /👑 오늘 1위 이름 없는 고수 1점\n/);
});

test('games that are not live or not ours stay out of the room', async () => {
    const { fetchImpl } = site({
        '/api/recommend': { games: [{ slug: 'someone-elses', id: 'x', title: 'BUY COINS' }, { slug: 'diner', id: 'id-diner' }, { slug: 'garden', id: 'id-garden' }] }
    });
    const reply = await handleGames('등대섬', { fetchImpl, now: 0 });
    assert.match(reply, /못 찾았어요/);
    assert.match(reply, /오늘 같이 할 게임: 해빛 식당/);
    assert.match(reply, /다른 게임: 해빛 정원\n/);
    assert.doesNotMatch(reply, /BUY COINS|등대섬/);
});

test('the reply for an unknown name also fits before the fold on every day', async () => {
    const { fetchImpl } = site({ '/api/leaderboard': { top: [{ name: '가'.repeat(30), best: 123456789 }] } });
    for (let day = 0; day < GAMES.length; day += 1) {
        const reply = await handleGames('모르는이름', { fetchImpl, now: day * DAY_MS });
        assert.ok(reply.length < 480, `${reply.length}`);
    }
});

test('a game name after the command is a pick, a question is left to the coach', () => {
    for (const command of ['게임', '오늘의게임', '게임 식당', '게임 해빛 정원', '게임 neon glide', '게임 추천']) assert.ok(isGameCommand(command), command);
    for (const command of ['게임 중독이 걱정돼요', '게임중독', '게임하면 눈이 아파요', '식당']) assert.ok(!isGameCommand(command), command);
});

test('what the member typed is never repeated in the room', async () => {
    const { fetchImpl } = site();
    assert.doesNotMatch(await handleGames('이상한말', { fetchImpl }), /이상한말/);
});

test('when the game site does not answer the room still gets a game and its link', async () => {
    for (const list of [undefined, { games: [] }, () => { throw new Error('down'); }]) {
        const { fetchImpl } = fakeFetch({ '/api/recommend': list });
        const reply = await handleGames('', { fetchImpl });
        assert.match(reply, /🎮 오늘 같이 할 게임: /);
        assert.match(reply, /https:\/\/game\.habitschool\.kr\//);
        assert.doesNotMatch(reply, /👑/);
    }
});
