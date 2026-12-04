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
    getKstDateStr,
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

test('records without awardedPoints are still judged by their photos and lists', () => {
    const legacy = {
        date: '2026-03-01',
        diet: { lunchUrl: 'https://example.com/l.jpg' },
        exercise: { strengthList: [{ videoUrl: 'https://example.com/s.mp4' }] },
        sleepAndMind: { sleepImageUrl: 'https://example.com/z.jpg' }
    };
    assert.equal(hasDiet(legacy), true);
    assert.equal(hasExercise(legacy), true);
    assert.equal(hasSleep(legacy), true);
    assert.equal(hasMind(legacy), true);

    assert.equal(hasDiet({ date: '2026-03-01' }), false);
    assert.equal(hasExercise({ date: '2026-03-01', awardedPoints: { exercisePoints: 0 } }), false);

    // 맵이 생기기 전 기록은 사진·목록이 있으면 기록한 날이다.
    assert.equal(isActiveLog(legacy), true);
    assert.equal(isActiveLog({ date: '2026-03-01', ...WEIGHT_ONLY_LOG }), false);
});

test('when the award map is there, only its points make a recorded day (v627)', () => {
    // 사진은 올렸지만 포인트가 0이다(그저께 이전 날짜에 올린 사진 등). 앱은 기록한 날로 보지 않는다.
    const photoWithoutPoints = {
        date: '2026-11-28',
        diet: { lunchUrl: 'https://example.com/l.jpg' },
        exercise: { cardioList: [{ imageUrl: 'https://example.com/c.jpg' }] },
        sleepAndMind: { sleepImageUrl: 'https://example.com/z.jpg', gratitude: '고마워요' },
        awardedPoints: { dietPoints: 0, exercisePoints: 0, mindPoints: 0 }
    };
    assert.equal(hasDiet(photoWithoutPoints), false);
    assert.equal(hasExercise(photoWithoutPoints), false);
    assert.equal(hasMind(photoWithoutPoints), false);
    assert.equal(isActiveLog(photoWithoutPoints), false);
    // 수면·감사 칸은 무엇을 남겼는지 세는 집계라 그대로 본다.
    assert.equal(hasSleep(photoWithoutPoints), true);
    assert.equal(hasGratitude(photoWithoutPoints), true);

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

function loadCategoryHabits(records) {
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'categoryHabits.js'), {
        '../modules/appFirebase': { getUserRecords: async () => records },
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
    const { normalizeShareSettings, resolveEffectiveShareSettings } = require('../modules/appFirebase');
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'myHabits.js'), {
        '../modules/appFirebase': {
            getUserRecords: async () => records,
            getUserProfile,
            normalizeShareSettings,
            resolveEffectiveShareSettings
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
    assert.match(await stored(user, options), /연속 기록 40일째/);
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

function loadToday(logs) {
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'today.js'), {
        '../modules/appFirebase': { getGalleryByDate: async () => logs },
        './bestRecords': { handleBestRecords: async () => '' },
        './youtubeRecommendation': { handleYoutubeRecommendation: async () => null }
    });
}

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
    assert.match(today, /참여자: 2명/);
});

test('!오늘 says nobody has recorded yet when every document earned 0 points', async () => {
    const message = await loadToday([
        { userId: 'steps-only', date: '2026-12-03', ...STEPS_ONLY_LOG },
        { userId: 'weight-only', date: '2026-12-03', ...WEIGHT_ONLY_LOG }
    ]).handleToday('김해빛', { now: THURSDAY });
    assert.match(message, /아직 오늘 기록이 없어요/);
    assert.doesNotMatch(message, /참여자/);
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
