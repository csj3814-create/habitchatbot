/**
 * statsHelpers.js — 기록 통계 계산 공통 함수
 * daily_logs 레코드의 카테고리 존재 여부 판단
 */

const { DAILY_POINT_CAPS, MILESTONES, MILESTONE_SECTION_MIN_DAYS } = require('./appRules');

// 앱 서버가 그날 기록에 매긴 결과(daily_logs.awardedPoints, 옛 기록은 awarded). 걸음수 8,000보,
// Health Connect 로 들어온 수면처럼 사진·목록 없이 인정되는 기록이 거기에 남는다
// (habitschool functions/points-utils.js). 마음 공유를 끈 날의 감사일기는 v632(2026-12-02)부터
// 맨 위 칸 gratitudeWritten 에도 남는다(hasGratitude).
// 앱은 v627(2026-11-30)부터 '기록한 날 = 포인트 받은 날'이고, 맵이 없으면 기록한 날이 아니다
// (habitschool functions/activity-days.js isActiveLog). 맵이 없는 문서는 옛 기록이 아니라 대개
// 최근에 지난 날짜로 올린 기록이다. 앱은 30일 전까지 날짜를 골라 저장하게 하지만 클라이언트는
// awardedPoints 를 빼고 쓰고(js/app-core.js getClientWritableDailyLogData, firestore.rules 도 막는다),
// awardPoints 트리거는 그저께 이전 날짜면 맵을 쓰기 전에 돌아간다(functions/runtime.js).
// 그래서 사진·목록이 있어도 맵이 없으면 포인트 0P 인 날이고, 식단·운동·마음·기록한 날로 세지 않는다.
function getAwardMap(record) {
    return record?.awardedPoints || record?.awarded || {};
}

// habitschool functions/activity-days.js isActiveAward 와 같은 식을 분야 하나에 쓴다.
function isAwarded(record, category) {
    const awarded = getAwardMap(record);
    return awarded[category] === true || Number(awarded[`${category}Points`] || 0) > 0;
}

// Health Connect 밤잠: 캡처 사진 없이 기기가 넘긴 수면. 회원이 시간을 고쳤으면 기기 기록이 아니다.
function hasSyncedSleep(record) {
    const mind = record?.sleepAndMind;
    const sync = mind?.sleepSync;
    if (!sync || typeof sync !== 'object' || sync.source !== 'health_connect') return false;
    const hours = Number(sync.sleepHours);
    return sync.wakeDate === record.date && hours > 0 && Number(mind.sleepHours) === hours;
}

// 식단·운동·마음은 그 분야 포인트만 본다. 사진·목록만 있고 맵이 없는 날은 앱이 0P 를 준 날이다.
const hasDiet = r => isAwarded(r, 'diet');
const hasExercise = r => isAwarded(r, 'exercise');
// 수면·감사·명상은 무엇을 남겼는지 세는 내용 집계라 포인트와 상관없이 본다.
const hasSleep = r => !!r.sleepAndMind?.sleepImageUrl || hasSyncedSleep(r);
// 마음 공유를 끈 날은 sleepAndMind.gratitude 가 빈 글이고(앱 2026-07-09부터) 원문은 회원만 읽는
// 하위 문서에 있다. v632(2026-12-02)부터 앱이 맨 위 칸 gratitudeWritten:true 로 '썼다'는 것만 남긴다
// (habitschool functions/points-utils.js, monthly-coaching.js 와 같은 기준). 12-02 이전에 숨긴 날은
// 표시가 없어 셀 수 없다. 앱도 같다. 이 판정은 건수용이고, 글을 인용하는 곳은 공개된 글만 쓴다.
const hasGratitude = r => !!String(r.sleepAndMind?.gratitude || r.sleepAndMind?.gratitudeJournal || '').trim()
    || r.gratitudeWritten === true;
const hasMeditation = r => !!r.sleepAndMind?.meditationDone;
// 마음 분야는 마음 점수만 본다. 위 내용 집계를 더하면 포인트 없는 날이 마음 기록이 된다.
const hasMind = r => isAwarded(r, 'mind');

// 앱 갤러리가 감사일기를 싣는 날짜(habitschool functions/gallery-posts.js isGratitudeShareableOn·
// isEnglishGratitudeShareableOn, 2026-10-15·10-21 대표 결정). 07-11~10-15 에 쓴 글은 '공개되지 않는다'는
// 상태에서 썼고, 영어 앱(gratitudeLocale 'en')은 공개 안내가 나간 10-21 부터 쓴 글만 싣는다.
// 앱이 한 번도 공개하지 않은 글이니 단톡방과 공개 링크에도 인용하지 않는다. 날짜를 모르면 싣지 않는다.
const GRATITUDE_PRIVATE_FROM = '2026-07-11';
const GRATITUDE_PUBLIC_FROM = '2026-10-16';
const GRATITUDE_EN_PUBLIC_FROM = '2026-10-21';

function isGratitudeQuotableOn(logDate, gratitudeLocale) {
    const date = typeof logDate === 'string' ? logDate.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    if (gratitudeLocale === 'en') return date >= GRATITUDE_EN_PUBLIC_FROM;
    return date < GRATITUDE_PRIVATE_FROM || date >= GRATITUDE_PUBLIC_FROM;
}

// habitschool js/le8-score.js num: 빈 값은 null, 나머지는 parseFloat.
function toNumberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = parseFloat(value);
    return Number.isFinite(number) ? number : null;
}

/** "7시간 30분", "7h 30m", "7.5", "7:30" 에서 시간을 뽑는다(habitschool js/le8-score.js parseSleepDuration). */
function parseSleepDuration(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

    const text = String(raw).trim();
    if (!text) return null;

    const hourMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:시간|h|H|hr)/);
    const minMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:분|m|M|min)/);

    if (hourMatch) {
        const hours = parseFloat(hourMatch[1]);
        const minutes = minMatch ? parseFloat(minMatch[1]) : 0;
        return hours + minutes / 60;
    }
    if (minMatch) return parseFloat(minMatch[1]) / 60;

    const clock = text.match(/^(\d{1,2}):(\d{2})$/);
    if (clock) return parseInt(clock[1], 10) + parseInt(clock[2], 10) / 60;

    const bare = parseFloat(text);
    return Number.isFinite(bare) ? bare : null;
}

/**
 * 그날 잔 시간(시간 단위). 앱이 수면 점수를 낼 때와 같은 순서로 읽는다(habitschool js/le8-score.js
 * calcSleepScore·resolveAnalysisSleepHours). 사진 수면이든 v620 워치 수면이든 같은 칸이다.
 *  1. sleepAndMind.sleepHours — 회원이 적거나 앱이 채운 값. 앱은 지운 값을 null 로 저장한다.
 *  2. sleepAndMind.sleepAnalysis.details.sleepHours — AI 분석이 준 숫자.
 *  3. 같은 details.sleepDuration("7시간 30분") 문구.
 * sleepSync.sleepHours 는 대체 값으로 쓰지 않는다. 회원이 지운 시간을 되살리기 때문이다.
 * 예전 봇이 읽던 sleepAnalysis.sleepDuration·totalSleep 은 앱이 쓴 적 없는 칸이다.
 */
function getSleepHours(record) {
    const mind = record?.sleepAndMind;
    if (!mind || typeof mind !== 'object') return null;

    let hours = toNumberOrNull(mind.sleepHours);
    if (hours === null) {
        const details = mind.sleepAnalysis?.details;
        if (details && typeof details === 'object') {
            hours = toNumberOrNull(details.sleepHours);
            if (hours === null) hours = parseSleepDuration(details.sleepDuration);
        }
    }
    return hours !== null && hours > 0 && hours <= 24 ? hours : null;
}

/** 잔 시간을 '7시간 30분'으로. 기기가 넘긴 밤잠이면 '(워치)'를 붙인다. 시간을 모르면 null. */
function describeSleep(record) {
    const hours = getSleepHours(record);
    if (hours === null) return null;
    const totalMinutes = Math.round(hours * 60);
    const wholeHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    let text = `${minutes}분`;
    if (wholeHours > 0) text = minutes > 0 ? `${wholeHours}시간 ${minutes}분` : `${wholeHours}시간`;
    return hasSyncedSleep(record) ? `${text}(워치)` : text;
}

// 앱 v620(2026-11-27): 워치 운동(그날 시작한 10분 이상)과 8,000보 걸음이 유산소 10P다
// (habitschool functions/points-utils.js HC_EXERCISE_MIN_MINUTES, getCardioCandidates).
const WATCH_EXERCISE_MIN_MINUTES = 10;
const STEP_CREDIT_COUNT = 8000;
const WATCH_SESSIONS_SHOWN = 3;
// 운동으로 인정됐지만 보일 세부가 없는 날. '날짜: ' 빈 줄은 기록 없는 날처럼 읽힌다.
const NO_EXERCISE_DETAILS = '기록 인정(세부 없음)';

function getWatchSessions(record) {
    const sessions = record?.exercise?.healthSessions;
    if (!Array.isArray(sessions)) return [];
    return sessions.filter((session) => session && typeof session === 'object'
        && Number(session.minutes) >= WATCH_EXERCISE_MIN_MINUTES);
}

function getCreditedSteps(record) {
    const count = Number(record?.steps?.count);
    return count >= STEP_CREDIT_COUNT ? Math.round(count) : 0;
}

/** 회원이 운동을 숨겼을 때 단톡방에서 가릴 세부(워치 운동 시간·거리, 걸음 수)가 있는지. */
function hasPrivateExerciseDetails(record) {
    return getWatchSessions(record).length > 0 || getCreditedSteps(record) > 0;
}

/**
 * 그날 운동을 한 줄로: '유산소 1개, 달리기 32분 5.1km, 걸음 9,200보'. 쓸 것이 없으면 ''.
 * 워치 운동(exercise.healthSessions)은 이름·시간·거리만 쓴다. 동선(route)·심박(hr)·페이스(pace)·
 * AI 분석은 단톡방에 넣지 않는다.
 * hideDetails 는 단톡방에서 회원이 운동을 숨긴 경우(유효 hideExercise)다. 시간·거리·걸음을 빼고
 * '워치 운동 1건'처럼 건수만 남긴다.
 */
function describeExercise(record, { hideDetails = false } = {}) {
    const exercise = record?.exercise || {};
    const parts = [];
    if (exercise.cardioList?.length > 0) parts.push(`유산소 ${exercise.cardioList.length}개`);
    if (exercise.strengthList?.length > 0) parts.push(`근력 ${exercise.strengthList.length}개`);

    const sessions = getWatchSessions(record);
    if (sessions.length > 0 && hideDetails) {
        parts.push(`워치 운동 ${sessions.length}건`);
    } else if (sessions.length > 0) {
        sessions.slice(0, WATCH_SESSIONS_SHOWN).forEach((session) => {
            const label = typeof session.label === 'string' && session.label.trim()
                ? session.label.trim().slice(0, 20)
                : '워치 운동';
            const distanceKm = Math.round(Number(session.distanceKm) * 10) / 10;
            parts.push(`${label} ${Math.round(Number(session.minutes))}분${distanceKm > 0 ? ` ${distanceKm}km` : ''}`);
        });
        if (sessions.length > WATCH_SESSIONS_SHOWN) parts.push(`외 ${sessions.length - WATCH_SESSIONS_SHOWN}개`);
    }

    const steps = getCreditedSteps(record);
    if (steps > 0 && !hideDetails) parts.push(`걸음 ${steps.toLocaleString('en-US')}보`);

    return parts.join(', ');
}

/**
 * 그날이 '기록한 날'인지. 앱 v627(2026-11-30) 대표 결정: 기록한 날은 포인트 받은 날 하나다
 * (habitschool functions/activity-days.js isActiveLog 와 같은 식).
 * 문서가 있는 것만으로는 세지 않는다. Health Connect 회원은 앱을 열기만 해도 걸음·워치 값이
 * 오늘 문서로 저장되고(v507), 체중만 적은 날도 문서가 생긴다.
 * 맵이 없는 문서도 세지 않는다. 사진이 있어도 그저께 이전 날짜로 올려 0P 를 받은 기록이다(getAwardMap 위 설명).
 * 포인트는 트리거가 몇 초 뒤에 붙이므로 방금 저장한 기록이 잠깐 빠질 수 있다. 앱도 같다.
 */
function isActiveLog(log) {
    return isAwarded(log, 'diet') || isAwarded(log, 'exercise') || isAwarded(log, 'mind');
}

/**
 * KST 기준 오늘 날짜 문자열 (YYYY-MM-DD)
 */
function getKstDateStr() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

/** YYYY-MM-DD 에 날짜를 더한다. 서버 시간대에 흔들리지 않게 UTC 로 계산한다. */
function shiftDateStr(dateStr, days) {
    const date = new Date(`${dateStr}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

/** from 에서 to 까지 며칠인지(YYYY-MM-DD 둘). */
function daysBetween(fromStr, toStr) {
    return Math.round((Date.parse(`${toStr}T00:00:00Z`) - Date.parse(`${fromStr}T00:00:00Z`)) / 86400000);
}

/**
 * today-(n-1)~today 달력 날짜에 든 기록. "최근 7일"은 기록 7건이 아니라 날짜 7일이다.
 * 기록을 드문드문 남긴 회원의 몇 주 전 기록이 섞이면 실제보다 좋게 나온다.
 */
function recordsInLastDays(records, n, todayStr = getKstDateStr()) {
    const from = shiftDateStr(todayStr, -(n - 1));
    return (records || []).filter((record) => typeof record?.date === 'string'
        && record.date >= from && record.date <= todayStr);
}

/**
 * 창을 끝낼 회원 기준 오늘. 한국보다 날짜가 앞선 곳(뉴질랜드·호주 동부)의 회원은 그곳 날짜로
 * 기록해서 한국의 내일 날짜 기록이 있을 수 있다(resolveStreak 와 같은 허용). 그런 기록이 있으면
 * 그날을 오늘로 보고 거꾸로 센다. 그래야 방금 남긴 기록이 창 밖으로 빠지지 않고, 창은 늘 n일이다.
 */
function resolveMemberToday(records, todayStr = getKstDateStr()) {
    const tomorrow = shiftDateStr(todayStr, 1);
    return (records || []).some((record) => record?.date === tomorrow) ? tomorrow : todayStr;
}

/** 조건에 맞는 기록이 있는 날의 수. 같은 날 문서가 둘이어도 하루로 센다. */
function countDays(records, predicate) {
    return new Set((records || []).filter(predicate).map((record) => record.date)).size;
}

/**
 * 프로그레스 바 생성
 * @param {number} count 달성 일수
 * @param {number} total 전체 일수 (기본 7)
 * @param {number} barLength 바 길이 (기본 7)
 */
function progressBar(count, total = 7, barLength = 7) {
    const filled = Math.min(Math.round((count / total) * barLength), barLength);
    return '█'.repeat(filled) + '░'.repeat(barLength - filled) + ` ${count}/${total}일`;
}

/**
 * 연속 기록 일수(스트릭) 계산
 * 오늘 기록이 있으면 오늘부터, 없으면 어제부터 역산
 * 기록한 날(isActiveLog)만 센다. 앱을 열기만 해서 자동 저장된 걸음 문서가 연속을 잇지 않게.
 * 읽은 기록(최근 30건)의 끝까지 이어지면 그 앞은 세지 못한다. 앱은 기록마다 그날로 끝나는 연속을
 * 적어 두므로(daily_logs.currentStreak, habitschool functions/runtime.js awardPoints) 그 값으로 잇는다.
 * @param {Array} records - date 필드를 포함한 기록 배열
 * @returns {number} 연속 달성 일수
 */
function calculateStreak(records, todayStr = getKstDateStr()) {
    if (!records || records.length === 0) return 0;

    const recordDates = new Map(records.filter(isActiveLog).map(r => [r.date, r]));
    const oldestDate = records.reduce((oldest, r) => (r?.date && (!oldest || r.date < oldest) ? r.date : oldest), '');

    // 오늘 기록이 없으면 어제부터 체크 (아직 기록 전인 경우 스트릭 유지)
    const startOffset = recordDates.has(todayStr) ? 0 : 1;
    let streak = 0;
    let stored = 0;

    for (let i = startOffset; i < 365; i++) {
        const d = new Date(todayStr + 'T12:00:00+09:00');
        d.setDate(d.getDate() - i);
        const dateStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

        if (!recordDates.has(dateStr)) break;
        stored = Math.max(stored, streak + Math.floor(Number(recordDates.get(dateStr).currentStreak) || 0));
        streak++;
        if (dateStr === oldestDate) return Math.max(streak, stored);
    }

    return streak;
}

/**
 * 오늘의 연속 기록. 앱이 회원 문서에 적어 둔 값(users.currentStreak)을 쓴다.
 *
 * 그 값은 기록을 저장할 때만 쓰이므로 뜻은 "lastLogDate 시점의 연속"이다. 마지막 기록이
 * 어제보다 오래됐으면 끊긴 것이다(habitschool functions/streak-freshness.js 와 같은 규칙).
 * 해외 회원은 그곳 날짜로 기록해 lastLogDate 가 한국의 내일일 수 있어 "어제 이후"로 본다.
 *
 * 회원 문서를 읽었는데 lastLogDate 가 비어 있으면 0 이다(streak-freshness.js resolveStoredStreak
 * 과 같음). 언제 기록했는지 모르는 값을 살아 있다고 볼 근거가 없다. 문서가 없는 회원은 빈
 * 문서({})로 넘긴다.
 *
 * 회원 문서를 못 읽었을 때(profile 이 null)만 최근 기록으로 직접 센다(calculateStreak).
 */
function resolveStreak(profile, records, todayStr = getKstDateStr()) {
    if (!profile || typeof profile !== 'object') {
        return calculateStreak(records, todayStr);
    }

    const lastLogDate = String(profile.lastLogDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lastLogDate)) return 0;

    const yesterday = new Date(`${todayStr}T12:00:00+09:00`);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

    if (lastLogDate < yesterdayStr) return 0;
    return Math.max(0, Math.floor(Number(profile.currentStreak) || 0));
}

/**
 * 회원이 사는 곳의 오늘. 앱은 해외 회원의 시간대를 users.timeZone 에 두고 그 날짜로 기록한다
 * (habitschool functions/member-time.js). 없거나 쓸 수 없는 값이면 앱처럼 한국 날짜다.
 * 한국 날짜로 보면 한국보다 늦은 곳(미국 등) 회원의 어제 기록이 그저께가 되어 연속이 0으로 나왔다.
 */
function resolveProfileToday(profile, todayStr = getKstDateStr(), now = new Date()) {
    const timeZone = typeof profile?.timeZone === 'string' ? profile.timeZone.trim() : '';
    if (!timeZone) return todayStr;
    try {
        return now.toLocaleDateString('en-CA', { timeZone });
    } catch (_) {
        return todayStr;
    }
}

/**
 * !내습관 끝줄에 쓸 오늘 상태. 읽은 회원 문서와 최근 기록만 본다.
 *
 * - done: 오늘 포인트를 받았는지. 앱 트리거는 기록에 포인트를 먼저 붙이고 몇 초 뒤에 lastLogDate 와
 *   currentStreak 을 고치므로 둘 중 하나만 오늘이어도 완료다. 그 사이에는 연속에 오늘 하루를 더한다.
 * - streak: 회원 문서의 값과 읽은 기록으로 센 값 중 큰 쪽. 오늘을 먼저 적고 어제를 나중에 적으면 앱은
 *   currentStreak 을 다시 고치지 않아(functions/runtime.js awardPoints) 회원 문서에는 1로 남는다.
 * - next: 다음에 받을 연속 보너스. 보너스는 평생 한 번이라 이미 받은 것(bonusClaimed)만 건너뛴다.
 *   달성만 하고 안 받은 것(achieved)은 연속이 다시 그 날 수에 닿아야 받을 수 있으므로 건너뛰지 않는다.
 * - claimable: 지금 앱에서 누르면 받는 보너스 목록. 연속 보너스는 연속이 끊기면 서버가 거절하므로
 *   (functions/runtime.js claimMilestoneBonus) 지금 연속이 닿아 있는 것만 넣는다.
 * - remaining: 오늘 더 받을 수 있는 포인트. 오늘 기록이 있을 때만.
 */
function describeTodayStatus(profile, records, today) {
    const todayRecord = (records || []).find((record) => record?.date === today) || null;
    const lastLogDate = String(profile?.lastLogDate || '').trim();
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(lastLogDate);
    const counted = dated && lastLogDate >= today;
    const done = counted || Boolean(todayRecord && isActiveLog(todayRecord));
    const stored = resolveStreak(profile || {}, records, today);
    const streak = Math.max(done && !counted ? stored + 1 : stored, dated ? calculateStreak(records, today) : 0);

    const saved = profile?.milestones && typeof profile.milestones === 'object' ? profile.milestones : {};
    // 높은 단계를 받았으면 앱은 그 아래를 모두 받은 것으로 본다(js/milestone-helpers.js).
    const highestClaimed = (category) => Math.max(0, ...MILESTONES[category]
        .filter(([days]) => saved[`${category}${days}`]?.bonusClaimed === true)
        .map(([days]) => days));

    const nextLevel = MILESTONES.streak.find(([days]) => days > Math.max(streak, highestClaimed('streak')));
    const next = nextLevel ? { days: nextLevel[0], points: nextLevel[1] } : null;

    const claimable = countDays(records, isActiveLog) < MILESTONE_SECTION_MIN_DAYS
        ? []
        : Object.keys(MILESTONES).flatMap((category) => {
            const claimed = highestClaimed(category);
            return MILESTONES[category]
                .filter(([days]) => days > claimed
                    && saved[`${category}${days}`]?.achieved === true
                    && (category !== 'streak' || days <= streak))
                .map(([days, points]) => ({ category, days, points }));
        });

    const awarded = getAwardMap(todayRecord);
    const remaining = done && todayRecord
        ? Object.entries(DAILY_POINT_CAPS)
            .map(([category, cap]) => ({ category, points: cap - Math.min(cap, Math.max(0, Number(awarded[`${category}Points`]) || 0)) }))
            .filter(({ points }) => points > 0)
        : [];

    return { done, streak, next, claimable, remaining, todayRecord };
}

/** 공개 설정이 적힌 가장 최근 기록. 자동 저장 문서(걸음·체중 등)에는 설정이 없다. records 는 날짜순. */
function findLatestRecordWithSettings(records) {
    return [...(records || [])].reverse()
        .find((record) => record?.shareSettings && typeof record.shareSettings === 'object');
}

module.exports = {
    findLatestRecordWithSettings,
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMeditation,
    hasMind,
    isGratitudeQuotableOn,
    isActiveLog,
    getSleepHours,
    describeSleep,
    describeExercise,
    hasPrivateExerciseDetails,
    NO_EXERCISE_DETAILS,
    getKstDateStr,
    shiftDateStr,
    daysBetween,
    recordsInLastDays,
    resolveMemberToday,
    countDays,
    progressBar,
    calculateStreak,
    resolveStreak,
    resolveProfileToday,
    describeTodayStatus
};
