/**
 * 회원이 보낸 말을 로그에 남길 모양으로 바꾼다.
 *
 * 앱 방침은 단톡방에서 '입력한 명령어'만 모은다고 적는다. 자유 질문에는 병력·수치 같은 건강 이야기가 들어가므로
 * 원문은 남기지 않고 길이만 남긴다. 명령 뒤에 붙은 말(연결 코드, 친구 코드, 질문)도 마찬가지다.
 */

// 명령의 첫 낱말. 여기 없는 말은 자유 질문으로 보고 길이만 남긴다. 빠뜨려도 내용이 새지 않는 쪽이다.
const COMMAND_NAMES = new Set([
    '오늘', '아침', '내습관', '기록', '내기록', '주간', '주간리포트', '클래스', '현황', '우리반',
    '연결', '등록', '연결해제', '등록해제', '내코드', '친구', '공유', '인증공유',
    '해빛', '햇빛', '명상', '이야기', '해빛기록', '하루기록', '해빛영상', '하루영상',
    '안내', '시작', '가이드', '앱', '도움말', '명령어', '순위', '주간순위', '랭킹',
    '지난주베스트', '주간베스트', '지난주순위', '지난주', '지난달베스트', '월간베스트', '지난달순위', '월간순위', '지난달',
    '업데이트', 'hbt', '토큰', '해빛토큰', '영상추천', '추천영상', '유튜브추천', '식단', '운동', '마음',
    '게임', '오늘의게임'
]);

function describeMessageForLog(message) {
    const body = String(message || '').trim().replace(/^!\s*/, '');
    const name = body.split(/\s/)[0].toLowerCase();
    if (!COMMAND_NAMES.has(name)) return `free text (${body.length} chars)`;

    const rest = body.slice(name.length).trim();
    return rest ? `!${name} (+${rest.length} chars)` : `!${name}`;
}

module.exports = { describeMessageForLog, COMMAND_NAMES };
