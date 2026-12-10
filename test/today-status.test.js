const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const { describeTodayStatus, resolveProfileToday } = require('../modules/statsHelpers');

const TODAY = '2026-12-10';
const day = (date, points = { dietPoints: 10 }, extra = {}) => ({ date, awardedPoints: points, ...extra });
// 기록한 날이 4일이 되어야 앱에 「나의 마일스톤」 칸이 나온다.
const PAST = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09'].map((date) => day(date));

test('today is done when either the points or lastLogDate say so, and the streak counts today once', () => {
    const after = describeTodayStatus({ lastLogDate: TODAY, currentStreak: 5 }, [...PAST, day(TODAY)], TODAY);
    assert.deepEqual([after.done, after.streak], [true, 5]);

    // 트리거가 포인트를 붙인 뒤 회원 문서를 고치기 전 몇 초.
    const between = describeTodayStatus({ lastLogDate: '2026-12-09', currentStreak: 4 }, [...PAST, day(TODAY)], TODAY);
    assert.deepEqual([between.done, between.streak], [true, 5]);

    const open = describeTodayStatus({ lastLogDate: '2026-12-09', currentStreak: 4 }, PAST, TODAY);
    assert.deepEqual([open.done, open.streak, open.remaining], [false, 4, []]);

    const broken = describeTodayStatus({ lastLogDate: '2026-12-08', currentStreak: 4 }, PAST.slice(0, 3), TODAY);
    assert.deepEqual([broken.done, broken.streak], [false, 0]);

    // 오늘을 먼저 적고 어제를 나중에 적었다. 앱은 회원 문서의 연속을 다시 고치지 않아 1로 남는다.
    const backFilled = describeTodayStatus({ lastLogDate: TODAY, currentStreak: 1 }, [...PAST, day(TODAY)], TODAY);
    assert.deepEqual([backFilled.done, backFilled.streak], [true, 5]);

    // 기록은 30건만 읽는다. 그보다 긴 연속은 기록마다 적힌 값(그날로 끝나는 연속)으로 잇는다.
    const dates = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 11 + i)).toISOString().slice(0, 10));
    const long = dates.map((date, i) => day(date, undefined, { currentStreak: 41 + i }));
    long[29].currentStreak = 1; // 오늘(12-10)을 먼저 적고 어제를 나중에 적은 회원
    const beyond = describeTodayStatus({ lastLogDate: TODAY, currentStreak: 1 }, long, TODAY);
    assert.deepEqual([beyond.streak, beyond.next], [70, null]);
    // 읽은 기록 안에서 끊겼으면 적힌 값이 커도 센 만큼만이다.
    const gap = long.filter((_, i) => i !== 24);
    assert.equal(describeTodayStatus({ lastLogDate: TODAY, currentStreak: 1 }, gap, TODAY).streak, 5);

    // 앱을 열기만 해서 저장된 오늘 걸음 문서는 기록이 아니다. 날짜가 아닌 값도 오늘로 보지 않는다.
    const opened = describeTodayStatus({ lastLogDate: 'unknown', currentStreak: 4 }, [...PAST, { date: TODAY, steps: { count: 900 } }], TODAY);
    assert.deepEqual([opened.done, opened.streak], [false, 0]);
});

test('the next bonus skips what was already paid, not what was only reached', () => {
    const next = (milestones, currentStreak) =>
        describeTodayStatus({ lastLogDate: TODAY, currentStreak, milestones }, [...PAST, day(TODAY)], TODAY).next;
    const paid = { achieved: true, bonusClaimed: true };
    const reached = { achieved: true, bonusClaimed: false };

    assert.deepEqual(next({}, 5), { days: 7, points: 45 });
    assert.deepEqual(next({ streak7: paid, streak14: paid }, 5), { days: 30, points: 50 });
    // 안 받은 7일 보너스는 다시 7일에 닿으면 받을 수 있다.
    assert.deepEqual(next({ streak7: reached }, 5), { days: 7, points: 45 });
    // 높은 단계를 받았으면 앱은 아래 단계를 받은 것으로 본다.
    assert.deepEqual(next({ streak30: paid }, 5), { days: 60, points: 100 });
    assert.equal(next({}, 60), null);
});

test('only bonuses the app would pay right now are offered', () => {
    const reached = { achieved: true, bonusClaimed: false };
    const claimable = (profile, records = [...PAST, day(TODAY)]) =>
        describeTodayStatus({ lastLogDate: TODAY, currentStreak: 5, ...profile }, records, TODAY).claimable;

    assert.deepEqual(claimable({ milestones: { streak3: reached } }), [{ category: 'streak', days: 3, points: 25 }]);
    // 연속이 끊긴 뒤의 14일 보너스는 앱에 단추가 남아 있어도 서버가 거절한다.
    assert.deepEqual(claimable({ milestones: { streak14: reached } }), []);
    assert.deepEqual(claimable({ milestones: { diet7: reached, diet14: { achieved: true, bonusClaimed: true } } }), []);
    assert.deepEqual(claimable({ milestones: { diet7: reached } }), [{ category: 'diet', days: 7, points: 25 }]);
    // 기록한 날이 4일이 되기 전에는 앱에 받을 자리가 없다.
    assert.deepEqual(claimable({ milestones: { streak1: reached }, currentStreak: 2 }, [day('2026-12-09'), day(TODAY)]), []);
});

test('points left are the daily cap minus what today earned', () => {
    const remaining = (points) => describeTodayStatus({ lastLogDate: TODAY, currentStreak: 5 }, [...PAST, day(TODAY, points)], TODAY).remaining;
    assert.deepEqual(remaining({ dietPoints: 10, exercisePoints: 30 }), [{ category: 'diet', points: 20 }, { category: 'mind', points: 20 }]);
    assert.deepEqual(remaining({ dietPoints: 30, exercisePoints: 30, mindPoints: 20 }), []);
    assert.deepEqual(remaining({ dietPoints: 99, exercisePoints: 30, mindPoints: 20 }), []);
});

test('a member abroad is judged by their own date, everyone else by the Korean one', () => {
    const now = new Date('2026-12-10T01:00:00Z'); // 한국 12-10 10시, LA 12-09 17시
    assert.equal(resolveProfileToday({ timeZone: 'America/Los_Angeles' }, TODAY, now), '2026-12-09');
    assert.equal(resolveProfileToday({ timeZone: 'Pacific/Auckland' }, TODAY, new Date('2026-12-10T12:00:00Z')), '2026-12-11');
    for (const profile of [null, {}, { timeZone: '' }, { timeZone: 'Nowhere/City' }, { timeZone: 9 }]) {
        assert.equal(resolveProfileToday(profile, TODAY, now), TODAY);
    }
});

function loadMyHabits(profile, records) {
    const { normalizeShareSettings, resolveEffectiveShareSettings, hidesInSharedRoom } = require('../modules/appFirebase');
    const mocks = {
        '../modules/appFirebase': {
            getUserRecords: async () => records,
            getUserProfile: async () => profile,
            normalizeShareSettings,
            resolveEffectiveShareSettings,
            hidesInSharedRoom
        },
        '../modules/userMapping': { getMapping: async () => ({ googleUid: 'uid-1' }), getDisplayName: () => '김해빛' },
        '../modules/leaderboardLabels': { loadLeaderboardLabels: async () => ({ 'uid-1': '김해빛' }) }
    };
    const target = path.join(__dirname, '..', 'commands', 'myHabits.js');
    delete require.cache[require.resolve(target)];
    const originalLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request in mocks ? mocks[request] : originalLoad.call(this, request, ...rest);
    };
    try {
        const { handleMyHabits } = require(target);
        return (options) => handleMyHabits({ displayName: '김해빛' }, { todayStr: TODAY, ...options });
    } finally {
        Module._load = originalLoad;
    }
}

const lastLines = (text, count) => text.split('\n').slice(-count);

test('!내습관 ends with what is left to do today', async () => {
    const done = loadMyHabits({ lastLogDate: TODAY, currentStreak: 5 }, [...PAST, day(TODAY, { dietPoints: 10, exercisePoints: 30 })]);
    for (const sharedRoom of [false, true]) {
        assert.deepEqual(lastLines(await done({ sharedRoom }), 2), [
            '오늘 기록 완료 · 연속 5일 · 7일 보너스(45P)까지 2일',
            '오늘 식단 +20P · 마음 +20P 더 받을 수 있어요.'
        ]);
    }

    const open = loadMyHabits({ lastLogDate: '2026-12-09', currentStreak: 4 }, PAST);
    assert.equal(lastLines(await open(), 1)[0], '오늘은 아직이에요. 식단·운동·마음 중 하나만 남기면 연속 5일이에요.');
    // 체중만 적은 날은 기록한 날이 아니다.
    const weighed = loadMyHabits({ lastLogDate: '2026-12-09', currentStreak: 4 }, [...PAST, { date: TODAY, metrics: { weight: 70 } }]);
    assert.equal(lastLines(await weighed(), 1)[0], '오늘은 아직이에요. 식단·운동·마음 중 하나만 남기면 연속 5일이에요.');
    const beforeBonus = loadMyHabits({ lastLogDate: '2026-12-09', currentStreak: 6 }, PAST);
    assert.equal(lastLines(await beforeBonus(), 1)[0], '오늘은 아직이에요. 식단·운동·마음 중 하나만 남기면 연속 7일, 7일 보너스(45P) 달성이에요.');
    const broken = loadMyHabits({ lastLogDate: '2026-12-01', currentStreak: 6 }, PAST.slice(0, 2));
    assert.equal(lastLines(await broken(), 1)[0], '오늘 기록을 남기면 연속 기록이 다시 시작돼요.');
});

test('!내습관 points to an unclaimed bonus before the points left', async () => {
    const profile = {
        lastLogDate: TODAY,
        currentStreak: 5,
        milestones: { streak3: { achieved: true, bonusClaimed: false }, mind3: { achieved: true, bonusClaimed: false } }
    };
    const text = await loadMyHabits(profile, [...PAST, day(TODAY)])({ sharedRoom: true });
    assert.equal(lastLines(text, 1)[0], '받을 보너스 2개(45P)가 있어요. 앱 내 기록 탭의 「나의 마일스톤」에서 눌러 받으세요.');
});

test('the room never learns today\'s points of a member who hides points, or of a hidden category', async () => {
    const records = [...PAST, day(TODAY, { dietPoints: 10, exercisePoints: 15 })];
    const withSettings = (shareSettings, extra = {}) =>
        loadMyHabits({ lastLogDate: TODAY, currentStreak: 5, settings: { shareSettings }, ...extra }, records)({ sharedRoom: true });

    const hiddenPoints = await withSettings({ hidePoints: true });
    assert.doesNotMatch(hiddenPoints, /더 받을 수/);
    assert.match(hiddenPoints, /오늘 기록 완료 · 연속 5일/);

    const hiddenExercise = await withSettings({ hideExercise: true });
    assert.equal(lastLines(hiddenExercise, 1)[0], '오늘 식단 +20P · 마음 +20P 더 받을 수 있어요.');

    const bonus = await withSettings({ hidePoints: true }, { milestones: { streak3: { achieved: true, bonusClaimed: false } } });
    assert.equal(lastLines(bonus, 1)[0], '받을 보너스 1개가 있어요. 앱 내 기록 탭의 「나의 마일스톤」에서 눌러 받으세요.');

    // 최근 글의 공유를 취소하면 그 기록에는 그때 설정이 남는다. 보너스와 포인트는 회원 설정을 따른다.
    const unshared = (hidePoints) => ({ hideDiet: true, hideExercise: true, hideMind: true, hidePoints });
    const claimable = { streak3: { achieved: true, bonusClaimed: false } };
    const canceled = [...PAST.slice(0, 3), { ...PAST[3], shareSettings: unshared(false) }];
    const stillHidden = await loadMyHabits({
        lastLogDate: '2026-12-09', currentStreak: 4, milestones: claimable, settings: { shareSettings: { hidePoints: true } }
    }, canceled)({ sharedRoom: true });
    assert.match(lastLines(stillHidden, 1)[0], /^받을 보너스 1개가 있어요/);
    const open = { lastLogDate: TODAY, currentStreak: 5, settings: { shareSettings: { hidePoints: false } } };
    const shown = await loadMyHabits(open, [...PAST.slice(0, 3), { ...PAST[3], shareSettings: unshared(true) }, day(TODAY)])({ sharedRoom: true });
    assert.equal(lastLines(shown, 1)[0], '오늘 식단 +20P · 운동 +30P · 마음 +20P 더 받을 수 있어요.');
    // 오늘 글만 공유를 취소했으면 오늘 무엇을 했는지 짐작할 수 있는 줄을 빼고 답한다.
    const todayCanceled = await loadMyHabits(open, [...PAST, day(TODAY, undefined, { shareSettings: unshared(false) })])({ sharedRoom: true });
    assert.doesNotMatch(todayCanceled, /더 받을 수/);

    // 회원 설정이 없던 때에 숨긴 회원: 설정은 지난 기록에만 있고, 오늘은 자동 저장이라 설정이 없거나 아직 기록이 없다.
    const hidEarlier = PAST.map((record) => ({ ...record, shareSettings: { hidePoints: true } }));
    const autoSaved = await loadMyHabits({ lastLogDate: TODAY, currentStreak: 5 }, [...hidEarlier, day(TODAY)])({ sharedRoom: true });
    assert.equal(lastLines(autoSaved, 1)[0], '오늘 기록 완료 · 연속 5일 · 7일 보너스(45P)까지 2일');
    const notYet = await loadMyHabits({
        lastLogDate: '2026-12-09',
        currentStreak: 4,
        milestones: { streak3: { achieved: true, bonusClaimed: false } }
    }, hidEarlier)({ sharedRoom: true });
    assert.match(lastLines(notYet, 1)[0], /^받을 보너스 1개가 있어요/);
});
