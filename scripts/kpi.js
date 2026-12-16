/**
 * 챗봇 효과를 재는 기준선 — 읽기 전용, 합계만 출력한다.
 * 대화명·이메일·uid·코드는 출력하지 않는다.
 *
 *   node scripts/kpi.js [YYYY-MM-DD]     기본은 오늘(KST). 그날까지 최근 7일을 본다.
 *
 * 서버와 같은 키 파일을 쓴다: serviceAccountKey.json(봇 RTDB), appServiceAccountKey.json(앱 Firestore).
 *
 * 1. 연결: user_mappings 를 회원(googleUid)별로 묶는다. 기간이 끝난 뒤에 생긴 키는 뺀다.
 *    처음 연결한 때가 7일 안이면 신규, 그 전에 이미 연결된 회원이 7일 안에 다시 연결했으면 재연결.
 *    그룹방에서 대화명을 바꿔 코드로 다시 연결하면 옛 키는 지워지고 새 키에 previousIdentityKey 가
 *    남는다(modules/chatLink.js linkByCode). 처음 연결 시각은 사라지므로 이런 키는 재연결로 센다.
 * 2. 연결 코드: 코드를 쓰면 앱 문서에서 발급 시각이 지워지고 사용 시각만 남는다. 그래서
 *    「7일 안 사용」+「7일 안 발급, 아직 안 씀」을 발급 수의 근사로 본다.
 * 3. 연결 회원의 최근 7일 기록일: !내습관과 같은 판정(statsHelpers). 보관(탈퇴 유예) 회원은 뺀다.
 * 4. 명령 사용 수: 서버가 날짜별로 더해 둔 횟수(modules/botMetrics.js). 이름 없는 횟수뿐이다.
 */

const path = require('path');
const {
    hasDiet,
    hasExercise,
    hasMind,
    getKstDateStr,
    shiftDateStr
} = require('../modules/statsHelpers');

const { METRICS_ROOT } = require('../modules/botMetrics');

const DAYS = 7;

function kstDayStartMs(dateStr) {
    return Date.parse(`${dateStr}T00:00:00+09:00`);
}

function buildWindow(todayStr) {
    const from = shiftDateStr(todayStr, -(DAYS - 1));
    return {
        from,
        to: todayStr,
        fromMs: kstDayStartMs(from),
        toMs: kstDayStartMs(shiftDateStr(todayStr, 1))
    };
}

function inWindow(ms, window) {
    return Number.isFinite(ms) && ms >= window.fromMs && ms < window.toMs;
}

function linkTimeMs(mapping) {
    return Date.parse(mapping?.linkedAt || mapping?.registeredAt || '');
}

/**
 * user_mappings 값들 → 회원 단위 연결 합계. 같은 회원의 키가 여럿(이관·재연결)이어도 한 명이다.
 * 기간 끝 뒤에 생긴 키는 그 기간의 연결이 아니다. 시각이 없는 옛 키는 기간 전 연결로 본다.
 */
function summarizeLinks(mappings, window) {
    const members = new Map();
    for (const mapping of mappings) {
        const uid = mapping?.googleUid;
        if (!uid) continue;
        const ms = linkTimeMs(mapping);
        if (Number.isFinite(ms) && ms >= window.toMs) continue;

        const entry = members.get(uid) || { platforms: new Set(), links: [] };
        entry.links.push({ ms, moved: Boolean(mapping.previousIdentityKey), source: mapping.linkSource || 'unknown' });
        entry.platforms.add(mapping.platform || 'legacy');
        members.set(uid, entry);
    }

    const byPlatform = {};
    const newBySource = {};
    let relinked = 0;
    for (const entry of members.values()) {
        for (const platform of entry.platforms) byPlatform[platform] = (byPlatform[platform] || 0) + 1;
        const recent = entry.links.filter((link) => inWindow(link.ms, window)).sort((a, b) => a.ms - b.ms);
        if (recent.length === 0) continue;
        // 기간 전 연결이 남아 있거나, 옛 대화명에서 옮겨 온 키가 하나라도 있으면 이미 연결된 회원이다.
        // 옮긴 키는 앞선 연결이 있었다는 뜻이고, 그 시각은 지워졌으니 기간 전으로 본다(기간 안에 처음 연결하고
        // 바로 이름을 바꾼 회원은 재연결로 잡힌다. 드문 쪽으로 틀리게 둔다). 카카오 키가 남으면 옮긴 키가
        // 첫 키가 아닐 수 있어 첫 키만 보면 안 된다.
        const linkedBefore = entry.links.some((link) => !Number.isFinite(link.ms) || link.ms < window.fromMs || link.moved);
        if (linkedBefore) {
            relinked += 1;
        } else {
            newBySource[recent[0].source] = (newBySource[recent[0].source] || 0) + 1;
        }
    }

    return { linkedMembers: members.size, byPlatform, newBySource, relinked, linkedUids: [...members.keys()] };
}

/** 앱 users 문서의 연결 코드 칸 → 발급·사용 합계. toEpochMs 는 Timestamp·ISO 문자열을 모두 받는다. */
function summarizeLinkCodes(users, window, toEpochMs, nowMs = Date.now()) {
    let used = 0;
    let unusedIssued = 0;
    let outstandingLive = 0;
    for (const user of users) {
        if (inWindow(toEpochMs(user.chatbotLinkCodeLastUsedAt), window)) used += 1;
        const generatedMs = toEpochMs(user.chatbotLinkCodeGeneratedAt);
        if (user.chatbotLinkCode && Number.isFinite(generatedMs)) {
            if (inWindow(generatedMs, window)) unusedIssued += 1;
            if (toEpochMs(user.chatbotLinkCodeExpiresAt) > nowMs) outstandingLive += 1;
        }
    }
    return { used, unusedIssued, issuedApprox: used + unusedIssued, outstandingLive };
}

/** 연결 회원의 최근 7일 기록일. 문서는 날짜당 하나지만 같은 날은 한 번만 센다. */
function summarizeLinkedActivity(linkedUids, logs, heldUids = new Set()) {
    const members = linkedUids.filter((uid) => !heldUids.has(uid));
    const memberSet = new Set(members);
    const recordedDays = new Map();
    for (const log of logs) {
        if (!memberSet.has(log.userId)) continue;
        if (!(hasDiet(log) || hasExercise(log) || hasMind(log))) continue;
        const days = recordedDays.get(log.userId) || new Set();
        days.add(log.date);
        recordedDays.set(log.userId, days);
    }

    const totalDays = [...recordedDays.values()].reduce((sum, days) => sum + days.size, 0);
    return {
        members: members.length,
        activeMembers: recordedDays.size,
        recordedDays: totalDays,
        dayRate: members.length ? totalDays / (members.length * DAYS) : 0
    };
}

function percent(value) {
    return `${(value * 100).toFixed(1)}%`;
}

function formatReport(todayStr, window, links, codes, activity) {
    const lines = [
        `챗봇 KPI 기준선 ${window.from}~${window.to} (KST, ${DAYS}일)`,
        '',
        `연결 회원: ${links.linkedMembers}명 (플랫폼별 ${Object.entries(links.byPlatform).map(([k, v]) => `${k} ${v}`).join(', ') || '없음'})`,
        `7일 신규 연결: ${Object.values(links.newBySource).reduce((a, b) => a + b, 0)}명` +
            ` (경로별 ${Object.entries(links.newBySource).map(([k, v]) => `${k} ${v}`).join(', ') || '없음'})`,
        `7일 재연결(이미 연결된 회원): ${links.relinked}명`,
        `연결 코드 7일: 사용 ${codes.used} / 발급 근사 ${codes.issuedApprox} (안 쓴 발급 ${codes.unusedIssued}), 지금 유효한 미사용 코드 ${codes.outstandingLive}`,
        `연결 회원 최근 7일 기록: ${activity.activeMembers}/${activity.members}명이 하루 이상 기록` +
            ` (${percent(activity.members ? activity.activeMembers / activity.members : 0)}), 기록일 비율 ${percent(activity.dayRate)}` +
            ` (${activity.recordedDays}/${activity.members * DAYS}일)`
    ];
    return lines.join('\n');
}

/** bot_metrics 의 { 날짜: { bucket: { name: 횟수 } } } → bucket 별 합계와 기록이 있는 날 수. */
function summarizeUsage(metricsByDate) {
    const totals = { commands: {}, scheduled: {}, links: {} };
    const dates = Object.values(metricsByDate || {});
    for (const buckets of dates) {
        for (const [bucket, total] of Object.entries(totals)) {
            for (const [name, count] of Object.entries(buckets?.[bucket] || {})) {
                total[name] = (total[name] || 0) + count;
            }
        }
    }
    return { days: dates.length, ...totals };
}

function formatUsage(usage) {
    const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
    const list = (counts) => Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => `${name} ${count}`)
        .join(', ') || '없음';
    return [
        `명령 사용(횟수가 있는 ${usage.days}일): ${sum(usage.commands)}번 (${list(usage.commands)})`,
        `예약 알림: ${sum(usage.scheduled)}번 (${list(usage.scheduled)})`,
        `연결 코드 결과: ${list(usage.links)}`
    ].join('\n');
}

async function main() {
    const todayStr = process.argv[2] || getKstDateStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(todayStr)) {
        throw new Error('날짜는 YYYY-MM-DD 로 주세요.');
    }
    const window = buildWindow(todayStr);

    const admin = require('firebase-admin');
    const config = require('../config');
    admin.initializeApp({
        credential: admin.credential.cert(require(path.join(__dirname, '..', 'serviceAccountKey.json'))),
        databaseURL: config.FIREBASE_DB_URL
    });
    const { initAppFirebase, toEpochMs } = require('../modules/appFirebase');
    const appDb = initAppFirebase();
    if (!appDb) throw new Error('앱 Firestore 에 연결하지 못했어요.');

    const fromTimestamp = admin.firestore.Timestamp.fromMillis(window.fromMs);
    const [mappingSnapshot, usedSnapshot, generatedSnapshot, logSnapshot, holdSnapshot, metricsSnapshot] = await Promise.all([
        admin.database().ref('user_mappings').once('value'),
        appDb.collection('users').where('chatbotLinkCodeLastUsedAt', '>=', new Date(window.fromMs).toISOString()).get(),
        appDb.collection('users').where('chatbotLinkCodeGeneratedAt', '>=', fromTimestamp).get(),
        appDb.collection('daily_logs').where('date', '>=', window.from).where('date', '<=', window.to)
            .select('userId', 'date', 'awardedPoints', 'diet', 'exercise', 'sleepAndMind').get(),
        appDb.collection('account_holds').select().get(),
        admin.database().ref(METRICS_ROOT).orderByKey().startAt(window.from).endAt(window.to).once('value')
    ]);

    const userDocs = new Map();
    for (const doc of [...usedSnapshot.docs, ...generatedSnapshot.docs]) userDocs.set(doc.id, doc.data());

    const links = summarizeLinks(Object.values(mappingSnapshot.val() || {}), window);
    const codes = summarizeLinkCodes([...userDocs.values()], window, toEpochMs);
    const activity = summarizeLinkedActivity(
        links.linkedUids,
        logSnapshot.docs.map((doc) => doc.data()),
        new Set(holdSnapshot.docs.map((doc) => doc.id))
    );

    console.log(formatReport(todayStr, window, links, codes, activity));
    console.log(formatUsage(summarizeUsage(metricsSnapshot.val())));
}

if (require.main === module) {
    main()
        .then(() => process.exit(0))
        .catch((error) => {
            console.error('[kpi]', error.message);
            process.exit(1);
        });
}

module.exports = { buildWindow, summarizeLinks, summarizeLinkCodes, summarizeLinkedActivity, formatReport, summarizeUsage, formatUsage };
