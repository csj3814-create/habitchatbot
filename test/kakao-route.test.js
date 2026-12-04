const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

function loadWithMocks(targetPath, mocks) {
    const resolvedTarget = require.resolve(targetPath);
    const targetDir = path.dirname(resolvedTarget);
    const originals = new Map();

    for (const [request, mockExports] of Object.entries(mocks)) {
        const resolvedDependency = require.resolve(request, { paths: [targetDir] });
        originals.set(resolvedDependency, require.cache[resolvedDependency]);
        require.cache[resolvedDependency] = {
            id: resolvedDependency,
            filename: resolvedDependency,
            loaded: true,
            exports: mockExports
        };
    }

    delete require.cache[resolvedTarget];

    try {
        return require(targetPath);
    } finally {
        delete require.cache[resolvedTarget];

        for (const [resolvedDependency, original] of originals.entries()) {
            if (original) {
                require.cache[resolvedDependency] = original;
            } else {
                delete require.cache[resolvedDependency];
            }
        }
    }
}

async function postJsonToRouter(router, body) {
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/', router);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        });

        return {
            status: response.status,
            json: await response.json()
        };
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

function buildKakaoBody(utterance) {
    return {
        userRequest: {
            utterance,
            user: {
                id: 'kakao-user-1',
                properties: {
                    nickname: '테스트 사용자'
                }
            }
        }
    };
}

test('kakao accepts a pasted !연결 <코드> instead of dropping it into the AI', async () => {
    // The app hands members a ready-made `!연결 <코드>` line for the group room,
    // and some paste it into the 1:1 channel instead. Matching only the bare
    // `연결` sent the code through to Gemini, which answered as if it were chat.
    let registerArg = null;

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [] } }),
                buildKakaoConnectCardResponse: () => {
                    throw new Error('a code must not produce a magic-link card');
                }
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform, userId, displayName, legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': {
                handleRegister: async (_user, arg) => {
                    registerArg = arg;
                    return 'REGISTER';
                }
            },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': { handleShare: async () => ({ type: 'text', text: 'SHARE' }) },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            throw new Error('a link code must never reach Gemini');
        },
        checkAndLogHabits: async () => {},
        isAllowedImageUrl: () => false
    });

    const response = await postJsonToRouter(router, buildKakaoBody('!연결 ABCD1234'));

    assert.equal(response.status, 200);
    assert.equal(registerArg, 'ABCD1234');

    // Bare `!연결` still offers the one-tap card, which is safe in a private chat.
    registerArg = null;
    const bare = await postJsonToRouter(router, buildKakaoBody('!연결'));
    assert.equal(bare.status, 200);
    assert.equal(registerArg, null);
});

test('kakao help commands return immediately without habit logging or Gemini session', async () => {
    let habitLogCalls = 0;
    let chatSessionCalls = 0;
    let guideCalls = 0;
    let appCardCalls = 0;

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => {
                    guideCalls += 1;
                    return { template: { outputs: [{ simpleText: { text } }], quickReplies: [{ messageText: '!앱' }] } };
                },
                buildKakaoAppCardResponse: () => {
                    appCardCalls += 1;
                    return { template: { outputs: [{ basicCard: { title: 'APP_CARD' } }], quickReplies: [{ messageText: '!오늘' }] } };
                },
                buildKakaoConnectCardResponse: () => {
                    throw new Error('connect response should not be built');
                }
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE'
            },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            chatSessionCalls += 1;
            throw new Error('getChatSession should not be called for help commands');
        },
        checkAndLogHabits: async () => {
            habitLogCalls += 1;
        },
        isAllowedImageUrl: () => true
    });

    const guideResponse = await postJsonToRouter(router, buildKakaoBody('!도움말'));
    assert.equal(guideResponse.status, 200);
    assert.equal(guideResponse.json.template.outputs[0].simpleText.text, 'GUIDE');
    assert.equal(guideResponse.json.template.quickReplies[0].messageText, '!앱');

    const appResponse = await postJsonToRouter(router, buildKakaoBody('!앱'));
    assert.equal(appResponse.status, 200);
    assert.equal(appResponse.json.template.outputs[0].basicCard.title, 'APP_CARD');
    assert.equal(appResponse.json.template.quickReplies[0].messageText, '!오늘');

    assert.equal(habitLogCalls, 0);
    assert.equal(chatSessionCalls, 0);
    assert.equal(guideCalls, 1);
    assert.equal(appCardCalls, 1);
});

test('kakao freeform prompt treats the user as a Habits School student', async () => {
    let capturedPrompt = null;

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [{ basicCard: { title: 'APP_CARD' } }] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [{ simpleText: { text: 'CONNECT' } }] } })
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            return {
                async sendMessage(prompt) {
                    capturedPrompt = Array.isArray(prompt) ? prompt[0] : prompt;
                    return {
                        response: {
                            text: () => 'AI'
                        }
                    };
                }
            };
        },
        checkAndLogHabits: async () => {},
        isAllowedImageUrl: () => true
    });

    const response = await postJsonToRouter(router, {
        userRequest: {
            utterance: '!안녕하세요',
            user: {
                id: 'kakao-user-1',
                properties: {
                    nickname: '최석재 코치'
                }
            }
        }
    });

    assert.equal(response.status, 200);
    assert.equal(response.json.template.outputs[0].simpleText.text, 'AI');
    assert.match(capturedPrompt, /해빛스쿨 학생/);
    assert.match(capturedPrompt, /'최석재님'/);
    assert.match(capturedPrompt, /절대 '최석재 코치님', '코치님', '선생님'이라고 부르지 마세요/);
    assert.doesNotMatch(capturedPrompt, /이름을 부를 때는 '최석재 코치님'/);
});

test('kakao share command replies with the app share-card link in one bubble', async () => {
    const callbackPosts = [];

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            'axios': {
                post: async (url, payload) => {
                    callbackPosts.push({ url, payload });
                    return { status: 200 };
                }
            },
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [{ basicCard: { title: 'APP_CARD' } }] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [{ simpleText: { text: 'CONNECT' } }] } })
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE_LINK' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            throw new Error('getChatSession should not be called for share command');
        },
        checkAndLogHabits: async () => {
            throw new Error('checkAndLogHabits should not be called for share command');
        },
        isAllowedImageUrl: () => true
    });

    const response = await postJsonToRouter(router, {
        userRequest: {
            utterance: '!공유',
            callbackUrl: 'https://callback.example.com/reply',
            user: {
                id: 'kakao-user-1',
                properties: {
                    nickname: '테스트 사용자'
                }
            }
        }
    });

    assert.equal(response.status, 200);
    assert.equal(response.json.template.outputs[0].simpleText.text, 'SHARE_LINK');

    // One bubble, sent inline. The image/invite split existed only because the
    // server rendered a picture, and there is no picture any more.
    assert.notEqual(response.json.useCallback, true);
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(callbackPosts.length, 0);
});

test('kakao routes static video links and haebit record alias without habit logging or Gemini', async () => {
    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [{ basicCard: { title: 'APP_CARD' } }] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [{ simpleText: { text: 'CONNECT' } }] } })
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'https://habitchatbot.onrender.com/abc123XY',
                handleHaebitVideo: async () => 'https://habitchatbot.onrender.com/video/abc123XY'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            throw new Error('getChatSession should not be called for static video or haebit commands');
        },
        checkAndLogHabits: async () => {
            throw new Error('checkAndLogHabits should not be called for static video or haebit commands');
        },
        isAllowedImageUrl: () => true
    });

    const response = await postJsonToRouter(router, buildKakaoBody('!해빛'));

    assert.equal(response.status, 200);
    assert.match(response.json.template.outputs[0].simpleText.text, /https:\/\/youtu\.be\/kusU9zROdhc/);

    const meditationResponse = await postJsonToRouter(router, buildKakaoBody('!명상'));

    assert.equal(meditationResponse.status, 200);
    assert.match(meditationResponse.json.template.outputs[0].simpleText.text, /https:\/\/youtu\.be\/dcftmD1qVDs/);

    const storiesResponse = await postJsonToRouter(router, buildKakaoBody('!이야기'));

    assert.equal(storiesResponse.status, 200);
    assert.match(
        storiesResponse.json.template.outputs[0].simpleText.text,
        /https:\/\/habitschool\.web\.app\/stories$/
    );

    const recordResponse = await postJsonToRouter(router, buildKakaoBody('!해빛기록'));

    assert.equal(recordResponse.status, 200);
    assert.equal(recordResponse.json.template.outputs[0].simpleText.text, 'https://habitchatbot.onrender.com/abc123XY');

    const videoResponse = await postJsonToRouter(router, buildKakaoBody('!해빛영상'));

    assert.equal(videoResponse.status, 200);
    assert.equal(
        videoResponse.json.template.outputs[0].simpleText.text,
        'https://habitchatbot.onrender.com/video/abc123XY'
    );
});

test('kakao routes best-record commands without habit logging or Gemini', async () => {
    let capturedPeriod = null;

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [{ basicCard: { title: 'APP_CARD' } }] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [{ simpleText: { text: 'CONNECT' } }] } })
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/bestRecords': {
                resolveBestRecordsPeriod: (command) => (
                    String(command).replace(/\s+/g, '') === '지난달베스트' ? 'month' : null
                ),
                handleBestRecords: async (period) => {
                    capturedPeriod = period;
                    return 'BEST_RECORDS';
                }
            },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            throw new Error('getChatSession should not be called for best-record commands');
        },
        checkAndLogHabits: async () => {
            throw new Error('checkAndLogHabits should not be called for best-record commands');
        },
        isAllowedImageUrl: () => true
    });

    const response = await postJsonToRouter(router, buildKakaoBody('!지난달 베스트'));

    assert.equal(response.status, 200);
    assert.equal(capturedPeriod, 'month');
    assert.equal(response.json.template.outputs[0].simpleText.text, 'BEST_RECORDS');
});

test('kakao routes YouTube recommendation commands without habit logging or Gemini', async () => {
    let recommendationCalls = 0;

    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [{ basicCard: { title: 'APP_CARD' } }] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [{ simpleText: { text: 'CONNECT' } }] } })
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/guide': { handleGuide: async () => 'GUIDE' },
            '../commands/register': { handleRegister: async () => 'REGISTER' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/bestRecords': {
                resolveBestRecordsPeriod: () => null,
                handleBestRecords: async () => 'BEST'
            },
            '../commands/youtubeRecommendation': {
                handleYoutubeRecommendation: async () => {
                    recommendationCalls += 1;
                    return 'YOUTUBE_RECOMMENDATION';
                }
            },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': {
                handleAddFriend: async () => 'FRIEND',
                handleMyCode: async () => 'MYCODE'
            },
            '../commands/connect': {
                handleConnect: async () => ({ type: 'text', text: 'CONNECT' })
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            }
        }
    );

    const router = createKakaoRouter({
        db: {},
        getChatSession() {
            throw new Error('getChatSession should not be called for YouTube recommendation commands');
        },
        checkAndLogHabits: async () => {
            throw new Error('checkAndLogHabits should not be called for YouTube recommendation commands');
        },
        isAllowedImageUrl: () => true
    });

    const response = await postJsonToRouter(router, buildKakaoBody('!유튜브추천'));

    assert.equal(response.status, 200);
    assert.equal(recommendationCalls, 1);
    assert.equal(response.json.template.outputs[0].simpleText.text, 'YOUTUBE_RECOMMENDATION');
});

// ── 카카오 경로 Gemini 타임아웃·콜백 주소 검증 ──
// 예전에는 Gemini 가 멈추면 회원이 아무 답도 받지 못했고, 본문의 callbackUrl 로 검증 없이 POST 했다.
// /api/chat 은 인증이 없어(D6) 누구나 서버가 임의 주소(내부 주소 포함)로 요청을 보내게 만들 수 있었다.
const KAKAO_CALLBACK_URL = 'https://callback.kakao.com/v1/reply/one-time-token';
const TIMEOUT_REPLY = '해빛코치 답변이 오래 걸리고 있어요. 잠시 뒤 다시 질문해 주세요.';

function loadKakaoAiRouter({ sendMessage, geminiTimeouts, callbackPosts = [] }) {
    const { createKakaoRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'kakao.js'),
        {
            'axios': {
                get: async () => {
                    throw new Error('no image in these tests');
                },
                post: async (url, payload, options) => {
                    callbackPosts.push({ url, payload, options });
                    return { status: 200 };
                }
            },
            '../utils/kakaoTemplate': {
                buildKakaoResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoGuideResponse: (text) => ({ template: { outputs: [{ simpleText: { text } }] } }),
                buildKakaoAppCardResponse: () => ({ template: { outputs: [] } }),
                buildKakaoConnectCardResponse: () => ({ template: { outputs: [] } })
            },
            '../utils/videoCatalog': { renderCoachReply: (text) => text }
        }
    );

    return createKakaoRouter({
        db: {},
        getChatSession: () => ({ sendMessage }),
        checkAndLogHabits: async () => {},
        isAllowedImageUrl: () => false,
        geminiTimeouts
    });
}

function aiBody(callbackUrl) {
    const body = buildKakaoBody('!오늘 점심 뭐 먹을까요');
    if (callbackUrl !== undefined) body.userRequest.callbackUrl = callbackUrl;
    return body;
}

function neverAnswers(calls) {
    return (prompt, options) => {
        calls.push(options);
        return new Promise(() => {});
    };
}

async function waitFor(check, timeoutMs = 2000) {
    const startedAt = Date.now();
    while (!check()) {
        if (Date.now() - startedAt > timeoutMs) throw new Error('timed out waiting');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

test('a Gemini call that never ends still gets the 1:1 member an answer in time', async () => {
    const calls = [];
    const router = loadKakaoAiRouter({ sendMessage: neverAnswers(calls), geminiTimeouts: { sync: 50 } });

    const startedAt = Date.now();
    const response = await postJsonToRouter(router, aiBody());

    assert.equal(response.status, 200);
    assert.equal(response.json.template.outputs[0].simpleText.text, TIMEOUT_REPLY);
    assert.ok(Date.now() - startedAt < 2000, 'answered long before the 5-second Kakao limit');
    // SDK 에도 같은 시간을 넘겨 멈춘 요청 자체를 끊는다.
    assert.equal(calls[0].timeout, 50);
});

test('a Gemini call that never ends still posts an answer to the Kakao callback', async () => {
    const calls = [];
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: neverAnswers(calls),
        geminiTimeouts: { callback: 50 },
        callbackPosts
    });

    const response = await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
    assert.equal(response.json.useCallback, true);

    await waitFor(() => callbackPosts.length > 0);
    assert.equal(callbackPosts.length, 1);
    assert.equal(callbackPosts[0].url, KAKAO_CALLBACK_URL);
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, TIMEOUT_REPLY);
    assert.equal(callbackPosts[0].options.maxRedirects, 0);
    assert.equal(calls[0].timeout, 50);
});

test('the Kakao paths give Gemini about 4 seconds inline and 45 seconds behind a callback', async () => {
    const calls = [];
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: async (prompt, options) => {
            calls.push(options);
            return { response: { text: () => 'AI' } };
        },
        callbackPosts
    });

    const inline = await postJsonToRouter(router, aiBody());
    assert.equal(inline.json.template.outputs[0].simpleText.text, 'AI');
    assert.equal(calls[0].timeout, 4000);

    await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
    await waitFor(() => callbackPosts.length > 0);
    assert.equal(calls[1].timeout, 45000);
    assert.equal(callbackPosts[0].url, KAKAO_CALLBACK_URL);
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, 'AI');
});

test('only https addresses on Kakao’s own domain are accepted as callbacks', () => {
    const { isAllowedKakaoCallbackUrl } = require('../routes/kakao');

    assert.equal(isAllowedKakaoCallbackUrl(KAKAO_CALLBACK_URL), true);
    assert.equal(isAllowedKakaoCallbackUrl('https://kakao.com/callback/abc'), true);
    assert.equal(isAllowedKakaoCallbackUrl('https://CALLBACK.Kakao.com/abc'), true);

    for (const forged of [
        'http://callback.kakao.com/v1/reply/abc', // https 만
        'https://callback.kakao.com:8443/abc', // 기본 포트만
        'https://user:pass@callback.kakao.com/abc',
        'https://kakao.com.attacker.example/abc', // 이름만 비슷한 다른 도메인
        'https://evilkakao.com/abc',
        'https://169.254.169.254/latest/meta-data/',
        'http://localhost:3000/api/messengerbot',
        'https://127.0.0.1/abc',
        'not a url',
        '',
        undefined
    ]) {
        assert.equal(isAllowedKakaoCallbackUrl(forged), false, String(forged));
    }
});

test('a forged callbackUrl is never posted to; the member is answered inline instead', async () => {
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: async () => ({ response: { text: () => 'AI' } }),
        callbackPosts
    });

    const response = await postJsonToRouter(router, aiBody('http://169.254.169.254/latest/meta-data/'));

    assert.equal(response.status, 200);
    assert.notEqual(response.json.useCallback, true);
    assert.equal(response.json.template.outputs[0].simpleText.text, 'AI');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(callbackPosts.length, 0);
});
