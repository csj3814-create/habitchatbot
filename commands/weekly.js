/**
 * !주간: 최근 7일(오늘 포함)과 그 앞 7일을 달력 날짜로 나눠 비교합니다.
 */

const { getUserRecords, getUserProfile } = require('../modules/appFirebase');
const { getMapping, getDisplayName } = require('../modules/userMapping');
const { buildUnlinkedMessage } = require('../modules/chatLink');
const { usesRunbickersApp } = require('../modules/runbickersApp');
const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    getKstDateStr,
    shiftDateStr,
    recordsInLastDays,
    resolveMemberToday,
    countDays
} = require('../modules/statsHelpers');

function trendLabel(current, previous) {
    if (previous === 0) {
        return current > 0 ? `+${current}` : '-';
    }

    const diff = current - previous;
    if (diff > 0) return `+${diff}`;
    if (diff < 0) return `${diff}`;
    return '=';
}

function weeklyBar(count, total = 7) {
    const filled = Math.min(Math.round((count / total) * 8), 8);
    const percent = Math.min(Math.round((count / total) * 100), 100);
    return `${'■'.repeat(filled)}${'□'.repeat(8 - filled)} ${percent}%`;
}

/** 마지막 글자에 받침이 있는지. '감사이에요'·'감사을' 같은 조사 오류를 막는다. */
function hasFinalConsonant(word) {
    const code = word.charCodeAt(word.length - 1) - 0xAC00;
    return code >= 0 && code <= 11171 && code % 28 !== 0;
}

function shortDate(dateStr) {
    return dateStr.substring(5).replace('-', '/');
}

function countAreas(records) {
    return {
        diet: countDays(records, hasDiet),
        exercise: countDays(records, hasExercise),
        sleep: countDays(records, hasSleep),
        gratitude: countDays(records, hasGratitude)
    };
}

async function handleWeekly(user, { todayStr = getKstDateStr() } = {}) {
    const displayName = getDisplayName(user);
    const mapping = await getMapping(user);

    if (!mapping) {
        return buildUnlinkedMessage(user);
    }

    let records;
    try {
        // 문서는 날짜마다 하나라 14건이면 두 주가 다 들어온다.
        records = await getUserRecords(mapping.googleUid, 14);
    } catch (error) {
        return `오류: ${error.message}`;
    }

    if (records.length === 0) {
        return `${displayName}님은 아직 앱 기록이 없어요.\n해빛스쿨 앱에서 첫 기록을 남긴 뒤 다시 확인해 보세요.`;
    }

    // 못 읽으면 다른 회원과 같게 보인다.
    let profile = null;
    try {
        profile = await getUserProfile(mapping.googleUid);
    } catch (error) {
        console.warn('[Weekly] Could not load the profile:', error.message);
    }
    const runbickers = usesRunbickersApp(profile);

    const endStr = resolveMemberToday(records, todayStr);
    const thisWeek = recordsInLastDays(records, 7, endStr);
    const current = countAreas(thisWeek);
    const previous = countAreas(recordsInLastDays(records, 7, shiftDateStr(endStr, -7)));

    let msg = `${displayName}님의 주간 리포트 (${shortDate(shiftDateStr(endStr, -6))}~${shortDate(endStr)})`;
    msg += `\n──────────\n`;
    // 런비커스 앱에는 식단·마음 탭이 없다. 그 분야는 두 주 안에 기록이 있을 때만(워치 잠 등) 보이고 목표로 권하지 않는다.
    const areas = [
        { label: '식단', key: 'diet' },
        { label: '운동', key: 'exercise' },
        { label: '수면', key: 'sleep' },
        { label: '감사', key: 'gratitude' }
    ].map(({ label, key }) => ({ label, count: current[key], previous: previous[key] }))
        .filter(({ label, count, previous: before }) => !runbickers || label === '운동' || count > 0 || before > 0);
    for (const { label, count, previous: before } of areas) {
        msg += `${label}: ${weeklyBar(count)} ${trendLabel(count, before)}\n`;
    }

    const strongest = areas.reduce((max, item) => item.count > max.count ? item : max);
    const weakest = areas.filter(({ label }) => !runbickers || label === '운동').reduce((min, item) => item.count < min.count ? item : min);

    // 「기록 없음」은 창 안에 문서가 하나도 없을 때만이다. 명상·체중만 있는 날처럼 네 분야에 안 드는
    // 기록이 있으면 막대는 0%여도 기록이 없다고 하지 않는다.
    if (thisWeek.length === 0) {
        msg += `\n최근 7일 기록이 없어요 · 마지막 기록 ${records[records.length - 1].date}`;
        msg += `\n오늘 기록부터 다시 시작해 봐요.`;
        return msg;
    }

    if (strongest.count > 0) {
        msg += `\n가장 잘한 영역은 ${strongest.label}${hasFinalConsonant(strongest.label) ? '이에요' : '예요'}.`;
    }
    if (weakest.count < 3) {
        msg += `\n다음 주에는 ${weakest.label}${hasFinalConsonant(weakest.label) ? '을' : '를'} ${weakest.count + 2}회 정도 목표로 잡아보면 좋아요.`;
    }

    return msg;
}

module.exports = { handleWeekly };
