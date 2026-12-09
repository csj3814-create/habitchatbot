const test = require('node:test');
const assert = require('node:assert/strict');

const {
    purgeUnlinkedChatData,
    purgeDeletedAccountLinks,
    createRetentionRunner,
    latestRecordTimestamp
} = require('../modules/retention');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-08-15T00:00:00.000Z').getTime();

function daysAgo(days) {
    return new Date(NOW - days * DAY_MS).toISOString();
}

/**
 * Minimal Realtime DB stand-in: `ref(path).once('value')` reads and
 * `ref(path).remove()` deletes, recording every removed path.
 * 실제 스냅샷처럼 읽은 때의 복사본을 돌려준다(나중에 state 가 바뀌어도 그대로다).
 */
function createFakeDb(data) {
    const removed = [];
    const state = JSON.parse(JSON.stringify(data));

    function read(path) {
        return path.split('/').reduce((node, segment) => (node ? node[segment] : undefined), state);
    }

    return {
        removed,
        state,
        ref(path) {
            return {
                async once() {
                    const value = read(path);
                    const copy = value === undefined ? null : JSON.parse(JSON.stringify(value));
                    return { val: () => copy };
                },
                async remove() {
                    removed.push(path);
                    const segments = path.split('/');
                    const last = segments.pop();
                    const parent = read(segments.join('/'));
                    if (parent) delete parent[last];
                }
            };
        }
    };
}

test('latestRecordTimestamp finds the newest record and tolerates junk', () => {
    assert.equal(
        latestRecordTimestamp({ records: { a: { timestamp: daysAgo(40) }, b: { timestamp: daysAgo(5) } } }),
        new Date(daysAgo(5)).getTime()
    );
    assert.ok(Number.isNaN(latestRecordTimestamp({})));
    assert.ok(Number.isNaN(latestRecordTimestamp({ records: {} })));
    assert.ok(Number.isNaN(latestRecordTimestamp({ records: { a: { timestamp: 'not-a-date' } } })));
});

test('purge deletes unlinked messengerbot data older than the retention window', async () => {
    const db = createFakeDb({
        users: {
            'messengerbot:오래된사람': { records: { '1': { timestamp: daysAgo(45) } } }
        },
        user_mappings: {},
        chatbot_connect_tokens: {}
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(db.removed, ['users/messengerbot:오래된사람']);
    assert.equal(summary.deletedUsers, 1);
    assert.equal(summary.scanned, 1);
});

test('purge keeps unlinked data that is still inside the retention window', async () => {
    const db = createFakeDb({
        users: {
            'messengerbot:최근사람': { records: { '1': { timestamp: daysAgo(29) } } }
        },
        user_mappings: {},
        chatbot_connect_tokens: {}
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(db.removed, []);
    assert.equal(summary.deletedUsers, 0);
});

test('purge never deletes data belonging to a linked account, however old', async () => {
    const db = createFakeDb({
        users: {
            'messengerbot:연결된사람': { records: { '1': { timestamp: daysAgo(400) } } }
        },
        user_mappings: {
            'messengerbot:연결된사람': { googleUid: 'uid-1' }
        },
        chatbot_connect_tokens: {}
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(db.removed, []);
    assert.equal(summary.deletedUsers, 0);
});

test('purge ignores keys that are not messengerbot identities', async () => {
    const db = createFakeDb({
        users: {
            'kakao_user_abc': { records: { '1': { timestamp: daysAgo(400) } } },
            'legacy-name': { records: { '1': { timestamp: daysAgo(400) } } }
        },
        user_mappings: {},
        chatbot_connect_tokens: {}
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(db.removed, []);
    assert.equal(summary.scanned, 0);
});

test('purge removes nodes with no usable timestamp rather than keeping them forever', async () => {
    const db = createFakeDb({
        users: {
            'messengerbot:빈노드': {},
            'messengerbot:깨진값': { records: { '1': { timestamp: 'not-a-date' } } }
        },
        user_mappings: {},
        chatbot_connect_tokens: {}
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.equal(summary.deletedUsers, 2);
});

test('purge clears expired connect tokens and keeps live ones', async () => {
    const db = createFakeDb({
        users: {},
        user_mappings: {},
        chatbot_connect_tokens: {
            expiredToken: { expiresAt: daysAgo(1) },
            brokenToken: { expiresAt: 'not-a-date' },
            liveToken: { expiresAt: new Date(NOW + 5 * 60 * 1000).toISOString() }
        }
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.equal(summary.deletedTokens, 2);
    assert.ok(db.removed.includes('chatbot_connect_tokens/expiredToken'));
    assert.ok(db.removed.includes('chatbot_connect_tokens/brokenToken'));
    assert.ok(!db.removed.includes('chatbot_connect_tokens/liveToken'));
});

test('purge drains leftover share card tokens from the retired renderer', async () => {
    // `!공유` no longer renders an image, so nothing creates these any more.
    // The ones already in the database still need to age out.
    const db = createFakeDb({
        users: {},
        user_mappings: {},
        chatbot_connect_tokens: {},
        share_card_tokens: {
            oldCard: { expiresAt: daysAgo(1), googleUid: 'uid-1' },
            liveCard: { expiresAt: new Date(NOW + 60 * 1000).toISOString(), googleUid: 'uid-2' }
        }
    });

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.equal(summary.deletedTokens, 1);
    assert.ok(db.removed.includes('share_card_tokens/oldCard'));
    assert.ok(!db.removed.includes('share_card_tokens/liveCard'));
});

test('purge tolerates a database with none of the expected paths', async () => {
    const db = createFakeDb({});

    const summary = await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(summary, { scanned: 0, deletedUsers: 0, deletedTokens: 0 });
});

test('purge leaves linked mappings and share tokens alone', async () => {
    // 탈퇴 회원 정리는 따로 하는 단계다. 이 정리는 연결 정보와 공유 링크를 건드리지 않는다.
    const db = createFakeDb({
        users: {},
        user_mappings: { 'messengerbot:연결된사람': { googleUid: 'uid-1' } },
        chatbot_connect_tokens: {},
        haebit_share_tokens: { shareToken: { googleUid: 'uid-1', recordDate: '2026-01-01' } }
    });

    await purgeUnlinkedChatData(db, { retentionDays: 30, now: NOW });

    assert.deepEqual(db.removed, []);
});

/**
 * 앱 Auth getUsers 흉내. `existingUids` 에 있는 uid 만 있다고 답하고, 받은 묶음을 `calls` 에 남긴다.
 * `failOnCall` 번째 호출은 실패한다.
 */
function createFakeGetUsers(existingUids, { failOnCall = 0 } = {}) {
    const existing = new Set(existingUids);
    const calls = [];

    async function getUsers(identifiers) {
        calls.push(identifiers);
        if (calls.length === failOnCall) {
            throw new Error('auth unavailable');
        }
        return {
            users: identifiers.filter(({ uid }) => existing.has(uid)).map(({ uid }) => ({ uid })),
            notFound: identifiers.filter(({ uid }) => !existing.has(uid))
        };
    }

    getUsers.calls = calls;
    return getUsers;
}

function mappingsFor(uids) {
    return Object.fromEntries(uids.map((uid) => [`messengerbot:${uid}`, { googleUid: uid }]));
}

function uidList(prefix, count) {
    return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

async function captureConsole(fn) {
    const lines = [];
    const original = { log: console.log, warn: console.warn, error: console.error };
    for (const method of Object.keys(original)) {
        console[method] = (...args) => lines.push(args.join(' '));
    }
    try {
        return { result: await fn(), lines };
    } finally {
        Object.assign(console, original);
    }
}

test('deleted-account cleanup removes the links and share tokens of uids missing from app Auth', async () => {
    const db = createFakeDb({
        users: { 'messengerbot:탈퇴한사람': { records: { '1': { timestamp: daysAgo(1) } } } },
        user_mappings: {
            'messengerbot:탈퇴한사람': { googleUid: 'gone-1', googleEmail: 'gone@example.com' },
            '탈퇴한사람': { googleUid: 'gone-1' },
            'messengerbot:남은사람': { googleUid: 'kept-1' },
            'messengerbot:uid없는옛연결': { googleEmail: 'old@example.com' }
        },
        chatbot_connect_tokens: { connectToken: { expiresAt: new Date(NOW + DAY_MS).toISOString() } },
        haebit_share_tokens: {
            goneToken: { googleUid: 'gone-1', recordDate: '2026-01-01' },
            tokenOnlyGone: { googleUid: 'gone-2', recordDate: '2026-01-01' },
            keptToken: { googleUid: 'kept-1', recordDate: '2026-01-01' }
        }
    });
    const getUsers = createFakeGetUsers(['kept-1']);

    const summary = await purgeDeletedAccountLinks(db, { getUsers });

    assert.deepEqual([...db.removed].sort(), [
        'haebit_share_tokens/goneToken',
        'haebit_share_tokens/tokenOnlyGone',
        'user_mappings/messengerbot:탈퇴한사람',
        'user_mappings/탈퇴한사람'
    ]);
    assert.deepEqual(summary, { queried: 3, notFound: 2, deletedMappings: 2, deletedShareTokens: 2, stopped: false });
    // 같은 uid 는 한 번만 묻는다.
    assert.equal(getUsers.calls.length, 1);
    assert.deepEqual(getUsers.calls[0].map(({ uid }) => uid).sort(), ['gone-1', 'gone-2', 'kept-1']);
    // 남은 회원, uid 없는 옛 연결, 채팅 기록, 연결 토큰은 그대로다.
    assert.ok(db.state.user_mappings['messengerbot:남은사람']);
    assert.ok(db.state.user_mappings['messengerbot:uid없는옛연결']);
    assert.ok(db.state.haebit_share_tokens.keptToken);
    assert.ok(db.state.users['messengerbot:탈퇴한사람']);
    assert.ok(db.state.chatbot_connect_tokens.connectToken);
});

test('deleted-account cleanup deletes nothing when an Auth lookup fails', async () => {
    // 두 번째 묶음에서 실패한다. 첫 묶음에서 찾은 없는 uid 도 지우지 않는다.
    const uids = uidList('kept', 150);
    const db = createFakeDb({
        user_mappings: { 'messengerbot:탈퇴한사람': { googleUid: 'gone-1' }, ...mappingsFor(uids) },
        haebit_share_tokens: { goneToken: { googleUid: 'gone-1' } }
    });
    const getUsers = createFakeGetUsers(uids, { failOnCall: 2 });

    await assert.rejects(purgeDeletedAccountLinks(db, { getUsers }), /auth unavailable/);

    assert.equal(getUsers.calls.length, 2);
    // 없는 uid 는 성공한 첫 묶음에 들어 있어야 이 검사가 뜻이 있다.
    assert.ok(getUsers.calls[0].some(({ uid }) => uid === 'gone-1'));
    assert.deepEqual(db.removed, []);
});

test('deleted-account cleanup stops when too many accounts look deleted', async () => {
    // 4건(3건 초과)이고 10명 중 40%(20% 초과): 자격 증명이 다른 프로젝트를 가리키는 경우 등.
    const kept = uidList('kept', 6);
    const gone = uidList('gone', 4);
    const db = createFakeDb({
        user_mappings: mappingsFor([...kept, ...gone]),
        haebit_share_tokens: { goneToken: { googleUid: 'gone-0' } }
    });

    const summary = await purgeDeletedAccountLinks(db, { getUsers: createFakeGetUsers(kept) });

    assert.deepEqual(db.removed, []);
    assert.deepEqual(summary, { queried: 10, notFound: 4, deletedMappings: 0, deletedShareTokens: 0, stopped: true });
});

test('deleted-account cleanup guard needs both more than 3 and more than 20 percent', async () => {
    // 3건뿐이면 비율이 커도 지운다.
    const fewGone = uidList('gone', 3);
    const fewDb = createFakeDb({ user_mappings: mappingsFor(fewGone) });
    const fewSummary = await purgeDeletedAccountLinks(fewDb, { getUsers: createFakeGetUsers([]) });
    assert.equal(fewSummary.stopped, false);
    assert.equal(fewSummary.deletedMappings, 3);

    // 4건이어도 25명 중 16%면 지운다.
    const kept = uidList('kept', 21);
    const gone = uidList('gone', 4);
    const lowRatioDb = createFakeDb({ user_mappings: mappingsFor([...kept, ...gone]) });
    const lowRatioSummary = await purgeDeletedAccountLinks(lowRatioDb, { getUsers: createFakeGetUsers(kept) });
    assert.equal(lowRatioSummary.stopped, false);
    assert.equal(lowRatioSummary.deletedMappings, 4);
    assert.deepEqual([...lowRatioDb.removed].sort(), gone.map((uid) => `user_mappings/messengerbot:${uid}`).sort());

    // 20명 중 4건은 딱 20%다. 20%를 넘어야 멈추므로 지운다.
    const boundaryKept = uidList('kept', 16);
    const boundaryDb = createFakeDb({ user_mappings: mappingsFor([...boundaryKept, ...gone]) });
    const boundarySummary = await purgeDeletedAccountLinks(boundaryDb, { getUsers: createFakeGetUsers(boundaryKept) });
    assert.equal(boundarySummary.queried, 20);
    assert.equal(boundarySummary.stopped, false);
    assert.equal(boundarySummary.deletedMappings, 4);
});

test('deleted-account cleanup takes a higher floor so real withdrawals can be cleared after checking', async () => {
    // 12명 중 4명이 실제로 탈퇴하면 기본 기준(3건)으로는 매번 멈춘다.
    const kept = uidList('kept', 8);
    const gone = uidList('gone', 4);
    const data = {
        user_mappings: mappingsFor([...kept, ...gone]),
        haebit_share_tokens: { goneToken: { googleUid: 'gone-0' } }
    };

    const stoppedDb = createFakeDb(data);
    const stopped = await purgeDeletedAccountLinks(stoppedDb, { getUsers: createFakeGetUsers(kept) });
    assert.equal(stopped.stopped, true);
    assert.deepEqual(stoppedDb.removed, []);

    const raisedDb = createFakeDb(data);
    const raised = await purgeDeletedAccountLinks(raisedDb, { getUsers: createFakeGetUsers(kept), maxDeletedAccounts: 4 });
    assert.deepEqual(raised, { queried: 12, notFound: 4, deletedMappings: 4, deletedShareTokens: 1, stopped: false });

    // 올린 기준보다 많으면 여전히 멈춘다.
    const moreGone = uidList('gone', 5);
    const moreDb = createFakeDb({ user_mappings: mappingsFor([...kept, ...moreGone]) });
    const more = await purgeDeletedAccountLinks(moreDb, { getUsers: createFakeGetUsers(kept), maxDeletedAccounts: 4 });
    assert.equal(more.stopped, true);
    assert.deepEqual(moreDb.removed, []);

    // 잘못된 기준은 기본값 3으로 둔다. 기준이 사라져 한꺼번에 지우면 안 된다.
    for (const maxDeletedAccounts of [NaN, -1, 2.5, '10', null, Infinity]) {
        const invalidDb = createFakeDb(data);
        const invalid = await purgeDeletedAccountLinks(invalidDb, { getUsers: createFakeGetUsers(kept), maxDeletedAccounts });
        assert.equal(invalid.stopped, true, `maxDeletedAccounts=${String(maxDeletedAccounts)}`);
        assert.deepEqual(invalidDb.removed, []);
    }
});

test('deleted-account cleanup asks app Auth at most 100 uids at a time', async () => {
    const uids = uidList('kept', 250);
    const db = createFakeDb({ user_mappings: mappingsFor(uids) });
    const getUsers = createFakeGetUsers(uids);

    const summary = await purgeDeletedAccountLinks(db, { getUsers });

    assert.deepEqual(getUsers.calls.map((batch) => batch.length), [100, 100, 50]);
    assert.ok(getUsers.calls.flat().every((identifier) => Object.keys(identifier).join() === 'uid'));
    assert.deepEqual(getUsers.calls.flat().map(({ uid }) => uid).sort(), [...uids].sort());
    assert.equal(summary.queried, 250);
    assert.deepEqual(db.removed, []);
});

test('deleted-account cleanup neither asks about nor deletes entries without a valid uid', async () => {
    // 앱 Auth 가 받지 않는 uid(빈 값, 문자열 아님, 128자 초과) 하나 때문에 조회 전체가 실패하면 안 된다.
    const db = createFakeDb({
        user_mappings: {
            emptyUid: { googleUid: '' },
            numberUid: { googleUid: 123 },
            longUid: { googleUid: 'x'.repeat(129) },
            notAnObject: 'legacy-value'
        },
        haebit_share_tokens: { noUid: { recordDate: '2026-01-01' } }
    });
    const getUsers = createFakeGetUsers([]);

    const summary = await purgeDeletedAccountLinks(db, { getUsers });

    assert.equal(getUsers.calls.length, 0);
    assert.equal(summary.queried, 0);
    assert.deepEqual(db.removed, []);
});

test('deleted-account cleanup keeps a link that was moved to a new account during the lookup', async () => {
    const db = createFakeDb({
        user_mappings: { 'messengerbot:다시연결한사람': { googleUid: 'gone-1' } },
        haebit_share_tokens: { goneToken: { googleUid: 'gone-1' } }
    });
    const lookup = createFakeGetUsers([]);
    // 조회하는 사이에 탈퇴했던 회원이 새 계정으로 다시 연결한다.
    async function getUsers(identifiers) {
        db.state.user_mappings['messengerbot:다시연결한사람'] = { googleUid: 'new-1' };
        return lookup(identifiers);
    }

    const summary = await purgeDeletedAccountLinks(db, { getUsers });

    assert.deepEqual(db.removed, ['haebit_share_tokens/goneToken']);
    assert.deepEqual(db.state.user_mappings['messengerbot:다시연결한사람'], { googleUid: 'new-1' });
    assert.equal(summary.deletedMappings, 0);
});

test('retention runner skips the deleted-account step when the app Firebase is not configured', async () => {
    for (const options of [{}, { getAppAuth: () => null }]) {
        const db = createFakeDb({
            users: { 'messengerbot:오래된사람': { records: { '1': { timestamp: daysAgo(45) } } } },
            user_mappings: { 'messengerbot:탈퇴한사람': { googleUid: 'gone-1' } },
            haebit_share_tokens: { goneToken: { googleUid: 'gone-1' } }
        });

        const { result, lines } = await captureConsole(() => createRetentionRunner(db, options)());

        // 연결하지 않은 기록 정리는 그대로 돈다.
        assert.equal(result.deletedUsers, 1);
        assert.deepEqual(db.removed, ['users/messengerbot:오래된사람']);
        assert.ok(lines.some((line) => line.includes('not configured')));
    }
});

test('retention runner runs both steps and logs counts only', async () => {
    const db = createFakeDb({
        users: { 'messengerbot:오래된사람': { records: { '1': { timestamp: daysAgo(45) } } } },
        user_mappings: {
            'messengerbot:탈퇴한사람': { googleUid: 'gone-uid-1', googleEmail: 'gone@example.com' },
            'messengerbot:남은사람': { googleUid: 'kept-uid-1' }
        },
        haebit_share_tokens: { goneShareToken: { googleUid: 'gone-uid-1' } }
    });
    const appAuth = { getUsers: createFakeGetUsers(['kept-uid-1']) };

    const { result, lines } = await captureConsole(() => createRetentionRunner(db, { getAppAuth: () => appAuth })());

    assert.equal(result.deletedUsers, 1);
    assert.deepEqual([...db.removed].sort(), [
        'haebit_share_tokens/goneShareToken',
        'user_mappings/messengerbot:탈퇴한사람',
        'users/messengerbot:오래된사람'
    ]);
    const logText = lines.join('\n');
    assert.match(logText, /removed 1 chat links and 1 share tokens/);
    for (const secret of ['gone-uid-1', 'kept-uid-1', 'gone@example.com', '탈퇴한사람', '남은사람', 'goneShareToken']) {
        assert.ok(!logText.includes(secret), `log must not contain ${secret}`);
    }
});

test('retention runner survives an Auth failure and a stopped guard without deleting links', async () => {
    const kept = uidList('kept', 6);
    const gone = uidList('gone', 4);

    const failingDb = createFakeDb({ user_mappings: mappingsFor(['gone-0']) });
    const failingAuth = { getUsers: createFakeGetUsers([], { failOnCall: 1 }) };
    const failed = await captureConsole(() => createRetentionRunner(failingDb, { getAppAuth: () => failingAuth })());
    assert.deepEqual(failed.result, { scanned: 0, deletedUsers: 0, deletedTokens: 0 });
    assert.deepEqual(failingDb.removed, []);
    assert.ok(failed.lines.some((line) => line.includes('cleanup failed')));

    const guardedDb = createFakeDb({ user_mappings: mappingsFor([...kept, ...gone]) });
    const guardedAuth = { getUsers: createFakeGetUsers(kept) };
    const guarded = await captureConsole(() => createRetentionRunner(guardedDb, { getAppAuth: () => guardedAuth })());
    assert.deepEqual(guardedDb.removed, []);
    assert.ok(guarded.lines.some((line) => line.includes('4 of 10')));
    assert.ok(!guarded.lines.join('\n').includes('gone-0'));
});

test('retention runner still cleans deleted-account links when the chat record purge fails', async () => {
    const db = createFakeDb({
        user_mappings: { 'messengerbot:탈퇴한사람': { googleUid: 'gone-1' } },
        haebit_share_tokens: { goneToken: { googleUid: 'gone-1' } }
    });
    const ref = db.ref;
    db.ref = (path) => (path === 'users'
        ? { once: async () => { throw new Error('rtdb unavailable'); } }
        : ref(path));
    const appAuth = { getUsers: createFakeGetUsers([]) };

    const { result, lines } = await captureConsole(() => createRetentionRunner(db, { getAppAuth: () => appAuth })());

    assert.equal(result, null);
    assert.ok(lines.some((line) => line.includes('Purge failed')));
    assert.deepEqual([...db.removed].sort(), ['haebit_share_tokens/goneToken', 'user_mappings/messengerbot:탈퇴한사람']);
});

test('retention runner still purges old chat records when the deleted-account cleanup fails', async () => {
    // 위 테스트의 반대 방향: Auth 조회가 실패하거나 앱 Firebase 를 못 열어도 연결하지 않은 기록 정리는 지운다.
    const failingAppAuths = [
        () => ({ getUsers: createFakeGetUsers([], { failOnCall: 1 }) }),
        () => { throw new Error('app firebase unavailable'); }
    ];

    for (const getAppAuth of failingAppAuths) {
        const db = createFakeDb({
            users: { 'messengerbot:오래된사람': { records: { '1': { timestamp: daysAgo(45) } } } },
            user_mappings: { 'messengerbot:탈퇴한사람': { googleUid: 'gone-1' } },
            chatbot_connect_tokens: { expiredToken: { expiresAt: daysAgo(1) } },
            haebit_share_tokens: { goneToken: { googleUid: 'gone-1' } }
        });

        const { result, lines } = await captureConsole(() => createRetentionRunner(db, { getAppAuth })());

        assert.equal(result.deletedUsers, 1);
        assert.equal(result.deletedTokens, 1);
        assert.deepEqual([...db.removed].sort(), ['chatbot_connect_tokens/expiredToken', 'users/messengerbot:오래된사람']);
        assert.ok(db.state.user_mappings['messengerbot:탈퇴한사람']);
        assert.ok(db.state.haebit_share_tokens.goneToken);
        assert.ok(lines.some((line) => line.includes('cleanup failed')));
    }
});

test('retention runner passes the configured floor and its warning names both causes and the env var', async () => {
    const kept = uidList('kept', 8);
    const gone = uidList('gone', 4);
    const data = { user_mappings: mappingsFor([...kept, ...gone]) };

    const stoppedDb = createFakeDb(data);
    const stoppedAuth = { getUsers: createFakeGetUsers(kept) };
    const stopped = await captureConsole(() => createRetentionRunner(stoppedDb, { getAppAuth: () => stoppedAuth })());
    assert.deepEqual(stoppedDb.removed, []);
    const warning = stopped.lines.find((line) => line.includes('4 of 12'));
    assert.ok(warning, 'stopped run must warn with counts');
    assert.match(warning, /more than 3 and 20%/);
    assert.match(warning, /really deleted their app accounts/);
    assert.match(warning, /another Firebase project/);
    assert.match(warning, /set RETENTION_MAX_DELETED_ACCOUNTS to 4 for one run, then set it back/);

    const raisedDb = createFakeDb(data);
    const raisedAuth = { getUsers: createFakeGetUsers(kept) };
    const raised = await captureConsole(() => createRetentionRunner(raisedDb, {
        getAppAuth: () => raisedAuth,
        maxDeletedAccounts: 4
    })());
    assert.deepEqual([...raisedDb.removed].sort(), gone.map((uid) => `user_mappings/messengerbot:${uid}`).sort());
    assert.match(raised.lines.join('\n'), /removed 4 chat links and 0 share tokens/);

    // 로그는 건수만 남긴다.
    const logText = [...stopped.lines, ...raised.lines].join('\n');
    for (const uid of [...kept, ...gone]) {
        assert.ok(!logText.includes(uid), `log must not contain ${uid}`);
    }
});

test('RETENTION_MAX_DELETED_ACCOUNTS is read from the environment and falls back to 3', () => {
    const configPath = require.resolve('../config');
    const originalEnv = process.env.RETENTION_MAX_DELETED_ACCOUNTS;
    const originalCache = require.cache[configPath];

    function load(value) {
        if (value === undefined) delete process.env.RETENTION_MAX_DELETED_ACCOUNTS;
        else process.env.RETENTION_MAX_DELETED_ACCOUNTS = value;
        delete require.cache[configPath];
        return require('../config').RETENTION_MAX_DELETED_ACCOUNTS;
    }

    try {
        assert.equal(load(undefined), 3);
        assert.equal(load('6'), 6);
        assert.equal(load('0'), 0);
        assert.equal(load(''), 3);
        assert.equal(load('abc'), 3);
        assert.equal(load('-1'), 3);
    } finally {
        if (originalEnv === undefined) delete process.env.RETENTION_MAX_DELETED_ACCOUNTS;
        else process.env.RETENTION_MAX_DELETED_ACCOUNTS = originalEnv;
        delete require.cache[configPath];
        if (originalCache) require.cache[configPath] = originalCache;
    }
});
