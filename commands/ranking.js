/**
 * !순위 명령으로 이번 주 해빛스쿨 리더보드를 보여줍니다.
 * 점수: 식단 1점 + 운동 1.5점 + 마음 1점
 */

const { getWeeklyLeaderboard } = require('../modules/appFirebase');
const { ANONYMOUS_LABEL, loadLeaderboardLabels } = require('../modules/leaderboardLabels');
const { getKstDateStr } = require('../modules/statsHelpers');
const { sortLeaderboard } = require('./bestRecords');

let rankingCache = null;
let rankingCacheTime = 0;
const RANKING_CACHE_TTL = 5 * 60 * 1000;
const WEEK_MAX_SCORE = 24.5;

async function handleRanking() {
    const now = Date.now();
    let leaderboard;

    if (rankingCache && (now - rankingCacheTime) < RANKING_CACHE_TTL) {
        leaderboard = rankingCache;
    } else {
        try {
            leaderboard = await getWeeklyLeaderboard();
            rankingCache = leaderboard;
            rankingCacheTime = now;
        } catch (error) {
            return `오류: ${error.message}`;
        }
    }

    // 0점 회원은 순위·인원·평균에 넣지 않는다(주간·월간 베스트와 같은 기준). 앱을 열기만 해서
    // 걸음만 저장된 회원이나 체중만 적은 회원이 '참여'로 잡혀 인원은 늘고 평균은 내려갔다.
    const sorted = sortLeaderboard(leaderboard || []);

    if (sorted.length === 0) {
        return `이번 주에는 아직 기록이 없어요.\n\n앱에서 식단, 운동, 마음 기록을 남기면 순위가 집계돼요.\n지금 바로 해빛스쿨 앱을 열어볼까요?`;
    }

    const visibleEntries = sorted.slice(0, 10);
    const uidToName = await loadLeaderboardLabels(visibleEntries);
    const medals = ['🥇', '🥈', '🥉'];

    const todayStr = getKstDateStr();
    const weekStart = new Date(`${todayStr}T00:00:00+09:00`);
    weekStart.setDate(weekStart.getDate() - 6);
    const startMD = weekStart.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }).substring(5).replace('-', '/');
    const endMD = todayStr.substring(5).replace('-', '/');

    // 앱의 「이번 주 열심 학생」(갤러리)·「이번 달 MVP」(내 기록)와 이름·점수가 헷갈린다. 앱은 활동 포인트에 댓글·반응을
    // 더해 세고(habitschool js/app-core.js mvpScoreFromPoints), 여기는 기록한 날만 센다.
    let msg = `최근 7일 기록 순위 (${startMD}~${endMD})\n`;
    msg += `──────────\n`;

    visibleEntries.forEach((entry, index) => {
        const name = uidToName[entry.uid] || ANONYMOUS_LABEL;
        const prefix = medals[index] || `${index + 1}위`;
        const filled = Math.min(Math.round((entry.score / WEEK_MAX_SCORE) * 8), 8);
        const bar = '■'.repeat(filled) + '□'.repeat(8 - filled);

        msg += `${prefix} ${name} ${bar} ${entry.score}점\n`;
    });

    const avgScore = sorted.length > 0
        ? Math.round((sorted.reduce((sum, entry) => sum + entry.score, 0) / sorted.length) * 10) / 10
        : 0;

    msg += `──────────\n`;
    msg += `${sorted.length}명 참여 | 평균 ${avgScore}점\n`;
    msg += `기록한 날로 세요 (식단×1 | 운동×1.5 | 마음×1)\n`;
    msg += `앱의 열심 학생(갤러리)·MVP(내 기록)는 포인트와 댓글·반응으로 세서 순위가 다를 수 있어요.\n\n`;
    msg += `!내습관 으로 내 기록도 확인해 보세요.`;

    return msg;
}

module.exports = { handleRanking };
