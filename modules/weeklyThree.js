/**
 * 이번 주 3번 함께 — 월요일부터 일요일까지 사흘 기록하기.
 *
 * 첫 주에 하루 기록한 새 회원은 3~4주 뒤 1%(182명 중 2명), 사흘 이상이면 62%(60명 중 37명)가 남아 있었다
 * (2026-12-29, 합계만 확인). 매일이 아니라 세 번을 권하고, 방에는 인원만 말한다.
 */

const { shiftDateStr } = require('./statsHelpers');

const GOAL = 3;
// 방에 처음 알리는 월요일. 그 전에는 아무 말도 하지 않는다.
const START_DATE = '2027-01-04';

/** 0 월요일 ~ 6 일요일 */
const weekdayOf = (dateStr) => (new Date(`${dateStr}T00:00:00Z`).getUTCDay() + 6) % 7;
const mondayOf = (dateStr) => shiftDateStr(dateStr, -weekdayOf(dateStr));
const isRunning = (dateStr) => dateStr >= START_DATE;

/** 기록한 날이 사흘 이상인 사람과 이틀인 사람 수. logs 는 한 주 안의 기록한 날(isActiveLog)만 넘긴다. */
function countWeek(logs) {
    const days = new Map();
    for (const { userId, date } of logs) {
        if (!days.has(userId)) days.set(userId, new Set());
        days.get(userId).add(date);
    }
    const counts = [...days.values()].map((dates) => dates.size);
    return {
        done: counts.filter((count) => count >= GOAL).length,
        oneLeft: counts.filter((count) => count === GOAL - 1).length
    };
}

/** 밤 !오늘 의 한 줄. 사흘이 될 수 없는 월·화요일에는 없다. logs 는 이번 주 월요일부터 오늘까지다. */
function weekSoFarLine(dateStr, logs) {
    const weekday = weekdayOf(dateStr);
    if (!isRunning(dateStr) || weekday < GOAL - 1) return '';

    const { done, oneLeft } = countWeek(logs);
    const parts = [
        done > 0 && `채운 분 ${done}명`,
        // 일요일 밤에는 남은 날이 없다.
        weekday < 6 && oneLeft > 0 && `한 번 남은 분 ${oneLeft}명`
    ].filter(Boolean);
    return parts.length > 0 ? `🤝 이번 주 3번: ${parts.join(' · ')}` : '';
}

module.exports = { START_DATE, weekdayOf, mondayOf, isRunning, countWeek, weekSoFarLine };
