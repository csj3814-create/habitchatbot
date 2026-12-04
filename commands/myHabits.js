/**
 * !내습관: 연결된 사용자의 최근 기록과 7일 추세를 요약합니다.
 *
 * 단톡방(sharedRoom)은 약 200명이 본다. 그곳에서는
 *  - 체중·혈당 수치를 싣지 않는다(앱 방침의 민감정보). 1:1 채널과 앱에서는 본다.
 *  - 감사일기 문장은 회원이 마음을 공개한 경우에만 인용한다(앱 v607 회원 단위 공개 설정).
 *    앱 갤러리가 싣지 않는 날짜에 쓴 글도 인용하지 않는다(isGratitudeQuotableOn).
 *  - 잔 시간은 회원이 마음을 공개한 경우에만 보인다.
 *  - 워치 운동 시간·거리와 걸음 수는 회원이 운동을 공개한 경우에만 보인다.
 */

const {
    getUserRecords,
    getUserProfile,
    normalizeShareSettings,
    resolveEffectiveShareSettings,
    hidesInSharedRoom
} = require('../modules/appFirebase');
const { getMapping, getDisplayName } = require('../modules/userMapping');
const { buildUnlinkedMessage } = require('../modules/chatLink');
const { loadLeaderboardLabels } = require('../modules/leaderboardLabels');
const { countDietPhotos, summarizeDayDiet } = require('../modules/dietGrades');
const {
    hasDiet,
    hasExercise,
    hasSleep,
    hasGratitude,
    hasMeditation,
    isGratitudeQuotableOn,
    isActiveLog,
    describeSleep,
    describeExercise,
    hasPrivateExerciseDetails,
    NO_EXERCISE_DETAILS,
    getKstDateStr,
    recordsInLastDays,
    resolveMemberToday,
    countDays,
    progressBar,
    resolveStreak
} = require('../modules/statsHelpers');

const SHARED_ROOM_METRICS_HINT = '체중·혈당은 앱이나 해빛코치 1:1의 !내습관에서 볼 수 있어요.';

async function handleMyHabits(user, { sharedRoom = false, todayStr = getKstDateStr() } = {}) {
    let displayName = getDisplayName(user);
    const mapping = await getMapping(user);

    if (!mapping) {
        return buildUnlinkedMessage(user);
    }

    let records;
    try {
        records = await getUserRecords(mapping.googleUid, 30);
    } catch (error) {
        return `오류: ${error.message}`;
    }

    // 이름 숨김은 순위와 같은 규칙(회원 설정, 없으면 공개 설정이 있는 최신 기록)으로 본다.
    // Health Connect·체중 자동 저장 문서는 shareSettings 없이 저장되므로 건너뛴다(buildLeaderboardFromRecords).
    // 회원 문서를 못 읽거나 없으면 보낸 사람의 대화명을 그대로 쓴다 — 방에 이미 보이는 이름이다.
    const latestWithSettings = [...records].reverse()
        .find((record) => record.shareSettings && typeof record.shareSettings === 'object');
    const labels = await loadLeaderboardLabels([{
        uid: mapping.googleUid,
        displayName,
        email: mapping.googleEmail,
        latestRecordHidesIdentity: latestWithSettings?.shareSettings?.hideIdentity === true
    }], { keepNameOnReadFailure: true });
    displayName = labels[mapping.googleUid] || displayName;

    if (records.length === 0) {
        return `${displayName}님은 최근 기록이 아직 없어요.\n해빛스쿨 앱에 오늘 기록을 남기고 다시 확인해 보세요.`;
    }

    // 마지막 기록은 내용이 있는 날(기록한 날)이다. Health Connect 회원은 앱을 열기만 해도 오늘 문서가
    // 생겨(v507) 어제의 실제 기록을 가렸다. 그런 날이 하나도 없으면 가장 최근 문서를 쓴다.
    const newest = records[records.length - 1];
    const latest = [...records].reverse().find(isActiveLog) || newest;
    // 연속 기록은 앱이 회원 문서에 적어 둔 값을 쓴다. 위에서 읽은 30건으로 세면 30일이 상한이다.
    let profile = null;
    let profileLoaded = false;
    try {
        profile = await getUserProfile(mapping.googleUid);
        profileLoaded = true;
    } catch (error) {
        console.warn('[MyHabits] Could not load the profile for the streak:', error.message);
    }
    // 문서가 없으면(30일 보관 등) 빈 문서로 넘겨 0 이 된다. 기록으로 직접 세는 것은 읽기에 실패했을 때뿐이다.
    const streak = resolveStreak(profileLoaded ? (profile || {}) : null, records, todayStr);
    // 막대는 최근 7일(달력)만 센다. 마지막 기록과 그 세부는 날짜와 함께 마지막으로 기록한 날을 보인다.
    const recentRecords = recordsInLastDays(records, 7, resolveMemberToday(records, todayStr));

    const dietDays = countDays(recentRecords, hasDiet);
    const exerciseDays = countDays(recentRecords, hasExercise);
    const sleepDays = countDays(recentRecords, hasSleep);
    const gratitudeDays = countDays(recentRecords, hasGratitude);
    const meditationDays = countDays(recentRecords, hasMeditation);

    // 앱의 식단 칸은 시간이 아니라 순서다(첫 번째~여섯 번째 식사). 사진 수와 앱 식단 등급만 보인다.
    const dietPhotos = countDietPhotos(latest);
    const dietDay = summarizeDayDiet(latest);

    // 워치 운동·걸음의 시간·거리·수는 단톡방에서 회원이 운동을 숨겼으면(유효 hideExercise) 빼고
    // '워치 운동 1건'만 보인다. 회원 설정을 모르면(읽기 실패·문서 없음) 숨긴다.
    const hideExercise = sharedRoom && hasPrivateExerciseDetails(latest)
        && hidesInSharedRoom(latest, profile, 'hideExercise');
    const exerciseText = describeExercise(latest, { hideDetails: hideExercise })
        || (hasExercise(latest) ? NO_EXERCISE_DETAILS : '');

    let msg = `${displayName}님의 습관 현황\n──────────\n`;
    if (recentRecords.length === 0) {
        msg += '최근 7일 기록이 없어요\n';
    } else {
        msg += `식단: ${progressBar(dietDays)}\n`;
        msg += `운동: ${progressBar(exerciseDays)}\n`;
        msg += `수면: ${progressBar(sleepDays)}\n`;
        msg += `감사: ${progressBar(gratitudeDays)}\n`;
        if (meditationDays > 0) {
            msg += `명상: ${progressBar(meditationDays)}\n`;
        }
    }

    msg += `──────────\n`;
    msg += `마지막 기록: ${latest.date}\n`;

    if (dietPhotos > 0 || dietDay) {
        const dietParts = [];
        if (dietPhotos > 0) dietParts.push(`사진 ${dietPhotos}장`);
        if (dietDay) dietParts.push(`등급 ${dietDay.grade}`);
        msg += `식단: ${dietParts.join(' · ')}\n`;
    }

    if (exerciseText) {
        msg += `운동: ${exerciseText}\n`;
    }

    // 잔 시간은 단톡방에서 회원이 마음을 숨겼으면(유효 hideMind) 빼고 '기록 있음'만 보인다. 앱은 마음
    // 공유를 끄면 수면 시간까지 마음 칸 전체를 갤러리에서 뺀다(habitschool functions/gallery-posts.js).
    // 회원 설정을 모르면(읽기 실패·문서 없음) 숨긴다.
    const sleep = describeSleep(latest);
    if (sleep && sharedRoom && hidesInSharedRoom(latest, profile, 'hideMind')) {
        msg += '수면: 기록 있음\n';
    } else if (sleep) {
        msg += `수면: ${sleep}\n`;
    }

    if (hasGratitude(latest)) {
        // 인용은 기록 문서에 공개된 글(sleepAndMind.gratitude)만 쓴다. 마음 공유를 끈 날은 그 글이 비어
        // 있고 gratitudeWritten(앱 v632)만 남으므로 '기록 있음'으로 둔다.
        // 단톡방에서 회원 설정을 알 수 없으면 인용하지 않는다. 숨긴 회원의 문장이 방에 나가면 되돌릴 수 없다.
        // 읽기 실패뿐 아니라 회원 문서가 없을 때도 그렇다: 앱은 30일 보관(탈퇴 유예) 중인 회원의
        // users 문서를 account_holds 로 옮기고 daily_logs 는 남긴다(habitschool functions/account-deletion.js).
        // 앱 갤러리가 싣지 않는 날짜(07-11~10-15, 영어 앱은 10-21 전)에 쓴 글도 방에는 인용하지 않는다.
        const publicText = typeof latest.sleepAndMind?.gratitude === 'string' ? latest.sleepAndMind.gratitude.trim() : '';
        const quoteAllowed = publicText && (!sharedRoom || (isGratitudeQuotableOn(latest.date, latest.gratitudeLocale)
            && profileLoaded && profile && !normalizeShareSettings(
                resolveEffectiveShareSettings(latest.shareSettings, profile?.settings?.shareSettings)
            ).hideMind));
        if (quoteAllowed) {
            const gratitude = publicText.length > 30 ? `${publicText.slice(0, 30)}...` : publicText;
            msg += `감사: "${gratitude}"\n`;
        } else {
            msg += '감사: 기록 있음\n';
        }
    }

    // 체중·혈당은 포인트와 상관없이 적으므로(체중만 적은 날도 문서가 생긴다) 가장 최근 문서에서 본다.
    if (sharedRoom && (newest.metrics?.weight || newest.metrics?.glucose)) {
        msg += `${SHARED_ROOM_METRICS_HINT}\n`;
    } else if (newest.metrics?.weight || newest.metrics?.glucose) {
        const metrics = [];
        if (newest.metrics.weight) metrics.push(`체중 ${newest.metrics.weight}kg`);
        if (newest.metrics.glucose) metrics.push(`혈당 ${newest.metrics.glucose}`);
        msg += `지표: ${metrics.join(' | ')}\n`;
    }

    // 최근 7일이 비어 있으면 모든 분야가 0이라 한 분야를 집어 말하지 않는다.
    if (recentRecords.length > 0) {
        const weakestArea = [
            { label: '식단', count: dietDays },
            { label: '운동', count: exerciseDays },
            { label: '수면', count: sleepDays },
            { label: '감사', count: gratitudeDays }
        ].reduce((min, item) => item.count < min.count ? item : min);

        if (weakestArea.count < 4) {
            msg += `\n최근 7일은 ${weakestArea.label} 쪽을 조금 더 챙기면 좋아요.`;
        } else {
            msg += `\n전반적으로 고르게 잘 챙기고 있어요.`;
        }
    }

    if (streak >= 7) {
        msg += `\n연속 기록 ${streak}일째예요. 정말 좋아요.`;
    } else if (streak > 0) {
        msg += `\n연속 기록 ${streak}일째예요. 오늘도 이어가 볼까요?`;
    } else {
        msg += `\n오늘 기록을 남기면 연속 기록이 다시 시작돼요.`;
    }

    return msg;
}

module.exports = { handleMyHabits };
