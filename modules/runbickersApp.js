/**
 * 런비커스 전용 앱을 쓰는 회원에게 없는 탭(식단·마음·자산)을 권하지 않기 위한 기준과 문구.
 * 앱 기준: habitschool js/partner-cover.js resolvePartnerCoverState, PARTNER_COVER_HIDDEN_TABS.
 * 기본 앱으로 바꾸면 status 가 'active' 가 아니게 되고, 그때는 다른 회원과 같다.
 */

const COACH_NOTE = [
    '[런비커스 앱 사용 중 - 앱 기능과 앱 기록 독려 규칙보다 우선]',
    '이 회원의 앱에는 내 기록·운동·갤러리 탭만 있고 식단·마음·자산 탭은 없어요.',
    '- 음식, 수면, 감정을 물으면 평소처럼 답하되, 식사·식단·수면·감사일기·명상을 앱에 기록하거나 사진을 올리라는 말은 절대 쓰지 마세요. 앱 기록을 권할 때는 운동(달리기)만 말하세요.',
    '- 포인트 사용, HBT 전환, 해빛 코칭, 기능 배지를 물으면 지금 쓰는 런비커스 앱에는 자산 탭이 없어서, 런비커스 모임 14번을 채우거나 4주가 끝난 뒤 기본 앱으로 바꾸면 쓸 수 있다고 먼저 말하세요.'
].join('\n');

function usesRunbickersApp(profile) {
    const cover = profile?.partnerCover;
    return cover?.id === 'runbickers' && cover?.status === 'active';
}

/** !식단·!마음 에 그 분야 기록이 없을 때의 답. */
function buildMissingTabMessage(displayName, label) {
    return `${displayName}님이 쓰는 런비커스 앱에는 ${label} 탭이 없어요.\n운동 기록은 !운동 으로 확인해 보세요.`;
}

module.exports = { usesRunbickersApp, buildMissingTabMessage, COACH_NOTE };
