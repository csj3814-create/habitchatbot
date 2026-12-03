// scripts/kpi.js 는 합계만 낸다. 회원을 알아볼 수 있는 값(uid·대화명·이메일·코드)은 출력에 없다.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    buildWindow,
    summarizeLinks,
    summarizeLinkCodes,
    summarizeLinkedActivity,
    formatReport
} = require('../scripts/kpi');
const { toEpochMs } = require('../modules/appFirebase');

const WINDOW = buildWindow('2026-12-03');
const NOW = Date.parse('2026-12-03T12:00:00+09:00');

// 운영 데이터 모양 그대로: linkSource 는 messengerbot-code / kakao-code / kakao-connect,
// 그룹방에서 대화명을 바꿔 다시 연결하면 옛 키는 지워지고 새 키에 previousIdentityKey 만 남는다.
const MAPPINGS = [
    // 새로 연결한 회원(그룹방 코드).
    { googleUid: 'uid-new', platform: 'messengerbot', linkSource: 'messengerbot-code', linkedAt: '2026-12-01T03:00:00.000Z', sender: '새회원' },
    // 예전 회원이 대화명을 바꿔 다시 연결: 옛 키는 없다. 신규가 아니다.
    { googleUid: 'uid-renamed', platform: 'messengerbot', linkSource: 'messengerbot-code', linkedAt: '2026-12-02T03:00:00.000Z', sender: '새이름', previousIdentityKey: 'messengerbot:옛이름' },
    // 카카오로 먼저 연결한 회원이 그룹방에서도 연결.
    { googleUid: 'uid-old', platform: 'kakao', linkSource: 'kakao-code', linkedAt: '2026-09-01T03:00:00.000Z' },
    { googleUid: 'uid-old', platform: 'messengerbot', linkSource: 'messengerbot-code', linkedAt: '2026-12-02T05:00:00.000Z', sender: '옛회원' },
    { googleUid: 'uid-quiet', platform: 'kakao', linkSource: 'kakao-connect', linkedAt: '2026-08-01T03:00:00.000Z' },
    { googleUid: 'uid-held', platform: 'kakao', linkSource: 'kakao-code', linkedAt: '2026-08-01T03:00:00.000Z' },
    // 시각이 없는 옛 키(대화명 키).
    { googleUid: 'uid-legacy', sender: '옛키회원' },
    // 기간이 끝난 뒤(12-04 KST)에 연결: 12-03 기준선에는 없다.
    { googleUid: 'uid-later', platform: 'messengerbot', linkSource: 'messengerbot-code', linkedAt: '2026-12-03T16:00:00.000Z', sender: '늦은회원' }
];

test('links are counted per member, and a relink is not a new link', () => {
    const links = summarizeLinks(MAPPINGS, WINDOW);
    assert.equal(links.linkedMembers, 6);
    assert.deepEqual(links.newBySource, { 'messengerbot-code': 1 });
    // 대화명을 바꿔 옮긴 회원과, 카카오에 이어 그룹방에서도 연결한 회원.
    assert.equal(links.relinked, 2);
    assert.deepEqual(links.byPlatform, { messengerbot: 3, kakao: 3, legacy: 1 });
    assert.deepEqual(links.linkedUids.sort(), ['uid-held', 'uid-legacy', 'uid-new', 'uid-old', 'uid-quiet', 'uid-renamed']);
});

test('a moved key marks an existing member even when a Kakao key came first in the window', () => {
    // 10월부터 그룹방 A 로 연결 → 12-01 카카오 1:1 연결 → 12-02 대화명을 바꿔 그룹방 B 로 다시 연결.
    // A 는 지워지고 카카오 키는 남는다(7bb8cb9). 기간 안 첫 키는 카카오지만 B 가 옮긴 키다.
    const links = summarizeLinks([
        { googleUid: 'uid-1', platform: 'kakao', linkSource: 'kakao-code', linkedAt: '2026-12-01T03:00:00.000Z' },
        { googleUid: 'uid-1', platform: 'messengerbot', linkSource: 'messengerbot-code', linkedAt: '2026-12-02T03:00:00.000Z', previousIdentityKey: 'messengerbot:A' }
    ], WINDOW);
    assert.deepEqual(links.newBySource, {});
    assert.equal(links.relinked, 1);
});

test('a past baseline leaves out members linked after it', () => {
    // 12-04 에 돌리면 12-04 연결도 들어온다.
    const links = summarizeLinks(MAPPINGS, buildWindow('2026-12-04'));
    assert.ok(links.linkedUids.includes('uid-later'));
    assert.equal(links.newBySource['messengerbot-code'], 2);

    // 11-30 기준선에는 12-01 이후 연결이 없다. 옮긴 키는 처음 연결 시각을 잃었으니 빠진다(근사).
    const earlier = summarizeLinks(MAPPINGS, buildWindow('2026-11-30'));
    assert.deepEqual(earlier.linkedUids.sort(), ['uid-held', 'uid-legacy', 'uid-old', 'uid-quiet']);
    assert.deepEqual(earlier.newBySource, {});
    assert.equal(earlier.relinked, 0);
});

test('link codes: used in the window plus issued and still unused', () => {
    const fakeTimestamp = (iso) => ({ toDate: () => new Date(iso) });
    const codes = summarizeLinkCodes([
        { chatbotLinkCodeLastUsedAt: '2026-12-02T01:00:00.000Z' },
        { chatbotLinkCodeLastUsedAt: '2026-11-01T01:00:00.000Z' },
        {
            chatbotLinkCode: 'ABC123',
            chatbotLinkCodeGeneratedAt: fakeTimestamp('2026-12-03T01:00:00.000Z'),
            chatbotLinkCodeExpiresAt: fakeTimestamp('2026-12-03T05:00:00.000Z')
        },
        {
            chatbotLinkCode: 'OLD999',
            chatbotLinkCodeGeneratedAt: fakeTimestamp('2026-11-20T01:00:00.000Z'),
            chatbotLinkCodeExpiresAt: fakeTimestamp('2026-11-20T02:00:00.000Z')
        }
    ], WINDOW, toEpochMs, NOW);
    assert.deepEqual(codes, { used: 1, unusedIssued: 1, issuedApprox: 2, outstandingLive: 1 });
});

test('activity counts recorded days of linked members, without held members', () => {
    const awarded = { awardedPoints: { diet: true } };
    const activity = summarizeLinkedActivity(['uid-new', 'uid-old', 'uid-quiet', 'uid-held'], [
        { userId: 'uid-new', date: '2026-12-01', ...awarded },
        { userId: 'uid-new', date: '2026-12-02', ...awarded },
        { userId: 'uid-old', date: '2026-12-03', ...awarded },
        // 포인트도 사진도 없는 문서(걸음수만 자동 저장)는 기록한 날이 아니다.
        { userId: 'uid-quiet', date: '2026-12-03', steps: { count: 1200 } },
        { userId: 'uid-held', date: '2026-12-03', ...awarded },
        { userId: 'uid-unlinked', date: '2026-12-03', ...awarded }
    ], new Set(['uid-held']));
    assert.deepEqual(activity, { members: 3, activeMembers: 2, recordedDays: 3, dayRate: 3 / 21 });
});

test('the report prints totals only', () => {
    const links = summarizeLinks(MAPPINGS, WINDOW);
    const report = formatReport('2026-12-03', WINDOW, links, { used: 1, unusedIssued: 1, issuedApprox: 2, outstandingLive: 1 }, {
        members: 3, activeMembers: 2, recordedDays: 3, dayRate: 3 / 21
    });
    assert.match(report, /2026-11-27~2026-12-03/);
    assert.match(report, /7일 신규 연결: 1명 \(경로별 messengerbot-code 1\)/);
    assert.match(report, /7일 재연결\(이미 연결된 회원\): 2명/);
    assert.match(report, /2\/3명이 하루 이상 기록/);
    assert.doesNotMatch(report, /uid-|새회원|옛이름|새이름|ABC123|@/);
});
