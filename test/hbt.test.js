// !HBT — 숫자는 앱 서버 코드 기준(habitschool functions/runtime.js, 2026-11-25).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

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

function loadHbt({ mapping = null, profile = null, rate = { weekId: '2026-W48', rate: 4, phase: 1 } } = {}) {
    return loadWithMocks(path.join(__dirname, '..', 'commands', 'hbt.js'), {
        '../modules/appFirebase': {
            getUserProfile: async () => profile,
            getLatestMiningRate: async () => rate
        },
        '../modules/userMapping': {
            getMapping: async () => mapping,
            getDisplayName: (user) => user.displayName
        }
    });
}

// 카카오는 약 500자에서 「전체보기」로 접는다(routes/messengerbot.js KAKAO_REPLY_MAX_LENGTH 480).
const KAKAO_FOLD = 480;

test('!HBT, !hbt, !토큰 and !해빛토큰 all open the HBT reply', () => {
    const { isHbtCommand } = loadHbt();
    for (const text of ['HBT', 'hbt', 'Hbt', '토큰', '해빛토큰']) {
        assert.equal(isHbtCommand(text), true, text);
    }
    assert.equal(isHbtCommand('hbt 전환'), false);
    assert.equal(isHbtCommand('순위'), false);
});

test('an unlinked member gets the guide with the current rate and a link nudge', async () => {
    const { handleHbt } = loadHbt();
    const reply = await handleHbt({ displayName: '김해빛' });

    assert.match(reply, /HBT는 해빛스쿨 기록으로 모은 포인트를 바꿔 받는/);
    assert.match(reply, /100P부터 100P 단위/);
    assert.match(reply, /현재 전환 비율: 100P → 400 HBT/);
    assert.match(reply, /3일 미니\(예치 없음\), 7일 위클리\(50~5,000 HBT\), 30일 마스터\(100~10,000 HBT\)/);
    assert.match(reply, /예치금 절반이 소각/);
    assert.match(reply, /플레이 스토어 앱에서는 HBT가 보이지 않아요/);
    assert.match(reply, /!연결 하면/);
    assert.doesNotMatch(reply, /가격|시세|투자|수익/);
    assert.ok(reply.length <= KAKAO_FOLD, `guide is ${reply.length} chars`);
});

test('without a readable rate the guide just leaves that line out', async () => {
    const { handleHbt } = loadHbt({ rate: null });
    const reply = await handleHbt({ displayName: '김해빛' });
    assert.doesNotMatch(reply, /전환 비율/);
    assert.match(reply, /100P부터 100P 단위/);
});

test('a linked member sees points, HBT received so far and active challenges, not a wallet balance', async () => {
    const { handleHbt } = loadHbt({
        mapping: { googleUid: 'uid-1' },
        profile: {
            coins: 12345,
            totalHbtEarned: 8000,
            walletAddress: '0xabc',
            activeChallenges: {
                mini: {},
                weekly: { challengeId: 'c1', totalDays: 7, completedDays: 3, endDate: '2026-11-30', hbtStaked: 500, status: 'ongoing' },
                master: { challengeId: 'c2', totalDays: 30, completedDays: 30, endDate: '2026-11-24', hbtStaked: 1000, status: 'claimable' }
            }
        }
    });
    const reply = await handleHbt({ displayName: '김해빛' });

    assert.match(reply, /💰 김해빛님의 HBT/);
    assert.match(reply, /포인트: 12,345P/);
    assert.match(reply, /지금까지 받은 HBT: 8,000 HBT/);
    assert.match(reply, /· 7일 위클리 3\/7일 · 11\/30까지 · 예치 500 HBT/);
    assert.match(reply, /· 30일 마스터 30\/30일 · 정산을 기다려요 · 예치 1,000 HBT/);
    assert.doesNotMatch(reply, /3일 미니/);
    assert.doesNotMatch(reply, /0xabc/);
    assert.match(reply, /현재 전환 비율: 100P → 400 HBT/);
    assert.ok(reply.length <= KAKAO_FOLD, `reply is ${reply.length} chars`);
});

test('a linked member without a challenge is told there is none', async () => {
    const { handleHbt } = loadHbt({ mapping: { googleUid: 'uid-1' }, profile: { coins: 0 } });
    const reply = await handleHbt({ displayName: '김해빛' });
    assert.match(reply, /진행 중 예치 챌린지: 없음/);
    assert.match(reply, /지금까지 받은 HBT: 0 HBT/);
});

// ── 비율은 체인에 반영된 값만 ──
// 앱은 온체인 반영에 실패한 주에도 목표 newRate 를 chain_error 로 남긴다(habitschool functions/runtime.js
// saveRateHistory). 문서 모양은 그 함수가 쓰는 칸 그대로다. 위 테스트들은 getLatestMiningRate 를 통째로
// 목으로 쓰므로, 고르는 규칙은 진짜 appFirebase 의 순수 함수로 확인한다.
const { pickEffectiveMiningRate } = require('../modules/appFirebase');

test('a week whose rate change failed on chain shows the rate that run read from the chain', () => {
    const picked = pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'chain_error', newRate: 0.5, previousRate: 0.4, txHash: null, phase: 1 },
        { weekId: '2026-W48', status: 'success', newRate: 0.4, previousRate: 0.3, txHash: '0xaaa', phase: 1 }
    ]);
    assert.deepEqual(picked, { weekId: '2026-W49', rate: 0.4, phase: 1 });
});

test('a failure before the chain was read falls back to the last applied rate', () => {
    // saveRateDecisionFailure 는 체인을 읽기 전에 실패하면 previousRate 를 null 로 남긴다.
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'chain_error', newRate: 0.5, previousRate: null },
        { weekId: '2026-W48', status: 'success', newRate: 0.4, previousRate: 0.3, txHash: '0xaaa' }
    ]).rate, 0.4);
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'error', previousRate: null },
        { weekId: '2026-W48', status: 'success', newRate: 0.4, txHash: '0xaaa' }
    ]).rate, 0.4);
    // 체인을 읽은 뒤의 실패는 그때 읽은 값.
    assert.equal(pickEffectiveMiningRate([{ weekId: '2026-W49', status: 'error', previousRate: 0.35 }]).rate, 0.35);
});

test('a manual run counts only when it has a transaction hash', () => {
    // 수동 실행은 이분 탐색이 끝까지 실패해도 txHash 없이 'manual' 로 남는다.
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'manual', newRate: 0.6, previousRate: 0.3, txHash: null }
    ]).rate, 0.3);
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'manual', newRate: 0.6, previousRate: 0.3, txHash: '0xbbb' }
    ]).rate, 0.6);
});

test('a run still evaluating is skipped, unchanged weeks and old records use newRate', () => {
    // evaluating 문서에는 같은 주 지난 실행의 newRate 가 merge 로 남아 있을 수 있다.
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'evaluating', newRate: 9 },
        { weekId: '2026-W48', status: 'no_change', newRate: 0.4, previousRate: 0.4 }
    ]).rate, 0.4);
    // 운영 24건은 모두 이 모양이다: no_change, 4 → 4.
    assert.equal(pickEffectiveMiningRate([{ weekId: '2026-W49', status: 'no_change', newRate: 4, previousRate: 4 }]).rate, 4);
    // status 가 없는 옛 기록은 no_change 처럼.
    assert.equal(pickEffectiveMiningRate([{ weekId: '2026-W30', newRate: 4 }]).rate, 4);
});

test('with nothing usable the rate line is left out', () => {
    assert.equal(pickEffectiveMiningRate([]), null);
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'evaluating' },
        { weekId: '2026-W48', status: 'error', previousRate: null },
        { weekId: '2026-W47', status: 'chain_error', newRate: 0.5, previousRate: 0 }
    ]), null);
    // 반영됐다는데 값을 읽을 수 없거나 모르는 상태면, 옛 주의 값으로 내려가지 않는다(체인이 이미 바뀌었을 수 있다).
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'success', newRate: null, txHash: '0xccc' },
        { weekId: '2026-W48', status: 'success', newRate: 0.4, txHash: '0xaaa' }
    ]), null);
    assert.equal(pickEffectiveMiningRate([
        { weekId: '2026-W49', status: 'rolled_back', newRate: 0.5 },
        { weekId: '2026-W48', status: 'success', newRate: 0.4, txHash: '0xaaa' }
    ]), null);
});

test('getLatestMiningRate reads the last four records and answers with the applied rate', async (t) => {
    // 진짜 appFirebase 를 가짜 Firestore 로 돌린다. firebase-admin 과 키 파일을 모두 가짜로 두어 운영 키를 읽지 않는다.
    const target = require.resolve(path.join(__dirname, '..', 'modules', 'appFirebase.js'));
    const replaced = new Map();
    const replace = (resolved, exports) => {
        replaced.set(resolved, require.cache[resolved]);
        require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    };
    const queries = [];
    const docs = [
        { id: '2026-W49', data: { status: 'chain_error', newRate: 0.5, previousRate: 0.4, txHash: null, phase: 1 } },
        { id: '2026-W48', data: { status: 'success', newRate: 0.4, previousRate: 0.3, txHash: '0xaaa', phase: 1 } }
    ];
    const firestore = {
        collection(name) {
            assert.equal(name, 'mining_rate_history');
            const query = {
                orderBy: (field, direction) => { queries.push(['orderBy', field, direction]); return query; },
                limit: (count) => { queries.push(['limit', count]); return query; },
                get: async () => ({ docs: docs.map((doc) => ({ id: doc.id, data: () => doc.data })) })
            };
            return query;
        }
    };
    replace(require.resolve('firebase-admin'), {
        initializeApp: () => ({ firestore: () => firestore }),
        credential: { cert: () => ({}) }
    });
    try {
        replace(require.resolve(path.join(__dirname, '..', 'appServiceAccountKey.json')), { fake: true });
    } catch (_) {
        // 키 파일이 없는 곳에서는 아래 환경 변수로 간다.
    }
    const originalKey = process.env.APP_FIREBASE_KEY;
    process.env.APP_FIREBASE_KEY = JSON.stringify({ fake: true });
    delete require.cache[target];
    t.after(() => {
        delete require.cache[target];
        for (const [resolved, original] of replaced.entries()) {
            if (original) require.cache[resolved] = original;
            else delete require.cache[resolved];
        }
        if (originalKey === undefined) delete process.env.APP_FIREBASE_KEY;
        else process.env.APP_FIREBASE_KEY = originalKey;
    });

    const { getLatestMiningRate } = require(target);
    assert.deepEqual(await getLatestMiningRate(), { weekId: '2026-W49', rate: 0.4, phase: 1 });
    assert.deepEqual(queries, [['orderBy', 'timestamp', 'desc'], ['limit', 4]]);
});
