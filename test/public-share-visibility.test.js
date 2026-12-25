// 공개 링크(!해빛기록 페이지·!하루영상)는 로그인 없이 열린다. 앱이 숨기는 것은 여기서도 숨긴다.
//  - 회원 단위 공개 설정 users.settings.shareSettings 가 기록 설정보다 먼저다 (앱 v607,
//    habitschool functions/gallery-posts.js resolveEffectiveShareSettings)
//  - 30일 보관 중인 탈퇴 회원 account_holds/{uid} 의 기록은 열지 않는다 (habitschool functions/account-deletion.js)
//  - 감사일기는 앱 갤러리가 싣는 날짜에 쓴 글만 싣는다 (habitschool functions/gallery-posts.js isGratitudeShareableOn)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    resolveEffectiveShareSettings,
    normalizeShareSettings,
    isShareableRecord,
    buildHaebitSharePayloadFromRecord,
    buildHaebitVideoPayloadFromRecords
} = require('../modules/appFirebase');
const { isGratitudeQuotableOn } = require('../modules/statsHelpers');
const {
    startHaebitVideoJob,
    getServableHaebitVideo,
    getHaebitVideoJobStatus
} = require('../utils/haebitVideoRenderer');

const UID = 'member-1';
const PHOTO = 'https://firebasestorage.googleapis.com/v0/b/example/o/lunch.jpg';

function sharedRecord(date, overrides = {}) {
    return {
        userId: UID,
        date,
        userName: '김해빛',
        diet: { lunchUrl: PHOTO },
        sleepAndMind: { gratitude: `${date} 감사합니다` },
        awardedPoints: { diet: true, mind: true },
        shareSettings: {},
        ...overrides
    };
}

test('member-level share settings win over the settings stored on each record', () => {
    // 기록 때는 다 공개했지만 나중에 회원 설정에서 이름과 마음을 숨겼다.
    const effective = normalizeShareSettings(resolveEffectiveShareSettings(
        { hideIdentity: false, hideMind: false },
        { hideIdentity: true, hideMind: true }
    ));
    assert.equal(effective.hideIdentity, true);
    assert.equal(effective.hideMind, true);
    assert.equal(effective.hideDiet, false);

    // 회원 설정에서 다시 공개하면 예전 기록에 남은 숨김도 풀린다(앱과 같다).
    assert.equal(
        normalizeShareSettings(resolveEffectiveShareSettings({ hideDiet: true }, { hideDiet: false })).hideDiet,
        false
    );

    // 회원 설정이 없으면 기록 설정 그대로.
    assert.deepEqual(resolveEffectiveShareSettings({ hideDiet: true }, undefined), { hideDiet: true });
});

test('a record shared and then withdrawn from the gallery stays withdrawn', () => {
    // 갤러리 「공유 취소」는 식단·운동·마음을 모두 숨긴다. 회원 설정이 공개여도 되살리지 않는다.
    const withdrawn = { hideDiet: true, hideExercise: true, hideMind: true };
    const effective = normalizeShareSettings(resolveEffectiveShareSettings(withdrawn, { hideDiet: false }));
    assert.equal(effective.hideDiet && effective.hideExercise && effective.hideMind, true);

    // 포인트만 남은 페이지도 열지 않는다.
    const record = sharedRecord('2026-12-01', { shareSettings: withdrawn });
    assert.equal(isShareableRecord(record), false);
});

// 앱 갤러리는 07-11~10-15 에 쓴 감사일기와 영어 앱(gratitudeLocale 'en')의 10-21 전 글을 싣지 않는다.
// 회원이 공개되지 않는다는 상태에서 쓴 글이다. 공개 링크에도 싣지 않는다.
test('gratitude from the days the app keeps it unpublished never reaches a public link', () => {
    assert.equal(isGratitudeQuotableOn('2026-07-10'), true);
    assert.equal(isGratitudeQuotableOn('2026-07-11'), false);
    assert.equal(isGratitudeQuotableOn('2026-09-20', 'ko'), false);
    assert.equal(isGratitudeQuotableOn('2026-10-15'), false);
    assert.equal(isGratitudeQuotableOn('2026-10-16'), true);
    assert.equal(isGratitudeQuotableOn('2026-10-18', 'en'), false);
    assert.equal(isGratitudeQuotableOn('2026-06-01', 'en'), false);
    assert.equal(isGratitudeQuotableOn('2026-10-21', 'en'), true);
    // 날짜를 모르면 싣지 않는다.
    assert.equal(isGratitudeQuotableOn(undefined), false);
    assert.equal(isGratitudeQuotableOn('2026.12.02'), false);

    const profile = { displayName: '김해빛' };
    for (const record of [sharedRecord('2026-09-20'), sharedRecord('2026-10-18', { gratitudeLocale: 'en' })]) {
        const page = buildHaebitSharePayloadFromRecord(UID, record, profile);
        assert.equal(page.gratitudeText, '', record.date);
        assert.doesNotMatch(JSON.stringify(page), /감사합니다/, record.date);
    }
    assert.equal(
        buildHaebitSharePayloadFromRecord(UID, sharedRecord('2026-10-18'), profile).gratitudeText,
        '2026-10-18 감사합니다'
    );

    // 감사일기만 있는 날은 그 글을 싣지 못하면 공유할 것이 없다.
    const gratitudeOnly = (date) => ({ userId: UID, date, sleepAndMind: { gratitude: `${date} 감사합니다` }, shareSettings: { hidePoints: true } });
    assert.equal(isShareableRecord(gratitudeOnly('2026-09-20')), false);
    assert.equal(isShareableRecord(gratitudeOnly('2026-12-02')), true);

    const video = buildHaebitVideoPayloadFromRecords(UID, [
        sharedRecord('2026-09-20'),
        sharedRecord('2026-10-18', { gratitudeLocale: 'en' }),
        sharedRecord('2026-12-02')
    ], profile);
    assert.deepEqual(video.gratitudeEntries, [{ date: '2026.12.02', text: '2026-12-02 감사합니다' }]);
    assert.doesNotMatch(JSON.stringify(video), /2026-09-20 감사|2026-10-18 감사/);
});

function loadAppFirebaseWithFakes({ records = [], profile = null, held = false, holdFails = false, tokens = {} }) {
    const target = require.resolve(path.join(__dirname, '..', 'modules', 'appFirebase.js'));
    const adminPath = require.resolve('firebase-admin');
    const originalAdmin = require.cache[adminPath];
    const originalKey = process.env.APP_FIREBASE_KEY;

    const byId = new Map(records.map((record) => [`${record.userId}_${record.date}`, record]));
    const docGet = (data) => async () => ({ exists: data !== null && data !== undefined, id: 'doc', data: () => data });
    const firestore = {
        collection(name) {
            if (name === 'daily_logs') {
                const sorted = [...records].sort((a, b) => b.date.localeCompare(a.date));
                const query = {
                    where: () => query,
                    orderBy: () => query,
                    limit: () => query,
                    get: async () => ({ docs: sorted.map((record) => ({ id: `${record.userId}_${record.date}`, data: () => record })) }),
                    doc: (id) => ({ get: docGet(byId.get(id) || null) })
                };
                return query;
            }
            if (name === 'users') {
                return { doc: () => ({ get: docGet(profile) }) };
            }
            if (name === 'account_holds') {
                return {
                    doc: () => ({
                        get: async () => {
                            if (holdFails) throw new Error('PERMISSION_DENIED');
                            return { exists: held, data: () => ({}) };
                        }
                    })
                };
            }
            throw new Error(`unexpected collection ${name}`);
        }
    };
    const rtdb = {
        ref: (refPath) => ({
            once: async () => ({ val: () => tokens[refPath.split('/').pop()] || null }),
            update: async () => {}
        })
    };

    require.cache[adminPath] = {
        id: adminPath,
        filename: adminPath,
        loaded: true,
        exports: {
            initializeApp: () => ({ firestore: () => firestore }),
            credential: { cert: () => ({}) },
            database: () => rtdb
        }
    };
    process.env.APP_FIREBASE_KEY = '{}';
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

const TOKENS = { tok12345: { googleUid: UID, recordDate: '2026-12-02', createdAt: '2026-12-02T10:00:00.000Z' } };
const RECORDS = [sharedRecord('2026-12-01'), sharedRecord('2026-12-02')];

test('the share page counts no points for a hidden category, like the app gallery', () => {
    const record = {
        userId: UID,
        date: '2026-12-02',
        awardedPoints: { dietPoints: 10, exercisePoints: 30, mindPoints: 20 },
        shareSettings: { hideExercise: true, hideMind: true }
    };
    assert.equal(buildHaebitSharePayloadFromRecord(UID, record, {}).points, 10);
    assert.equal(buildHaebitSharePayloadFromRecord(UID, { ...record, shareSettings: {} }, {}).points, 60);

    // 옛 기록은 포인트 대신 표시만 있다.
    const flags = { ...record, awardedPoints: { diet: true, exercise: true, mind: true } };
    assert.equal(buildHaebitSharePayloadFromRecord(UID, flags, {}).points, 10);

    // 숨긴 워치 운동의 포인트만 있는 날은 공유할 것이 없다.
    const watchOnly = { ...record, awardedPoints: { exercisePoints: 10 } };
    assert.equal(isShareableRecord(watchOnly), false);
    assert.equal(isShareableRecord({ ...watchOnly, shareSettings: {} }), true);
});

test('without member settings the share page shows what the record allowed', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithFakes({
        records: RECORDS,
        profile: { displayName: '김해빛' },
        tokens: TOKENS
    });
    t.after(restore);

    const page = await appFirebase.getHaebitSharePagePayload('tok12345');
    assert.equal(page.userName, '김해빛');
    assert.match(page.gratitudeText, /감사합니다/);
    const video = await appFirebase.getHaebitVideoPayload('tok12345');
    assert.match(video.title, /김해빛/);
    assert.ok(video.gratitudeEntries.length > 0);
});

test('an e-mail address in the name field never reaches the share page or the video', () => {
    const profile = { displayName: 'someone@example.com' };
    const record = sharedRecord('2026-12-02', { userName: 'someone@example.com' });
    const page = buildHaebitSharePayloadFromRecord(UID, record, profile);
    assert.equal(page.userName, '해빛 학생');
    assert.doesNotMatch(JSON.stringify(page), /someone/);
    assert.doesNotMatch(JSON.stringify(buildHaebitVideoPayloadFromRecords(UID, [record], profile)), /someone/);
    // 따로 정한 이름이 있으면 그 이름을 쓴다.
    assert.equal(buildHaebitSharePayloadFromRecord(UID, record, { ...profile, customDisplayName: '김해빛' }).userName, '김해빛');
});

test('the share page follows the member settings, not the settings saved on that day', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithFakes({
        records: RECORDS,
        profile: { displayName: '김해빛', settings: { shareSettings: { hideIdentity: true, hideMind: true } } },
        tokens: TOKENS
    });
    t.after(restore);

    const page = await appFirebase.getHaebitSharePagePayload('tok12345');
    assert.equal(page.userName, '익명 학생');
    assert.equal(page.gratitudeText, '');
    assert.equal(page.media.length, 1);

    const video = await appFirebase.getHaebitVideoPayload('tok12345');
    assert.doesNotMatch(video.title, /김해빛/);
    assert.equal(video.gratitudeText || '', '');
    assert.deepEqual(video.gratitudeEntries || [], []);

    const latest = await appFirebase.getLatestShareableRecord(UID);
    assert.equal(normalizeShareSettings(latest.shareSettings).hideMind, true);
});

test('nothing opens while the member is in the 30-day hold', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithFakes({
        records: RECORDS,
        profile: { displayName: '김해빛' },
        held: true,
        tokens: TOKENS
    });
    t.after(restore);

    assert.equal(await appFirebase.isAccountHeld(UID), true);
    assert.equal(await appFirebase.getHaebitSharePagePayload('tok12345'), null);
    assert.equal(await appFirebase.getHaebitVideoPayload('tok12345'), null);
    assert.equal(await appFirebase.getLatestShareableRecord(UID), null);
    // 본인 명령(!내습관 등)과 AI 답도 방에 올라간다. 읽을 기록이 없는 회원과 같다.
    assert.deepEqual(await appFirebase.getUserRecords(UID), []);
});

test('a member who is not in the hold reads their own records', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithFakes({ records: RECORDS, profile: { displayName: '김해빛' } });
    t.after(restore);

    assert.deepEqual((await appFirebase.getUserRecords(UID)).map(({ date }) => date), ['2026-12-01', '2026-12-02']);
});

test('nothing opens when the member document is gone, because what it hid is unknown', async (t) => {
    const { appFirebase, restore } = loadAppFirebaseWithFakes({ records: RECORDS, profile: null, tokens: TOKENS });
    t.after(restore);

    assert.equal(await appFirebase.getHaebitSharePagePayload('tok12345'), null);
    assert.equal(await appFirebase.getHaebitVideoPayload('tok12345'), null);
    assert.equal(await appFirebase.getLatestShareableRecord(UID), null);
});

test('if the hold cannot be read the public links fail instead of opening', async (t) => {
    // 방 집계와 달리 공개 링크는 확인을 못 하면 열지 않는다.
    const { appFirebase, restore } = loadAppFirebaseWithFakes({
        records: RECORDS,
        profile: { displayName: '김해빛' },
        holdFails: true,
        tokens: TOKENS
    });
    t.after(restore);

    await assert.rejects(appFirebase.isAccountHeld(UID));
    await assert.rejects(appFirebase.getHaebitSharePagePayload('tok12345'));
    await assert.rejects(appFirebase.getHaebitVideoPayload('tok12345'));
    await assert.rejects(appFirebase.getLatestShareableRecord(UID));
    await assert.rejects(appFirebase.getUserRecords(UID), /잠시 후 다시 시도해 주세요/);
});

async function readyVideoJob(shareCode, payload) {
    startHaebitVideoJob(shareCode, payload, { renderVideo: async () => Buffer.from('video') });
    for (let i = 0; i < 50 && getHaebitVideoJobStatus(shareCode).status !== 'ready'; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.equal(getHaebitVideoJobStatus(shareCode).status, 'ready');
}

const VIDEO_PAYLOAD = {
    title: '김해빛의 2일 해빛 루틴',
    pageTitle: '김해빛의 최근 2일 해빛 기록',
    subtitle: '식단을 기록했어요.',
    date: '2026.12.02',
    tags: ['식단'],
    galleryMedia: [{ url: PHOTO, type: 'image' }],
    gratitudeText: '감사합니다',
    gratitudeEntries: [{ date: '2026.12.02', text: '감사합니다' }]
};

test('a finished video is served only while its content is still public', async () => {
    await readyVideoJob('vidSame1', VIDEO_PAYLOAD);
    // 토큰·생성 시각처럼 영상에 안 들어가는 값이 달라도 같은 영상이다.
    const same = await getServableHaebitVideo('vidSame1', async () => ({ ...VIDEO_PAYLOAD, token: 'vidSame1' }));
    assert.equal(same.toString(), 'video');

    // 회원이 마음을 숨겼다: 감사일기가 든 옛 영상은 버린다.
    await readyVideoJob('vidHide1', VIDEO_PAYLOAD);
    const hidden = await getServableHaebitVideo('vidHide1', async () => ({
        ...VIDEO_PAYLOAD, gratitudeText: '', gratitudeEntries: []
    }));
    assert.equal(hidden, null);
    // 진행 페이지는 「!하루영상 을 다시 입력」 안내로 돌아간다.
    assert.equal(getHaebitVideoJobStatus('vidHide1').status, 'idle');

    // 보관에 들어갔거나 공개할 게 없다.
    await readyVideoJob('vidHeld1', VIDEO_PAYLOAD);
    assert.equal(await getServableHaebitVideo('vidHeld1', async () => null), null);

    // 확인 자체가 실패하면 영상을 내주지 않고 오류로 올린다. 캐시는 남겨 둔다.
    await readyVideoJob('vidFail1', VIDEO_PAYLOAD);
    await assert.rejects(getServableHaebitVideo('vidFail1', async () => { throw new Error('UNAVAILABLE'); }));
    assert.equal(getHaebitVideoJobStatus('vidFail1').status, 'ready');
});

test('hiding the name, meals or mind later changes the video fingerprint, so the old video is dropped', async () => {
    const { fingerprintHaebitVideoPayload } = require('../utils/haebitVideoRenderer');
    const tokens = {
        vidMemb01: { googleUid: UID, recordDate: '2026-12-02', createdAt: '2026-12-02T10:00:00.000Z' },
        vidMemb02: { googleUid: UID, recordDate: '2026-12-02', createdAt: '2026-12-02T10:00:00.000Z' }
    };
    async function videoPayloadWith(memberSettings) {
        const profile = { displayName: '김해빛', ...(memberSettings ? { settings: { shareSettings: memberSettings } } : {}) };
        const { appFirebase, restore } = loadAppFirebaseWithFakes({ records: RECORDS, profile, tokens });
        try {
            return await appFirebase.getHaebitVideoPayload('vidMemb01');
        } finally {
            restore();
        }
    }

    const open = await videoPayloadWith(null);
    assert.equal(fingerprintHaebitVideoPayload(await videoPayloadWith(null)), fingerprintHaebitVideoPayload(open));

    // 렌더러가 쓰는 값(제목·사진·감사일기)이 바뀌고, 지문도 바뀐다.
    for (const [settings, field] of [
        [{ hideIdentity: true }, 'title'],
        [{ hideDiet: true }, 'galleryMedia'],
        [{ hideMind: true }, 'gratitudeEntries']
    ]) {
        const changed = await videoPayloadWith(settings);
        assert.ok(changed, JSON.stringify(settings));
        assert.notDeepEqual(changed[field], open[field], JSON.stringify(settings));
        assert.notEqual(fingerprintHaebitVideoPayload(changed), fingerprintHaebitVideoPayload(open), JSON.stringify(settings));
    }

    // 실제 경로: 공개 상태로 만든 영상을, 회원이 이름을 숨긴 뒤 열면 내주지 않는다.
    await readyVideoJob('vidMemb02', open);
    const hiddenName = loadAppFirebaseWithFakes({
        records: RECORDS,
        profile: { displayName: '김해빛', settings: { shareSettings: { hideIdentity: true } } },
        tokens
    });
    try {
        assert.equal(await getServableHaebitVideo('vidMemb02', hiddenName.appFirebase.getHaebitVideoPayload), null);
    } finally {
        hiddenName.restore();
    }
    assert.equal(getHaebitVideoJobStatus('vidMemb02').status, 'idle');
});
