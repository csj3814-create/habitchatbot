// 런비커스 전용 앱(users.partnerCover)에는 식단·마음·자산 탭이 없다(habitschool js/partner-cover.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { usesRunbickersApp } = require('../modules/runbickersApp');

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

const ACTIVE = { partnerCover: { id: 'runbickers', status: 'active' }, coins: 100, currentStreak: 1, lastLogDate: '2026-12-14' };
const RELEASED = { partnerCover: { id: 'runbickers', status: 'released' }, coins: 100, currentStreak: 1, lastLogDate: '2026-12-14' };
const RUN = { date: '2026-12-14', exercise: { cardioList: [{}] }, awardedPoints: { exercisePoints: 10 } };
const WATCH_NIGHT = { date: '2026-12-14', sleepAndMind: { sleepHours: 7 }, awardedPoints: { mindPoints: 10, mind: true } };
const options = { todayStr: '2026-12-15', now: new Date('2026-12-15T12:00:00+09:00') };
const user = { displayName: '김해빛' };

function load(name, records, profile) {
    const real = require('../modules/appFirebase');
    return loadWithMocks(path.join(__dirname, '..', 'commands', `${name}.js`), {
        '../modules/appFirebase': {
            ...real,
            getUserRecords: async () => records,
            getUserProfile: async () => {
                if (profile instanceof Error) throw profile;
                return profile;
            },
            getLatestMiningRate: async () => null
        },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'uid-1' }),
            getDisplayName: () => '김해빛',
            buildIdentityKey: () => 'k'
        },
        '../modules/leaderboardLabels': { loadLeaderboardLabels: async () => ({ 'uid-1': '김해빛' }) }
    });
}

function recordingCoach() {
    const prompts = [];
    return {
        prompts,
        getChatSession: () => ({
            sendMessage: async (prompt) => {
                prompts.push(prompt);
                return { response: { text: () => '잘하고 있어요.' } };
            }
        })
    };
}

test('only an active Runbickers cover counts', () => {
    assert.equal(usesRunbickersApp(ACTIVE), true);
    for (const profile of [RELEASED, null, {}, { partnerCover: null }, { partnerCover: { id: 'other', status: 'active' } }]) {
        assert.equal(usesRunbickersApp(profile), false);
    }
});

test('!내습관 speaks only of exercise to a Runbickers app member', async () => {
    const active = await load('myHabits', [RUN], ACTIVE).handleMyHabits(user, options);
    assert.match(active, /운동 쪽을 조금 더/);
    assert.match(active, /운동 기록 하나만 남기면/);
    assert.doesNotMatch(active, /식단|수면|감사|마음/);

    // 오늘 운동을 마친 날에도 받을 수 없는 식단·마음 포인트를 말하지 않는다.
    const done = await load('myHabits', [{ ...RUN, date: '2026-12-15' }], ACTIVE).handleMyHabits(user, options);
    assert.match(done, /오늘 운동 \+20P 더 받을 수 있어요/);
    assert.doesNotMatch(done, /식단|마음/);

    // 워치 잠처럼 있는 기록은 보인다.
    assert.match(await load('myHabits', [WATCH_NIGHT], ACTIVE).handleMyHabits(user, options), /수면: /);

    const released = await load('myHabits', [RUN], RELEASED).handleMyHabits(user, options);
    assert.match(released, /식단 쪽을 조금 더/);
    assert.match(released, /식단·운동·마음 중 하나만/);
});

test('!주간 sets only an exercise goal for a Runbickers app member', async () => {
    const active = await load('weekly', [RUN], ACTIVE).handleWeekly(user, options);
    assert.match(active, /다음 주에는 운동을 3회/);
    assert.doesNotMatch(active, /식단|수면|감사/);

    // 회원 문서를 못 읽으면 지금까지와 같다.
    for (const profile of [RELEASED, new Error('UNAVAILABLE')]) {
        const other = await load('weekly', [RUN], profile).handleWeekly(user, options);
        assert.match(other, /식단: .*\n운동: .*\n수면: .*\n감사: /);
        assert.match(other, /다음 주에는 식단을 2회/);
    }
});

test('!식단 and !마음 say the tab is missing instead of asking for a record', async () => {
    for (const records of [[], [RUN]]) {
        const coach = recordingCoach();
        const active = load('categoryHabits', records, ACTIVE);
        assert.match(await active.handleDiet(user, coach.getChatSession, options), /런비커스 앱에는 식단 탭이 없어요/);
        assert.match(await active.handleMind(user, coach.getChatSession, options), /런비커스 앱에는 마음 탭이 없어요/);
        assert.deepEqual(coach.prompts, []);
    }
    assert.match(await load('categoryHabits', [], RELEASED).handleDiet(user, null, options), /앱에서 식단을 기록한 뒤/);

    // 워치 잠이 있으면 보여 주고, 코치에게는 없는 탭을 알린다.
    const coach = recordingCoach();
    const mind = await load('categoryHabits', [WATCH_NIGHT], ACTIVE).handleMind(user, coach.getChatSession, options);
    assert.match(mind, /마음 현황/);
    await load('categoryHabits', [RUN], ACTIVE).handleExercise(user, coach.getChatSession, options);
    await load('categoryHabits', [RUN], RELEASED).handleExercise(user, coach.getChatSession, options);
    assert.deepEqual(coach.prompts.map((prompt) => prompt.includes('런비커스 앱 사용 중')), [true, true, false]);
});

test('!HBT says the asset tab needs the full app', async () => {
    assert.match(await load('hbt', [], ACTIVE).handleHbt(user), /런비커스 앱에는 자산 탭이 없어요/);
    assert.doesNotMatch(await load('hbt', [], RELEASED).handleHbt(user), /런비커스/);
});
