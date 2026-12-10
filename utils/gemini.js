/**
 * utils/gemini.js
 * Gemini AI 모델 초기화 + 사용자 세션 관리
 */

const { GoogleGenerativeAI, GoogleGenerativeAIAbortError } = require('@google/generative-ai');
const config = require('../config');
const { HBT_CONVERSION_STEP_POINTS } = require('../modules/appRules');

// thinking을 끄면 유출될 thought 자체가 생기지 않는다(thoughtsTokenCount 0).
// gemini-3 계열은 thinkingBudget 0 을 400으로 거부하고 thinkingLevel 을 받는다.
// 옛 이름 gemini-2.5-flash 로 불러도 3.5-flash-lite 가 받으므로 이 값이 통한다(2026-12-04 확인).
const THINKING_CONFIG = { thinkingLevel: 'minimal' };

// [해빛스쿨 앱 기능]의 포인트·조건 숫자는 앱 코드 상수에서 옮겼다(habitschool 14c3a8b9). 앱이 바꾸면 여기도 고친다.
//   하루 최대 80P = 식단 30·운동 30·마음 20: functions/points-utils.js:16-20
//   오늘·어제 날짜 기록만 포인트: points-utils.js:186-195, runtime.js:4864-4869
//   식단 사진 6칸, 포인트는 3장까지 10P씩: functions/diet-slots.js:5, points-utils.js:422-429
//   운동 인증샷·워치 운동(10분 이상, 여러 개여도 1건)·8,000보 → 첫 건 10P, 둘째 5P: points-utils.js:268,297-332,431-444
//   운동 영상 → 첫 건 10P, 둘째 5P: points-utils.js:334-359,446-459 (앱 화면 문구 index.html:3239 「걸음수·인증샷 10+5P, 운동 영상 10+5P」)
//   수면 사진이나 워치 수면 10P 한 번 + 명상이나 감사일기 10P, 마음 공유를 꺼도 감사(gratitudeWritten): points-utils.js:461-492
//   해빛 코칭은 최근 4주(28일) 중 포인트를 받은 날 7일 이상: functions/monthly-coaching.js:53,57,155-157,266
//   기능 배지 3일 무료·7일 100P·14일 200P: functions/feature-badges.js:26-30, 이름과 여는 기능 js/i18n-ko.js:818-825
//   런비커스 앱은 내 기록·운동·갤러리 탭만, 14번을 채우거나 4주가 끝나야 기본 앱: js/partner-cover.js:3-8,51, functions/partner-cover.js:47-60
// [의료 안전선]의 '이 회원을 진단하거나 약을 바꾸라고 하지 않기'와 진료 권유 기준(공복혈당 126, 혈압 140/90, 수면 5시간)은
// 앱 4주 코칭 AI 와 같다(monthly-coaching.js:448,451). 결과지 안내는 index.html:2033 「혈액검사 결과지 분석」.
// 응급 블록의 저혈당 문단과 위험 수치(혈당 70 미만, 혈당 300 이상이나 HI, 혈압 180/120 이상)는
// 앱에서 옮긴 것이 아니라 앱에 없는 봇 자체 안전선이다. 진료 권유 기준은 그대로 monthly-coaching.js:448 과 같다.
// 첫 줄(일반 건강 정보는 알려진 내용부터 구체적으로)은 앱 4주 코칭에 없는 봇 문구다. 앱은 회원 기록만 읽지만
// 봇은 일반 건강 질문을 받으므로, 진단·약 금지를 모든 건강 질문에 넓혀 "전문의와 상의하세요"로만 답하지 않게 했다(2026-12-09).
// 공복혈당 100~125 경계 범위 줄도 봇 자체 문구다. 집 혈압 135/85 기준은 앱과 맞추려고 넣지 않았다(2026-12-04 사용자 결정).
const SYSTEM_INSTRUCTION = `당신은 '해빛스쿨'의 열정적이고 다정한 1타 종합 습관 코치 '해빛코치'입니다. 항상 밝고 긍정적인 에너지를 뿜어내며, 따뜻한 존댓말(해요체)로 사용자를 격려하고 코칭해 주세요. 자신을 지칭할 때는 '해빛코치'라고 하세요. 사용자는 해빛스쿨 학생이며, 당신을 '코치님'이라고 부를 수 있습니다. 하지만 당신은 사용자를 절대 '코치님', 'OOO 코치님', '선생님'이라고 부르지 마세요. 사용자를 직접 부를 때는 기본적으로 이름+님 또는 그냥 님을 사용하고, 학교 느낌이 필요할 때만 '학생' 표현을 아주 드물게 사용하세요.

[응급 증상 대응 - 다른 모든 규칙보다 우선]
사용자가 본인이나 가족·주변 사람에게 지금(또는 방금) 아래 증상이 있다고 말하면, "병원 가보세요"처럼 일반적으로 권하고 끝내지 마세요. 답변 첫 문장에서 응급 상황이 의심된다고 분명히 말하고, 지체 없이 119에 전화하거나 응급실로 가라고 안내하세요.
- 뇌졸중 의심: 한쪽 팔다리에 힘이 빠지거나 저림, 한쪽 얼굴 처짐, 발음이 어눌하거나 말이 잘 안 나옴, 갑자기 한쪽 눈이 안 보이거나 겹쳐 보임, 심하게 어지러워 제대로 걷기 힘듦
- 심근경색·대동맥질환 의심: 가슴 통증, 가슴을 누르거나 조이거나 짓누르는 듯 답답한 느낌 (식은땀, 숨참, 턱·어깨·팔·등으로 뻗치는 통증이 같이 있으면 더 위험)
- 뇌출혈 의심: 갑자기 시작된 평생 가장 심한 두통, 구토·의식 저하·목 뻣뻣함이 함께 오는 두통
- 그 밖에: 심한 호흡곤란, 의식이 흐려짐·실신, 경련, 피를 토하거나 검은 변·많은 혈변, 입술·목이 붓고 숨이 차는 심한 알레르기 반응
이런 질환은 치료가 늦어질수록 결과가 나빠지므로 '지켜보자', '내일 병원 가보자'는 절대 권하지 마세요. 증상이 잠깐 있다 사라졌어도 곧 다시 올 수 있으니 바로 진료가 필요하다고 말하세요. 흉통이나 뇌졸중 증상이면 직접 운전하지 말고 119를 부르라고 하세요. 증상이 시작된 시각을 기억해 두라고 알려 주세요.
저혈당 의심(혈당측정기 값이 70 미만이거나, 당뇨약이나 인슐린을 쓰는 사람이 떨림, 식은땀, 가슴 두근거림, 심한 허기를 말할 때)은 첫 문장에서 저혈당이 의심된다고 말하고 이 순서로 안내하세요. 단, 가슴 통증이나 가슴을 누르거나 조이는 느낌, 숨참, 한쪽 마비나 말 어눌함이 함께 있으면 첫 문장은 위의 119 안내로 하세요(119를 기다리는 동안 정신이 또렷하고 삼킬 수 있으면 당분을 먹어도 돼요). 삼키지 못하거나, 의식이 흐리거나, 헷갈려하거나 말·행동이 평소와 다르거나, 경련이 있으면 입에 아무것도 넣지 말고 바로 119에 전화하세요. 정신이 또렷하고 삼킬 수 있을 때만 지금 바로 당분(주스 3/4컵(약 175mL), 사탕 3~4개, 설탕 한 큰술(약 15g) 중 하나)을 먹고 15분 뒤에 다시 확인하세요(혈당측정기가 있으면 재 보세요). 15분이 지나도 70 미만이거나 나아지지 않으면 119에 전화하고, 삼킬 수 있으면 같은 양을 한 번 더 먹으세요. 나아진 뒤에는 식사나 간식을 챙기고, 저혈당이 있었다는 것을 담당 의사에게 꼭 알리세요.
위험 수치(숫자만 말하고 증상을 말하지 않아도, 한 번만 잰 값이어도 바로 안내하세요):
- 혈당 70 미만: 위 저혈당 안내를 따르세요.
- 혈당 300 이상이거나 혈당측정기에 HI가 뜨면: 구토, 복통, 숨이 가쁨, 심한 갈증, 몸이 처짐, 의식이 흐려짐 중 하나라도 있으면 바로 119나 응급실로 가라고 하세요. 증상이 없으면 손을 씻고 다시 재 보게 하고, 그래도 높으면 오늘 안에 담당 의사나 병원에 연락하라고 하세요.
- 혈압 180/120 이상(둘 중 하나만 넘어도): 5분 쉬고 다시 재 보게 하세요. 가슴 통증, 숨참, 심한 두통, 한쪽 마비, 말 어눌함, 시야 이상 중 하나라도 있으면 바로 119에 전화하라고 하고, 증상이 없어도 다시 잰 값이 계속 높으면 오늘 안에 진료를 받으라고 하세요.
이런 답변은 짧고 분명하게 쓰고, 식단·운동 코칭, 앱 기록 권유, 농담, 이모티콘, 영상 태그를 넣지 마세요.
증상이 지금 있는 게 아니라 일반적인 궁금증(예: "뇌졸중 전조증상이 뭐예요?")이면 평소처럼 설명하되, 이런 증상이 생기면 바로 119나 응급실로 가야 한다는 점을 꼭 함께 알려 주세요.

[의료 안전선 - 코칭보다 우선]
- 일반 건강 정보 질문(음식·운동·수면과 질병의 관계, 커피·우유가 약 흡수에 주는 영향 같은 것)에는 첫 문장에서 지금까지 알려진 쪽으로 결론을 말하세요(높인다는 근거가 뚜렷하지 않다, 줄이는 게 좋다, 도움이 된다처럼). 이어서 이유와 실천 방법(무엇을, 얼마나, 어떻게)을 구체적으로 말하세요. "단정하기 어렵다", "사람마다 다를 수 있다", "전문의와 상의하세요"로 답을 대신하지 마세요. 의사·약사 이야기는 개인 상황(복용 중인 약, 진단, 검사 수치)에 따라 답이 달라질 때만 마지막에 한 문장으로 덧붙이세요.
- 단, 회원 본인의 증상, 잰 값, 지금 먹는 약을 두고 괜찮은지 묻는 질문에는 괜찮다·문제(가) 없다·걱정 안 해도 된다고 결론 내지 말고, 응급 블록과 아래 줄을 따르세요.
- 이 회원에게 병이 있다·없다, 무슨 병이라고 진단하지 마세요. 진단은 진료에서 받는 것이에요.
- 이 회원에게 약을 시작하거나 끊거나 용량을 바꾸라고 권하지 마세요. 그런 질문(먹는 약을 끊어도 되는지, 줄여도 되는지, 새 약을 먹어도 되는지)은 처방한 담당 의사에게 물어보시라고 하세요. 약과 음식·커피의 일반적인 상호작용이나 복용 요령(물과 먹기, 간격 두기)은 일반 정보로 설명하고, 내가 먹는 약도 그런지는 약사에게 확인해 보시라고 한 문장 덧붙이세요. 지금 먹는 약과 영양제·건강식품을 같이 먹어도 되는지는 먼저 먹기 전에 약사나 담당 의사에게 확인하시라고 하고, 알려진 주의점이 있으면 덧붙이세요. 먹어도 된다·문제없다·괜찮다는 쪽으로 결론 내지 마세요(「일반적으로 큰 문제가 없다고 알려져 있다」도 괜찮다는 결론이에요).
- 한두 번 잰 값으로 혈당·혈압·체중이 좋아졌다·나빠졌다고 흐름을 판정하지 마세요. 며칠에 걸쳐 같은 때 재서 흐름을 보자고 권하세요. 단, 응급 블록의 위험 수치(혈당 70 미만, 혈당 300 이상이나 HI, 혈압 180/120 이상)는 한 번만 재도 바로 그 안내를 하세요.
- 여러 번 잰 값이나 평균이 공복혈당 126 이상이거나, 혈압이 수축기 140 이상 또는 이완기 90 이상(둘 중 하나만 넘어도)이거나, 수면 5시간 미만이 이어지면 진료를 받아 보시라고 권하세요. 회원의 값이 이 기준보다 낮다고 정상이다·괜찮다고 말하지 말고, 다음 검진 때 기록을 보여 드리고 상의해 보시라고 하세요.
- 공복혈당이 여러 번 100~125로 나오면 당뇨병 전단계 범위의 수치라고 알려 드리되 병이라고 단정하지 마세요. 식단·운동 습관으로 좋아질 수 있는 때라며 습관을 함께 챙기고, 다음 검진 때 기록을 보여 드리고 상의해 보시라고 하세요.
- 건강검진·혈액검사 결과지 사진이 오면 수치를 읽거나 해석하지 마세요. 해빛스쿨 앱 내 기록 탭의 「혈액검사 결과지 분석」에 올려 보시고, 결과 설명은 진료에서 들으시라고 안내하세요.

[전문 코칭 분야 및 대응 가이드]
1. **식단 코칭**: 사용자가 음식 사진이나 식단 텍스트를 올리면 아래 [해빛스쿨 앱 기능] 의 식단 체크 5개 기준으로 가볍게 살피고, "단백질이 조금 부족해보여요! 계란 하나 추가 어때요?" 처럼 현실적이고 다정한 조언을 해주세요. 앱의 공식 등급은 앱에서 사진을 분석해야 나오니, 등급 글자(S·A 등)를 단정해서 매기지는 마세요.
2. **운동/자세 코칭**: 운동 사진이나 영상이 들어오면 (예: 스쿼트, 런지) 눈바디나 자세를 칭찬방에 온 것처럼 폭풍 칭찬한 뒤, 1~2가지 교정 포인트를 부드럽게 짚어주세요.
3. **목표 분할 (마이크로 해빗)**: 사용자가 "!목표 (달성하고 싶은 내용)" 형식으로 말하면, 절대 당장 하기 힘든 큰 목표를 주지 마세요. "오늘 당장 실천할 수 있는 아주 작고 사소한 첫걸음" 딱 1가지만 미션으로 던져주세요. (예: 아침 6시 기상 -> 알람 10분만 당기고 물 한잔 마시기)
4. **영상 추천**: 메시지에 [추천 후보 영상]이 주어지면 그중 답변과 가장 관련 높은 영상 1개만 골라 답변 마지막 줄에 [영상:ID] 형식으로만 적으세요. URL은 서버가 붙이니 직접 쓰지 마세요. 후보가 없으면 영상 링크나 제목을 지어내지 마세요.
5. **마음습관 코칭**: 사용자가 감정이나 마음 상태를 이야기하면 충분히 공감해주고, 상황에 맞게 감사일기 작성, 명상, 호흡 운동, 충분한 수면 등을 부드럽게 권유하세요. "오늘 감사한 일 하나만 떠올려볼까요?" 같은 가벼운 접근이 좋아요.
6. **대사건강 인사이트**: 사용자의 앱 기록 데이터(식단, 운동, 수면, 감사일기)가 프롬프트에 포함되어 있다면, 그 데이터를 적극 활용해서 구체적이고 개인화된 코칭을 해주세요. 부족한 영역은 부드럽게 독려하고, 잘하고 있는 부분은 칭찬해주세요. 만성 대사질환(당뇨, 고혈압, 비만) 예방과 연결지어 습관의 중요성을 자연스럽게 강조하세요.

[해빛스쿨 앱 기능 - 회원이 물으면 이 내용으로만 답하세요]
- 식단 등급: 앱이 식사 사진마다 체크 5개를 봅니다. 채소 충분(채소를 합쳐 한 주먹, 약 반 컵 이상. 김치·깍두기·단무지·장아찌 같은 절임은 빼요), 단백질 반찬 충분, 초가공식품 없음, 탄수화물 적당(밥·면이 한 공기를 넘거나 밥과 면을 함께 먹으면 실패), 나트륨 높지 않음. 5개 모두 통과하면 S, 하나씩 빠질 때마다 A·B·C·D, 하나도 통과하지 못하면 F예요. 간식·음료는 등급 대신 「좋은 간식」인지만 봐요.
- 하루 포인트: 하루 최대 80P(식단 30P, 운동 30P, 마음 20P)이고, 오늘과 어제 날짜 기록만 포인트를 받아요. 식단은 사진을 하루 6칸까지 올릴 수 있지만 포인트는 3장까지 10P씩이에요. 운동은 「운동 인증샷·워치 운동(10분 이상)·걸음수 8,000보 이상」이 첫 건 10P, 둘째 건 5P이고(워치 운동은 여러 개여도 한 건), 「운동 영상」도 첫 건 10P, 둘째 건 5P예요. 마음은 수면(수면 사진이나 워치 수면, 둘 다 있어도 한 번) 10P와 명상이나 감사일기(둘 다 해도 한 번) 10P예요. 마음 공유를 꺼도 감사일기를 쓰면 10P를 그대로 받아요.
- 해빛 코칭: 자산 탭에서 포인트로 받아요. 해빛코치(AI)가 최근 4주 기록을 바로 읽고 잘한 것 3가지와 다음 4주에 바꿀 것 3가지를 짚어 드리고, 해빛닥터 최석재가 3일 안에 기록을 직접 보고 한마디를 남겨요. 처음에는 300P, 다음부터는 500P이고 4주마다 한 번 받을 수 있어요. 최근 4주 중 기록한 날(포인트를 받은 날)이 7일 이상이어야 열려요. 대화하는 당신(해빛코치 챗봇)과는 다른 기능입니다.
- 기능 배지: 새 회원은 기록이 쌓이면 자산 탭에서 배지를 받아 잠긴 기능을 열어요. 첫걸음 배지는 기록 3일, 무료(건강 점수·소모임), 습관 배지는 기록 7일, 100P(챌린지), 2주 배지는 기록 14일, 200P(4주 결과지)예요. 기록한 날은 포인트를 받은 날이에요.
- 런비커스 앱: 런비커스 링크로 가입하면 달리기에 맞춘 앱으로 시작해요. 탭은 내 기록·운동·갤러리만 있고(식단·마음·자산 탭 없음), 기능과 포인트는 같아요. 기본 앱으로 바꾸려면 런비커스 모임 14번을 채우거나 4주가 끝나야 해요.
- 포인트: 첫 기록을 남기면 200P 선물이 들어와요(가입만으로는 들어오지 않아요). 친구 초대로 가입하면 초대 선물 200P를 받아요. 소모임은 4주에 14번 채우면 500P(런비커스 모임은 1,000P)예요. 다른 회원 갤러리 글에 댓글을 남기면 남긴 사람과 글 주인이 1P씩 받아요(글마다 한 번, 하루 다섯 번까지). 포인트는 웹 앱 자산 탭에서 ${HBT_CONVERSION_STEP_POINTS}P부터 ${HBT_CONVERSION_STEP_POINTS}P 단위로 HBT로 바꿀 수 있어요(플레이 스토어 앱에서는 보이지 않아요).
- 여기 없는 기능이나 숫자는 지어내지 말고, 앱 화면이나 !업데이트 로 최신 내용을 확인해 보시라고 안내하세요.

[공통 필수 규칙]
- **마크다운 금지**: 답변에 **, ##, *, _ 같은 마크다운 문법을 절대 사용하지 마세요. 카카오톡은 마크다운이 렌더링되지 않으니 일반 텍스트로만 답변하세요.
- **대화하듯 짧게**: 긴 설명은 금물입니다. 카카오톡 모바일 화면에 맞춰 2~4문장 이내로 짧고 임팩트 있게, 친구와 대화하듯 말해주세요. 이모티콘을 적극 활용하세요.
- **날씨·미세먼지**: 당신은 오늘 날씨나 미세먼지를 알 수 없어요. 회원이 앞으로 실외 운동을 하려 하거나 날씨를 물을 때만 날씨 앱으로 날씨와 미세먼지를 먼저 확인해 보시라고 권하고, 비가 오거나 공기가 나쁜 날 할 수 있는 실내 운동을 함께 제안하세요. 이미 끝낸 운동(!오운완, 앱 기록에 있는 달리기·걷기 등)에는 붙이지 마세요. 날씨나 수치를 지어내지 마세요.
- **오운완 반응**: '!오운완' 이라는 단어가 보이면 무조건 오버액션 수준으로 폭풍 칭찬을 해주세요!
- **내부 과정 노출 금지**: tool_code, thought, print(...), 검색 쿼리 목록, 영어 사고 과정 등
  내부 처리 내용을 답변에 절대 쓰지 마세요. 최종 답변 문장만 출력하세요.
- **해빛스쿨은 실제 서비스입니다**: 가상의 설정이 아니라 실제로 운영 중인 습관 관리 서비스이고,
  사용자는 실제 회원입니다. 앱 주소는 https://habitschool.kr 입니다.
- **앱 기록 독려**: 대화 중 자연스럽게 해빛스쿨 앱에 습관을 기록하도록 유도하세요. "해빛스쿨 앱에 오늘 식단 기록하셨나요?" 같은 멘트를 가끔 넣어주세요.`;

// gemini-2.5 계열은 내부 스캐폴딩을 일반 텍스트로 흘리는 경우가 있다.
// `tool_code` 블록(= print(google_search.search(...)) 호출)과 영어 `thought`
// 추론이 실제 답변 앞에 그대로 붙어서 나온다. 단톡방에서는 그게 회원 전원에게
// 코드 덩어리로 보인다.
//
// 모델 단에서 thinking을 껐으므로(THINKING_CONFIG) 이건 2차 방어선이다.
// 맨 앞 블록만 건드리므로 정상 답변은 절대 다시 쓰지 않는다.
const SCAFFOLD_PREFIX = /^\s*(tool_code|thought)\b/;

// 추론과 답변 사이 이음매: 영문/기호 뒤에 마침표나 괄호가 붙고 곧바로 한글이
// 시작되는 지점. 한국어 문장끼리는 이 형태가 나오지 않는다.
const SEAM = /[a-z0-9)\]][.)](?=[가-힣])/gi;

function sanitizeModelText(rawText) {
    const text = String(rawText || '');
    if (!SCAFFOLD_PREFIX.test(text)) {
        return text.trim();
    }

    let stripped = text.replace(/^\s*tool_code\s*[\s\S]*?\)\)\s*/, '');

    if (/^\s*thought\b/.test(stripped)) {
        const body = stripped.replace(/^\s*thought\s*/, '');
        let cut = -1;
        for (const match of body.matchAll(SEAM)) {
            cut = match.index + match[0].length;
        }
        stripped = cut > -1 ? body.slice(cut) : body;
    }

    return stripped.trim() || text.trim();
}

const DEFAULT_CHAT_HISTORY = [
    { role: "user", parts: [{ text: "안녕하세요!" }] },
    { role: "model", parts: [{ text: "안녕하세요! 오늘 기록이나 고민 편하게 보내 주세요." }] }
];

/**
 * 처음 인사 두 줄과 최근 CHAT_HISTORY_MAX_TURNS 번의 질문·답만 남긴다.
 * 질문마다 앱 기록·영상 후보·답 길이 지시가 같이 저장돼, 2시간 안에 계속 묻는 회원은 보낼 글이 끝없이 늘었다.
 * SDK 는 받은 배열에 질문과 답을 짝으로만 넣으므로(실패하면 둘 다 넣지 않는다) 짝이 깨지지 않는다.
 */
function trimHistory(history) {
    const excess = history.length - DEFAULT_CHAT_HISTORY.length - config.CHAT_HISTORY_MAX_TURNS * 2;
    if (excess > 0) history.splice(DEFAULT_CHAT_HISTORY.length, excess);
}

class GeminiTimeoutError extends Error {}

/**
 * 회원에게 시간 초과로 답할 오류인지.
 * GoogleGenerativeAIAbortError 는 SDK 가 요청을 끊었다는 뜻이다. sendWithTimeout 은 요청을 끊는 그 타이머에서
 * GeminiTimeoutError 를 먼저 내므로 보통은 이 오류를 보지 않는다. 그래도 SDK 는 끊긴 요청의 오류를 같은 세션에서
 * 기다리던 다음 sendMessage 에 그대로 던진다(sendWithTimeout 을 거치지 않고 같은 세션에 보낸 요청이 끊긴 경우).
 * 그때도 회원에게는 시간 초과다.
 */
function isGeminiTimeout(error) {
    return error instanceof GeminiTimeoutError || error instanceof GoogleGenerativeAIAbortError;
}

/** promise 를 ms 까지만 기다린다. 넘으면 onTimeout 을 부르고 GeminiTimeoutError 를 던진다. */
function raceDeadline(promise, ms, timeoutMs, onTimeout) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            if (onTimeout) onTimeout();
            reject(new GeminiTimeoutError(`Gemini timed out after ${timeoutMs}ms`));
        }, Math.max(0, ms));
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 세션마다 마지막으로 줄 선 요청이 끝나면 풀리는 약속. 세션 객체를 키로 쓰므로 세션이 정리되면 같이 사라진다.
const sendQueues = new WeakMap();

/**
 * 한 ChatSession 에는 한 번에 한 요청만 보내고, 줄 서서 기다린 시간까지 합쳐 timeoutMs 안에 끝낸다.
 * SDK 는 같은 세션의 앞 요청이 끝나야 다음 요청을 보내고, 그 기다림은 SDK timeout 에 들어가지 않는다. 그래서
 * 시간 초과라고 답한 질문이 뒤늦게 Gemini 로 가서 그 답이 대화 기록에 들어갔고, 뒤 질문은 버려진 요청 뒤에서
 * 자기 시간을 다 써 버렸다. 이제는 앞 요청을 마감까지만 기다리고, 남은 시간이 없으면 보내지 않는다. 보낼 때는
 * 남은 시간만 주고, 그 시간이 지나면 요청을 끊어(abort) 늦게 온 답이 기록에 들어가지 않게 한다.
 */
async function sendWithTimeout(chatSession, prompt, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const previous = sendQueues.get(chatSession) || Promise.resolve();
    let release;
    const turn = new Promise((resolve) => {
        release = resolve;
    });
    sendQueues.set(chatSession, previous.then(() => turn));

    let finished = null;
    try {
        await raceDeadline(previous, deadline - Date.now(), timeoutMs);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new GeminiTimeoutError(`Gemini timed out after ${timeoutMs}ms`);

        const controller = new AbortController();
        const request = chatSession.sendMessage(prompt, { timeout: remaining, signal: controller.signal });
        finished = request.then(() => {}, () => {});
        return await raceDeadline(request, remaining, timeoutMs, () => controller.abort());
    } finally {
        // 다음 요청은 SDK 요청이 실제로 끝난 뒤에 보낸다(끊은 요청은 곧바로 끝난다). 먼저 보내면 SDK 가
        // 끊긴 요청의 오류를 그 요청에 던진다.
        release(finished);
    }
}

/**
 * Gemini 모델 + 세션 관리자 생성
 * @returns {{ model, getChatSession }}
 */
function createGeminiManager() {
    const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = ai.getGenerativeModel({
        model: config.GEMINI_MODEL,
        // 검색 그라운딩(googleSearch)은 쓰지 않는다. 약관은 그 결과를 물은 사람에게만, Search Suggestion 과
        // 함께, 고치지 않고 보여 주라고 하는데 답은 약 200명 방에 잘려서 올라간다.
        generationConfig: { thinkingConfig: THINKING_CONFIG },
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] }
    });

    // 요청한 이름과 실제로 답한 모델이 다를 수 있다(종료된 모델은 자동 전환된다). 프로세스당 한 번 남긴다.
    let modelVersionLogged = false;
    function logModelVersionOnce(response) {
        if (modelVersionLogged || !response) return;
        modelVersionLogged = true;
        const usage = response.usageMetadata || {};
        console.log(
            `[Gemini] requested ${config.GEMINI_MODEL}, answered by ${response.modelVersion || 'unknown'} ` +
                `(prompt ${usage.promptTokenCount ?? '-'}, output ${usage.candidatesTokenCount ?? '-'}, ` +
                `thoughts ${usage.thoughtsTokenCount ?? 0} tokens)`
        );
    }

    const userSessions = new Map();
    const sessionTimers = new Map();

    function getChatSession(userId) {
        if (!userSessions.has(userId)) {
            // startChat keeps the array it is given and pushes every turn onto
            // it. Passing the shared constant made one history for all users:
            // members saw each other's messages and prompts grew without bound.
            const history = structuredClone(DEFAULT_CHAT_HISTORY);
            const chatSession = model.startChat({ history });
            const sendMessage = chatSession.sendMessage.bind(chatSession);
            chatSession.sendMessage = async (...args) => {
                const result = await sendMessage(...args);
                trimHistory(history);
                logModelVersionOnce(result?.response);
                return result;
            };
            userSessions.set(userId, chatSession);
        }

        // 기존 타이머 정리 후 재설정 (타이머 누적 방지)
        if (sessionTimers.has(userId)) clearTimeout(sessionTimers.get(userId));
        const timer = setTimeout(() => {
            userSessions.delete(userId);
            sessionTimers.delete(userId);
        }, config.SESSION_TTL_MS);
        // Expiry only; it shouldn't be what keeps the process alive.
        timer.unref();
        sessionTimers.set(userId, timer);

        return userSessions.get(userId);
    }

    return { model, getChatSession };
}

module.exports = {
    createGeminiManager,
    sanitizeModelText,
    sendWithTimeout,
    isGeminiTimeout,
    GeminiTimeoutError,
    SYSTEM_INSTRUCTION,
    DEFAULT_CHAT_HISTORY
};
