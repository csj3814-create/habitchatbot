/**
 * !오늘 — 오늘의 갤러리(공개) 기록 요약
 * 등록 불필요, 누구나 사용 가능
 */

const { getGalleryByDate, getStreakTier } = require('../modules/appFirebase');
const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMeditation,
    isActiveLog,
    getKstDateStr
} = require('../modules/statsHelpers');
const { handleBestRecords } = require('./bestRecords');
const { handleYoutubeRecommendation } = require('./youtubeRecommendation');
const { todaysGameLines } = require('./games');
// 밤 !오늘 을 본 사람이 바로 누를 수 있게 앱 주소를 한 줄로 붙인다(!안내 와 같은 짧은 주소).
const { SHORT_APP_URL } = require('./guide');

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
        silentWhenDisabled: true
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

    // 통계 계산
    const dietCount = logs.filter(hasDiet).length;
    const exerciseCount = logs.filter(hasExercise).length;
    const sleepCount = logs.filter(hasSleep).length;
    const gratitudeCount = logs.filter(hasGratitude).length;
    const meditationCount = logs.filter(hasMeditation).length;
    const uniqueUsers = new Set(logs.map(l => l.userId)).size;
    const totalActivities = dietCount + exerciseCount + sleepCount + gratitudeCount;

    let msg = `📋 해빛스쿨 오늘의 기록 (${month}/${day})\n━━━━━━━━━━━━━━━\n`;
    msg += `👥 참여자: ${uniqueUsers}명\n`;
    msg += `🍽 식단 기록: ${dietCount}건\n`;
    msg += `🏃 운동 기록: ${exerciseCount}건\n`;
    msg += `😴 수면 기록: ${sleepCount}건\n`;
    msg += `📝 감사일기: ${gratitudeCount}건\n`;
    if (meditationCount > 0) msg += `🧘 마음챙김: ${meditationCount}건\n`;
    msg += `━━━━━━━━━━━━━━━\n`;
    msg += `💪 총 ${totalActivities}건의 습관 기록! 대단해요!`;
    // 앱 첫 화면 「커뮤니티 현황」과 같은 문구다.
    const tier = await getStreakTier(dateStr);
    if (tier) msg += `\n🔥 연속 기록 ${tier.label} ${tier.count}명`;

    return withAutoSections(msg, `📱 나도 기록하러 가기 → 해빛스쿨 앱\n${SHORT_APP_URL}`, dateStr, options);
}

module.exports = {
    handleToday,
    getAutoBestPeriods
};
