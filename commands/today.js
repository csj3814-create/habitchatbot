/**
 * !오늘 — 오늘의 갤러리(공개) 기록 요약
 * 등록 불필요, 누구나 사용 가능
 */

const { getGalleryByDate, getActivityBetween, hasActivityBefore, getStreakTier } = require('../modules/appFirebase');
const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMeditation,
    isActiveLog,
    getKstDateStr,
    shiftDateStr
} = require('../modules/statsHelpers');
const { handleBestRecords } = require('./bestRecords');
const { handleYoutubeRecommendation } = require('./youtubeRecommendation');
const { todaysGameLines } = require('./games');
const { mondayOf, weekSoFarLine } = require('../modules/weeklyThree');
const { missionOf, AREAS } = require('./morning');
// 밤 !오늘 을 본 사람이 바로 누를 수 있게 앱 주소를 한 줄로 붙인다(!안내 와 같은 짧은 주소).
const { SHORT_APP_URL } = require('./guide');

// 카톡은 500자쯤에서 글을 접는다. 영상 제목은 99자까지 있어(가운데 값 52자) 긴 것만 줄인다.
const VIDEO_TITLE_LIMIT = 60;

function getTodayDateStr(options = {}) {
    return options.now
        ? options.now.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' })
        : getKstDateStr();
}

function getAutoBestPeriods(dateStr) {
    const periods = [];
    const kstNoon = new Date(`${dateStr}T12:00:00+09:00`);
    const dayOfWeek = kstNoon.getUTCDay();
    const dayOfMonth = Number(dateStr.split('-')[2]);

    if (dayOfWeek === 1) {
        periods.push('week');
    }

    if (dayOfMonth === 1) {
        periods.push('month');
    }

    return periods;
}

async function appendAutoBestRecords(message, dateStr, options = {}) {
    const periods = getAutoBestPeriods(dateStr);
    if (periods.length === 0) {
        return message;
    }

    const sections = [];
    for (const period of periods) {
        sections.push(await handleBestRecords(period, { now: options.now, brief: true }));
    }

    return `${message}\n\n${sections.join('\n\n')}`;
}

async function appendAutoYoutubeRecommendation(message, options = {}) {
    const recommendation = await handleYoutubeRecommendation({
        now: options.now,
        silentWhenDisabled: true,
        titleLimit: VIDEO_TITLE_LIMIT
    });

    if (!recommendation) {
        return message;
    }

    return `${message}\n\n${recommendation}`;
}

async function withAutoSections(records, invitation, dateStr, options = {}) {
    // 카톡은 글의 첫 링크로 미리보기를 만든다. 오늘의 게임이 보이도록 게임 링크를 앱 주소보다 앞에 둔다.
    const message = `${records}\n\n${await todaysGameLines({ now: options.now })}\n\n${invitation}`;
    const withBestRecords = await appendAutoBestRecords(message, dateStr, options);
    return appendAutoYoutubeRecommendation(withBestRecords, options);
}

const countPeople = (logs) => new Set(logs.map(({ userId }) => userId)).size;

// 앱의 복귀 보너스와 같은 기준: 앞 기록에서 7일 이상 지나 다시 기록하면 돌아온 것이다
// (habitschool functions/comeback-bonus.js COMEBACK_MIN_GAP_DAYS).
const RETURN_GAP_DAYS = 7;

/**
 * 어제 기록과 이번 주 기록, 오늘 기록한 사람 가운데 처음인 사람과 돌아온 사람 수. 못 읽으면 null 이고 그 줄만 빠진다.
 * 새 회원이 어제 날짜 기록까지 함께 적었으면 어제 기록이 있으므로 처음으로 세지 않는다.
 */
async function compareWithBefore(logs, dateStr) {
    const yesterday = shiftDateStr(dateStr, -1);
    const recentFrom = shiftDateStr(dateStr, -(RETURN_GAP_DAYS - 1));
    try {
        const recentLogs = (await getActivityBetween(recentFrom, yesterday)).filter(isActiveLog);
        const recent = new Set(recentLogs.map(({ userId }) => userId));
        const others = [...new Set(logs.map(({ userId }) => userId))].filter((userId) => !recent.has(userId));
        const cameBack = await Promise.all(others.map((userId) => hasActivityBefore(userId, recentFrom)));
        const returned = cameBack.filter(Boolean).length;
        return {
            yesterdayLogs: recentLogs.filter(({ date }) => date === yesterday),
            // 앞선 엿새를 읽었으니 일요일에도 월요일부터 모두 들어 있다.
            weekLogs: [...recentLogs.filter(({ date }) => date >= mondayOf(dateStr)), ...logs.map(({ userId }) => ({ userId, date: dateStr }))],
            first: others.length - returned,
            returned
        };
    } catch (error) {
        console.warn('[Today] Comparison with earlier days failed:', error.message);
        return null;
    }
}

const besideYesterday = (people) => (people > 0 ? ` (어제 ${people}명)` : '');

/** 앱 주소 바로 위에 붙는 말. 어제보다 적을 때는 줄었다고 말하지 않는다. 낮에 물으면 늘 어제보다 적다. */
function closingLine(today, yesterday) {
    if (yesterday > 0 && today > yesterday) return `👏 어제보다 ${today - yesterday}명 더! 나도 기록하기`;
    if (yesterday > 0 && today === yesterday) return '👏 어제만큼 함께했어요! 나도 기록하기';
    return '📱 사진 한 장, 감사 한 줄이면 오늘도 기록이에요';
}

async function handleToday(sender, options = {}) {
    const dateStr = getTodayDateStr(options);
    const [, monthStr, dayStr] = dateStr.split('-');
    const month = parseInt(monthStr);
    const day = parseInt(dayStr);

    let logs;
    try {
        // 기록한 날 = 포인트 받은 날(앱 v627). 앱을 열기만 해서 저장된 걸음·워치 문서나
        // 체중만 적은 문서는 참여자로도, 빈 화면 판정에도 세지 않는다.
        logs = (await getGalleryByDate(dateStr)).filter(isActiveLog);
    } catch (e) {
        return `⚠️ ${e.message}`;
    }

    if (logs.length === 0) {
        const records = `📋 해빛스쿨 오늘의 기록 (${month}/${day})\n━━━━━━━━━━━━━━━\n아직 오늘 기록이 없어요!`;
        const invitation = `🌟 첫 번째로 앱에 기록해보세요!\n오늘의 식단, 운동, 감사일기를 남겨보세요 💪\n${SHORT_APP_URL}`;
        return withAutoSections(records, invitation, dateStr, options);
    }

    const count = (has) => logs.filter(has).length;
    const participants = countPeople(logs);
    const area = AREAS[missionOf(dateStr).area];
    const areaPeople = countPeople(logs.filter(area.has));
    const [before, tier] = await Promise.all([compareWithBefore(logs, dateStr), getStreakTier(dateStr)]);
    const yesterday = before ? countPeople(before.yesterdayLogs) : 0;
    const meditationCount = count(hasMeditation);

    const areaYesterday = before ? countPeople(before.yesterdayLogs.filter(area.has)) : 0;
    const newcomers = [
        before?.first > 0 && `🌱 처음 기록한 분 ${before.first}명`,
        before?.returned > 0 && `👋 돌아온 분 ${before.returned}명`
    ].filter(Boolean).join(' · ');

    const counts = [
        `📋 해빛스쿨 오늘의 기록 (${month}/${day})`,
        `👥 ${participants}명이 기록했어요${besideYesterday(yesterday)}`,
        `🥗 식단 ${count(hasDiet)} · 🏃 운동 ${count(hasExercise)} · 😴 수면 ${count(hasSleep)}`,
        `📝 감사일기 ${count(hasGratitude)}${meditationCount > 0 ? ` · 🧘 명상 ${meditationCount}` : ''}`
    ].join('\n');
    const together = [
        // !아침 이 권한 것의 결과. 그 행동을 했는지는 알 수 없어 분야 인원만 말한다.
        areaPeople > 0 && `☀️ 오늘의 한 가지 「${area.label}」 ${areaPeople}명${besideYesterday(areaYesterday)}`,
        newcomers,
        before && weekSoFarLine(dateStr, before.weekLogs),
        // 앱 첫 화면 「커뮤니티 현황」과 같은 문구다.
        tier && `🔥 연속 기록 ${tier.label} ${tier.count}명`
    ].filter(Boolean).join('\n');
    const msg = [counts, together].filter(Boolean).join('\n\n');

    return withAutoSections(msg, `${closingLine(participants, yesterday)}\n${SHORT_APP_URL}`, dateStr, options);
}

module.exports = {
    handleToday,
    getAutoBestPeriods
};
