/**
 * 봇이 회원에게 그대로 말하는 앱 규칙 숫자. 앱이 바꾸면 여기만 고친다.
 */

// HBT 전환: 웹 앱 자산 탭에서 이 포인트부터, 이 포인트 단위로 (habitschool functions/runtime.js).
// 1,000P는 웹에만 뜨는 안내 줄의 기준이지 전환 조건이 아니다.
const HBT_CONVERSION_STEP_POINTS = 100;

// 하루 포인트 상한 (habitschool functions/points-utils.js DAILY_POINT_CAPS)
const DAILY_POINT_CAPS = { diet: 30, exercise: 30, mind: 20 };

// 마일스톤 [날 수, 보너스P] (habitschool functions/runtime.js refreshMilestoneStateForUser, 2026-12-10 확인).
// streak 은 연속 기록, 나머지는 그 분야로 포인트를 받은 날의 합계다. 회원 문서의 이름은 'streak30' 꼴이다.
const CATEGORY_MILESTONES = [[1, 15], [3, 20], [7, 25], [14, 25], [30, 50]];
const MILESTONES = {
    streak: [[1, 20], [3, 25], [7, 45], [14, 50], [30, 50], [60, 100]],
    diet: CATEGORY_MILESTONES,
    exercise: CATEGORY_MILESTONES,
    mind: CATEGORY_MILESTONES
};
// 앱은 기록한 날이 이만큼 되기 전에는 「나의 마일스톤」 칸을 숨긴다(js/app-core.js 대시보드 단계 established).
const MILESTONE_SECTION_MIN_DAYS = 4;

module.exports = {
    HBT_CONVERSION_STEP_POINTS,
    DAILY_POINT_CAPS,
    MILESTONES,
    MILESTONE_SECTION_MIN_DAYS
};
