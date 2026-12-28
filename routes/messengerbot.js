/**
 * MessengerBot webhook: POST /api/messengerbot
 */

const { Router } = require('express');

const config = require('../config');
const { apiKeyAuth } = require('../utils/apiKeyAuth');
const { buildStudentAddressPrompt } = require('../utils/addressing');
const { createChatIdentity } = require('../utils/chatIdentity');
const { describeMessageForLog } = require('../utils/logSafeMessage');
const { sanitizeModelText, sendWithTimeout, isGeminiTimeout } = require('../utils/gemini');
const { renderCoachReply } = require('../utils/videoCatalog');
const { handleToday } = require('../commands/today');
const { handleMorning } = require('../commands/morning');
const { handleMyHabits } = require('../commands/myHabits');
const { handleWeekly } = require('../commands/weekly');
const { handleClassStatus } = require('../commands/classStatus');
const { handleRanking } = require('../commands/ranking');
const { handleBestRecords, resolveBestRecordsPeriod } = require('../commands/bestRecords');
const { handleGuide, handleCommandList, handleApp } = require('../commands/guide');
const { handleDiet, handleExercise, handleMind } = require('../commands/categoryHabits');
const { handleAddFriend, handleMyCode } = require('../commands/addFriend');
const { handleGroupLink, buildGroupLinkGuideMessage } = require('../commands/groupLink');
const { handleShare } = require('../commands/share');
const { handleHaebit, handleHaebitVideo } = require('../commands/haebit');
const {
    handleHaebitIntroVideo,
    handleHaebitStories,
    handleMeditationVideo
} = require('../commands/staticVideos');
const { handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
const { handleChangelog } = require('../commands/changelog');
const { handleHbt, isHbtCommand } = require('../commands/hbt');
const { handleGames, isGameCommand } = require('../commands/games');
const { getUserRecords, getUserProfile, hidesInSharedRoom } = require('../modules/appFirebase');
const { getMapping, getDisplayName } = require('../modules/userMapping');
const {
    hasDiet,
    hasExercise,
    hasMind,
    hasSleep,
    hasGratitude,
    hasMeditation,
    isActiveLog,
    describeExercise,
    hasPrivateExerciseDetails,
    NO_EXERCISE_DETAILS,
    getKstDateStr,
    recordsInLastDays,
    resolveMemberToday,
    countDays,
    daysBetween
} = require('../modules/statsHelpers');
const { describeDayDiet } = require('../modules/dietGrades');
const { usesRunbickersApp, COACH_NOTE } = require('../modules/runbickersApp');
const { countBotEvent } = require('../modules/botMetrics');

function normalizeCommand(rawMessage) {
    const trimmed = String(rawMessage || '').trim();
    const body = trimmed.startsWith('!') ? trimmed.slice(1).trim() : trimmed;
    const command = body.toLowerCase();
    const args = body.includes(' ') ? body.slice(body.indexOf(' ') + 1).trim() : '';

    return { trimmed, command, args };
}

// Unlinked members get this one line under the answer instead of letting the
// model pitch !연결 in its own words; the bottom of the reply belongs to the
// video recommendation.
const LINK_NUDGE = '💡 !연결 하면 내 앱 기록으로 맞춤 코칭해 드려요.';

// The phone gives up at 60s (messengerbot_script.js SERVER_TIMEOUT_MS) and then
// posts nothing useful. Answer with a retry hint well before that.
const GEMINI_TIMEOUT_MS = 40000;
const GEMINI_TIMEOUT_REPLY = '해빛코치 답변이 오래 걸리고 있어요. 잠시 뒤 다시 질문해 주세요 🙏';

// KakaoTalk folds a message behind "전체보기" at about 500 characters, and the
// video link sits at the very bottom, so it was the part being hidden. Ask
// for short answers, then hard-cap the reply with some margin.
const KAKAO_REPLY_MAX_LENGTH = 480;
// 응급 안내(119·응급실을 말하는 답)는 480자에서 자르지 않는다. 480자는 영상 링크를 지키려는 상한인데,
// 응급 답에는 영상이 붙지 않고, 자르면 끝쪽 안전 문장(입에 아무것도 넣지 말 것 등)이 빠질 수 있다.
// 접혀도 「전체보기」로 다 읽힌다. 끝없이 길어지지만 않게 넉넉한 상한만 둔다(2026-12-04 사용자 결정).
const EMERGENCY_REPLY_MAX_LENGTH = 1000;
const EMERGENCY_REPLY = /119|응급실/;
const LENGTH_DIRECTIVE =
    '[단톡방 답변이에요. 본문은 공백 포함 250자 이내, 2~3문장으로 핵심만 쓰고, 이름은 한 번만 부르세요. 단, 응급 증상이나 위험 수치 안내는 이 길이 제한을 따르지 말고, 시스템 지침의 응급 안내(삼키지 못하거나 의식이 흐리면 입에 아무것도 넣지 말고 바로 119 등)를 한 문장도 빼지 말고 쓰세요.]';

// 단톡방 요청은 폰 한 대의 IP로 와서 키가 맞으면 IP 제한에서 빠진다(utils/apiLimiter.js).
// 대신 한 사람이 방을 도배하거나 Gemini 를 몰아 쓰지 못하게 보낸 사람(대화명)별로 1분씩 센다.
const SENDER_LIMIT_WINDOW_MS = 60 * 1000;
const SENDER_LIMIT_NOTICE = '⏳ 요청이 많아 잠깐 쉬어 갈게요. 1분 뒤에 다시 불러 주세요.';
// 보낸 사람은 요청 본문 값이라 아주 길게 올 수 있다. 앞 64자만 열쇠로 쓴다(카톡 대화명은 이보다 짧다).
const SENDER_KEY_MAX_LENGTH = 64;

/**
 * 보낸 사람별 고정 창(기본 1분) 카운터. check() 는 'ok', 'notice'(창에서 처음 넘김), 'silent'(그 뒤) 중 하나.
 * 창이 끝난 사람은 다음 호출 때 지우므로, 들고 있는 수는 최근 1분 동안 말한 사람 수를 넘지 않는다.
 * 키가 맞는 요청 전체가 분당 config.MESSENGERBOT_KEYED_RATE_MAX 로 막혀(utils/apiLimiter.js) 아무 1분에도
 * 그 두 배까지만 들어오므로 들고 있는 수도 그 안이고, 열쇠 하나는 64자를 넘지 않는다.
 */
function createSenderLimiter({
    max = config.SENDER_RATE_LIMIT_MAX,
    windowMs = SENDER_LIMIT_WINDOW_MS,
    now = Date.now
} = {}) {
    // Map 은 넣은 순서를 지킨다. 새 창은 늘 맨 뒤에 넣으므로 앞에서부터 끝난 창만 지우면 된다.
    const windows = new Map();

    function check(sender) {
        const at = now();
        for (const [key, entry] of windows) {
            if (at - entry.startedAt < windowMs) break;
            windows.delete(key);
        }

        const key = String(sender || '').slice(0, SENDER_KEY_MAX_LENGTH);
        let entry = windows.get(key);
        // 시계가 뒤로 가면 위 정리가 일찍 멈출 수 있어, 이 사람 창이 끝났는지는 따로 본다.
        if (!entry || at - entry.startedAt >= windowMs) {
            windows.delete(key);
            entry = { startedAt: at, count: 0, notified: false };
            windows.set(key, entry);
        }

        entry.count += 1;
        if (entry.count <= max) return 'ok';
        if (entry.notified) return 'silent';
        entry.notified = true;
        return 'notice';
    }

    return { check, size: () => windows.size };
}

function isYoutubeRecommendationCommand(command) {
    return command === '영상추천' || command === '추천영상' || command === '유튜브추천';
}

// `!연결` is the name members are told to use; `!등록` stays as an alias so
// anyone following older guidance still works.
const LINK_COMMAND_NAMES = ['연결', '등록'];

function isLinkCommand(command) {
    return LINK_COMMAND_NAMES.some(
        (name) => command === name || command.startsWith(`${name} `)
    );
}

// 사용 횟수에 적는 이름. 같은 일을 하는 다른 말은 !명령어 에 적힌 이름 하나로 모은다.
const COMMAND_ALIASES = {
    오늘: ['오늘'],
    아침: ['아침'],
    내습관: ['내습관', '기록', '내기록'],
    주간: ['주간', '주간리포트'],
    현황: ['현황', '클래스', '우리반'],
    연결해제: ['연결해제', '등록해제', '연결 해제', '등록 해제'],
    내코드: ['내코드'],
    공유: ['공유', '인증공유'],
    해빛: ['해빛', '햇빛'],
    명상: ['명상'],
    이야기: ['이야기'],
    해빛기록: ['해빛기록', '하루기록'],
    해빛영상: ['해빛영상', '하루영상'],
    안내: ['안내', '시작', '가이드', '도움말'],
    앱: ['앱'],
    명령어: ['명령어'],
    순위: ['순위', '주간순위', '랭킹'],
    업데이트: ['업데이트'],
    식단: ['식단'],
    운동: ['운동'],
    마음: ['마음'],
    게임: ['게임', '오늘의게임']
};
const COMMAND_NAME_BY_ALIAS = new Map(
    Object.entries(COMMAND_ALIASES).flatMap(([name, aliases]) => aliases.map((alias) => [alias, name]))
);
const FREE_QUESTION = '자유질문';

/** 명령 → 세는 이름. 정해진 이름만 돌려주고, 회원이 적은 글은 돌려주지 않는다. */
function resolveCommandName(command) {
    const name = COMMAND_NAME_BY_ALIAS.get(command);
    if (name) return name;
    if (isLinkCommand(command)) return '연결';
    if (command === '친구' || command.startsWith('친구 ')) return '친구';
    if (isGameCommand(command)) return '게임';
    if (isHbtCommand(command)) return 'HBT';
    if (isYoutubeRecommendationCommand(command)) return '영상추천';
    const bestRecordsPeriod = resolveBestRecordsPeriod(command);
    if (bestRecordsPeriod) return bestRecordsPeriod === 'week' ? '지난주베스트' : '지난달베스트';
    return FREE_QUESTION;
}

// 방의 예약 알림(!오늘 등)은 이 이름으로 온다(messengerbot_script.js OPEN_CHAT_BOT_NAME). 회원이 쓴 수와 따로 센다.
const OPEN_CHAT_BOT_NAME = '오픈채팅봇';

/**
 * NOTE ON ROOM SCOPING — read before adding anything room-sensitive here.
 *
 * This endpoint cannot tell which chat room a message came from. MessengerBot R
 * v0.7.29a reports `room` as the Android notification title, which for the
 * production open chat is the *speaker's* nickname, so every participant
 * produces a different `room` value. `isGroupChat` is false even for open-chat
 * traffic, and the legacy `response()` API this version exposes has no stable
 * channel id (no `BotManager`/`Event` API, so no `channelId`).
 *
 * Room separation is therefore an operating agreement, not something the code
 * enforces: the 해빛스쿨 open chat uses `!`, and the other room the bot account
 * sits in (해피닥터) agreed to use `~`. Any `!` command from any room reaches
 * this handler.
 *
 * Do not add a `room`-based check here expecting it to hold.
 */
function createMessengerbotRouter({ getChatSession, videoMatcher, senderLimit }) {
    const router = Router();
    const senderLimiter = createSenderLimiter(senderLimit);

    router.post('/', apiKeyAuth, async (req, res) => {
        const startedAt = Date.now();
        const { room, msg, sender } = req.body;

        if (!msg) {
            return res.status(400).json({ error: '메시지가 없습니다.' });
        }

        const limit = senderLimiter.check(sender);
        if (limit !== 'ok') {
            if (limit === 'notice') {
                console.warn(`[MessengerBot] Sender over ${SENDER_LIMIT_WINDOW_MS / 1000}s limit: ${sender}`);
            }
            // 200 으로 보낸다. 빈 reply 면 폰 스크립트가 방에 아무것도 올리지 않는다(reply 가 있을 때만 올림).
            return res.json({ reply: limit === 'notice' ? SENDER_LIMIT_NOTICE : '' });
        }

        const user = createChatIdentity({
            platform: 'messengerbot',
            userId: sender,
            displayName: sender,
            legacySender: sender,
            room
        });

        // room 은 방 이름이 아니라 보낸 사람 대화명이라(위 설명) 따로 남기지 않는다.
        console.log(`[MessengerBot] Sender: ${sender}, Message: ${describeMessageForLog(msg)}`);

        try {
            const scheduled = sender === OPEN_CHAT_BOT_NAME;
            // 예약 알림은 3개까지라 안내 글 첫 줄에 명령을 얹어 쓴다(예: `!게임` 아래에 안내 글). 첫 줄만 명령으로 읽는다.
            const { command, args, trimmed } = normalizeCommand(scheduled ? String(msg).trim().split(/\r?\n/)[0] : msg);
            countBotEvent(scheduled ? 'scheduled' : 'commands', resolveCommandName(command));

            if (command === '오늘') {
                return res.json({ reply: await handleToday(getDisplayName(user)) });
            }

            if (command === '아침') {
                return res.json({ reply: await handleMorning() });
            }

            if (command === '내습관' || command === '기록' || command === '내기록') {
                return res.json({ reply: await handleMyHabits(user, { sharedRoom: true }) });
            }

            if (command === '주간' || command === '주간리포트') {
                return res.json({ reply: await handleWeekly(user) });
            }

            if (command === '클래스' || command === '현황' || command === '우리반') {
                return res.json({ reply: await handleClassStatus(getDisplayName(user)) });
            }

            // 붙여 쓴 해제. 예전에는 명령으로 잡히지 않아 코치에게 갔고, 연결은 그대로 남았다.
            if (command === '연결해제' || command === '등록해제') {
                return res.json({ reply: await handleGroupLink(user, '해제') });
            }

            if (isLinkCommand(command)) {
                const linkArg = command.includes(' ') ? args : '';

                // A magic-link card would let anyone in the room click through and
                // attach their own app account to this speaker's nickname. Codes
                // only, and only ones the speaker already holds.
                if (!linkArg) {
                    return res.json({ reply: buildGroupLinkGuideMessage() });
                }

                return res.json({ reply: await handleGroupLink(user, linkArg) });
            }

            if (command === '내코드') {
                return res.json({ reply: await handleMyCode(user) });
            }

            if (command === '친구' || command.startsWith('친구 ')) {
                const codeArg = command === '친구' ? '' : args;
                return res.json({ reply: await handleAddFriend(user, codeArg) });
            }

            if (command === '공유' || command === '인증공유') {
                const result = await handleShare(user);
                return res.json({ reply: result.text });
            }

            if (command === '해빛' || command === '햇빛') {
                return res.json({ reply: handleHaebitIntroVideo() });
            }

            if (command === '명상') {
                return res.json({ reply: handleMeditationVideo() });
            }

            if (command === '이야기') {
                return res.json({ reply: handleHaebitStories() });
            }

            if (command === '해빛기록' || command === '하루기록') {
                return res.json({ reply: await handleHaebit(user) });
            }

            if (command === '해빛영상' || command === '하루영상') {
                return res.json({ reply: await handleHaebitVideo(user) });
            }

            if (command === '안내' || command === '시작' || command === '가이드') {
                return res.json({ reply: await handleGuide(getDisplayName(user)) });
            }

            if (command === '앱') {
                return res.json({ reply: await handleApp() });
            }

            if (command === '도움말') {
                return res.json({ reply: await handleGuide(getDisplayName(user)) });
            }

            if (command === '명령어') {
                return res.json({ reply: await handleCommandList() });
            }

            if (command === '순위' || command === '주간순위' || command === '랭킹') {
                return res.json({ reply: await handleRanking() });
            }

            const bestRecordsPeriod = resolveBestRecordsPeriod(command);
            if (bestRecordsPeriod) {
                return res.json({ reply: await handleBestRecords(bestRecordsPeriod) });
            }

            if (command === '업데이트') {
                return res.json({ reply: await handleChangelog() });
            }

            if (isGameCommand(command)) {
                return res.json({ reply: await handleGames(args) });
            }

            if (isHbtCommand(command)) {
                return res.json({ reply: await handleHbt(user) });
            }

            if (isYoutubeRecommendationCommand(command)) {
                return res.json({ reply: await handleYoutubeRecommendation() });
            }

            // 코칭도 자유 질문과 같은 시간까지만 기다린다. 넘기면 코칭 줄만 빼고 현황은 그대로 보낸다.
            const coaching = { coachingTimeoutMs: GEMINI_TIMEOUT_MS };

            if (command === '식단') {
                return res.json({ reply: await handleDiet(user, getChatSession, { ...coaching, sharedRoom: true }) });
            }

            if (command === '운동') {
                return res.json({ reply: await handleExercise(user, getChatSession, { ...coaching, sharedRoom: true }) });
            }

            if (command === '마음') {
                return res.json({ reply: await handleMind(user, getChatSession, { ...coaching, sharedRoom: true }) });
            }

            // No habit-keyword logging on this path. The privacy policy for the
            // group room says only the command itself is collected, and keyword
            // extraction from free-form text goes beyond that. `!기록수` was the
            // only reader of that store and went away with it.
            const chatSession = getChatSession(`messengerbot:${sender}`);

            // Runs alongside the app-data lookup below; it never throws.
            const videoPromptPromise = videoMatcher
                ? videoMatcher.buildCandidatePrompt(trimmed)
                : Promise.resolve('');
            let appDataContext = '';
            let linkNudge = '';

            try {
                const mapping = await getMapping(user);
                if (!mapping) {
                    linkNudge = LINK_NUDGE;
                } else {
                    // 4건을 읽는다. 앱을 열기만 해도 걸음·워치 값이 오늘 문서로 저장돼(v507) 3건이면 그 문서가
                    // 한 자리를 차지한다.
                    // 공개 설정과 런비커스 앱 여부를 본다. 못 읽으면 null 이고 아래 세부를 가린다.
                    const [recentRecords, profile] = await Promise.all([
                        getUserRecords(mapping.googleUid, 4),
                        getUserProfile(mapping.googleUid).catch(() => null)
                    ]);
                    const runbickers = usesRunbickersApp(profile);
                    if (runbickers) appDataContext = `\n\n${COACH_NOTE}`;
                    if (recentRecords.length > 0) {
                        // 마지막 기록은 내용이 있는 날(기록한 날)이다. 자동 저장된 오늘 문서를 마지막 기록으로 보면
                        // 어제 열심히 기록한 회원에게 기록 없는 사람처럼 답했다.
                        const recordedDays = recentRecords.filter(isActiveLog);
                        const latest = recordedDays[recordedDays.length - 1];
                        const parts = [];

                        if (latest) {
                            // 앱 식단 칸은 시간이 아니라 순서(6칸)라 끼니 이름을 넘기지 않는다.
                            // 사진 수와 앱 식단 등급(체크 5개, S~F)을 넘긴다.
                            const diet = describeDayDiet(latest);

                            // 식사 사진 수·등급과 워치 운동 시간·거리·걸음 수는 회원이 그 분야를 숨겼으면 넣지 않는다.
                            // 코치 답이 방에 그대로 올라간다. 회원 설정을 못 읽으면 숨긴다.
                            let hideDiet = false;
                            let hideExercise = false;
                            if (diet || hasPrivateExerciseDetails(latest)) {
                                hideDiet = hidesInSharedRoom(latest, profile, 'hideDiet');
                                hideExercise = hidesInSharedRoom(latest, profile, 'hideExercise');
                            }
                            if (diet) parts.push(`식단: ${hideDiet ? '기록 있음' : diet}`);
                            const exercise = describeExercise(latest, { hideDetails: hideExercise })
                                || (hasExercise(latest) ? NO_EXERCISE_DETAILS : '');
                            if (exercise) parts.push(`운동: ${exercise}`);

                            // 워치 밤잠(sleepSync)과 마음 공유를 끈 날의 감사일기(gratitudeWritten)도 센다.
                            const mind = [];
                            if (hasSleep(latest)) mind.push('수면');
                            if (hasMeditation(latest)) mind.push('명상');
                            if (hasGratitude(latest)) mind.push('감사');
                            if (mind.length > 0) parts.push(`마음: ${mind.join(', ')}`);
                        }

                        // 체중·혈당은 넣지 않는다. 답이 약 200명이 보는 방에 그대로 올라간다.

                        // 최근 3건이 아니라 최근 3일(달력)만 센다. 드문드문 기록한 회원을 '3일 연속'처럼 칭찬하지 않게.
                        const todayStr = resolveMemberToday(recentRecords, getKstDateStr());
                        const lastThreeDays = recordsInLastDays(recordedDays, 3, todayStr);
                        let recentLine = '최근 3일 기록 없음';
                        if (lastThreeDays.length > 0) {
                            const exerciseDays = `운동 ${countDays(lastThreeDays, hasExercise)}일`;
                            recentLine = runbickers
                                ? `최근 3일 기록: ${exerciseDays}`
                                : `최근 3일 기록: 식단 ${countDays(lastThreeDays, hasDiet)}일 / ` +
                                    `${exerciseDays} / 마음 ${countDays(lastThreeDays, hasMind)}일`;
                        } else if (latest) {
                            recentLine += `(마지막 기록 ${daysBetween(latest.date, todayStr)}일 전)`;
                        }

                        // 세부가 없어도(체중만 적은 날 등) 최근 3일 줄은 넘긴다.
                        appDataContext += `\n\n[최근 앱 기록]\n${latest ? `마지막 기록일: ${latest.date}\n` : ''}` +
                            [...parts, recentLine].join('\n');
                    }
                }
            } catch (error) {
                console.warn('[MessengerBot] Failed to inject app data context:', error.message);
            }

            const displayName = getDisplayName(user);
            const videoPrompt = await videoPromptPromise;
            const prompt = `[현재 대화 사용자 이름: ${displayName}]
${buildStudentAddressPrompt(displayName)}${appDataContext}${videoPrompt ? `\n\n${videoPrompt}` : ''}
${LENGTH_DIRECTIVE}

사용자 메시지: ${trimmed}`;

            const contextMs = Date.now() - startedAt;
            let result;
            try {
                // 같은 사람의 앞 질문이 아직 답을 기다리는 중이면 그 시간까지 합쳐 잰다(폰은 60초에 포기한다).
                result = await sendWithTimeout(chatSession, prompt, GEMINI_TIMEOUT_MS);
            } catch (error) {
                if (!isGeminiTimeout(error)) throw error;
                console.warn(`[MessengerBot] Gemini timed out after ${GEMINI_TIMEOUT_MS}ms`);
                return res.json({ reply: GEMINI_TIMEOUT_REPLY });
            }
            const answer = sanitizeModelText(result.response.text());
            const reply = renderCoachReply(answer, {
                footer: linkNudge,
                maxLength: EMERGENCY_REPLY.test(answer) ? EMERGENCY_REPLY_MAX_LENGTH : KAKAO_REPLY_MAX_LENGTH
            }).trim();
            // 답이 비었거나 목록에 없는 영상 태그뿐이면 남는 글이 없다. 빈 답은 방에 올라가지 않으므로 아래 안내로 답한다.
            if (!reply) throw new Error('Gemini returned an empty answer');
            // Server-side time only. If members still wait much longer than
            // this, the delay is on the phone (notification pickup or reply).
            console.log(
                `[MessengerBot] Answered in ${Date.now() - startedAt}ms ` +
                    `(context ${contextMs}ms, gemini ${Date.now() - startedAt - contextMs}ms)`
            );
            return res.json({ reply });
        } catch (error) {
            console.error('Error handling MessengerBot request:', error);
            // 200으로 보낸다. 폰 스크립트(Jsoup)는 2xx가 아니면 예외로 버려서 방에 아무 답도 안 올라간다.
            return res.json({ reply: '죄송해요. 일시적인 오류가 발생했어요. 잠시 후 다시 시도해 주세요.' });
        }
    });

    return router;
}

module.exports = { createMessengerbotRouter, createSenderLimiter, resolveCommandName };
