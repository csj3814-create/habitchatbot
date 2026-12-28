// 앱이 인정하는 기록을 봇도 같은 것으로 센다.
//  - 기록 판정: daily_logs.awardedPoints (habitschool functions/points-utils.js)
//  - 기록한 날 = 포인트 받은 날, v627 (habitschool functions/activity-days.js isActiveLog)
//  - 연속 기록: users.currentStreak + lastLogDate (habitschool functions/streak-freshness.js)
//  - 30일 보관 중인 탈퇴 회원: account_holds/{uid} (habitschool functions/account-deletion.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMind,
    isActiveLog,
    getSleepHours,
    describeSleep,
    describeExercise,
    hasPrivateExerciseDetails,
    getKstDateStr,
    shiftDateStr,
    resolveStreak
} = require('../modules/statsHelpers');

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

// 앱을 열기만 해서 저장된 문서(v507, Health Connect 걸음). 8,000보가 안 돼 포인트가 없다.
const STEPS_ONLY_LOG = {
    steps: { count: 3000 },
    exercise: { cardioList: [], strengthList: [] },
    awardedPoints: { dietPoints: 0, exercisePoints: 0, mindPoints: 0 }
};
// 체중만 적은 날. 포인트 맵도 없다.
const WEIGHT_ONLY_LOG = { metrics: { weight: 70 } };

test('a day the app awarded counts even without photos or lists', () => {
    // 걸음수 8,000보만 있는 날: cardioList 는 비어 있고 awardedPoints 에만 남는다.
    const stepsOnly = {
        date: '2026-11-10',
        steps: { count: 9200 },
        exercise: { cardioList: [], strengthList: [] },
        awardedPoints: { exercise: true, exercisePoints: 10 }
    };
    assert.equal(hasExercise(stepsOnly), true);
    assert.equal(hasDiet(stepsOnly), false);
    assert.equal(hasMind(stepsOnly), false);

    // 마음 공유를 끈 회원: 공개 문서의 gratitude 는 빈 값이고 점수만 남는다.
    const hiddenMind = {
        date: '2026-11-10',
        shareSettings: { hideMind: true },
        sleepAndMind: { gratitude: '' },
        awardedPoints: { mindPoints: 10 }
    };
    assert.equal(hasMind(hiddenMind), true);
    // v632(12-02) 전에 숨긴 날은 감사일기를 썼다는 표시가 없다. 앱도 셀 수 없다.
    assert.equal(hasGratitude(hiddenMind), false);

    // v632부터는 맨 위 칸 gratitudeWritten:true 로 썼다는 것이 남는다.
    assert.equal(hasGratitude({ ...hiddenMind, date: '2026-12-03', gratitudeWritten: true }), true);
    assert.equal(hasGratitude({ ...hiddenMind, date: '2026-12-03', gratitudeWritten: 'yes' }), false);
    assert.equal(hasGratitude({ date: '2026-12-03', sleepAndMind: { gratitude: '   ' } }), false);
    assert.equal(hasGratitude({ date: '2026-12-03', sleepAndMind: { gratitudeJournal: '고마워요' } }), true);
});

// 지난 날짜로 올린 기록. 앱은 30일 전까지 날짜를 골라 저장하게 하지만 그저께 이전 날짜는 0P 다.
// 클라이언트는 awardedPoints 를 빼고 쓰고(habitschool js/app-core.js getClientWritableDailyLogData),
// awardPoints 트리거는 맵을 쓰기 전에 돌아간다(functions/runtime.js). 사진·목록은 있고 맵은 없다.
function backfilledLog(date, extra = {}) {
    return {
        date,
        diet: { breakfastUrl: 'https://example.com/b.jpg', lunchUrl: 'https://example.com/l.jpg' },
        exercise: {
            cardioList: [{ imageUrl: 'https://example.com/c.jpg' }],
            strengthList: [{ videoUrl: 'https://example.com/s.mp4' }]
        },
        sleepAndMind: { sleepImageUrl: 'https://example.com/z.jpg', gratitude: '고마워요' },
        gratitudeWritten: true,
        ...extra
    };
}

test('a record saved for a past date has photos but no award map, and is not a recorded day', () => {
    const backfilled = backfilledLog('2026-11-28');
    // 앱(functions/activity-days.js isActiveLog)은 맵이 없으면 기록한 날로 보지 않는다. 봇도 같다.
    assert.equal(hasDiet(backfilled), false);
    assert.equal(hasExercise(backfilled), false);
    assert.equal(hasMind(backfilled), false);
    assert.equal(isActiveLog(backfilled), false);
    // 수면·감사 칸은 무엇을 남겼는지 세는 집계라 그대로 본다(앱도 내용으로 센다).
    assert.equal(hasSleep(backfilled), true);
    assert.equal(hasGratitude(backfilled), true);

    assert.equal(hasDiet({ date: '2026-03-01' }), false);
    assert.equal(isActiveLog({ date: '2026-03-01', ...WEIGHT_ONLY_LOG }), false);
    assert.equal(isActiveLog(null), false);
});

test('when the award map is there, only its points make a recorded day (v627)', () => {
    assert.equal(hasExercise({ date: '2026-03-01', awardedPoints: { exercisePoints: 0 } }), false);

    // 앱을 열기만 해서 저장된 걸음 문서와 체중만 적은 문서는 기록한 날이 아니다.
    assert.equal(isActiveLog({ date: '2026-12-03', ...STEPS_ONLY_LOG }), false);
    assert.equal(isActiveLog({ date: '2026-12-03', ...WEIGHT_ONLY_LOG }), false);

    // 옛 이름의 맵(awarded)도 같은 식으로 본다.
    const oldMap = { date: '2026-06-01', awarded: { exercise: true } };
    assert.equal(hasExercise(oldMap), true);
    assert.equal(hasDiet(oldMap), false);
    assert.equal(isActiveLog(oldMap), true);
    assert.equal(isActiveLog({ date: '2026-12-03', awardedPoints: { mindPoints: 10 } }), true);
});

test('sleep from Health Connect counts without a capture, unless the member edited the hours', () => {
    const synced = {
        date: '2026-11-10',
        sleepAndMind: {
            sleepHours: 7.5,
            sleepSync: { source: 'health_connect', wakeDate: '2026-11-10', sleepHours: 7.5 }
        }
    };
    assert.equal(hasSleep(synced), true);

    const edited = structuredClone(synced);
    edited.sleepAndMind.sleepHours = 9;
    assert.equal(hasSleep(edited), false);

    const otherNight = structuredClone(synced);
    otherNight.sleepAndMind.sleepSync.wakeDate = '2026-11-09';
    assert.equal(hasSleep(otherNight), false);
});

const WATCH_NIGHT = { source: 'health_connect', wakeDate: '2026-12-03', sleepHours: 7 };

test('sleep hours come from the fields the app writes, in the app order', () => {
    const on = (sleepAndMind) => ({ date: '2026-12-03', sleepAndMind });

    assert.equal(getSleepHours(on({ sleepHours: 7.5 })), 7.5);
    assert.equal(getSleepHours(on({ sleepAnalysis: { details: { sleepHours: 6.25 } } })), 6.25);
    assert.equal(getSleepHours(on({ sleepAnalysis: { details: { sleepDuration: '7시간 30분' } } })), 7.5);
    // 회원이 적은 시간이 AI 분석보다 먼저다.
    assert.equal(getSleepHours(on({ sleepHours: 8, sleepAnalysis: { details: { sleepHours: 6 } } })), 8);

    // 앱은 지운 값을 null 로 저장한다. 워치 원본(sleepSync)으로 되살리지 않는다.
    assert.equal(getSleepHours(on({ sleepHours: null, sleepSync: WATCH_NIGHT })), null);
    // 예전 봇이 읽던 sleepAnalysis.sleepDuration·totalSleep 은 앱이 쓴 적 없는 칸이다.
    assert.equal(getSleepHours(on({ sleepAnalysis: { sleepDuration: '7시간', totalSleep: '7시간' } })), null);
    assert.equal(getSleepHours(on({ sleepHours: 30 })), null);
    assert.equal(getSleepHours({ date: '2026-12-03' }), null);

    assert.equal(describeSleep(on({ sleepHours: 7.5 })), '7시간 30분');
    // 기기가 넘긴 밤잠일 때만 '워치'를 붙인다.
    assert.equal(describeSleep(on({ sleepHours: 7, sleepSync: WATCH_NIGHT })), '7시간(워치)');
    assert.equal(describeSleep(on({ sleepHours: 6.5, sleepSync: WATCH_NIGHT })), '6시간 30분');
});

function loadCategoryHabits(records, { getUserProfile } = {}) {
    const { hidesInSharedRoom } = require('../modules/appFirebase');
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'categoryHabits.js'), {
        '../modules/appFirebase': { getUserRecords: async () => records, getUserProfile, hidesInSharedRoom },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'uid-1' }),
            getDisplayName: () => '김해빛',
            buildIdentityKey: () => 'k'
        }
    });
}

function recordingCoach() {
    const prompts = [];
    const getChatSession = () => ({
        sendMessage: async (prompt) => {
            prompts.push(prompt);
            return { response: { text: () => '잘하고 있어요.' } };
        }
    });
    return { prompts, getChatSession };
}

// 코칭 줄이 '날짜: '로 끝나면 기록 없는 날처럼 읽힌다. 화면에도 빈 값이 나가면 안 된다.
function assertNoEmptyValues(message, prompts) {
    assert.doesNotMatch(message, /undefined|null|: *$/m);
    for (const prompt of prompts) assert.doesNotMatch(prompt, /undefined|null|: $/m);
}

test('!마음 shows the sleep hours, and the coach never gets an empty day line', async () => {
    const records = [
        // 수면 사진만 올리고 분석은 하지 않은 날: 시간은 모르지만 수면은 했다.
        { date: '2026-12-01', sleepAndMind: { sleepImageUrl: 'https://example.com/z.jpg' }, awardedPoints: { mindPoints: 10 } },
        { date: '2026-12-02', sleepAndMind: { sleepHours: null, gratitude: '' } },
        { date: '2026-12-03', sleepAndMind: { sleepHours: 7, sleepSync: WATCH_NIGHT }, awardedPoints: { mindPoints: 10 } }
    ];
    const { prompts, getChatSession } = recordingCoach();
    const message = await loadCategoryHabits(records).handleMind({ displayName: '김해빛' }, getChatSession, { todayStr: '2026-12-03' });

    assert.match(message, /수면 시간: 7시간\(워치\)/);
    assert.match(prompts[0], /2026-12-03: 수면 7시간\(워치\)/);
    assert.match(prompts[0], /2026-12-01: 수면\n/);
    assert.doesNotMatch(prompts[0], /2026-12-02/);
    assertNoEmptyValues(message, prompts);

    const habits = await loadMyHabitsWithProfile(async () => ({}), records)({ displayName: '김해빛' }, { todayStr: '2026-12-03' });
    assert.match(habits, /수면: 7시간\(워치\)/);
    assertNoEmptyValues(habits, []);
});

// 마음 공유를 끈 회원이 일주일 내내 감사일기를 썼다(앱 v632). 기록 문서의 글은 빈 값이고
// 맨 위 칸 gratitudeWritten 만 남는다.
const HIDDEN_GRATITUDE_WEEK = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']
    .map((date) => ({
        date,
        diet: { lunchUrl: 'https://example.com/l.jpg' },
        exercise: { cardioList: [{ imageUrl: 'https://example.com/c.jpg' }] },
        sleepAndMind: { sleepImageUrl: 'https://example.com/z.jpg', gratitude: '' },
        gratitudeWritten: true,
        shareSettings: { hideMind: true },
        awardedPoints: { dietPoints: 10, exercisePoints: 10, mindPoints: 20 }
    }));

test('a gratitude journal written with mind sharing off still counts, without any of its text', async () => {
    const options = { todayStr: '2026-12-03' };
    const member = { displayName: '김해빛' };

    for (const sharedRoom of [true, false]) {
        const habits = await loadMyHabitsWithProfile(async () => ({}), HIDDEN_GRATITUDE_WEEK)(member, { ...options, sharedRoom });
        assert.match(habits, /감사: █{7} 7\/7일/);
        // 감사가 0일로 잡혀 '감사 쪽을 조금 더 챙기면'이라고 권하던 것이 없어진다.
        assert.doesNotMatch(habits, /감사 쪽을/);
        // 공개된 글이 없으니 인용하지 않는다(빈 따옴표도 없다).
        assert.match(habits, /감사: 기록 있음/);
        assert.doesNotMatch(habits, /감사: "/);
    }

    const { prompts, getChatSession } = recordingCoach();
    const mind = await loadCategoryHabits(HIDDEN_GRATITUDE_WEEK).handleMind(member, getChatSession, options);
    assert.match(mind, /감사: █{7} 7\/7일/);
    assert.match(mind, /감사 기록 있음/);
    assert.match(prompts[0], /2026-12-03: 수면, 감사/);
});

// 워치 달리기(앱 v620, exercise.healthSessions). 동선·심박·페이스·AI 분석도 저장되지만
// 단톡방에는 이름·시간·거리만 쓴다.
const WATCH_RUN = {
    type: 'running',
    label: '달리기',
    minutes: 32,
    distanceKm: 5.1,
    route: [120, 340, 130, 360],
    hr: [141, 152, 167],
    hrAvg: 153,
    hrMax: 167,
    pace: [331, 327],
    aiAnalysis: '페이스가 고르게 유지됐어요'
};
const WATCH_RUN_DAY = {
    date: '2026-12-02',
    exercise: { cardioList: [], strengthList: [], healthSessions: [WATCH_RUN] },
    awardedPoints: { exercisePoints: 10 }
};
// 오늘 앱을 열기만 해서 저장된 문서(v507). 6분 걷기와 2,000보라 포인트가 없다. 워치 운동 목록이
// 바뀌면 exercise.healthSessions 도 함께 저장되므로(habitschool js/health-connect-autosave.js)
// exercise·sleepAndMind 칸이 있다고 해서 운동·마음을 한 날은 아니다.
const OPENED_APP_TODAY = {
    date: '2026-12-03',
    exercise: { healthSessions: [{ label: '걷기', minutes: 6 }] },
    steps: { count: 2000 },
    sleepAndMind: {}
};
const HIDES_EXERCISE = { settings: { shareSettings: { hideExercise: true } } };
const WATCH_DETAILS = /달리기|32분|5\.1km|9,200|153|167|331|페이스/;

test('a watch workout and 8,000 steps are described by name, minutes and distance only', () => {
    assert.equal(describeExercise(WATCH_RUN_DAY), '달리기 32분 5.1km');
    const withSteps = describeExercise({ ...WATCH_RUN_DAY, steps: { count: 9200 } });
    assert.equal(withSteps, '달리기 32분 5.1km, 걸음 9,200보');
    assert.doesNotMatch(withSteps, /153|167|331|340|페이스/);

    // 앱이 유산소로 치지 않는 것: 8,000보 미만, 10분 미만 운동.
    assert.equal(describeExercise({ date: '2026-12-02', steps: { count: 7999 } }), '');
    assert.equal(describeExercise({ date: '2026-12-02', exercise: { healthSessions: [{ label: '걷기', minutes: 9 }] } }), '');

    // 워치 운동은 셋까지 보이고 나머지는 '외 N개'.
    const walks = [10, 11, 12, 13, 14].map((minutes) => ({ label: '걷기', minutes }));
    assert.equal(
        describeExercise({ date: '2026-12-02', exercise: { cardioList: [{}], healthSessions: walks } }),
        '유산소 1개, 걷기 10분, 걷기 11분, 걷기 12분, 외 2개'
    );

    // 단톡방에서 운동을 숨긴 회원은 건수만.
    assert.equal(describeExercise({ ...WATCH_RUN_DAY, steps: { count: 9200 } }, { hideDetails: true }), '워치 운동 1건');
    assert.equal(hasPrivateExerciseDetails(WATCH_RUN_DAY), true);
    assert.equal(hasPrivateExerciseDetails(OPENED_APP_TODAY), false);
});

test('!운동 shows the last day the app credited, and every coach line has content', async () => {
    const member = { displayName: '김해빛' };
    const options = { todayStr: '2026-12-03' };

    const { prompts, getChatSession } = recordingCoach();
    const message = await loadCategoryHabits([WATCH_RUN_DAY, OPENED_APP_TODAY]).handleExercise(member, getChatSession, options);
    assert.match(message, /마지막 기록: 2026-12-02\n운동: 달리기 32분 5\.1km/);
    assert.match(prompts[0], /2026-12-02: 달리기 32분 5\.1km/);
    assertNoEmptyValues(message, prompts);

    // 포인트는 받았지만 보일 세부가 없는 날도 빈 줄 대신 '기록 인정(세부 없음)'이다.
    const coach = recordingCoach();
    await loadCategoryHabits([
        { date: '2026-12-01', awardedPoints: { exercisePoints: 10 } },
        { date: '2026-12-02', steps: { count: 9200 }, awardedPoints: { exercisePoints: 10 } }
    ]).handleExercise(member, coach.getChatSession, options);
    assert.match(coach.prompts[0], /2026-12-01: 기록 인정\(세부 없음\)\n2026-12-02: 걸음 9,200보/);
    assertNoEmptyValues('', coach.prompts);
});

test('!마음 shows the last day the app credited for mind, not the document saved by opening the app', async () => {
    const mindDay = { date: '2026-12-02', sleepAndMind: { sleepHours: 7 }, awardedPoints: { mindPoints: 10 } };
    const message = await loadCategoryHabits([mindDay, OPENED_APP_TODAY])
        .handleMind({ displayName: '김해빛' }, null, { todayStr: '2026-12-03' });
    assert.match(message, /마지막 기록: 2026-12-02\n수면 시간: 7시간\n/);
    assertNoEmptyValues(message, []);
});

// 예전 !식단 은 식단 칸이 있는 마지막 문서를 보였다. 지난 날짜로 사진을 올린 날(포인트 맵 없음)이 더 최근이면
// 7일 막대는 그날을 세지 않는데 마지막 기록만 그날로 나왔다.
test('!식단 shows the last day the app credited for diet, not a newer back-filled day with photos', async () => {
    const member = { displayName: '김해빛' };
    const options = { todayStr: '2026-12-03' };
    const creditedDay = { date: '2026-12-01', diet: { lunchUrl: 'https://example.com/l.jpg' }, awardedPoints: { dietPoints: 10 } };
    const backFilledDay = {
        date: '2026-12-02',
        diet: { breakfastUrl: 'https://example.com/b.jpg', lunchUrl: 'https://example.com/l.jpg', dinnerUrl: 'https://example.com/d.jpg' }
    };

    const message = await loadCategoryHabits([creditedDay, backFilledDay]).handleDiet(member, null, options);
    assert.match(message, /기록: █░{6} 1\/7일\n마지막 기록: 2026-12-01\n식사 사진: 1장\n/);
    assertNoEmptyValues(message, []);

    // 인정된 식단 날이 없으면 !운동·!마음 처럼 마지막 기록 줄을 내지 않는다.
    const onlyBackFilled = await loadCategoryHabits([backFilledDay]).handleDiet(member, null, options);
    assert.match(onlyBackFilled, /기록: ░{7} 0\/7일\n/);
    assert.doesNotMatch(onlyBackFilled, /마지막 기록|식사 사진/);
    assertNoEmptyValues(onlyBackFilled, []);
});

test('in the group room !운동 shows only a workout count when the member hides exercise or the setting is unknown', async () => {
    const member = { displayName: '김해빛' };
    const records = [{ ...WATCH_RUN_DAY, steps: { count: 9200 } }];
    const room = { todayStr: '2026-12-03', sharedRoom: true };

    for (const getUserProfile of [
        async () => HIDES_EXERCISE,
        async () => { throw new Error('UNAVAILABLE'); },
        async () => null
    ]) {
        const { prompts, getChatSession } = recordingCoach();
        const message = await loadCategoryHabits(records, { getUserProfile }).handleExercise(member, getChatSession, room);
        assert.match(message, /운동: 워치 운동 1건/);
        // 코칭 답도 방에 올라가므로 코치에게도 세부를 주지 않는다.
        for (const text of [message, ...prompts]) assert.doesNotMatch(text, WATCH_DETAILS);
    }

    // 운동을 공개한 회원은 방에서도 보이고, 숨긴 회원도 1:1 에서는 본인에게 보인다.
    const shared = await loadCategoryHabits(records, { getUserProfile: async () => ({}) }).handleExercise(member, null, room);
    assert.match(shared, /운동: 달리기 32분 5\.1km, 걸음 9,200보/);
    const direct = await loadCategoryHabits(records, { getUserProfile: async () => HIDES_EXERCISE })
        .handleExercise(member, null, { todayStr: '2026-12-03' });
    assert.match(direct, /운동: 달리기 32분 5\.1km, 걸음 9,200보/);
});

// 앱은 마음 공유(마음·감사일기)를 끄면 수면 시간까지 마음 칸 전체를 공개하지 않는다
// (habitschool functions/gallery-posts.js). 단톡방에는 잤다는 것만 보인다.
const SHORT_NIGHT_DAY = {
    date: '2026-12-03',
    sleepAndMind: { sleepHours: 4.5, sleepSync: { source: 'health_connect', wakeDate: '2026-12-03', sleepHours: 4.5 } },
    awardedPoints: { mindPoints: 10 }
};
const HIDES_MIND = { settings: { shareSettings: { hideMind: true } } };
const SLEEP_HOURS = /4시간 30분/;
// 코치 줄에서 '수면' 뒤 같은 줄에 숫자가 오면 잔 시간이 나간 것이다.
const SLEEP_WITH_NUMBER = /수면[^\n\d]*\d/;

test('in the group room the sleep hours stay hidden when the member hides mind or the setting is unknown', async () => {
    const member = { displayName: '김해빛' };
    const room = { todayStr: '2026-12-03', sharedRoom: true };

    for (const [label, records, getUserProfile] of [
        ['account hideMind', [SHORT_NIGHT_DAY], async () => HIDES_MIND],
        ['record hideMind only', [{ ...SHORT_NIGHT_DAY, shareSettings: { hideMind: true } }], async () => ({})],
        ['profile read failure', [SHORT_NIGHT_DAY], async () => { throw new Error('UNAVAILABLE'); }],
        ['no member document', [SHORT_NIGHT_DAY], async () => null]
    ]) {
        const { prompts, getChatSession } = recordingCoach();
        const mind = await loadCategoryHabits(records, { getUserProfile }).handleMind(member, getChatSession, room);
        assert.match(mind, /마지막 기록: 2026-12-03\n수면 기록 있음\n/, label);
        assert.doesNotMatch(mind, /수면 시간/, label);
        // 코칭 답도 방에 올라가므로 코치에게는 '수면'만 준다.
        assert.match(prompts[0], /2026-12-03: 수면\n/, label);
        assert.doesNotMatch(prompts[0], SLEEP_WITH_NUMBER, label);

        const habits = await loadMyHabitsWithProfile(getUserProfile, records)(member, room);
        assert.match(habits, /수면: 기록 있음\n/, label);
        for (const text of [mind, habits, ...prompts]) assert.doesNotMatch(text, SLEEP_HOURS, label);
    }

    // 마음을 공개한 회원은 방에서도 보인다.
    const shared = recordingCoach();
    const sharedMind = await loadCategoryHabits([SHORT_NIGHT_DAY], { getUserProfile: async () => ({}) })
        .handleMind(member, shared.getChatSession, room);
    assert.match(sharedMind, /수면 시간: 4시간 30분\(워치\)/);
    assert.match(shared.prompts[0], /2026-12-03: 수면 4시간 30분\(워치\)/);
    assert.match(await loadMyHabitsWithProfile(async () => ({}), [SHORT_NIGHT_DAY])(member, room), /수면: 4시간 30분\(워치\)/);

    // 숨긴 회원도 1:1 에서는 본인에게 보인다.
    const direct = recordingCoach();
    const directMind = await loadCategoryHabits([SHORT_NIGHT_DAY], { getUserProfile: async () => HIDES_MIND })
        .handleMind(member, direct.getChatSession, { todayStr: '2026-12-03' });
    assert.match(directMind, /수면 시간: 4시간 30분\(워치\)/);
    assert.match(direct.prompts[0], /2026-12-03: 수면 4시간 30분\(워치\)/);
    assert.match(
        await loadMyHabitsWithProfile(async () => HIDES_MIND, [SHORT_NIGHT_DAY])(member, { todayStr: '2026-12-03' }),
        /수면: 4시간 30분\(워치\)/
    );
});

// 식단 사진 2장, 채소·단백질을 못 지킨 하루.
const MEAL_DAY = {
    date: '2026-12-03',
    diet: { breakfastUrl: 'https://example.com/b.jpg', lunchUrl: 'https://example.com/l.jpg' },
    dietAnalysis: {
        breakfast: { version: 2, mealType: 'meal', checks: { vegetables: false, protein: false, ultraprocessed: true, carbs: true, sodium: true } }
    },
    awardedPoints: { dietPoints: 20 }
};
const HIDES_DIET = { settings: { shareSettings: { hideDiet: true } } };
const DIET_DETAILS = /\d장|등급|평균|아쉬운 점|채소|단백질/;

test('in the group room the photo count and grade stay hidden when the member hides diet or the setting is unknown', async () => {
    const member = { displayName: '김해빛' };
    const room = { todayStr: '2026-12-03', sharedRoom: true };

    for (const [label, records, getUserProfile] of [
        ['account hideDiet', [MEAL_DAY], async () => HIDES_DIET],
        ['record hideDiet only', [{ ...MEAL_DAY, shareSettings: { hideDiet: true } }], async () => ({})],
        ['profile read failure', [MEAL_DAY], async () => { throw new Error('UNAVAILABLE'); }],
        ['no member document', [MEAL_DAY], async () => null]
    ]) {
        const { prompts, getChatSession } = recordingCoach();
        const diet = await loadCategoryHabits(records, { getUserProfile }).handleDiet(member, getChatSession, room);
        // 기록했다는 것과 날 수는 남는다. !운동·!마음 과 같다.
        assert.match(diet, /1\/7일\n마지막 기록: 2026-12-03\n/, label);
        assert.match(prompts[0], /2026-12-03: 기록 있음\n/, label);
        assert.doesNotMatch(diet, DIET_DETAILS, label);
        // 코치에게 등급 기준을 알려 주는 설명 줄은 빼고, 이 회원의 기록 줄만 본다.
        assert.doesNotMatch(prompts[0].split('\n').filter((line) => line.startsWith('2026-')).join('\n'), DIET_DETAILS, label);

        const habits = await loadMyHabitsWithProfile(getUserProfile, records)(member, room);
        assert.match(habits, /식단: 기록 있음\n/, label);
        assert.doesNotMatch(habits, DIET_DETAILS, label);
    }

    // 식단을 공개한 회원은 방에서도 보이고, 숨긴 회원도 1:1 에서는 본인에게 보인다.
    for (const [getUserProfile, options] of [
        [async () => ({}), room],
        [async () => HIDES_DIET, { todayStr: '2026-12-03' }]
    ]) {
        const { prompts, getChatSession } = recordingCoach();
        const diet = await loadCategoryHabits([MEAL_DAY], { getUserProfile }).handleDiet(member, getChatSession, options);
        assert.match(diet, /식사 사진: 2장\n식단 등급: B \(1끼\)/);
        assert.match(prompts[0], /2026-12-03: 사진 2장, 등급 B/);
        assert.match(await loadMyHabitsWithProfile(getUserProfile, [MEAL_DAY])(member, options), /식단: 사진 2장 · 등급 B/);
    }
});

test('!내습관 skips the document saved by opening the app, and hides watch details in the room when asked', async () => {
    const member = { displayName: '김해빛' };
    const records = [WATCH_RUN_DAY, OPENED_APP_TODAY];
    const options = { todayStr: '2026-12-03' };

    const hidden = loadMyHabitsWithProfile(async () => HIDES_EXERCISE, records);
    assert.match(await hidden(member, options), /마지막 기록: 2026-12-02\n운동: 달리기 32분 5\.1km/);
    const room = await hidden(member, { ...options, sharedRoom: true });
    assert.match(room, /마지막 기록: 2026-12-02\n운동: 워치 운동 1건/);
    assert.doesNotMatch(room, WATCH_DETAILS);

    const shared = await loadMyHabitsWithProfile(async () => ({}), records)(member, { ...options, sharedRoom: true });
    assert.match(shared, /운동: 달리기 32분 5\.1km/);
});

test('the streak comes from the member document, not from the records that were loaded', () => {
    const thirtyRecords = Array.from({ length: 30 }, (_, i) => ({
        date: `2026-10-${String(i + 1).padStart(2, '0')}`
    }));

    // 30건만 읽었어도 127일로 답한다.
    assert.equal(
        resolveStreak({ currentStreak: 127, lastLogDate: '2026-11-11' }, thirtyRecords, '2026-11-11'),
        127
    );
    // 어제까지 기록했고 오늘은 아직이면 이어진 것으로 본다.
    assert.equal(resolveStreak({ currentStreak: 12, lastLogDate: '2026-11-10' }, [], '2026-11-11'), 12);
    // 그저께가 마지막이면 끊겼다. 저장값은 마지막 기록일에 멈춰 있을 뿐이다.
    assert.equal(resolveStreak({ currentStreak: 12, lastLogDate: '2026-11-09' }, [], '2026-11-11'), 0);
    // 한국보다 날짜가 앞선 곳의 회원은 lastLogDate 가 한국의 내일일 수 있다.
    assert.equal(resolveStreak({ currentStreak: 5, lastLogDate: '2026-11-12' }, [], '2026-11-11'), 5);
});

const STEPS_ONLY_DAYS = ['2026-11-10', '2026-11-11'].map((date) => ({ date, ...STEPS_ONLY_LOG }));
const DIET_DAYS = ['2026-11-10', '2026-11-11'].map((date) => ({ date, awardedPoints: { dietPoints: 10 } }));

test('a member document without lastLogDate has no streak, whatever the records say', () => {
    // 회원 문서를 읽었으면 그 값을 따른다(streak-freshness.js resolveStoredStreak). 기록으로 세지 않는다.
    assert.equal(resolveStreak({}, STEPS_ONLY_DAYS, '2026-11-11'), 0);
    assert.equal(resolveStreak({ currentStreak: 9 }, DIET_DAYS, '2026-11-11'), 0);
    assert.equal(resolveStreak({ currentStreak: 9 }, [], '2026-11-11'), 0);
});

test('only when the member document cannot be read are the days that earned points counted', () => {
    assert.equal(resolveStreak(null, [], '2026-11-11'), 0);
    // 자동 저장된 걸음 문서는 연속을 잇지 않는다.
    assert.equal(resolveStreak(null, STEPS_ONLY_DAYS, '2026-11-11'), 0);
    assert.equal(resolveStreak(null, DIET_DAYS, '2026-11-11'), 2);
});

function loadMyHabitsWithProfile(getUserProfile, records = DIET_DAYS) {
    const { normalizeShareSettings, resolveEffectiveShareSettings, hidesInSharedRoom } = require('../modules/appFirebase');
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'myHabits.js'), {
        '../modules/appFirebase': {
            getUserRecords: async () => records,
            getUserProfile,
            normalizeShareSettings,
            resolveEffectiveShareSettings,
            hidesInSharedRoom
        },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'uid-1' }),
            getDisplayName: () => '김해빛'
        },
        '../modules/leaderboardLabels': { loadLeaderboardLabels: async () => ({ 'uid-1': '김해빛' }) }
    }).handleMyHabits;
}

test('!내습관 counts the streak from records only when the member document cannot be read', async () => {
    const user = { displayName: '김해빛' };
    const options = { todayStr: '2026-11-11' };

    const unreadable = loadMyHabitsWithProfile(async () => { throw new Error('UNAVAILABLE'); });
    assert.match(await unreadable(user, options), /연속 기록 2일째/);

    // 문서가 없다(30일 보관 중이면 앱이 users 문서를 옮긴다). 언제 기록했는지 모르니 연속은 없다.
    const missing = loadMyHabitsWithProfile(async () => null);
    assert.match(await missing(user, options), /오늘 기록을 남기면 연속 기록이 다시 시작돼요/);

    const stored = loadMyHabitsWithProfile(async () => ({ currentStreak: 40, lastLogDate: '2026-11-11' }));
    assert.match(await stored(user, options), /오늘 기록 완료 · 연속 40일/);
});

function loadAppFirebaseWithDb(db) {
    const target = require.resolve(path.join(__dirname, '..', 'modules', 'appFirebase.js'));
    const adminPath = require.resolve('firebase-admin');
    const originalAdmin = require.cache[adminPath];
    const originalKey = process.env.APP_FIREBASE_KEY;

    require.cache[adminPath] = {
        id: adminPath,
        filename: adminPath,
        loaded: true,
        exports: {
            initializeApp: () => ({ firestore: () => db }),
            credential: { cert: () => ({}) }
        }
    };
    delete require.cache[target];

    return {
        appFirebase: require(target),
        restore() {
            delete require.cache[target];
            if (originalAdmin) require.cache[adminPath] = originalAdmin;
            else delete require.cache[adminPath];
            if (originalKey === undefined) delete process.env.APP_FIREBASE_KEY;
            else process.env.APP_FIREBASE_KEY = originalKey;
        }
    };
}

function createDb({ logs, heldUids, holdsFail = false, clinicUids = [], clinicFail = false }) {
    const query = (docs) => {
        const self = {
            where: () => self,
            orderBy: () => self,
            select: () => self,
            get: async () => ({ docs })
        };
        return self;
    };

    return {
        collection(name) {
            if (name === 'daily_logs') {
                return query(logs.map((log, index) => ({ id: `log-${index}`, data: () => log })));
            }
            if (name === 'account_holds') {
                if (holdsFail) {
                    return { select: () => ({ get: async () => { throw new Error('PERMISSION_DENIED'); } }) };
                }
                return query(heldUids.map((uid) => ({ id: uid, data: () => ({}) })));
            }
            if (name === 'users') {
                if (clinicFail) {
                    const failing = { where: () => failing, select: () => failing, get: async () => { throw new Error('UNAVAILABLE'); } };
                    return failing;
                }
                return query(clinicUids.map((uid) => ({ id: uid, data: () => ({}) })));
            }
            throw new Error(`unexpected collection ${name}`);
        }
    };
}

const ROOM_LOGS = [
    { userId: 'active-1', date: '2026-11-10', awardedPoints: { diet: true, exercise: true } },
    { userId: 'active-2', date: '2026-11-10', awardedPoints: { mind: true } },
    { userId: 'held-1', date: '2026-11-10', awardedPoints: { diet: true, exercise: true, mind: true } }
];

test('a member in the 30-day hold is left out of everything the room sees', async (t) => {
    // 서비스 계정 키 파일이 있으면 그쪽이 먼저 읽힌다. 어느 쪽이든 firebase-admin 은 가짜다.
    process.env.APP_FIREBASE_KEY = '{}';
    const { appFirebase, restore } = loadAppFirebaseWithDb(createDb({ logs: ROOM_LOGS, heldUids: ['held-1'] }));
    t.after(restore);

    const today = await appFirebase.getGalleryByDate('2026-11-10');
    assert.deepEqual(today.map((log) => log.userId), ['active-1', 'active-2']);

    const earlier = await appFirebase.getActivityBetween('2026-11-04', '2026-11-10');
    assert.deepEqual(earlier.map((log) => log.userId), ['active-1', 'active-2']);

    const stats = await appFirebase.getWeeklyStats();
    assert.equal(stats.uniqueUsers, 2);
    assert.equal(stats.totalRecords, 2);

    const weekly = await appFirebase.getWeeklyLeaderboard();
    assert.deepEqual(weekly.map((entry) => entry.uid).sort(), ['active-1', 'active-2']);

    const ranged = await appFirebase.getLeaderboardByDateRange('2026-11-01', '2026-11-10');
    assert.deepEqual(ranged.map((entry) => entry.uid).sort(), ['active-1', 'active-2']);
    // 걸음수·수면처럼 awardedPoints 에만 남은 기록도 점수에 들어간다.
    assert.equal(ranged.find((entry) => entry.uid === 'active-1').score, 2.5);
});

// 2026-12-03 은 목요일이라 !오늘 아래에 주간·월간 베스트가 붙지 않는다.
const THURSDAY = new Date('2026-12-03T12:00:00+09:00');

function loadToday(logs, getStreakTier = async () => null) {
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'today.js'), {
        '../modules/appFirebase': {
            getGalleryByDate: async () => logs,
            getActivityBetween: async () => [],
            hasActivityBefore: async () => true,
            getStreakTier
        },
        './bestRecords': { handleBestRecords: async () => '' },
        './games': { todaysGameLines: async () => 'GAME' },
        './youtubeRecommendation': { handleYoutubeRecommendation: async () => null }
    });
}

test('a member has recorded before only if an earlier day earned points', async () => {
    process.env.APP_FIREBASE_KEY = '{}';
    const before = async (logs) => {
        const { appFirebase, restore } = loadAppFirebaseWithDb(createDb({ logs, heldUids: [] }));
        try {
            return await appFirebase.hasActivityBefore('member', '2026-12-03');
        } finally {
            restore();
        }
    };
    assert.equal(await before([]), false);
    assert.equal(await before([{ userId: 'member', date: '2026-11-01', ...STEPS_ONLY_LOG }]), false);
    assert.equal(await before([{ userId: 'member', date: '2026-11-01', awardedPoints: { dietPoints: 10 } }]), true);
});

function autoSavedRoomLogs(date) {
    return [
        { userId: 'active-1', date, awardedPoints: { dietPoints: 10, exercisePoints: 10 } },
        { userId: 'active-2', date, awardedPoints: { mindPoints: 10 } },
        { userId: 'steps-only', date, ...STEPS_ONLY_LOG },
        { userId: 'weight-only', date, ...WEIGHT_ONLY_LOG }
    ];
}

test('documents saved without points do not count as taking part in the room numbers', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const date = getKstDateStr();
    const logs = autoSavedRoomLogs(date);
    const { appFirebase, restore } = loadAppFirebaseWithDb(createDb({ logs, heldUids: [] }));
    t.after(restore);

    // !현황
    const stats = await appFirebase.getWeeklyStats();
    assert.equal(stats.uniqueUsers, 2);
    assert.equal(stats.totalRecords, 2);
    assert.deepEqual(stats.dailyBreakdown.at(-1), { date, total: 2, users: 2 });

    // !순위: 0점 회원은 인원과 평균에서 빠진다(주간·월간 베스트와 같은 기준).
    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': { getWeeklyLeaderboard: appFirebase.getWeeklyLeaderboard },
        '../modules/leaderboardLabels': {
            loadLeaderboardLabels: async (entries) => Object.fromEntries(entries.map((entry) => [entry.uid, entry.uid]))
        }
    });
    const ranking = await handleRanking();
    assert.match(ranking, /2명 참여 \| 평균 1\.8점/);
    assert.doesNotMatch(ranking, /steps-only|weight-only/);

    // !오늘
    const today = await loadToday(logs).handleToday('김해빛', { now: THURSDAY });
    assert.match(today, /👥 2명이 기록했어요\n/);
});

test('!오늘 says nobody has recorded yet when every document earned 0 points', async () => {
    const message = await loadToday([
        { userId: 'steps-only', date: '2026-12-03', ...STEPS_ONLY_LOG },
        { userId: 'weight-only', date: '2026-12-03', ...WEIGHT_ONLY_LOG }
    ]).handleToday('김해빛', { now: THURSDAY });
    assert.match(message, /아직 오늘 기록이 없어요/);
    assert.doesNotMatch(message, /기록했어요/);
});

test('a member who back-fills past days with photos does not outrank a member who earned points', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const today = getKstDateStr();
    // 'backfill' 은 그저께~6일 전 닷새를 한꺼번에 올렸다(사진·목록은 있고 맵은 없다).
    // 'real' 은 어제·오늘 기록해 포인트를 받았다.
    const logs = [
        ...[2, 3, 4, 5, 6].map((daysAgo) => backfilledLog(shiftDateStr(today, -daysAgo), { userId: 'backfill' })),
        { userId: 'real', date: shiftDateStr(today, -1), awardedPoints: { dietPoints: 10, exercisePoints: 10, mindPoints: 10 } },
        { userId: 'real', date: today, awardedPoints: { dietPoints: 10 } }
    ];
    const { appFirebase, restore } = loadAppFirebaseWithDb(createDb({ logs, heldUids: [] }));
    t.after(restore);

    // !현황: 몰아서 올린 문서는 참여자·총 기록·분야 건수에 들지 않는다.
    const stats = await appFirebase.getWeeklyStats();
    assert.equal(stats.uniqueUsers, 1);
    assert.equal(stats.totalRecords, 2);
    assert.deepEqual([stats.dietCount, stats.exerciseCount, stats.mindCount], [2, 1, 1]);

    // 주간 순위·월간 베스트가 쓰는 점수: 식단 2 + 운동 1×1.5 + 마음 1 = 4.5. 몰아서 올린 쪽은 0점이다.
    const weekly = await appFirebase.getWeeklyLeaderboard();
    const scoreOf = (entries, uid) => entries.find((entry) => entry.uid === uid);
    assert.deepEqual(
        { score: scoreOf(weekly, 'backfill').score, activeDays: scoreOf(weekly, 'backfill').activeDays },
        { score: 0, activeDays: 0 }
    );
    assert.equal(scoreOf(weekly, 'real').score, 4.5);
    const ranged = await appFirebase.getLeaderboardByDateRange(shiftDateStr(today, -6), today);
    assert.equal(scoreOf(ranged, 'backfill').score, 0);

    // !순위: 0점 회원은 순위에도 인원에도 없다.
    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': { getWeeklyLeaderboard: appFirebase.getWeeklyLeaderboard },
        '../modules/leaderboardLabels': {
            loadLeaderboardLabels: async (entries) => Object.fromEntries(entries.map((entry) => [entry.uid, entry.uid]))
        }
    });
    const ranking = await handleRanking();
    assert.match(ranking, /🥇 real /);
    assert.match(ranking, /1명 참여 \| 평균 4\.5점/);
    assert.doesNotMatch(ranking, /backfill/);
});

test('if the hold list cannot be read the room still gets its numbers', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const { appFirebase, restore } = loadAppFirebaseWithDb(
        createDb({ logs: ROOM_LOGS, heldUids: [], holdsFail: true })
    );
    t.after(restore);

    const today = await appFirebase.getGalleryByDate('2026-11-10');
    assert.equal(today.length, 3);
});

// 병원 QR 회원: users/{uid}.clinicId (habitschool js/auth.js). 앱은 병원 소속이 드러나지 않게 하므로
// 이름이 나가는 순위에서는 빼고, 인원수만 세는 곳에는 둔다.
const CLINIC_LOGS = [
    { userId: 'active-1', date: '2026-11-10', awardedPoints: { diet: true } },
    { userId: 'clinic-1', date: '2026-11-10', awardedPoints: { diet: true, exercise: true, mind: true } }
];

test('a clinic member is left out of the rankings but still counted in the totals', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const { appFirebase, restore } = loadAppFirebaseWithDb(
        createDb({ logs: CLINIC_LOGS, heldUids: [], clinicUids: ['clinic-1'] })
    );
    t.after(restore);

    const weekly = await appFirebase.getWeeklyLeaderboard();
    assert.deepEqual(weekly.map((entry) => entry.uid), ['active-1']);

    const ranged = await appFirebase.getLeaderboardByDateRange('2026-11-01', '2026-11-10');
    assert.deepEqual(ranged.map((entry) => entry.uid), ['active-1']);

    const today = await appFirebase.getGalleryByDate('2026-11-10');
    assert.equal(today.length, 2);
});

test('if the clinic list cannot be read no ranking goes to the room', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const { appFirebase, restore } = loadAppFirebaseWithDb(
        createDb({ logs: CLINIC_LOGS, heldUids: [], clinicFail: true })
    );
    t.after(restore);

    await assert.rejects(appFirebase.getWeeklyLeaderboard());
    await assert.rejects(appFirebase.getLeaderboardByDateRange('2026-11-01', '2026-11-10'));
});

// !오늘 의 연속 인원 줄. 앱 서버가 매시간 meta/communityStats 에 세어 둔 값을 쓴다.
function createStatsDb(doc, reads = []) {
    return {
        doc: (docPath) => docPath,
        getAll: async (docPath, options) => {
            reads.push([docPath, options]);
            if (doc instanceof Error) throw doc;
            return [{ exists: Boolean(doc), data: () => doc }];
        }
    };
}

test('the streak headcount is read without names and only when it was counted today', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    const at = (iso) => ({ toDate: () => new Date(iso) });
    const tier = (count, updatedAt = at('2026-12-10T12:52:00Z'), label = '100일 이상') =>
        ({ streakTier: { days: 100, label, count }, updatedAt });
    const read = async (doc, dateStr = '2026-12-10', reads) => {
        const { appFirebase, restore } = loadAppFirebaseWithDb(createStatsDb(doc, reads));
        try {
            return await appFirebase.getStreakTier(dateStr);
        } finally {
            restore();
        }
    };
    t.mock.method(console, 'warn', () => {});

    const reads = [];
    assert.deepEqual(await read(tier(4), '2026-12-10', reads), { label: '100일 이상', count: 4 });
    // 같은 문서에 회원 이름이 있다(bestStreakName, ranked). 두 칸만 읽는다.
    assert.deepEqual(reads, [['meta/communityStats', { fieldMask: ['streakTier', 'updatedAt'] }]]);

    // 방에는 3명부터.
    assert.deepEqual(await read(tier(3)), { label: '100일 이상', count: 3 });
    assert.equal(await read(tier(2)), null);
    // 한국 날짜로 오늘 센 값만. 12-09 23:40 KST 와 12-10 00:10 KST.
    assert.equal(await read(tier(4, at('2026-12-09T14:40:00Z'))), null);
    assert.deepEqual(await read(tier(4, at('2026-12-09T15:10:00Z'))), { label: '100일 이상', count: 4 });
    // 매달 1일에는 앱이 이번 달 기록이 있는 회원만 세어 수가 모자란다.
    assert.equal(await read(tier(4, at('2026-12-01T03:00:00Z')), '2026-12-01'), null);

    for (const doc of [null, {}, { streakTier: null, updatedAt: at('2026-12-10T12:52:00Z') },
        tier(4, undefined, ''), tier('many'), { streakTier: { label: '100일 이상', count: 4 } }, new Error('UNAVAILABLE')]) {
        assert.equal(await read(doc), null);
    }
});

test('!오늘 shows the streak headcount before the closing line and simply leaves it out when unknown', async () => {
    const logs = autoSavedRoomLogs('2026-12-03');
    const asked = [];
    const shown = await loadToday(logs, async (dateStr) => {
        asked.push(dateStr);
        return { label: '100일 이상', count: 4 };
    }).handleToday('김해빛', { now: THURSDAY });
    assert.deepEqual(asked, ['2026-12-03']);
    assert.match(shown, /\n🔥 연속 기록 100일 이상 4명\n\nGAME\n\n📱 .+\nhttps:/);

    const unknown = await loadToday(logs).handleToday('김해빛', { now: THURSDAY });
    assert.match(unknown, /👋 돌아온 분 2명\n\nGAME\n\n📱 .+\nhttps:/);
    assert.doesNotMatch(unknown, /연속 기록/);
});

test('a repeated monthly ranking is read once, but who is left out is checked every time', async (t) => {
    process.env.APP_FIREBASE_KEY = '{}';
    let clock = Date.parse('2026-12-01T09:00:00+09:00');
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(console, 'error', () => {});
    const heldUids = [];
    const clinicUids = [];
    const db = createDb({ logs: ROOM_LOGS, heldUids, clinicUids });
    const { collection } = db;
    let reads = 0;
    let failNext = false;
    db.collection = (name) => {
        if (name !== 'daily_logs') return collection(name);
        const query = collection(name);
        const { get } = query;
        query.get = async () => {
            reads += 1;
            if (failNext) {
                failNext = false;
                throw new Error('UNAVAILABLE');
            }
            return get();
        };
        return query;
    };
    const { appFirebase, restore } = loadAppFirebaseWithDb(db);
    t.after(restore);
    const uids = async (start = '2026-11-01', end = '2026-11-30') =>
        (await appFirebase.getLeaderboardByDateRange(start, end)).map((entry) => entry.uid).sort();

    // 못 읽은 것은 두지 않는다. 다음 조회가 다시 읽는다.
    failNext = true;
    await assert.rejects(uids(), /앱 기록 순위를 확인하는 중 문제가 생겼어요/);
    assert.deepEqual(await Promise.all([uids(), uids()]), [['active-1', 'active-2', 'held-1'], ['active-1', 'active-2', 'held-1']]);
    assert.equal(reads, 2);

    // 다른 기간은 따로 읽는다.
    await uids('2026-11-23', '2026-11-29');
    assert.equal(reads, 3);

    // 보관·병원 목록은 저마다 10분 동안 둔다. 집계가 남아 있어도 그 목록이 바뀌면 바로 빠진다.
    clock += 9 * 60 * 1000;
    await uids('2026-11-02', '2026-11-08');
    clock += 60 * 1000;
    heldUids.push('held-1');
    clinicUids.push('active-2');
    assert.deepEqual(await uids('2026-11-02', '2026-11-08'), ['active-1']);
    assert.equal(reads, 4, 'the ranking loaded a minute ago is reused');

    // 10분이 지난 기간은 다시 읽는다.
    assert.deepEqual(await uids(), ['active-1']);
    assert.equal(reads, 5);
});
