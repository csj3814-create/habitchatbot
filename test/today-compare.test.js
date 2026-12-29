const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { shiftDateStr } = require('../modules/statsHelpers');
const { missionOf, AREAS } = require('../commands/morning');

// 2026-12-29(화): 주간·월간 베스트가 붙지 않는다.
const TODAY = '2026-12-29';
const NOW = new Date(`${TODAY}T22:30:00+09:00`);
const ago = (days) => shiftDateStr(TODAY, -days);
const log = (userId, date = TODAY, areas = ['diet', 'exercise', 'mind']) =>
    ({ userId, date, awardedPoints: Object.fromEntries(areas.map((area) => [area, true])) });

/** history: 오늘보다 앞선 모든 기록. 두 조회가 실제처럼 날짜로 걸러 읽는다. */
async function tonight(todayLogs, history, overrides = {}, now = NOW) {
    const mocks = {
        '../modules/appFirebase': {
            getGalleryByDate: async () => todayLogs,
            getActivityBetween: async (from, to) => history.filter(({ date }) => date >= from && date <= to),
            hasActivityBefore: async (userId, before) => history.some((entry) => entry.userId === userId && entry.date < before),
            getStreakTier: async () => null,
            ...overrides
        },
        '../commands/games': { todaysGameLines: async () => 'GAME' },
        '../commands/youtubeRecommendation': { handleYoutubeRecommendation: async () => null },
        '../commands/bestRecords': { handleBestRecords: async () => 'BEST' }
    };
    const files = Object.keys(mocks).map((file) => require.resolve(file));
    const own = ['../commands/today', '../commands/morning'].map((file) => require.resolve(file));
    const saved = new Map([...files, ...own].map((file) => [file, require.cache[file]]));
    Object.values(mocks).forEach((exports, i) => {
        require.cache[files[i]] = { id: files[i], filename: files[i], loaded: true, exports };
    });
    own.forEach((file) => delete require.cache[file]);
    try {
        return await require(own[0]).handleToday('', { now });
    } finally {
        for (const [file, entry] of saved) {
            if (entry) require.cache[file] = entry;
            else delete require.cache[file];
        }
    }
}

test('!오늘 puts yesterday beside today and tells first-timers from those who came back', async () => {
    const reply = await tonight(
        [log('daily'), log('six-days'), log('seven-days'), log('long-ago'), log('new')],
        [log('daily', ago(1)), log('six-days', ago(6)), log('seven-days', ago(7)), log('long-ago', ago(60)), log('left', ago(1), ['diet'])]
    );
    assert.match(reply, /👥 5명이 기록했어요 \(어제 2명\)/);
    // 6일 전에 기록한 사람은 돌아온 사람이 아니고, 7일 전이면 돌아온 사람이다(앱 복귀 보너스와 같다).
    assert.match(reply, /🌱 처음 기록한 분 1명 · 👋 돌아온 분 2명/);
    assert.match(reply, /👏 어제보다 3명 더! 나도 기록하기\nhttps:/);
});

test('!오늘 reports on the habit !아침 suggested, by the people who recorded in its area', async () => {
    const { area } = missionOf(TODAY);
    const other = Object.keys(AREAS).find((name) => name !== area);
    const reply = await tonight(
        [log('a', TODAY, [area]), log('b', TODAY, [area]), log('c', TODAY, [other])],
        [log('a', ago(1), [area]), log('b', ago(1), [other]), log('c', ago(2), [area])]
    );
    const { label } = AREAS[area];
    assert.ok(reply.includes(`\n☀️ 오늘의 한 가지 「${label}」 2명 (어제 1명)\n`), reply);

    const none = await tonight([log('c', TODAY, [other])], []);
    assert.doesNotMatch(none, /오늘의 한 가지/);
});

test('fewer people than yesterday are not told they fell short', async () => {
    const reply = await tonight([log('a')], [log('a', ago(1)), log('b', ago(1))]);
    assert.match(reply, /📱 사진 한 장, 감사 한 줄이면 오늘도 기록이에요\nhttps:/);
    assert.doesNotMatch(reply, /👏|줄었|대단해요|처음 기록|돌아온/);
    assert.match(await tonight([log('a')], [log('a', ago(1))]), /👏 어제만큼 함께했어요!/);
});

test('documents that earned nothing do not make a member recent or yesterday larger', async () => {
    const opened = { userId: 'back', date: ago(1), steps: { count: 90 } };
    const reply = await tonight([log('back')], [opened, log('back', ago(30))]);
    assert.match(reply, /👥 1명이 기록했어요\n/);
    assert.match(reply, /👋 돌아온 분 1명/);
});

test('the night reply still goes out when earlier days cannot be read', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const down = async () => { throw new Error('UNAVAILABLE'); };
    for (const overrides of [{ getActivityBetween: down }, { hasActivityBefore: down }]) {
        const reply = await tonight([log('a')], [], overrides);
        assert.match(reply, /👥 1명이 기록했어요\n/);
        assert.match(reply, /☀️ 오늘의 한 가지 「/);
        assert.doesNotMatch(reply, /어제|처음 기록|돌아온|⚠️/);
    }
});

test('from Wednesday the night reply counts who has their three this week and who is one short', async () => {
    const at = (dateStr) => new Date(`${dateStr}T22:30:00+09:00`);
    const history = [
        // 지난주 일요일 기록은 이번 주에 들지 않는다.
        log('sunday', '2027-01-03'), log('sunday', '2027-01-04'),
        ...['2027-01-04', '2027-01-05'].flatMap((date) => [log('steady', date), log('resting', date)]),
        { userId: 'opened', date: '2027-01-04', steps: { count: 90 } }, log('opened', '2027-01-05')
    ];
    const night = async (dateStr, users) => (await tonight(users.map((user) => log(user, dateStr)), history, {}, at(dateStr))).match(/🤝 .+/)?.[0];

    // resting 은 오늘 쉬었지만 이틀을 채워 한 번 남았다.
    assert.equal(await night('2027-01-06', ['steady', 'sunday', 'opened', 'new']), '🤝 이번 주 3번: 채운 분 1명 · 한 번 남은 분 3명');
    assert.equal(await night('2027-01-10', ['steady', 'sunday']), '🤝 이번 주 3번: 채운 분 1명');
    assert.equal(await night('2027-01-10', ['new']), undefined);
    assert.equal(await night('2027-01-05', ['steady']), undefined);
    assert.equal(await night('2027-01-03', ['steady']), undefined);
});
