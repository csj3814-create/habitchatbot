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

const MAPPINGS = [
    // 새로 연결한 회원(그룹 코드).
    { googleUid: 'uid-new', platform: 'messengerbot', linkSource: 'group_code', linkedAt: '2026-12-01T03:00:00.000Z', sender: '새회원' },
    // 예전 회원이 대화명을 바꿔 다시 연결: 신규가 아니다.
    { googleUid: 'uid-old', platform: 'messengerbot', linkSource: 'group_code', linkedAt: '2026-10-01T03:00:00.000Z', sender: '옛이름' },
    { googleUid: 'uid-old', platform: 'messengerbot', linkSource: 'group_code', linkedAt: '2026-12-02T03:00:00.000Z', sender: '새이름', previousIdentityKey: 'k' },
    // 같은 회원의 카카오 연결.
    { googleUid: 'uid-old', platform: 'kakao', linkSource: 'kakao_code', linkedAt: '2026-09-01T03:00:00.000Z' },
    { googleUid: 'uid-quiet', platform: 'kakao', linkSource: 'kakao_code', linkedAt: '2026-08-01T03:00:00.000Z' },
    { googleUid: 'uid-held', platform: 'kakao', linkSource: 'kakao_code', linkedAt: '2026-08-01T03:00:00.000Z' }
];

test('links are counted per member, and a relink is not a new link', () => {
    const links = summarizeLinks(MAPPINGS, WINDOW);
    assert.equal(links.linkedMembers, 4);
    assert.deepEqual(links.newBySource, { group_code: 1 });
    assert.equal(links.relinked, 1);
    assert.deepEqual(links.byPlatform, { messengerbot: 2, kakao: 3 });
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
    assert.match(report, /7일 신규 연결: 1명 \(경로별 group_code 1\)/);
    assert.match(report, /2\/3명이 하루 이상 기록/);
    assert.doesNotMatch(report, /uid-|새회원|옛이름|새이름|ABC123|@/);
});
