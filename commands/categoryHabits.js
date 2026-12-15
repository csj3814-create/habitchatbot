/**
 * !식단 / !운동 / !마음 명령 요약과 짧은 AI 코칭
 */

const { getUserRecords, getUserProfile, hidesInSharedRoom } = require('../modules/appFirebase');
const { getMapping, getDisplayName, buildIdentityKey } = require('../modules/userMapping');
const { buildUnlinkedMessage } = require('../modules/chatLink');
const { usesRunbickersApp, buildMissingTabMessage, COACH_NOTE } = require('../modules/runbickersApp');
const { sanitizeModelText, sendWithTimeout } = require('../utils/gemini');
const {
    countDietPhotos,
    summarizeDayDiet,
    summarizePeriodDiet,
    formatFailedChecks
} = require('../modules/dietGrades');
const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMeditation,
    hasMind,
    describeSleep,
    describeExercise,
    NO_EXERCISE_DETAILS,
    getKstDateStr,
    recordsInLastDays,
    resolveMemberToday,
    countDays,
    progressBar
} = require('../modules/statsHelpers');

const NO_RECENT_RECORDS = '최근 7일 기록이 없어요';

function notRegistered(user) {
    return buildUnlinkedMessage(user);
}

/**
 * 막대는 최근 7일(달력)만 센다. 7건을 7일로 세면 한 달에 7번 기록한 회원도 7/7일이 된다.
 * 문서는 날짜마다 하나라 7건이면 최근 7일이 다 들어온다.
 */
function recentBar(recent, days) {
    return recent.length === 0 ? NO_RECENT_RECORDS : progressBar(days);
}

/** 공개 설정과 런비커스 앱 여부를 본다. 못 읽으면 null 이고, 단톡방에서는 세부를 가린다(hidesInSharedRoom). */
async function loadProfile(googleUid) {
    try {
        return await getUserProfile(googleUid);
    } catch (error) {
        console.warn('[CategoryHabits] Could not load the profile:', error.message);
        return null;
    }
}

function withCoachNote(prompt, profile) {
    return usesRunbickersApp(profile) ? `${COACH_NOTE}\n\n${prompt}` : prompt;
}

// 부르는 쪽이 시간을 정하지 않아도 멈춘 Gemini 가 현황 답까지 붙잡지 않게 하는 상한.
const DEFAULT_COACHING_TIMEOUT_MS = 40000;

/**
 * 시간을 넘기면 오류일 때처럼 null 을 돌려 코칭 줄만 빠지고 현황은 그대로 나가게 한다.
 */
async function getAiCoaching(getChatSession, sessionKey, prompt, timeoutMs = DEFAULT_COACHING_TIMEOUT_MS) {
    try {
        const session = getChatSession(sessionKey);
        const result = await sendWithTimeout(session, prompt, timeoutMs);
        return sanitizeModelText(result.response.text()).slice(0, 180);
    } catch (error) {
        console.warn('[CategoryHabits] AI coaching failed:', error.message);
        return null;
    }
}

async function handleDiet(
    user,
    getChatSession = null,
    { todayStr = getKstDateStr(), sharedRoom = false, coachingTimeoutMs } = {}
) {
    const displayName = getDisplayName(user);
    const mapping = await getMapping(user);
    if (!mapping) return notRegistered(user);

    let records;
    try {
        records = await getUserRecords(mapping.googleUid, 7);
    } catch (error) {
        return `오류: ${error.message}`;
    }

    const profile = await loadProfile(mapping.googleUid);
    if (usesRunbickersApp(profile) && !records.some(hasDiet)) return buildMissingTabMessage(displayName, '식단');

    if (records.length === 0) {
        return `${displayName}님은 아직 식단 기록이 없어요.\n해빛스쿨 앱에서 식단을 기록한 뒤 다시 확인해 보세요.`;
    }

    const recent = recordsInLastDays(records, 7, resolveMemberToday(records, todayStr));
    const dietDays = countDays(recent, hasDiet);
    // 마지막 기록은 식단으로 인정된 날이다(!운동·!마음 과 같다). 지난 날짜로 올려 포인트 맵이 없는 날을 보이면
    // 7일 막대는 0인데 마지막 기록만 그날로 나온다.
    const latest = [...records].reverse().find(hasDiet);

    // 단톡방에서는 회원이 식단을 숨겼으면(유효 hideDiet) 사진 수와 등급을 빼고 기록했다는 것만 보인다.
    // 회원 설정을 못 읽으면 가린다. 코칭 답도 방에 올라가므로 같이 따른다.
    const hidesDiet = (record) => sharedRoom && hidesInSharedRoom(record, profile, 'hideDiet');

    const day = latest && !hidesDiet(latest) ? summarizeDayDiet(latest) : null;
    // 7일 평균도 인정된 날의 식사만 센다. 지난 날짜로 올린 날의 등급이 0/7 막대 아래 평균으로 나오지 않게 한다.
    const week = summarizePeriodDiet(recent.filter((record) => hasDiet(record) && !hidesDiet(record)));

    let msg = `${displayName}님의 식단 현황\n────────\n`;
    msg += `기록: ${recentBar(recent, dietDays)}\n`;
    if (latest) {
        msg += `마지막 기록: ${latest.date}\n`;
    }
    if (latest && !hidesDiet(latest)) {
        const photos = countDietPhotos(latest);
        msg += `식사 사진: ${photos > 0 ? `${photos}장` : '없음'}\n`;
    }
    // 앱 식단 분석의 등급(체크 5개, S~F). 분석하지 않은 사진만 있으면 등급 줄을 내지 않는다.
    if (day) {
        msg += `식단 등급: ${day.grade} (${day.meals}끼)\n`;
        msg += `${formatFailedChecks(day.failed)}\n`;
    }
    if (week && week.meals > (day?.meals || 0)) {
        msg += `최근 7일 평균: ${week.grade} (${week.meals}끼)\n`;
    }

    if (getChatSession) {
        const lines = records.filter(hasDiet).map(record => {
            if (hidesDiet(record)) return `${record.date}: 기록 있음`;
            const parts = [`사진 ${countDietPhotos(record)}장`];
            const summary = summarizeDayDiet(record);
            if (summary) {
                parts.push(`등급 ${summary.grade}`);
                if (summary.failed.length > 0) parts.push(formatFailedChecks(summary.failed));
            }
            return `${record.date}: ${parts.join(', ')}`;
        });

        const coaching = await getAiCoaching(
            getChatSession,
            `diet:${buildIdentityKey(user)}`,
            withCoachNote(`${displayName}의 최근 식단 기록(등급은 앱의 체크 5개 기준: 채소·단백질·초가공·탄수화물·나트륨, 5개 통과 S ~ 0개 F):\n${lines.join('\n')}\n\n식단 코칭을 두 문장 이내로 해 주세요.`, profile),
            coachingTimeoutMs
        );

        if (coaching) {
            msg += `\n해빛코치: ${coaching}`;
        }
    }

    return msg;
}

async function handleExercise(
    user,
    getChatSession = null,
    { todayStr = getKstDateStr(), sharedRoom = false, coachingTimeoutMs } = {}
) {
    const displayName = getDisplayName(user);
    const mapping = await getMapping(user);
    if (!mapping) return notRegistered(user);

    let records;
    try {
        records = await getUserRecords(mapping.googleUid, 7);
    } catch (error) {
        return `오류: ${error.message}`;
    }

    if (records.length === 0) {
        return `${displayName}님은 아직 운동 기록이 없어요.\n해빛스쿨 앱에서 운동을 기록한 뒤 다시 확인해 보세요.`;
    }

    const profile = await loadProfile(mapping.googleUid);
    const recent = recordsInLastDays(records, 7, resolveMemberToday(records, todayStr));
    const exerciseDays = countDays(recent, hasExercise);
    // 마지막 기록은 운동으로 인정된 날이다. 앱을 열기만 해서 저장된 오늘 문서(exercise 칸만 있는)가
    // 실제 운동한 날을 가리지 않게.
    const latest = [...records].reverse().find(hasExercise);

    // 단톡방에서는 회원이 운동을 숨겼으면(유효 hideExercise) 시간·거리·걸음을 빼고 건수만 보인다.
    // 회원 설정을 못 읽으면 가린다. 코칭 답도 방에 올라가므로 같이 따른다.
    const describe = (record) => describeExercise(record, {
        hideDetails: sharedRoom && hidesInSharedRoom(record, profile, 'hideExercise')
    }) || NO_EXERCISE_DETAILS;

    let msg = `${displayName}님의 운동 현황\n────────\n`;
    msg += `기록: ${recentBar(recent, exerciseDays)}\n`;

    if (latest) {
        msg += `마지막 기록: ${latest.date}\n`;
        msg += `운동: ${describe(latest)}\n`;
    }

    if (getChatSession) {
        const lines = records.filter(hasExercise).map(record => `${record.date}: ${describe(record)}`);

        const coaching = await getAiCoaching(
            getChatSession,
            `exercise:${buildIdentityKey(user)}`,
            withCoachNote(`${displayName}의 최근 운동 기록:\n${lines.join('\n')}\n\n운동 코칭을 두 문장 이내로 해 주세요.`, profile),
            coachingTimeoutMs
        );

        if (coaching) {
            msg += `\n해빛코치: ${coaching}`;
        }
    }

    return msg;
}

async function handleMind(
    user,
    getChatSession = null,
    { todayStr = getKstDateStr(), sharedRoom = false, coachingTimeoutMs } = {}
) {
    const displayName = getDisplayName(user);
    const mapping = await getMapping(user);
    if (!mapping) return notRegistered(user);

    let records;
    try {
        records = await getUserRecords(mapping.googleUid, 7);
    } catch (error) {
        return `오류: ${error.message}`;
    }

    const profile = await loadProfile(mapping.googleUid);
    if (usesRunbickersApp(profile) && !records.some(hasMind)) return buildMissingTabMessage(displayName, '마음');

    if (records.length === 0) {
        return `${displayName}님은 아직 마음 기록이 없어요.\n해빛스쿨 앱에서 수면이나 감사 기록을 남긴 뒤 다시 확인해 보세요.`;
    }

    const recent = recordsInLastDays(records, 7, resolveMemberToday(records, todayStr));
    const sleepDays = countDays(recent, hasSleep);
    const gratitudeDays = countDays(recent, hasGratitude);
    const meditationDays = countDays(recent, hasMeditation);
    // 마지막 기록은 마음으로 인정된 날이다. 앱을 열기만 해서 저장된 오늘 문서가 가리지 않게.
    const latest = [...records].reverse().find(hasMind);

    // 단톡방에서는 회원이 마음을 숨겼으면(유효 hideMind) 잔 시간을 빼고 수면을 했다는 것만 보인다.
    // 앱은 마음 공유를 끄면 수면 시간까지 마음 칸 전체를 갤러리에서 뺀다(habitschool functions/gallery-posts.js).
    // 회원 설정을 못 읽으면 가린다. 코칭 답도 방에 올라가므로 같이 따른다.
    const hidesSleepHours = (record) => sharedRoom && hidesInSharedRoom(record, profile, 'hideMind');

    let msg = `${displayName}님의 마음 현황\n────────\n`;
    if (recent.length === 0) {
        msg += `${NO_RECENT_RECORDS}\n`;
    } else {
        msg += `수면: ${progressBar(sleepDays)}\n`;
        msg += `감사: ${progressBar(gratitudeDays)}\n`;
        if (meditationDays > 0) {
            msg += `명상: ${progressBar(meditationDays)}\n`;
        }
    }

    if (latest) {
        msg += `마지막 기록: ${latest.date}\n`;
        const sleep = describeSleep(latest);
        if (sleep && hidesSleepHours(latest)) {
            msg += `수면 기록 있음\n`;
        } else if (sleep) {
            msg += `수면 시간: ${sleep}\n`;
        }
        // 마음 공유를 끈 날의 감사일기(gratitudeWritten)도 건수로는 센다. 글은 내보내지 않는다.
        if (hasGratitude(latest)) {
            msg += `감사 기록 있음\n`;
        }
        if (hasMeditation(latest)) {
            msg += `명상 완료\n`;
        }
    }

    if (getChatSession) {
        // 세부가 하나도 없는 날은 넘기지 않는다. '날짜: ' 빈 줄은 기록 없는 날처럼 읽힌다.
        const lines = records
            .map(record => {
                const parts = [];
                const sleep = describeSleep(record);
                if (sleep && !hidesSleepHours(record)) parts.push(`수면 ${sleep}`);
                else if (sleep || hasSleep(record)) parts.push('수면');
                if (hasGratitude(record)) parts.push('감사');
                if (hasMeditation(record)) parts.push('명상');
                return parts.length > 0 ? `${record.date}: ${parts.join(', ')}` : null;
            })
            .filter(Boolean);

        const coaching = await getAiCoaching(
            getChatSession,
            `mind:${buildIdentityKey(user)}`,
            withCoachNote(`${displayName}의 최근 마음 기록:\n${lines.join('\n')}\n\n마음 건강 코칭을 두 문장 이내로 해 주세요.`, profile),
            coachingTimeoutMs
        );

        if (coaching) {
            msg += `\n해빛코치: ${coaching}`;
        }
    }

    return msg;
}

module.exports = { handleDiet, handleExercise, handleMind };
