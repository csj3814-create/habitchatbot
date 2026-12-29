/**
 * !아침 — 오늘 해 볼 쉬운 습관 하나와, 어제 함께 기록한 사람 수.
 *
 * 그날 첫 기록의 절반이 오전 6~11시에 올라오는데 기록 이야기를 하는 예약 !오늘 은 밤에만 나간다
 * (2026-12-14~27, 합계만 확인). 아침 안내 글의 첫 줄에 `!아침` 을 얹어 쓴다.
 * 방에는 인원만 말한다. 이름과 기록 내용은 쓰지 않는다.
 */

const { getGalleryByDate, getActivityBetween } = require('../modules/appFirebase');
const { hasDiet, hasExercise, hasMind, isActiveLog, getKstDateStr, shiftDateStr, daysBetween } = require('../modules/statsHelpers');
const { weekdayOf, isRunning, countWeek } = require('../modules/weeklyThree');
const { SHORT_APP_URL } = require('./guide');

// tab 은 앱 주소의 # 뒤에 붙는 탭 이름이다. 마음 탭의 이름은 sleep 이다(habitschool js/auth.js hashTab).
const AREAS = {
    diet: { icon: '🥗', label: '식단', tab: 'diet', has: hasDiet },
    exercise: { icon: '🏃', label: '운동', tab: 'exercise', has: hasExercise },
    mind: { icon: '🌙', label: '마음', tab: 'sleep', has: hasMind }
};

// 식단, 운동, 마음이 하루씩 돌아간다. 개수가 7의 배수가 아니어야 요일마다 같은 것이 나오지 않는다.
// how 에는 앱이 기록으로 인정하는 것만 적는다(habitschool functions/points-utils.js calculateServerAwardedPoints,
// 2026-12-28 확인): 식사 사진, 운동 인증샷·영상, 수면 캡처, 감사일기, 명상. 걸음 수 캡처는 8,000보부터라 적지 않는다.
// 약이나 혈당과 얽히는 행동(굶기, 센 운동)은 넣지 않는다.
const MISSIONS = [
    { area: 'diet', title: '아침 식사 사진 한 장', how: '먹기 전에 한 장 찍어 식단 탭에 올려요.' },
    { area: 'exercise', title: '식사 뒤 10분 걷기', how: '걷는 길 사진 한 장을 운동 인증샷으로 올려요.' },
    { area: 'mind', title: '고마운 일 하나 적기', how: '마음 탭 감사일기에 한 줄이면 충분해요.' },
    { area: 'diet', title: '채소 반찬 하나 더', how: '식사 사진을 식단 탭에 올려요.' },
    { area: 'exercise', title: '한 층은 계단으로', how: '계단 사진 한 장을 운동 인증샷으로 올려요.' },
    { area: 'mind', title: '어젯밤 잠 돌아보기', how: '수면 앱 화면을 캡처해 마음 탭에 올려요.' },
    { area: 'diet', title: '채소부터 천천히 먹기', how: '식사 사진을 식단 탭에 올려요.' },
    { area: 'exercise', title: '5분 스트레칭', how: '사진 한 장을 운동 인증샷으로 올려요.' },
    { area: 'mind', title: '잠깐 멈추고 천천히 숨쉬기', how: '마음 탭에서 명상을 하고 기록해요.' }
];

const missionOf = (dateStr) => MISSIONS[daysBetween('2026-01-01', dateStr) % MISSIONS.length];

/** 어제 인원 한 줄. 못 읽었거나 기록이 없으면 빈 글이고, 오늘의 한 가지는 그대로 나간다. */
async function yesterdayLine(dateStr, { label, has }) {
    let logs;
    try {
        logs = (await getGalleryByDate(shiftDateStr(dateStr, -1))).filter(isActiveLog);
    } catch (error) {
        console.warn('[Morning] Yesterday count failed:', error.message);
        return '';
    }

    const people = (list) => new Set(list.map(({ userId }) => userId)).size;
    const all = people(logs);
    if (all === 0) return '';
    const inArea = people(logs.filter(has));
    return inArea > 0
        ? `👥 어제는 ${all}명이 기록했고, ${label}은 ${inArea}명이 남겼어요.`
        : `👥 어제는 ${all}명이 기록했어요.`;
}

/** 월요일에 여는 「이번 주 3번 함께」. 지난주 인원을 못 읽으면 그 줄만 빠진다. */
async function weekOpening(dateStr) {
    let done = 0;
    try {
        const logs = await getActivityBetween(shiftDateStr(dateStr, -7), shiftDateStr(dateStr, -1));
        done = countWeek(logs.filter(isActiveLog)).done;
    } catch (error) {
        console.warn('[Morning] Last week count failed:', error.message);
    }
    return [
        '🤝 이번 주 3번 함께',
        '이번 주에 세 번만 기록해 봐요. 하루에 하나만 올려도 한 번이에요.',
        done > 0 && `지난주에는 ${done}명이 세 번 이상 기록했어요.`
    ].filter(Boolean).join('\n');
}

/** 오늘의 한 가지 아래에 붙는 함께하는 이야기. 월요일은 이번 주를 열고, 다른 날은 어제 인원을 말한다. */
async function togetherLines(dateStr, area) {
    const weekday = isRunning(dateStr) ? weekdayOf(dateStr) : -1;
    if (weekday === 0) return weekOpening(dateStr);
    return [
        await yesterdayLine(dateStr, area),
        // 금·토·일이면 사흘이라, 금요일이 이번 주에 새로 시작할 수 있는 마지막 날이다.
        weekday === 4 && '🤝 오늘 시작해도 이번 주 3번을 채울 수 있어요.'
    ].filter(Boolean).join('\n');
}

async function handleMorning({ dateStr = getKstDateStr() } = {}) {
    const mission = missionOf(dateStr);
    const area = AREAS[mission.area];
    const [, month, day] = dateStr.split('-').map(Number);

    return [
        `☀️ 오늘의 한 가지 (${month}/${day})`,
        `${area.icon} ${mission.title}`,
        mission.how,
        await togetherLines(dateStr, area).then((line) => line && `\n${line}`),
        `\n📱 오늘 ${area.label} 기록하기\n${SHORT_APP_URL}#${area.tab}`
    ].filter(Boolean).join('\n');
}

module.exports = { handleMorning, missionOf, MISSIONS, AREAS };
