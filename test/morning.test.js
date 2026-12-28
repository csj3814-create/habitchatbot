const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { shiftDateStr } = require('../modules/statsHelpers');

const morningPath = path.join(__dirname, '..', 'commands', 'morning.js');
const appFirebasePath = require.resolve('../modules/appFirebase');

/** 어제 기록을 바꿔 끼운 !아침. 물어본 날짜는 asked 에 남는다. */
function loadMorning(getLogs) {
    const asked = [];
    const saved = require.cache[appFirebasePath];
    require.cache[appFirebasePath] = {
        id: appFirebasePath,
        filename: appFirebasePath,
        loaded: true,
        exports: { getGalleryByDate: async (dateStr) => { asked.push(dateStr); return getLogs(dateStr); } }
    };
    delete require.cache[morningPath];
    try {
        return { ...require(morningPath), asked };
    } finally {
        delete require.cache[morningPath];
        if (saved) require.cache[appFirebasePath] = saved;
        else delete require.cache[appFirebasePath];
    }
}

const log = (userId, ...areas) => ({ userId, awardedPoints: Object.fromEntries(areas.map((area) => [area, true])) });
const days = (from, count) => Array.from({ length: count }, (_, i) => shiftDateStr(from, i));

test('!아침 names one easy habit, counts yesterday and opens the tab for it', async () => {
    const { handleMorning, asked } = loadMorning(() => [
        log('a', 'diet', 'exercise', 'mind'),
        log('b', 'diet'),
        log('c', 'diet'),
        { userId: 'opened-only', steps: { count: 120 } }
    ]);
    const replies = await Promise.all(days('2027-01-01', 3).map((dateStr) => handleMorning({ dateStr })));
    assert.deepEqual(asked, ['2026-12-31', '2027-01-01', '2027-01-02']);

    const seen = replies.map((reply) => reply.match(/👥 어제는 3명이 기록했고, (식단|운동|마음)은 (\d)명이 남겼어요\.\n\n📱 오늘 \1 기록하기\nhttps:\/\/habitschool\.kr\/#(\w+)$/).slice(1).join(' '));
    assert.deepEqual(seen.sort(), ['마음 1 sleep', '식단 3 diet', '운동 1 exercise']);
});

test('the three areas take turns, every habit gets its day and no weekday keeps the same one', async () => {
    const { handleMorning, MISSIONS } = loadMorning(() => []);
    const range = days('2026-12-25', MISSIONS.length * 7);
    const titles = await Promise.all(range.map(async (dateStr) => (await handleMorning({ dateStr })).split('\n')[1]));
    assert.equal(new Set(titles).size, MISSIONS.length);
    MISSIONS.forEach(({ area }, i) => assert.notEqual(area, MISSIONS[(i + 1) % MISSIONS.length].area));
    assert.equal(new Set(titles.filter((_, i) => i % 7 === 0)).size, MISSIONS.length);
});

test('the habit still goes out when yesterday cannot be read or is empty', async () => {
    const down = loadMorning(() => { throw new Error('down'); });
    const empty = loadMorning(() => []);
    const dateStr = '2026-12-29';
    const reply = await down.handleMorning({ dateStr });
    assert.match(reply, /^☀️ 오늘의 한 가지 \(12\/29\)\n/);
    assert.match(reply, /https:\/\/habitschool\.kr\/#\w+$/);
    assert.doesNotMatch(reply, /어제는|⚠️/);
    assert.equal(await empty.handleMorning({ dateStr }), reply);
});

test('an area nobody recorded yesterday is not announced as zero', async () => {
    const { handleMorning } = loadMorning(() => [log('a', 'diet')]);
    const replies = await Promise.all(days('2027-01-01', 3).map((dateStr) => handleMorning({ dateStr })));
    assert.ok(replies.every((reply) => /어제는 1명이 기록/.test(reply) && !/ 0명/.test(reply)));
});

test('every reply is short, has one link and speaks of no points', async () => {
    const { handleMorning, MISSIONS } = loadMorning(() => Array.from({ length: 200 }, (_, i) => log(`u${i}`, 'diet', 'exercise', 'mind')));
    for (const dateStr of days('2026-12-25', MISSIONS.length)) {
        const reply = await handleMorning({ dateStr });
        assert.ok(reply.length <= 200, `${reply.length}: ${reply}`);
        assert.equal(reply.match(/https?:\/\//g).length, 1);
        assert.doesNotMatch(reply, /포인트|HBT|\dP/);
    }
});
