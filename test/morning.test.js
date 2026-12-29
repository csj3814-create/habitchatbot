const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { shiftDateStr } = require('../modules/statsHelpers');

const morningPath = path.join(__dirname, '..', 'commands', 'morning.js');
const appFirebasePath = require.resolve('../modules/appFirebase');

/** 어제 기록과 지난주 기록을 바꿔 끼운 !아침. 물어본 날짜는 asked 에 남는다. */
function loadMorning(getLogs, getWeek = () => []) {
    const asked = [];
    const saved = require.cache[appFirebasePath];
    require.cache[appFirebasePath] = {
        id: appFirebasePath,
        filename: appFirebasePath,
        loaded: true,
        exports: {
            getGalleryByDate: async (dateStr) => { asked.push(dateStr); return getLogs(dateStr); },
            getActivityBetween: async (from, to) => { asked.push(`${from}~${to}`); return getWeek(from, to); }
        }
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
    const everyone = Array.from({ length: 200 }, (_, i) => log(`u${i}`, 'diet', 'exercise', 'mind'));
    const { handleMorning, MISSIONS } = loadMorning(() => everyone, (from) => days(from, 3).flatMap((date) => everyone.map((entry) => ({ ...entry, date }))));
    // 두 주를 넘겨 월요일과 금요일에 붙는 글까지 본다.
    for (const dateStr of days('2026-12-25', MISSIONS.length * 7)) {
        const reply = await handleMorning({ dateStr });
        assert.ok(reply.length <= 200, `${reply.length}: ${reply}`);
        assert.equal(reply.match(/https?:\/\//g).length, 1);
        assert.doesNotMatch(reply, /포인트|HBT|\dP/);
    }
});

test('Monday opens the week of three and counts who managed it last week', async () => {
    const week = days('2027-01-04', 7);
    const on = (userId, ...indexes) => indexes.map((i) => ({ ...log(userId, 'diet'), date: week[i] }));
    const { handleMorning, asked } = loadMorning(() => [log('a', 'diet')], () => [
        ...on('three', 0, 3, 6), ...on('daily', 0, 1, 2, 3, 4, 5, 6), ...on('two', 0, 6),
        // 앱을 열기만 한 날은 한 번이 아니다. 같은 날 두 문서도 한 번이다.
        ...on('opened', 0, 1), { userId: 'opened', date: week[2], steps: { count: 90 } }, ...on('same-day', 0, 1, 1)
    ]);
    const reply = await handleMorning({ dateStr: '2027-01-11' });
    assert.deepEqual(asked, ['2027-01-04~2027-01-10']);
    assert.match(reply, /\n\n🤝 이번 주 3번 함께\n.+ 하루에 하나만 올려도 한 번이에요\.\n지난주에는 2명이 세 번 이상 기록했어요\.\n\n📱/);
    assert.doesNotMatch(reply, /어제는/);
});

test('the week of three starts on 2027-01-04, and Friday is still early enough to begin', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { handleMorning } = loadMorning(() => [log('a', 'diet')], () => { throw new Error('down'); });
    const said = {};
    for (const dateStr of days('2026-12-28', 14)) said[dateStr] = (await handleMorning({ dateStr })).match(/🤝 .+/)?.[0];
    assert.deepEqual(Object.fromEntries(Object.entries(said).filter(([, line]) => line)), {
        '2027-01-04': '🤝 이번 주 3번 함께',
        '2027-01-08': '🤝 오늘 시작해도 이번 주 3번을 채울 수 있어요.'
    });
    assert.doesNotMatch(await handleMorning({ dateStr: '2027-01-04' }), /지난주|⚠️/);
});
