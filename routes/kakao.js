/**
 * Kakao skill webhook: POST /api/chat
 */

const { Router } = require('express');
const axios = require('axios');
const config = require('../config');
const { buildStudentAddressPrompt } = require('../utils/addressing');

const {
    buildKakaoResponse,
    buildKakaoGuideResponse,
    buildKakaoAppCardResponse,
    buildKakaoConnectCardResponse
} = require('../utils/kakaoTemplate');
const { createChatIdentity } = require('../utils/chatIdentity');
const { sanitizeModelText, sendWithTimeout, isGeminiTimeout } = require('../utils/gemini');
const { renderCoachReply } = require('../utils/videoCatalog');
const { handleToday } = require('../commands/today');
const { handleMyHabits } = require('../commands/myHabits');
const { handleWeekly } = require('../commands/weekly');
const { handleClassStatus } = require('../commands/classStatus');
const { handleGuide } = require('../commands/guide');
const { handleRegister } = require('../commands/register');
const { handleRanking } = require('../commands/ranking');
const { handleBestRecords, resolveBestRecordsPeriod } = require('../commands/bestRecords');
const { handleDiet, handleExercise, handleMind } = require('../commands/categoryHabits');
const { handleAddFriend, handleMyCode } = require('../commands/addFriend');
const { handleConnect } = require('../commands/connect');
const { handleShare } = require('../commands/share');
const { handleHaebit, handleHaebitVideo } = require('../commands/haebit');
const {
    handleHaebitIntroVideo,
    handleHaebitStories,
    handleMeditationVideo
} = require('../commands/staticVideos');
const { handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
const { handleHbt, isHbtCommand } = require('../commands/hbt');
const { handleChangelog } = require('../commands/changelog');

const HELP_MSG = `명령어 안내
!오늘 - 전체 기록 요약
!내습관 - 내 기록 보기
!식단 - 식단 현황 + AI 코칭
!운동 - 운동 현황 + AI 코칭
!마음 - 마음 현황 + AI 코칭
!주간 - 주간 리포트
!클래스 - 전체 현황
!순위 - 이번 주 리더보드
!HBT - HBT 안내와 내 포인트·예치 챌린지
!업데이트 - 앱 최신 업데이트 소식
!연결 - 앱에서 계정 연결 마무리
!등록 코드 - 앱 계정 연결
!내코드 - 내 친구 코드 확인
!친구 코드 - 친구 요청
!공유 - 내 최신 인증 카드 공유
!해빛 - 해빛스쿨 소개 영상
!명상 - 명상/호흡 실습 영상
!해빛기록 - 로그인 없이 볼 수 있는 내 하루 기록 링크
!해빛영상 - 사진·영상·감사일기 하루 영상

그 외에는 자유롭게 질문해도 괜찮아요.`;

function cmdResponse(text) {
    return {
        version: '2.0',
        template: {
            outputs: [{ simpleText: { text } }],
            quickReplies: [{ label: '내습관 보기', action: 'message', messageText: '!내습관' }]
        }
    };
}

function isYoutubeRecommendationQuestion(question) {
    return question === '영상추천' || question === '추천영상' || question === '유튜브추천';
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// 카카오는 스킬 응답을 5초까지 기다린다. 콜백이 없으면 Gemini 답이 그 안에 끝나야 하므로 앞 처리 몫을 남긴다.
const SYNC_GEMINI_TIMEOUT_MS = 4000;
// 콜백 URL 은 5분 동안 한 번만 쓸 수 있다(카카오 AI 챗봇 콜백 가이드). Gemini 가 멈춰도 그 안에 답을 보낸다.
const CALLBACK_GEMINI_TIMEOUT_MS = 45000;
// !식단·!운동·!마음 은 콜백 없이 바로 답한다. 앱 기록을 읽을 몫을 남기고 코칭은 3초까지만 기다린다.
// 넘기면 코칭 줄만 빼고 현황은 그대로 보낸다.
const CATEGORY_COACHING_TIMEOUT_MS = 3000;
const GEMINI_TIMEOUT_REPLY = '해빛코치 답변이 오래 걸리고 있어요. 잠시 뒤 다시 질문해 주세요.';
// 콜백을 쓸 수 없을 때와, 콜백 경로에서 사진을 받지 못했을 때 같이 쓴다.
const MEDIA_WITHOUT_CALLBACK_REPLY = '사진 분석은 지금 바로 할 수 없어요. 잠시 뒤 다시 올려 주세요.';

// 허용 목록을 실제 카카오 콜백 주소와 맞춰 보려고 받아들인 콜백 호스트를 프로세스당 한 번 남긴다.
let callbackHostLogged = false;
// KAKAO_BOT_ID 가 없을 때, 운영자가 Render 에 넣을 수 있게 받은 bot.id 를 남긴다(비밀이 아니다).
// 처음 온 요청이 꾸민 것이어도 진짜 값이 보이도록, 서로 다른 값을 프로세스당 몇 개까지 남긴다.
const MAX_LOGGED_BOT_IDS = 3;
const loggedBotIds = new Set();

function kakaoText(text) {
    return { version: '2.0', template: { outputs: [{ simpleText: { text } }] } };
}

// 카카오 id 는 문자열(또는 숫자)이다. 객체·배열은 String() 으로 '[object Object]' 나 원소 값이 되므로 받지 않는다.
function readId(value) {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
}

// 본문 값을 로그에 그대로 쓰면 줄바꿈으로 가짜 로그 줄을 만들 수 있다. 따옴표로 감싸 제어 문자와
// ASCII 밖 문자를 이스케이프하고 길이를 자른다.
function describeLoggedId(id) {
    return JSON.stringify(id)
        .replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
        .slice(0, 80);
}

/**
 * 콜백 답을 POST 해도 되는 주소인지. /api/chat 본문은 인증이 없어 아무 주소나 넣을 수 있다(내부 주소로 서버가
 * 요청을 보내게 만들 수 있다). 카카오 문서는 콜백 호스트를 밝히지 않으므로, 운영 로그로 확인하기 전까지는
 * 카카오 도메인(kakao.com 과 그 하위)의 기본 포트 https 주소만 받는다.
 */
function isAllowedKakaoCallbackUrl(value) {
    let url;
    try {
        url = new URL(String(value || ''));
    } catch (_) {
        return false;
    }
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:'
        && !url.username
        && !url.password
        && url.port === ''
        && (host === 'kakao.com' || host.endsWith('.kakao.com'));
}

function describeUrlHost(value) {
    try {
        return new URL(String(value)).hostname || '(none)';
    } catch (_) {
        return '(invalid)';
    }
}

// 허용한 카카오 주소라도 다른 곳으로 넘겨 보내지 않는다.
const CALLBACK_POST_OPTIONS = { timeout: 5000, maxRedirects: 0 };

function createKakaoRouter({
    db,
    getChatSession,
    checkAndLogHabits,
    isAllowedImageUrl,
    geminiTimeouts = {},
    kakaoBotId = config.KAKAO_BOT_ID
}) {
    const router = Router();
    // geminiTimeouts 는 테스트가 끝나지 않는 Gemini 를 짧게 기다리려고 넘긴다. 운영에서는 위 기본값.
    const syncTimeoutMs = geminiTimeouts.sync ?? SYNC_GEMINI_TIMEOUT_MS;
    const callbackTimeoutMs = geminiTimeouts.callback ?? CALLBACK_GEMINI_TIMEOUT_MS;

    router.post('/', async (req, res) => {
        // /api/chat 은 인증이 없다. 우리 봇(bot.id)에서 온 요청만 받는다. 응답에는 무엇이 틀렸는지 적지 않는다.
        const botId = readId(req.body?.bot?.id);
        if (kakaoBotId) {
            if (botId !== kakaoBotId) {
                console.warn('[Kakao] Refused a request from an unexpected bot.id');
                return res.status(403).json(kakaoText('요청을 처리할 수 없어요.'));
            }
        } else if (botId && loggedBotIds.size < MAX_LOGGED_BOT_IDS) {
            const shown = describeLoggedId(botId);
            if (!loggedBotIds.has(shown)) {
                loggedBotIds.add(shown);
                console.warn(`[Kakao] KAKAO_BOT_ID is not set; incoming bot.id=${shown}`);
            }
        }

        // user.id 가 없거나 문자열·숫자가 아니면 회원을 구분할 수 없다. 예전처럼 모두 'kakao_user' 한 사람으로 합치지 않는다.
        const userId = readId(req.body?.userRequest?.user?.id);
        if (!userId) {
            return res.status(400).json(kakaoText('사용자 정보를 확인하지 못했어요.'));
        }

        const userMessage = req.body.userRequest?.utterance || '';
        const callbackUrl = req.body.userRequest?.callbackUrl;
        const userName = req.body.userRequest?.user?.properties?.nickname
            || req.body.action?.params?.sys_plugin_nickname
            || '사용자';

        // 카카오 회원은 user.id 로만 찾는다. 대화명으로 옛 매핑을 찾지 않는다(userMapping 의 buildLegacyKeys).
        const user = createChatIdentity({
            platform: 'kakao',
            userId,
            displayName: userName
        });

        const photo = req.body.contexts?.find((context) => context.name === 'photo')?.params?.url?.value
            || req.body.userRequest?.params?.media?.url;
        const isMedia = Boolean(photo);

        console.log(`--- Incoming Kakao Request: ${userMessage} ---`);
        console.log(`Media detected: ${isMedia ? 'YES' : 'NO'}`);

        if (!isMedia && !userMessage.startsWith('!')) {
            return res.status(200).json({
                version: '2.0',
                template: {
                    outputs: [{
                        simpleText: {
                            text: `해빛코치를 부르려면 메시지 앞에 ! 를 붙여 주세요.\n예: !오늘\n사진이나 동영상을 올리면 바로 분석도 할 수 있어요.`
                        }
                    }]
                }
            });
        }

        const actualQuestion = isMedia
            ? (userMessage || '이 사진 또는 영상을 분석해서 코칭해 주세요.')
            : userMessage.slice(1).trim();

        if (actualQuestion === '오늘') {
            return res.status(200).json(cmdResponse(await handleToday(user.displayName)));
        }

        if (actualQuestion === '내습관' || actualQuestion === '내기록') {
            return res.status(200).json(cmdResponse(await handleMyHabits(user)));
        }

        if (actualQuestion === '주간' || actualQuestion === '주간리포트') {
            return res.status(200).json(cmdResponse(await handleWeekly(user)));
        }

        if (actualQuestion === '클래스' || actualQuestion === '현황') {
            return res.status(200).json(cmdResponse(await handleClassStatus(user.displayName)));
        }

        if (actualQuestion === '순위' || actualQuestion === '주간순위') {
            return res.status(200).json(cmdResponse(await handleRanking()));
        }

        const bestRecordsPeriod = resolveBestRecordsPeriod(actualQuestion);
        if (bestRecordsPeriod) {
            return res.status(200).json(cmdResponse(await handleBestRecords(bestRecordsPeriod)));
        }

        if (isYoutubeRecommendationQuestion(actualQuestion)) {
            return res.status(200).json(buildKakaoResponse(await handleYoutubeRecommendation()));
        }

        if (actualQuestion === '업데이트') {
            return res.status(200).json(cmdResponse(await handleChangelog()));
        }

        if (isHbtCommand(actualQuestion)) {
            return res.status(200).json(cmdResponse(await handleHbt(user)));
        }

        const categoryOptions = { coachingTimeoutMs: CATEGORY_COACHING_TIMEOUT_MS };

        if (actualQuestion === '식단') {
            return res.status(200).json(cmdResponse(await handleDiet(user, getChatSession, categoryOptions)));
        }

        if (actualQuestion === '운동') {
            return res.status(200).json(cmdResponse(await handleExercise(user, getChatSession, categoryOptions)));
        }

        if (actualQuestion === '마음') {
            return res.status(200).json(cmdResponse(await handleMind(user, getChatSession, categoryOptions)));
        }

        // `!공유` now hands the member into the app's own share card rather than
        // posting a server-rendered image, so there is nothing to split across a
        // callback any more.
        if (actualQuestion === '공유' || actualQuestion === '인증공유') {
            const result = await handleShare(user);
            return res.status(200).json(cmdResponse(result.text));
        }

        if (actualQuestion === '해빛' || actualQuestion === '햇빛') {
            return res.status(200).json(buildKakaoResponse(handleHaebitIntroVideo()));
        }

        if (actualQuestion === '명상') {
            return res.status(200).json(buildKakaoResponse(handleMeditationVideo()));
        }

        if (actualQuestion === '이야기') {
            return res.status(200).json(buildKakaoResponse(handleHaebitStories()));
        }

        if (actualQuestion === '해빛기록' || actualQuestion === '하루기록') {
            return res.status(200).json(cmdResponse(await handleHaebit(user)));
        }

        if (actualQuestion === '해빛영상' || actualQuestion === '하루영상') {
            return res.status(200).json(cmdResponse(await handleHaebitVideo(user)));
        }

        if (actualQuestion === '연결' || actualQuestion.startsWith('연결 ')) {
            const connectArg = actualQuestion === '연결'
                ? ''
                : actualQuestion.substring('연결 '.length).trim();

            // The app now hands members a ready-made `!연결 <코드>` line, and some
            // of them will paste it here rather than in the group room. Accept it,
            // instead of dropping it through to the AI.
            if (connectArg) {
                return res.status(200).json(cmdResponse(await handleRegister(user, connectArg)));
            }

            const result = await handleConnect(user);
            if (result.type === 'connect-card') {
                return res.status(200).json(buildKakaoConnectCardResponse(result));
            }
            return res.status(200).json(cmdResponse(result.text));
        }

        if (
            actualQuestion === '앱'
            || actualQuestion === '안내'
            || actualQuestion === '시작'
            || actualQuestion === '가이드'
        ) {
            if (actualQuestion === '앱') {
                return res.status(200).json(buildKakaoAppCardResponse());
            }

            return res.status(200).json(buildKakaoGuideResponse(await handleGuide()));
        }

        if (actualQuestion === '도움말' || actualQuestion === '명령어') {
            return res.status(200).json(buildKakaoGuideResponse(await handleGuide()));
        }

        if (actualQuestion === '등록' || actualQuestion.startsWith('등록 ')) {
            const registrationArg = actualQuestion === '등록' ? '' : actualQuestion.substring('등록 '.length).trim();
            return res.status(200).json(cmdResponse(await handleRegister(user, registrationArg)));
        }

        if (actualQuestion === '내코드') {
            return res.status(200).json(cmdResponse(await handleMyCode(user)));
        }

        if (actualQuestion === '친구' || actualQuestion.startsWith('친구 ')) {
            const codeArg = actualQuestion === '친구' ? '' : actualQuestion.substring('친구 '.length).trim();
            return res.status(200).json(cmdResponse(await handleAddFriend(user, codeArg)));
        }

        const promptWithContext = `[현재 대화방 사용자 이름: ${user.displayName}]
${buildStudentAddressPrompt(user.displayName)}

사용자 메시지: ${actualQuestion}`;

        // 기다리지 않는다. 습관 기록은 Realtime Database 쓰기라 연결이 끊긴 동안은 끝나지 않을 수 있고, 그러면
        // 카카오 5초 안에 보내야 할 콜백 응답과 Gemini 타이머가 모두 밀린다.
        checkAndLogHabits(user.userId, actualQuestion).catch((error) => {
            console.error('[Kakao] Habit log failed:', error.message);
        });

        // 허용하지 않은 주소면 콜백을 쓰지 않고 아래에서 바로 답한다. 주소 전체(일회용 토큰)가 아니라 호스트만 남긴다.
        const useCallback = Boolean(callbackUrl) && isAllowedKakaoCallbackUrl(callbackUrl);
        if (callbackUrl && !useCallback) {
            console.warn(`[Kakao] Ignored a callbackUrl outside the allowlist (host: ${describeUrlHost(callbackUrl)})`);
        }
        if (useCallback && !callbackHostLogged) {
            callbackHostLogged = true;
            console.info(`[Kakao] Accepted callback host: ${describeUrlHost(callbackUrl)}`);
        }

        // 사진은 콜백 경로에서만 내려받아 Gemini 에 넘긴다. 콜백을 쓸 수 없으면 받지도 않은 사진을 분석하게 하지 않는다.
        if (isMedia && !useCallback) {
            return res.status(200).json({
                version: '2.0',
                template: { outputs: [{ simpleText: { text: MEDIA_WITHOUT_CALLBACK_REPLY } }] }
            });
        }

        const chatSession = getChatSession(`kakao:${user.userId}`);

        if (useCallback) {
            res.status(200).json({
                version: '2.0',
                useCallback: true,
                template: {
                    outputs: [{
                        simpleText: {
                            text: isMedia
                                ? '해빛코치가 사진을 분석하고 있어요. 잠시만 기다려 주세요.'
                                : '해빛코치가 답변을 준비하고 있어요. 잠시만 기다려 주세요.'
                        }
                    }]
                }
            });

            (async () => {
                try {
                    const promptParts = [promptWithContext];

                    if (isMedia && isAllowedImageUrl(photo)) {
                        try {
                            const response = await axios.get(photo, {
                                responseType: 'arraybuffer',
                                timeout: 10000,
                                maxContentLength: 20 * 1024 * 1024
                            });

                            promptParts.push({
                                inlineData: {
                                    data: Buffer.from(response.data).toString('base64'),
                                    mimeType: 'image/jpeg'
                                }
                            });
                        } catch (imageError) {
                            console.error('Failed to fetch image:', imageError.message);
                        }
                    }

                    // 사진을 붙이지 못했으면(허용하지 않은 주소, 내려받기 실패·시간 초과) Gemini 에 글만 보내지 않는다.
                    // 글만 받은 Gemini 는 보지 못한 사진을 분석한 척한다. 콜백 없는 사진과 같은 고정 답을 보낸다.
                    if (isMedia && promptParts.length === 1) {
                        await axios.post(callbackUrl, {
                            version: '2.0',
                            template: { outputs: [{ simpleText: { text: MEDIA_WITHOUT_CALLBACK_REPLY } }] }
                        }, CALLBACK_POST_OPTIONS);
                        return;
                    }

                    const result = await sendWithTimeout(chatSession, promptParts, callbackTimeoutMs);
                    const callbackResponse = buildKakaoResponse(renderCoachReply(sanitizeModelText(result.response.text())));
                    await axios.post(callbackUrl, callbackResponse, CALLBACK_POST_OPTIONS);
                } catch (error) {
                    const timedOut = isGeminiTimeout(error);
                    if (timedOut) {
                        console.warn(`[Kakao] Gemini timed out after ${callbackTimeoutMs}ms (callback)`);
                    } else {
                        console.error('Error in background Kakao processing:', error);
                    }
                    try {
                        await axios.post(callbackUrl, {
                            version: '2.0',
                            template: {
                                outputs: [{
                                    simpleText: {
                                        text: timedOut
                                            ? GEMINI_TIMEOUT_REPLY
                                            : '죄송해요. 일시적인 오류가 발생했어요. 다시 한 번 물어봐 주세요.'
                                    }
                                }]
                            }
                        }, CALLBACK_POST_OPTIONS);
                    } catch (_) {
                        // ignore final callback failure
                    }
                }
            })();

            return undefined;
        }

        try {
            const result = await sendWithTimeout(chatSession, promptWithContext, syncTimeoutMs);
            return res.status(200).json(buildKakaoResponse(renderCoachReply(sanitizeModelText(result.response.text()))));
        } catch (error) {
            if (isGeminiTimeout(error)) {
                console.warn(`[Kakao] Gemini timed out after ${syncTimeoutMs}ms`);
                return res.status(200).json({
                    version: '2.0',
                    template: { outputs: [{ simpleText: { text: GEMINI_TIMEOUT_REPLY } }] }
                });
            }
            console.error('Error handling Kakao chat request:', error);
            return res.status(200).json({
                version: '2.0',
                template: {
                    outputs: [{ simpleText: { text: '죄송해요. 일시적인 오류가 발생했어요.' } }]
                }
            });
        }
    });

    return router;
}

module.exports = { createKakaoRouter, isAllowedKakaoCallbackUrl };
