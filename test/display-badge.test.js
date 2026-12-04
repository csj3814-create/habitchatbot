// 해빛 배지 — 앱에서 대표로 단 배지가 단톡방 순위·최고기록에서 이름 앞에 붙는다.
// 앱 서버(habitschool functions/global-rewards.js)가 users/{uid} 에 displayBadge(배지 id)와
// displayBadgeEmoji 를 쓴다. 회원이 직접 쓸 수 없는 필드다. 여기서는 그 배지를 정말 가졌는지
// (globalBadges 에 있는지) 한 번 더 보고 붙인다.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function loadWithMocks(targetPath, mocks) {
    const resolvedTarget = require.resolve(targetPath);
    const targetDir = path.dirname(resolvedTarget);
    const originals = new Map();
    for (const [request, mockExports] of Object.entries(mocks)) {
        const resolvedDependency = require.resolve(request, { paths: [targetDir] });
        originals.set(resolvedDependency, require.cache[resolvedDependency]);
        require.cache[resolvedDependency] = {
            id: resolvedDependency, filename: resolvedDependency, loaded: true, exports: mockExports
        };
    }
    delete require.cache[resolvedTarget];
    try {
        return require(resolvedTarget);
    } finally {
        delete require.cache[resolvedTarget];
        for (const [resolvedDependency, original] of originals.entries()) {
            if (original) require.cache[resolvedDependency] = original;
            else delete require.cache[resolvedDependency];
        }
    }
}

const PROFILES = {
    'pinned-uid': {
        customDisplayName: '김해빛',
        globalBadges: { globe: { pointCost: 1000 } },
        displayBadge: 'globe',
        displayBadgeEmoji: '🌍'
    },
    'not-owned-uid': {
        customDisplayName: '이루틴',
        globalBadges: {},
        displayBadge: 'legend',
        displayBadgeEmoji: '👑'
    },
    'plain-uid': { customDisplayName: '박기록' },
    'hidden-uid': {
        customDisplayName: '정숨김',
        globalBadges: { globe: {} },
        displayBadge: 'globe',
        displayBadgeEmoji: '🌍',
        settings: { shareSettings: { hideIdentity: true } }
    },
    'shown-again-uid': {
        customDisplayName: '한보임',
        settings: { shareSettings: { hideIdentity: false } }
    },
    'weird-emoji-uid': {
        customDisplayName: '최장문',
        globalBadges: { sprout: {} },
        displayBadge: 'sprout',
        displayBadgeEmoji: '이것은 이모지가 아니라 긴 문장입니다'
    }
};

function loadLabels() {
    return loadWithMocks(path.join(__dirname, '..', 'modules', 'leaderboardLabels.js'), {
        './appFirebase': {
            getUserProfilesByIds: async (uids) => ({
                profiles: Object.fromEntries(uids.map((uid) => [uid, PROFILES[uid]]).filter(([, p]) => p)),
                failedUids: new Set()
            })
        },
        './userMapping': { getAllMappings: async () => ({}) }
    });
}

test('대표 배지를 가진 회원은 이름 앞에 배지가 붙는다', async () => {
    const { loadLeaderboardLabels } = loadLabels();
    const labels = await loadLeaderboardLabels([{ uid: 'pinned-uid' }, { uid: 'plain-uid' }]);
    assert.deepEqual(labels, { 'pinned-uid': '🌍 김해빛', 'plain-uid': '박기록' });
});

test('가지지 않은 배지는 붙이지 않는다', async () => {
    const { loadLeaderboardLabels } = loadLabels();
    const labels = await loadLeaderboardLabels([{ uid: 'not-owned-uid' }]);
    assert.deepEqual(labels, { 'not-owned-uid': '이루틴' });
});

test('이모지 자리에 긴 글이 들어 있으면 붙이지 않는다', async () => {
    const { loadLeaderboardLabels } = loadLabels();
    const labels = await loadLeaderboardLabels([{ uid: 'weird-emoji-uid' }]);
    assert.deepEqual(labels, { 'weird-emoji-uid': '최장문' });
});

test('withDisplayBadge 는 배지 없이도 이름을 그대로 돌려준다', () => {
    const { withDisplayBadge } = loadLabels();
    assert.equal(withDisplayBadge('김해빛', undefined), '김해빛');
    assert.equal(withDisplayBadge('김해빛', {}), '김해빛');
    assert.equal(withDisplayBadge('김해빛', PROFILES['pinned-uid']), '🌍 김해빛');
});

test('!순위 결과에 배지가 이름 앞에 나온다', async () => {
    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': {
            getWeeklyLeaderboard: async () => [
                { uid: 'pinned-uid', diet: 7, exercise: 5, mind: 7, score: 21.5 },
                { uid: 'plain-uid', diet: 1, exercise: 1, mind: 1, score: 3.5 }
            ]
        },
        '../modules/leaderboardLabels': loadLabels(),
        '../modules/statsHelpers': { getKstDateStr: () => '2026-10-16' }
    });
    const message = await handleRanking();
    assert.match(message, /🥇 🌍 김해빛 /);
    assert.match(message, /🥈 박기록 /);
});

// 앱 v607: 이름 숨기기는 회원 단위(users/{uid}.settings.shareSettings.hideIdentity). 앱 순위처럼 「익명 학생」.
test('이름을 숨긴 회원은 순위에 「익명 학생」으로, 배지 없이 나온다', async () => {
    const { loadLeaderboardLabels } = loadLabels();
    const labels = await loadLeaderboardLabels([{ uid: 'hidden-uid', displayName: '정숨김' }, { uid: 'shown-again-uid' }]);
    assert.deepEqual(labels, { 'hidden-uid': '익명 학생', 'shown-again-uid': '한보임' });
});

test('!순위 에도 숨긴 이름은 나오지 않는다', async () => {
    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': {
            getWeeklyLeaderboard: async () => [
                { uid: 'hidden-uid', displayName: '정숨김', diet: 7, exercise: 5, mind: 7, score: 21.5 }
            ]
        },
        '../modules/leaderboardLabels': loadLabels(),
        '../modules/statsHelpers': { getKstDateStr: () => '2026-11-24' }
    });
    const message = await handleRanking();
    assert.match(message, /🥇 익명 학생 /);
    assert.doesNotMatch(message, /정숨김/);
});

// ── 이름표는 fail-closed ──
// 회원 문서를 못 읽으면 이름을 숨겼는지 모른다. 예전에는 한 문서만 실패해도 모든 회원이 '숨김 아님'이 되어
// 매핑의 카톡 닉네임·계정 메일·숨기기 전 기록의 이름이 단톡방 순위와 베스트에 나갔다.
// 아래는 진짜 appFirebase 를 가짜 Firestore 로 돌린다. firebase-admin 과 키 파일을 모두 가짜로 두어 운영 키를 읽지 않는다.
const FAKE_APP_KEY = { fake: true };

function loadAppFirebaseWithDb(db) {
    const target = require.resolve(path.join(__dirname, '..', 'modules', 'appFirebase.js'));
    const replaced = new Map();
    const replace = (resolved, exports) => {
        replaced.set(resolved, require.cache[resolved]);
        require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    };
    const certArgs = [];
    replace(require.resolve('firebase-admin'), {
        initializeApp: () => ({ firestore: () => db }),
        credential: { cert: (key) => { certArgs.push(key); return {}; } }
    });
    try {
        replace(require.resolve(path.join(__dirname, '..', 'appServiceAccountKey.json')), FAKE_APP_KEY);
    } catch (_) {
        // 키 파일이 없는 곳에서는 아래 환경 변수로 간다.
    }
    const originalKey = process.env.APP_FIREBASE_KEY;
    process.env.APP_FIREBASE_KEY = JSON.stringify(FAKE_APP_KEY);
    delete require.cache[target];

    return {
        appFirebase: require(target),
        certArgs,
        restore() {
            delete require.cache[target];
            for (const [resolved, original] of replaced.entries()) {
                if (original) require.cache[resolved] = original;
                else delete require.cache[resolved];
            }
            if (originalKey === undefined) delete process.env.APP_FIREBASE_KEY;
            else process.env.APP_FIREBASE_KEY = originalKey;
        }
    };
}

// failingUids: 회원 문서 읽기가 실패하는 uid 목록, 또는 'all'.
function createLeaderboardDb({ logs, profiles = {}, failingUids = [] }) {
    const query = (docs) => {
        const self = { where: () => self, orderBy: () => self, select: () => self, get: async () => ({ docs }) };
        return self;
    };
    return {
        collection(name) {
            if (name === 'daily_logs') return query(logs.map((log, index) => ({ id: `log-${index}`, data: () => log })));
            if (name === 'account_holds') return query([]);
            if (name === 'users') {
                return {
                    where: () => query([]), // 병원 회원 목록: 없음
                    doc: (uid) => ({
                        get: async () => {
                            if (failingUids === 'all' || failingUids.includes(uid)) throw new Error('DEADLINE_EXCEEDED');
                            const data = profiles[uid];
                            return { id: uid, exists: Boolean(data), data: () => data };
                        }
                    })
                };
            }
            throw new Error(`unexpected collection ${name}`);
        }
    };
}

function loadLabelsWith(appFirebase, mappings = {}) {
    return loadWithMocks(path.join(__dirname, '..', 'modules', 'leaderboardLabels.js'), {
        './appFirebase': appFirebase,
        './userMapping': { getAllMappings: async () => mappings }
    });
}

const POINTS = { diet: true, dietPoints: 10 };

// 숨긴 이름이 새어 나갈 수 있는 곳: 회원 문서의 이름, 매핑의 카톡 닉네임·메일, 숨기기 전 기록의 userName.
const UNREAD_MEMBER = {
    profile: { customDisplayName: '앱실명', settings: { shareSettings: { hideIdentity: true } } },
    mapping: { googleUid: 'unread-uid', displayName: '카톡닉', googleEmail: 'secret.mail@example.com' },
    logs: [
        { userId: 'unread-uid', date: '2026-11-23', userName: '옛실명', awardedPoints: POINTS },
        { userId: 'unread-uid', date: '2026-11-24', userName: '', awardedPoints: POINTS },
        { userId: 'unread-uid', date: '2026-11-25', userName: '', awardedPoints: POINTS }
    ]
};
const MAIL_ONLY_MEMBER = {
    mapping: { googleUid: 'mail-uid', googleEmail: 'private.person@example.com' },
    logs: [{ userId: 'mail-uid', date: '2026-11-24', awardedPoints: POINTS }]
};
const LEAK_PATTERN = /앱실명|카톡닉|옛실명|계정 |secret\.mail|private\.person/;

test('getUserProfilesByIds 는 회원 문서를 하나씩 읽고, 못 읽은 uid 를 문서 없음과 따로 돌려준다', async (t) => {
    const { appFirebase, certArgs, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [],
        profiles: { 'ok-uid': { customDisplayName: '박기록' } },
        failingUids: ['unread-uid']
    }));
    t.after(restore);

    const { profiles, failedUids } = await appFirebase.getUserProfilesByIds(['ok-uid', 'unread-uid', 'gone-uid', 'ok-uid', ' ']);
    // 가짜 키만 쓰였는지 본다(실패해도 키 내용은 찍지 않는다).
    assert.equal(certArgs.length, 1);
    assert.equal(certArgs[0]?.fake, true);
    assert.deepEqual(Object.keys(profiles), ['ok-uid']);
    assert.equal(profiles['ok-uid'].customDisplayName, '박기록');
    // 문서가 없는 회원(gone-uid)은 못 읽은 회원과 다르다.
    assert.deepEqual([...failedUids], ['unread-uid']);
});

test('!순위: 회원 문서 하나를 못 읽으면 그 회원만 「익명 학생」, 나머지는 이름 그대로', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [
            ...UNREAD_MEMBER.logs,
            { userId: 'ok-uid', date: '2026-11-23', userName: '', awardedPoints: POINTS }
        ],
        profiles: { 'unread-uid': UNREAD_MEMBER.profile, 'ok-uid': { customDisplayName: '박기록' } },
        failingUids: ['unread-uid']
    }));
    t.after(restore);

    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': appFirebase,
        '../modules/leaderboardLabels': loadLabelsWith(appFirebase, { one: UNREAD_MEMBER.mapping })
    });
    const message = await handleRanking();
    assert.match(message, /🥇 익명 학생 /);
    assert.match(message, /🥈 박기록 /);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

test('주간 베스트: 회원 문서를 모두 못 읽으면 이름·카톡 닉네임·계정 메일이 하나도 나가지 않는다', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [...UNREAD_MEMBER.logs, ...MAIL_ONLY_MEMBER.logs],
        profiles: { 'unread-uid': UNREAD_MEMBER.profile },
        failingUids: 'all'
    }));
    t.after(restore);

    const { handleBestRecords } = loadWithMocks(path.join(__dirname, '..', 'commands', 'bestRecords.js'), {
        '../modules/appFirebase': appFirebase,
        '../modules/leaderboardLabels': loadLabelsWith(appFirebase, {
            one: UNREAD_MEMBER.mapping,
            two: MAIL_ONLY_MEMBER.mapping
        })
    });
    const message = await handleBestRecords('week', { now: new Date('2026-11-30T08:00:00+09:00') });
    assert.match(message, /🥇 익명 학생 - 3점/);
    assert.match(message, /🥈 익명 학생 - 1점/);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

test('회원 문서 조회 자체가 던지면 모두 「익명 학생」', async () => {
    const { loadLeaderboardLabels } = loadWithMocks(path.join(__dirname, '..', 'modules', 'leaderboardLabels.js'), {
        './appFirebase': { getUserProfilesByIds: async () => { throw new Error('UNAVAILABLE'); } },
        './userMapping': { getAllMappings: async () => ({ one: UNREAD_MEMBER.mapping, two: MAIL_ONLY_MEMBER.mapping }) }
    });
    const labels = await loadLeaderboardLabels([
        { uid: 'unread-uid', displayName: '옛실명' },
        { uid: 'mail-uid', email: 'private.person@example.com' }
    ]);
    assert.deepEqual(labels, { 'unread-uid': '익명 학생', 'mail-uid': '익명 학생' });
});

// 회원 단위 설정(v607)이 없는 회원은 최신 기록의 이름 숨김을 따른다. 회원 설정이 있으면 기록의 플래그는 보지 않는다.
test('회원 설정이 없으면 최신 기록이 정하고, 회원 설정은 기록의 플래그로 뒤집히지 않는다', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [
            // 최신 기록이 먼저 와도 날짜로 고른다(주간 순위의 'in' 조회는 순서가 없다).
            { userId: 'record-hidden-uid', date: '2026-11-27', userName: '', shareSettings: { hideIdentity: true }, awardedPoints: POINTS },
            { userId: 'record-hidden-uid', date: '2026-11-24', userName: '예전이름', shareSettings: {}, awardedPoints: POINTS },
            { userId: 'shown-uid', date: '2026-11-24', userName: '한보임', shareSettings: { hideIdentity: true }, awardedPoints: POINTS },
            { userId: 'shown-uid', date: '2026-11-25', userName: '한보임', shareSettings: { hideIdentity: true }, awardedPoints: POINTS },
            { userId: 'latest-shown-uid', date: '2026-11-24', userName: '', shareSettings: { hideIdentity: true }, awardedPoints: POINTS },
            { userId: 'latest-shown-uid', date: '2026-11-26', userName: '최근공개', shareSettings: {}, awardedPoints: POINTS }
        ],
        profiles: {
            'record-hidden-uid': { customDisplayName: '앱숨김', globalBadges: { globe: {} }, displayBadge: 'globe', displayBadgeEmoji: '🌍' },
            'shown-uid': { customDisplayName: '한보임', settings: { shareSettings: { hideIdentity: false } } },
            'latest-shown-uid': { customDisplayName: '최근공개' }
        }
    }));
    t.after(restore);

    const leaderboard = await appFirebase.getLeaderboardByDateRange('2026-11-23', '2026-11-29');
    const flags = Object.fromEntries(leaderboard.map((entry) => [entry.uid, entry.latestRecordHidesIdentity]));
    assert.deepEqual(flags, { 'record-hidden-uid': true, 'shown-uid': true, 'latest-shown-uid': false });

    const { handleBestRecords } = loadWithMocks(path.join(__dirname, '..', 'commands', 'bestRecords.js'), {
        '../modules/appFirebase': appFirebase,
        '../modules/leaderboardLabels': loadLabelsWith(appFirebase, {
            one: { googleUid: 'record-hidden-uid', displayName: '카톡숨김' }
        })
    });
    const message = await handleBestRecords('week', { now: new Date('2026-11-30T08:00:00+09:00') });
    assert.match(message, /익명 학생 - 2점/);
    assert.doesNotMatch(message, /앱숨김|예전이름|카톡숨김|🌍/);
    assert.match(message, /한보임 - 2점/);
    assert.match(message, /최근공개 - 2점/);
});

// !내습관 은 본인에게 답한다. 회원 문서를 못 읽어도 보낸 사람의 대화명(방에 이미 보이는 이름)은 그대로 쓴다.
function loadMyHabitsWithLabels({ getUserProfilesByIds, record, records = [record] }) {
    const { normalizeShareSettings, resolveEffectiveShareSettings, hidesInSharedRoom } = require('../modules/appFirebase');
    const labels = loadWithMocks(path.join(__dirname, '..', 'modules', 'leaderboardLabels.js'), {
        './appFirebase': { getUserProfilesByIds },
        './userMapping': { getAllMappings: async () => ({ one: { ...UNREAD_MEMBER.mapping, googleUid: 'app-user-1' } }) }
    });
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'myHabits.js'), {
        '../modules/appFirebase': {
            getUserRecords: async () => records,
            getUserProfile: async () => { throw new Error('UNAVAILABLE'); },
            normalizeShareSettings,
            resolveEffectiveShareSettings,
            hidesInSharedRoom
        },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'app-user-1', googleEmail: 'secret.mail@example.com' }),
            getDisplayName: () => '김해빛'
        },
        '../modules/leaderboardLabels': labels
    }).handleMyHabits;
}

test('!내습관: 회원 문서를 못 읽어도 보낸 사람의 대화명은 그대로 쓴다', async () => {
    const handleMyHabits = loadMyHabitsWithLabels({
        getUserProfilesByIds: async (uids) => ({ profiles: {}, failedUids: new Set(uids) }),
        record: { date: '2026-12-03', diet: { breakfastUrl: 'https://example.com/b.jpg' }, shareSettings: {} }
    });
    const message = await handleMyHabits({ displayName: '김해빛' }, { sharedRoom: true, todayStr: '2026-12-03' });
    assert.match(message, /^김해빛님의 습관 현황/);
    assert.doesNotMatch(message, /익명 학생/);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

test('!내습관: 회원 설정이 없고 최신 기록이 이름을 숨겼으면 앱 이름 대신 「익명 학생」', async () => {
    const handleMyHabits = loadMyHabitsWithLabels({
        getUserProfilesByIds: async () => ({ profiles: { 'app-user-1': { customDisplayName: '앱실명' } }, failedUids: new Set() }),
        record: { date: '2026-12-03', diet: { breakfastUrl: 'https://example.com/b.jpg' }, shareSettings: { hideIdentity: true } }
    });
    const message = await handleMyHabits({ displayName: '김해빛' }, { sharedRoom: true, todayStr: '2026-12-03' });
    assert.match(message, /^익명 학생님의 습관 현황/);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

// Health Connect 걸음·체중 자동 저장은 shareSettings 없이 그날 문서를 쓴다(habitschool js/app-core.js).
// 회원 설정이 없는 회원은 최신 기록의 이름 숨김을 따르는데, 그 문서가 '최신 기록'이 되어 어제 숨긴
// 이름을 '숨김 아님'으로 되돌리면 안 된다.
const NAME_HIDDEN_YESTERDAY = { userId: 'app-user-1', date: '2026-12-02', userName: '', shareSettings: { hideIdentity: true }, awardedPoints: POINTS };
const STEPS_AUTOSAVE_TODAY = { userId: 'app-user-1', date: '2026-12-03', steps: { count: 2000 } };
const NO_ACCOUNT_SETTINGS = { customDisplayName: '앱실명' };

test('!순위: 오늘 자동 저장된 걸음 문서가 어제 숨긴 이름을 되살리지 않는다', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [STEPS_AUTOSAVE_TODAY, NAME_HIDDEN_YESTERDAY],
        profiles: { 'app-user-1': NO_ACCOUNT_SETTINGS }
    }));
    t.after(restore);

    const leaderboard = await appFirebase.getWeeklyLeaderboard();
    assert.equal(leaderboard[0].latestRecordHidesIdentity, true);

    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': appFirebase,
        '../modules/leaderboardLabels': loadLabelsWith(appFirebase, { one: { ...UNREAD_MEMBER.mapping, googleUid: 'app-user-1' } })
    });
    const message = await handleRanking();
    assert.match(message, /🥇 익명 학생 /);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

test('!내습관: 오늘 자동 저장된 걸음 문서가 어제 숨긴 이름을 되살리지 않는다', async () => {
    const handleMyHabits = loadMyHabitsWithLabels({
        getUserProfilesByIds: async () => ({ profiles: { 'app-user-1': NO_ACCOUNT_SETTINGS }, failedUids: new Set() }),
        records: [NAME_HIDDEN_YESTERDAY, STEPS_AUTOSAVE_TODAY]
    });
    const message = await handleMyHabits({ displayName: '김해빛' }, { sharedRoom: true, todayStr: '2026-12-03' });
    assert.match(message, /^익명 학생님의 습관 현황/);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

// 회원 문서가 없다: 앱은 30일 보관(탈퇴 유예) 중인 회원의 users/{uid} 를 account_holds 로 옮긴다
// (habitschool functions/account-deletion.js). 이름을 숨겼는지 모르니 못 읽은 것과 같게 다룬다.
test('!순위: 회원 문서가 없는 회원은 배지·매핑 닉네임·옛 기록의 이름 없이 「익명 학생」', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithDb(createLeaderboardDb({
        logs: [
            ...UNREAD_MEMBER.logs.map((log) => ({ ...log, shareSettings: {} })),
            { userId: 'ok-uid', date: '2026-11-23', userName: '', awardedPoints: POINTS }
        ],
        profiles: { 'ok-uid': { customDisplayName: '박기록' } }
    }));
    t.after(restore);

    const { handleRanking } = loadWithMocks(path.join(__dirname, '..', 'commands', 'ranking.js'), {
        '../modules/appFirebase': appFirebase,
        '../modules/leaderboardLabels': loadLabelsWith(appFirebase, { one: UNREAD_MEMBER.mapping })
    });
    const message = await handleRanking();
    assert.match(message, /🥇 익명 학생 /);
    assert.match(message, /🥈 박기록 /);
    assert.doesNotMatch(message, LEAK_PATTERN);
});

test('!내습관: 회원 문서가 없으면 앱 이름이 아니라 보낸 사람의 대화명을 쓴다', async () => {
    const handleMyHabits = loadMyHabitsWithLabels({
        getUserProfilesByIds: async () => ({ profiles: {}, failedUids: new Set() }),
        record: { date: '2026-12-03', diet: { breakfastUrl: 'https://example.com/b.jpg' }, shareSettings: {} }
    });
    const message = await handleMyHabits({ displayName: '김해빛' }, { sharedRoom: true, todayStr: '2026-12-03' });
    assert.match(message, /^김해빛님의 습관 현황/);
    assert.doesNotMatch(message, /익명 학생/);
    assert.doesNotMatch(message, LEAK_PATTERN);
});
