/**
 * 날짜별 사용 횟수. 봇 RTDB `bot_metrics/{KST 날짜}/{bucket}/{name}` 에 숫자만 더한다.
 *
 * 누가 썼는지, 무엇을 적었는지는 남기지 않는다. bucket 과 name 은 부르는 쪽 코드에 적힌 상수여야 하고,
 * 대화명·본문·연결 코드를 넘기면 안 된다.
 *   commands   회원이 쓴 명령 이름(자유 질문은 '자유질문' 하나)
 *   scheduled  오픈채팅봇 예약 알림이 보낸 명령
 *   links      연결 코드 결과(modules/chatLink.js linkByCode 의 reason)
 * 합계는 `node scripts/kpi.js` 로 본다.
 */

const admin = require('firebase-admin');
const { getKstDateStr } = require('./statsHelpers');

const METRICS_ROOT = 'bot_metrics';

/** 기다리지 않고 부른다. 세지 못해도 답에는 영향이 없다(던지지도, 거부하지도 않는다). */
async function countBotEvent(bucket, name) {
    try {
        await admin.database()
            .ref(`${METRICS_ROOT}/${getKstDateStr()}/${bucket}/${name}`)
            .set(admin.database.ServerValue.increment(1));
    } catch (error) {
        console.warn('[Metrics] Count failed:', error.message);
    }
}

module.exports = { countBotEvent, METRICS_ROOT };
