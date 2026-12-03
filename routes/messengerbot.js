/**
 * MessengerBot webhook: POST /api/messengerbot
 */

const { Router } = require('express');
const { GoogleGenerativeAIAbortError } = require('@google/generative-ai');

const { apiKeyAuth } = require('../utils/apiKeyAuth');
const { buildStudentAddressPrompt } = require('../utils/addressing');
const { createChatIdentity } = require('../utils/chatIdentity');
const { sanitizeModelText } = require('../utils/gemini');
const { renderCoachReply } = require('../utils/videoCatalog');
const { handleToday } = require('../commands/today');
const { handleMyHabits } = require('../commands/myHabits');
const { handleWeekly } = require('../commands/weekly');
const { handleClassStatus } = require('../commands/classStatus');
const { handleRanking } = require('../commands/ranking');
const { handleBestRecords, resolveBestRecordsPeriod } = require('../commands/bestRecords');
const { handleGuide, handleApp } = require('../commands/guide');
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
const { getUserRecords } = require('../modules/appFirebase');
const { getMapping, getDisplayName } = require('../modules/userMapping');
const {
    hasDiet,
    hasExercise,
    hasMind,
    getKstDateStr,
    recordsInLastDays,
    resolveMemberToday,
    countDays,
    daysBetween
} = require('../modules/statsHelpers');
const { describeDayDiet } = require('../modules/dietGrades');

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
const LENGTH_DIRECTIVE =
    '[단톡방 답변이에요. 본문은 공백 포함 250자 이내, 2~3문장으로 핵심만 쓰고, 이름은 한 번만 부르세요.]';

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

/**
 * Keep submitted link codes out of the logs.
 */
function redactForLog(message) {
    const { command } = normalizeCommand(message);

    if (!isLinkCommand(command)) {
        return message;
    }

    return `!${command.split(' ')[0]} <redacted>`;
}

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
function createMessengerbotRouter({ getChatSession, videoMatcher }) {
    const router = Router();

    router.post('/', apiKeyAuth, async (req, res) => {
        const startedAt = Date.now();
        const { room, msg, sender } = req.body;

        if (!msg) {
            return res.status(400).json({ error: '메시지가 없습니다.' });
        }

        const user = createChatIdentity({
            platform: 'messengerbot',
            userId: sender,
            displayName: sender,
            legacySender: sender,
            room
        });

        console.log(`[MessengerBot] Room: ${room}, Sender: ${sender}, Message: ${redactForLog(msg)}`);

        try {
            const { command, args, trimmed } = normalizeCommand(msg);

            if (command === '오늘') {
                return res.json({ reply: await handleToday(getDisplayName(user)) });
            }

            if (command === '내습관' || command === '기록') {
                return res.json({ reply: await handleMyHabits(user, { sharedRoom: true }) });
            }

            if (command === '주간' || command === '주간리포트') {
                return res.json({ reply: await handleWeekly(user) });
            }

            if (command === '클래스' || command === '현황') {
                return res.json({ reply: await handleClassStatus(getDisplayName(user)) });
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

            if (command === '도움말' || command === '명령어') {
                return res.json({ reply: await handleGuide(getDisplayName(user)) });
            }

            if (command === '순위' || command === '주간순위') {
                return res.json({ reply: await handleRanking() });
            }

            const bestRecordsPeriod = resolveBestRecordsPeriod(command);
            if (bestRecordsPeriod) {
                return res.json({ reply: await handleBestRecords(bestRecordsPeriod) });
            }

            if (command === '업데이트') {
                return res.json({ reply: await handleChangelog() });
            }

            if (isHbtCommand(command)) {
                return res.json({ reply: await handleHbt(user) });
            }

            if (isYoutubeRecommendationCommand(command)) {
                return res.json({ reply: await handleYoutubeRecommendation() });
            }

            if (command === '식단') {
                return res.json({ reply: await handleDiet(user, getChatSession) });
            }

            if (command === '운동') {
                return res.json({ reply: await handleExercise(user, getChatSession) });
            }

            if (command === '마음') {
                return res.json({ reply: await handleMind(user, getChatSession) });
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
                    const recentRecords = await getUserRecords(mapping.googleUid, 3);
                    if (recentRecords.length > 0) {
                        const latest = recentRecords[recentRecords.length - 1];
                        const parts = [];

                        // 앱 식단 칸은 시간이 아니라 순서(6칸)라 끼니 이름을 넘기지 않는다.
                        // 사진 수와 앱 식단 등급(체크 5개, S~F)을 넘긴다.
                        const diet = describeDayDiet(latest);
                        if (diet) parts.push(`식단: ${diet}`);

                        if (latest.exercise) {
                            const exercise = [];
                            if (latest.exercise.cardioList?.length) {
                                exercise.push(`유산소 ${latest.exercise.cardioList.length}개`);
                            }
                            if (latest.exercise.strengthList?.length) {
                                exercise.push(`근력 ${latest.exercise.strengthList.length}개`);
                            }
                            if (exercise.length > 0) parts.push(`운동: ${exercise.join(', ')}`);
                        }

                        if (latest.sleepAndMind) {
                            const mind = [];
                            if (latest.sleepAndMind.sleepImageUrl) mind.push('수면');
                            if (latest.sleepAndMind.meditationDone) mind.push('명상');
                            if (
                                latest.sleepAndMind.gratitudeJournal ||
                                latest.sleepAndMind.gratitude
                            ) {
                                mind.push('감사');
                            }
                            if (mind.length > 0) parts.push(`마음: ${mind.join(', ')}`);
                        }

                        // 체중·혈당은 넣지 않는다. 답이 약 200명이 보는 방에 그대로 올라간다.

                        // 최근 3건이 아니라 최근 3일(달력)만 센다. 드문드문 기록한 회원을 '3일 연속'처럼 칭찬하지 않게.
                        const todayStr = resolveMemberToday(recentRecords, getKstDateStr());
                        const lastThreeDays = recordsInLastDays(recentRecords, 3, todayStr);
                        const recentLine = lastThreeDays.length === 0
                            ? `최근 3일 기록 없음(마지막 기록 ${daysBetween(latest.date, todayStr)}일 전)`
                            : `최근 3일 기록: 식단 ${countDays(lastThreeDays, hasDiet)}일 / ` +
                                `운동 ${countDays(lastThreeDays, hasExercise)}일 / 마음 ${countDays(lastThreeDays, hasMind)}일`;

                        // 마지막 기록에 체중만 있어도(위에서 뺐다) 최근 3일 줄은 넘긴다.
                        appDataContext = `\n\n[최근 앱 기록]
마지막 기록일: ${latest.date}
${[...parts, recentLine].join('\n')}`;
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
                result = await chatSession.sendMessage(prompt, { timeout: GEMINI_TIMEOUT_MS });
            } catch (error) {
                if (!(error instanceof GoogleGenerativeAIAbortError)) throw error;
                console.warn(`[MessengerBot] Gemini timed out after ${GEMINI_TIMEOUT_MS}ms`);
                return res.json({ reply: GEMINI_TIMEOUT_REPLY });
            }
            const reply = renderCoachReply(sanitizeModelText(result.response.text()), {
                footer: linkNudge,
                maxLength: KAKAO_REPLY_MAX_LENGTH
            });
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

module.exports = { createMessengerbotRouter };
