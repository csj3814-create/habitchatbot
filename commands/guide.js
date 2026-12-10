/**
 * General onboarding / help text for chatbot users.
 *
 * 새 회원은 기본 앱으로 보낸다. 예전에는 4탭짜리 심플형(/simple/)으로 보냈는데, 기본 앱이
 * 새 회원에게 기록 탭부터 보여 주고 나머지를 단계별로 열게 되면서(v596) 역할이 겹쳤다.
 * 심플형에는 자산·갤러리 탭이 없어 첫걸음 배지를 받을 곳도, !공유 카드도 없다.
 * 2026-11-11 GA4: 최근 28일 심플형 방문 34명 중 기록을 저장한 사람은 1명.
 *
 * !안내 는 카카오 1:1 에서 300자에서 잘린다(utils/kakaoTemplate.js). 그 안에 들어가야 한다.
 * !명령어 는 카톡이 「전체보기」로 접는 500자 안에 들어가야 한다.
 */

// 방에 보여 주는 주소는 짧은 입구를 쓴다. habitschool.kr 은 앱(habitschool.web.app)으로 넘겨 주므로
// 로그인 상태가 나뉘지 않는다(habitschool index.html 머리 스크립트, 2026-11-22 연결).
// 초대 링크처럼 ?ref= 를 붙이는 주소는 그대로 utils/appLinks.js 의 web.app 을 쓴다.
const SHORT_APP_URL = 'https://habitschool.kr/';

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.habitschool.app';

async function handleGuide() {
    return `해빛코치 참여 안내

1. 아래 링크를 눌러서 들어가세요
${SHORT_APP_URL}

2. 구글 로그인을 하세요

3. 앱으로 설치하세요
안드로이드로 처음 오셨으면 플레이 스토어 해빛스쿨
아이폰·PC는 내 기록 탭에서 홈 화면에 앱 설치

4. 매일의 식단 운동 마음을 기록하세요
첫 기록을 남기면 200P 선물이 들어와요

챗봇에서 바로 써보세요
!오늘 - 오늘 기록 요약
!내습관 - 내 기록 보기
!주간 - 주간 리포트
!공유 - 인증 카드 만들기
!명령어 - 전체 명령어 보기`;
}

/** !명령어: 단톡방에서 쓸 수 있는 명령 전체. 새 명령을 만들면 여기에도 넣는다(테스트가 하나씩 보내 본다). */
async function handleCommandList() {
    return `해빛코치 명령어

[내 기록]
!내습관 - 최근 7일과 연속 기록
!주간 - 주간 리포트
!식단 !운동 !마음 - 현황과 AI 코칭
!공유 - 인증 카드
!해빛기록 - 하루 기록 링크
!해빛영상 - 하루 영상

[모두의 기록]
!오늘 - 오늘 기록 요약
!현황 - 이번 주 현황
!순위 - 최근 7일 기록 순위
!지난주베스트 !지난달베스트

[연결·친구]
!연결 - 앱 계정 연결
!내코드 - 내 친구 코드
!친구 - 친구 맺는 법

[해빛스쿨]
!안내 - 시작 방법
!앱 - 앱 주소
!HBT - 포인트와 HBT
!업데이트 - 앱 새 소식
!해빛 - 소개 영상
!명상 - 호흡 실습 영상
!이야기 - 해빛 이야기
!영상추천 - 건강 영상

궁금한 것은 ! 뒤에 바로 적어 주세요.
예: !잠이 안 올 때 어떻게 해요?`;
}

async function handleApp() {
    return `해빛스쿨 앱 안내

${SHORT_APP_URL}

구글 로그인 후 식단 운동 마음을 기록하세요.
첫 기록을 남기면 200P 선물이 들어와요.

포인트로 이런 것도 해요
· 해빛 코칭: 해빛코치가 4주 기록을 읽고 해빛닥터가 한마디 (처음 300P)
· 소모임: 4주에 14번 채우면 500P

안드로이드는 플레이 스토어 앱을 쓰면
걸음수와 수면이 자동으로 들어와요
${PLAY_STORE_URL}

챗봇
!오늘 !내습관 !주간 !공유 !HBT !업데이트
전체 명령어는 !명령어`;
}

module.exports = { handleGuide, handleCommandList, handleApp, PLAY_STORE_URL, SHORT_APP_URL };
