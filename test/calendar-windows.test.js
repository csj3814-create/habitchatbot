// "최근 7일"은 기록 7건이 아니라 달력 7일이다. 앱 문서는 기록한 날마다 하나라서, 건수로 세면
// 드문드문 기록한 회원도 7/7일로 나오고 !주간의 지난주에 몇 주 전 기록이 섞인다.
// 오늘은 2026-12-03 으로 고정한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    shiftDateStr,
    daysBetween,
    recordsInLastDays,
    countDays,
    calculateStreak,
    resolveMemberToday
} = require('../modules/statsHelpers');

const TODAY = '2026-12-03';

function loadWithMocks(targetPath, mocks) {
    const resolvedTarget = require.resolve(targetPath);
    const targetDir = path.dirname(resolvedTarget);
    const originals = new Map();
    for (const [request, exports] of Object.entries(mocks)) {
        const resolved = require.resolve(request, { paths: [targetDir] });
        originals.set(resolved, require.cache[resolved]);
        require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    }
    delete require.cache[resolvedTarget];
    try {
        return require(resolvedTarget);
    } finally {
        delete require.cache[resolvedTarget];
        for (const [resolved, original] of originals) {
            if (original) require.cache[resolved] = original;
            else delete require.cache[resolved];
        }
    }
}

function linkedMocks(records) {
    return {
        '../modules/appFirebase': {
            getUserRecords: async () => records,
            getUserProfile: async () => null
        },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'uid-1' }),
            getDisplayName: () => '김해빛',
            buildIdentityKey: () => 'k'
        },
        '../modules/leaderboardLabels': {
            loadLeaderboardLabels: async () => ({ 'uid-1': '김해빛' })
        }
    };
}

function days(dates, record = {}) {
    return dates.map((date) => ({ date, ...record }));
}

function dateRange(from, to) {
    const dates = [];
    for (let date = from; date <= to; date = shiftDateStr(date, 1)) dates.push(date);
    return dates;
}

const DIET_DAY = { awardedPoints: { diet: true } };
// 한 달 동안 일곱 번 기록한 회원.
const SPARSE_MONTH = ['2026-11-05', '2026-11-09', '2026-11-14', '2026-11-18', '2026-11-22', '2026-11-27', '2026-12-02'];

test('the window is calendar days ending today, across month ends', () => {
    assert.equal(shiftDateStr('2026-12-01', -1), '2026-11-30');
    assert.equal(shiftDateStr('2026-12-31', 1), '2027-01-01');
    assert.equal(daysBetween('2026-11-28', TODAY), 5);

    const records = days(['2026-11-26', '2026-11-27', TODAY, '2026-12-04']);
    assert.deepEqual(recordsInLastDays(records, 7, TODAY).map((r) => r.date), ['2026-11-27', TODAY]);

    // 같은 날 문서가 둘이어도 하루다.
    assert.equal(countDays(days([TODAY, TODAY], DIET_DAY), () => true), 1);

    // 연속 기록도 주입한 오늘을 기준으로 센다. 포인트 받은 날만 기록한 날이다(앱 v627).
    assert.equal(calculateStreak(days(['2026-12-01', '2026-12-02'], DIET_DAY), TODAY), 2);
});

test('!주간 compares the last 7 days with the 7 days before them', async () => {
    const { handleWeekly } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'weekly.js'),
        linkedMocks(days(dateRange('2026-11-20', TODAY), DIET_DAY))
    );

    const message = await handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(message, /주간 리포트 \(11\/27~12\/03\)/);
    // 매일 기록한 회원은 두 주 모두 7일이다. 예전에는 8일을 이번 주로 잡아 '+2'가 나왔다.
    assert.match(message, /식단: ■{8} 100% =/);
});

test('!주간 leaves records from weeks ago out of last week', async () => {
    const { handleWeekly } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'weekly.js'),
        linkedMocks(days(['2026-10-01', '2026-11-01', '2026-11-20', TODAY], DIET_DAY))
    );

    const message = await handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    // 이번 주 1일(12-03), 지난주 1일(11-20). 10월·11월 1일 기록은 어느 주에도 없다.
    assert.match(message, /식단: ■□{7} 14% =/);
});

test('!주간 uses the right particles and says when the week is empty', async () => {
    const gratitudeOnly = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'weekly.js'),
        linkedMocks(days([TODAY], { sleepAndMind: { gratitude: '고마워요' } }))
    );
    const message = await gratitudeOnly.handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(message, /가장 잘한 영역은 감사예요\./);
    assert.match(message, /다음 주에는 식단을 2회 정도/);
    assert.doesNotMatch(message, /감사이에요|감사을/);

    const stale = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'weekly.js'),
        linkedMocks(days(['2026-11-01'], DIET_DAY))
    );
    const empty = await stale.handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(empty, /최근 7일 기록이 없어요 · 마지막 기록 2026-11-01/);
    assert.doesNotMatch(empty, /가장 잘한 영역/);
});

test('!식단 and !내습관 count only the last 7 calendar days', async () => {
    const records = days(SPARSE_MONTH, { ...DIET_DAY, diet: { lunchUrl: 'https://example.com/l.jpg' } });

    const { handleDiet } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'categoryHabits.js'),
        linkedMocks(records)
    );
    const diet = await handleDiet({ displayName: '김해빛' }, null, { todayStr: TODAY });
    // 예전에는 문서 7건을 7일로 봐서 7/7일이었다.
    assert.match(diet, /기록: █{2}░{5} 2\/7일/);
    assert.match(diet, /마지막 기록: 2026-12-02/);

    const { handleMyHabits } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'myHabits.js'),
        linkedMocks(records)
    );
    const habits = await handleMyHabits({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(habits, /식단: █{2}░{5} 2\/7일/);
    assert.match(habits, /최근 7일은 /);
    assert.doesNotMatch(habits, /이번 주에는/);
});

test('when the last 7 days are empty the commands say so instead of showing zero bars', async () => {
    const records = days(['2026-11-01'], { ...DIET_DAY, diet: { lunchUrl: 'https://example.com/l.jpg' }, exercise: { cardioList: [{}] } });

    const habits = await loadWithMocks(path.join(__dirname, '..', 'commands', 'myHabits.js'), linkedMocks(records))
        .handleMyHabits({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(habits, /최근 7일 기록이 없어요/);
    assert.match(habits, /마지막 기록: 2026-11-01/);
    assert.doesNotMatch(habits, /0\/7일|쪽을 조금 더 챙기면/);

    const category = loadWithMocks(path.join(__dirname, '..', 'commands', 'categoryHabits.js'), linkedMocks(records));
    assert.match(await category.handleDiet({ displayName: '김해빛' }, null, { todayStr: TODAY }), /기록: 최근 7일 기록이 없어요/);
    assert.match(await category.handleExercise({ displayName: '김해빛' }, null, { todayStr: TODAY }), /기록: 최근 7일 기록이 없어요/);
    assert.match(await category.handleMind({ displayName: '김해빛' }, null, { todayStr: TODAY }), /최근 7일 기록이 없어요/);
});

test('!주간 does not call a week empty when its records only fall outside the four bars', async () => {
    // 명상만 한 날, 체중만 적은 날, 마음을 숨긴 회원의 감사(점수만 남음)는 네 막대에 들지 않는다.
    const { handleWeekly } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'weekly.js'),
        linkedMocks([
            { date: '2026-12-01', awardedPoints: { mind: true } },
            { date: '2026-12-02', metrics: { weight: 70 } },
            { date: TODAY, sleepAndMind: { meditationDone: true } }
        ])
    );
    const message = await handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.doesNotMatch(message, /최근 7일 기록이 없어요/);
    assert.doesNotMatch(message, /가장 잘한 영역/);
});

test('a member ahead of Korea who records "tomorrow" keeps that record in the window', async () => {
    // 뉴질랜드 회원이 그곳 12-04 00:30(한국 12-03 20:30)에 남긴 기록은 2026-12-04 로 저장된다.
    assert.equal(resolveMemberToday(days(['2026-12-04']), TODAY), '2026-12-04');
    assert.equal(resolveMemberToday(days(['2026-12-02']), TODAY), TODAY);
    // 모레 날짜는 받아 주지 않는다(resolveStreak 와 같은 하루 허용).
    assert.equal(resolveMemberToday(days(['2026-12-05']), TODAY), TODAY);

    const records = days(['2026-11-20', '2026-12-04'], { ...DIET_DAY, diet: { lunchUrl: 'https://example.com/l.jpg' } });
    const habits = await loadWithMocks(path.join(__dirname, '..', 'commands', 'myHabits.js'), linkedMocks(records))
        .handleMyHabits({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(habits, /식단: █░{6} 1\/7일/);
    assert.doesNotMatch(habits, /최근 7일 기록이 없어요/);

    const diet = await loadWithMocks(path.join(__dirname, '..', 'commands', 'categoryHabits.js'), linkedMocks(records))
        .handleDiet({ displayName: '김해빛' }, null, { todayStr: TODAY });
    assert.match(diet, /기록: █░{6} 1\/7일/);

    const weekly = await loadWithMocks(path.join(__dirname, '..', 'commands', 'weekly.js'), linkedMocks(records))
        .handleWeekly({ displayName: '김해빛' }, { todayStr: TODAY });
    assert.match(weekly, /주간 리포트 \(11\/28~12\/04\)/);
    // 지난주는 11-21~11-27 이라 11-20 기록은 들지 않는다.
    assert.match(weekly, /식단: ■□{7} 14% \+1/);
});
