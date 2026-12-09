const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

// 라우터는 kakaoBotId 를 받지 않으면 config.KAKAO_BOT_ID 를 쓴다. 셸에 KAKAO_BOT_ID 가 있어도 테스트가 403 을
// 받지 않게 config 를 읽기 전에 지우고, 라우터를 만드는 곳마다 kakaoBotId 를 직접 넘긴다('' 는 확인하지 않음).
// 같은 프로세스의 다른 테스트 파일이 config 를 먼저 읽어도(--test-isolation=none) 셸 값을 쓰지 않는다.
delete process.env.KAKAO_BOT_ID;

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
            // 문자열은 JSON.stringify 로 만들 수 없는 본문(예: 1e400)을 그대로 보낼 때 쓴다.
            body: typeof body === 'string' ? body : JSON.stringify(body)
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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
        kakaoBotId: '',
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

function loadKakaoAiRouter({
    sendMessage,
    getChatSession = () => ({ sendMessage }),
    checkAndLogHabits = async () => {},
    categoryHabits,
    geminiTimeouts,
    callbackPosts = [],
    imageFetches = [],
    isAllowedImageUrl = () => false,
    imageData = null,
    kakaoBotId = '',
    commandMocks = {}
}) {
    const mocks = {
        'axios': {
            get: async (url) => {
                imageFetches.push(url);
                if (imageData) return { data: imageData };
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
    };
    if (categoryHabits) mocks['../commands/categoryHabits'] = categoryHabits;
    Object.assign(mocks, commandMocks);
    const { createKakaoRouter } = loadWithMocks(path.join(__dirname, '..', 'routes', 'kakao.js'), mocks);

    return createKakaoRouter({
        db: {},
        getChatSession,
        checkAndLogHabits,
        isAllowedImageUrl,
        geminiTimeouts,
        kakaoBotId
    });
}

// SDK 에는 줄 서서 기다린 시간을 뺀 남은 시간을 넘긴다. 앞 요청이 없으면 거의 그대로다.
function assertSdkTimeout(actual, budgetMs) {
    assert.ok(actual <= budgetMs && actual >= budgetMs - 20, `SDK timeout ${actual}ms for a ${budgetMs}ms budget`);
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
    assertSdkTimeout(calls[0].timeout, 50);
    assert.equal(calls[0].signal.aborted, true);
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
    assertSdkTimeout(calls[0].timeout, 50);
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
    assertSdkTimeout(calls[0].timeout, 4000);

    await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
    await waitFor(() => callbackPosts.length > 0);
    assertSdkTimeout(calls[1].timeout, 45000);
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

// ── 같은 세션의 Gemini 요청 줄서기, 코칭 시간, 콜백 없는 사진, 습관 기록 ──
// 시간 초과라고 답한 질문이 뒤늦게 Gemini 로 가서 그 답이 대화 기록에 들어갔고, 뒤 질문은 그 요청 뒤에서 자기 시간을
// 다 썼다. !식단·!운동·!마음 코칭은 시간 제한이 없어 현황까지 잃었다. 콜백을 못 쓰는 사진은 사진 없이 분석을 맡겼고,
// 습관 기록(Realtime Database 쓰기)이 끝나야 콜백 응답과 Gemini 타이머가 시작됐다.
const GEMINI_HOST = 'generativelanguage.googleapis.com';
const MEDIA_REPLY = '사진 분석은 지금 바로 할 수 없어요. 잠시 뒤 다시 올려 주세요.';

/**
 * 실제 SDK ChatSession 을 쓰되 Gemini 요청만 여기서 가짜로 답한다(밖으로 나가는 요청은 없다).
 * delays[i] 는 i번째 Gemini 요청이 걸리는 시간이고, 요청이 끊기면 실제 fetch 처럼 AbortError 로 끝난다.
 */
function fakeGeminiFetch(delays) {
    const realFetch = globalThis.fetch;
    const requests = [];
    globalThis.fetch = async (url, options = {}) => {
        const target = String(url);
        if (target.startsWith('http://127.0.0.1:')) return realFetch(url, options);
        if (!target.includes(GEMINI_HOST)) throw new Error(`unexpected request to ${target}`);

        const body = JSON.parse(options.body);
        const question = body.contents.at(-1).parts[0].text.split('사용자 메시지: ').pop();
        requests.push({ question, signal: options.signal });
        const ms = delays[requests.length - 1] ?? 10;
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            options.signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('This operation was aborted', 'AbortError'));
            });
        });
        return new Response(JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: `answer to ${question}` }] }, finishReason: 'STOP' }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    return { requests, restore: () => { globalThis.fetch = realFetch; } };
}

/** 운영과 같은 세션 관리자(createGeminiManager)에서 세션을 받고, 라우터가 쓴 세션을 모아 둔다. */
function realChatSessions() {
    const { createGeminiManager } = require('../utils/gemini');
    const { getChatSession } = createGeminiManager();
    const used = [];
    return {
        used,
        getChatSession: (key) => {
            const session = getChatSession(key);
            used.push(session);
            return session;
        }
    };
}

async function historyText(session) {
    return JSON.stringify(await session.getHistory());
}

test('a question queued behind a slow one times out without being sent and never reaches the chat history', async (t) => {
    const gemini = fakeGeminiFetch([300]);
    t.after(gemini.restore);
    const sessions = realChatSessions();
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        getChatSession: sessions.getChatSession,
        geminiTimeouts: { sync: 100, callback: 1000 },
        callbackPosts
    });

    // 첫 질문은 콜백으로 받고 Gemini 가 300ms 걸린다.
    const first = buildKakaoBody('!첫 질문');
    first.userRequest.callbackUrl = KAKAO_CALLBACK_URL;
    assert.equal((await postJsonToRouter(router, first)).json.useCallback, true);

    // 바로 이어 온 질문은 첫 질문 뒤에 줄 선다. 100ms 안에 차례가 오지 않으니 보내지 않고 시간 초과로 답한다.
    const second = await postJsonToRouter(router, buildKakaoBody('!둘째 질문'));
    assert.equal(second.json.template.outputs[0].simpleText.text, TIMEOUT_REPLY);
    assert.equal(callbackPosts.length, 0, 'answered while the first question was still running');

    await waitFor(() => callbackPosts.length > 0);
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, 'answer to 첫 질문');
    // 둘째 질문은 Gemini 로 가지 않았고, 대화 기록에도 없다.
    assert.deepEqual(gemini.requests.map((request) => request.question), ['첫 질문']);
    assert.equal(sessions.used[0], sessions.used[1]);
    const history = await historyText(sessions.used[0]);
    assert.match(history, /answer to 첫 질문/);
    assert.doesNotMatch(history, /둘째 질문/);

    // 앞 요청이 끝났으니 다음 질문은 바로 보낸다.
    const third = await postJsonToRouter(router, buildKakaoBody('!셋째 질문'));
    assert.equal(third.json.template.outputs[0].simpleText.text, 'answer to 셋째 질문');
});

test('an answer that arrives after the member was told it timed out is cut off and kept out of the chat history', async (t) => {
    // 첫 질문은 fetch 에 닿기에 넉넉한 300ms 를 받고, 가짜 Gemini 가 1000ms 뒤에 답하기 전에 끊긴다.
    const gemini = fakeGeminiFetch([1000]);
    t.after(gemini.restore);
    const sessions = realChatSessions();
    const router = loadKakaoAiRouter({ getChatSession: sessions.getChatSession, geminiTimeouts: { sync: 300 } });

    const first = await postJsonToRouter(router, buildKakaoBody('!첫 질문'));
    assert.equal(first.json.template.outputs[0].simpleText.text, TIMEOUT_REPLY);
    assert.equal(gemini.requests[0].signal.aborted, true);

    // 가짜 Gemini 가 답했을 시각이 지나도 그 답은 기록에 들어가지 않는다.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.doesNotMatch(await historyText(sessions.used[0]), /첫 질문/);

    // 끊은 요청이 세션을 붙잡지 않는다.
    const second = await postJsonToRouter(router, buildKakaoBody('!둘째 질문'));
    assert.equal(second.json.template.outputs[0].simpleText.text, 'answer to 둘째 질문');
    assert.match(await historyText(sessions.used[0]), /answer to 둘째 질문/);
});

test('an abort reported by the Gemini SDK is answered as a timeout on both Kakao paths', async () => {
    const { GoogleGenerativeAIAbortError } = require('@google/generative-ai');
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: async () => {
            throw new GoogleGenerativeAIAbortError('Request aborted when fetching');
        },
        callbackPosts
    });

    const inline = await postJsonToRouter(router, aiBody());
    assert.equal(inline.json.template.outputs[0].simpleText.text, TIMEOUT_REPLY);

    await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
    await waitFor(() => callbackPosts.length > 0);
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, TIMEOUT_REPLY);
});

test('!식단, !운동 and !마음 still answer with their stats in time when the coach hangs', { timeout: 10000 }, async () => {
    const { getKstDateStr } = require('../modules/statsHelpers');
    const record = {
        date: getKstDateStr(),
        awardedPoints: { dietPoints: 10, exercisePoints: 10, mindPoints: 20 },
        diet: { lunchUrl: 'https://example.com/l.jpg' },
        exercise: { cardioList: [{}] },
        sleepAndMind: { sleepImageUrl: 'https://example.com/s.jpg', gratitude: '고마워요' }
    };
    const categoryHabits = loadWithMocks(path.join(__dirname, '..', 'commands', 'categoryHabits.js'), {
        '../modules/appFirebase': {
            getUserRecords: async () => [record],
            getUserProfile: async () => null,
            hidesInSharedRoom: () => true
        },
        '../modules/userMapping': {
            getMapping: async () => ({ googleUid: 'uid-1' }),
            getDisplayName: () => '김해빛',
            buildIdentityKey: () => 'kakao:kakao-user-1'
        }
    });
    const textOf = (response) => response.json.template.outputs[0].simpleText.text;

    // 코칭이 제때 오면 코칭 줄이 붙는다.
    const answering = loadKakaoAiRouter({
        sendMessage: async () => ({ response: { text: () => '잘하고 있어요.' } }),
        categoryHabits
    });
    assert.match(textOf(await postJsonToRouter(answering, buildKakaoBody('!식단'))), /\n해빛코치: 잘하고 있어요\.$/);

    const calls = [];
    const router = loadKakaoAiRouter({ sendMessage: neverAnswers(calls), categoryHabits });
    const startedAt = Date.now();
    const [diet, exercise, mind] = await Promise.all(
        ['!식단', '!운동', '!마음'].map((utterance) => postJsonToRouter(router, buildKakaoBody(utterance)))
    );

    // 코칭은 3초까지만 기다리므로 카카오 5초 안에 현황이 간다.
    assert.ok(Date.now() - startedAt < 4500, `answered in ${Date.now() - startedAt}ms`);
    assert.equal(calls.length, 3);
    for (const options of calls) assertSdkTimeout(options.timeout, 3000);

    assert.match(textOf(diet), /김해빛님의 식단 현황\n/);
    assert.match(textOf(diet), /\n식사 사진: 1장\n/);
    assert.match(textOf(exercise), /김해빛님의 운동 현황\n/);
    assert.match(textOf(exercise), /\n운동: 유산소 1개\n/);
    assert.match(textOf(mind), /김해빛님의 마음 현황\n/);
    assert.match(textOf(mind), /\n감사 기록 있음\n/);
    for (const response of [diet, exercise, mind]) {
        assert.match(textOf(response), /\n마지막 기록: /);
        assert.doesNotMatch(textOf(response), /해빛코치:/);
    }
});

test('a photo without a usable callback gets a fixed reply instead of an analysis of a photo Gemini never saw', async () => {
    for (const callbackUrl of ['https://bot-api.kakaoenterprise.com/callback/token', undefined]) {
        const calls = [];
        const callbackPosts = [];
        const imageFetches = [];
        const router = loadKakaoAiRouter({
            sendMessage: async (prompt, options) => {
                calls.push(options);
                return { response: { text: () => '사진 속 샐러드가 좋아 보여요!' } };
            },
            callbackPosts,
            imageFetches
        });
        const body = {
            userRequest: {
                utterance: '',
                params: { media: { url: 'https://k.kakaocdn.net/photo.jpg' } },
                user: { id: 'kakao-user-1', properties: { nickname: '테스트 사용자' } }
            }
        };
        if (callbackUrl) body.userRequest.callbackUrl = callbackUrl;

        const response = await postJsonToRouter(router, body);
        assert.equal(response.status, 200);
        assert.notEqual(response.json.useCallback, true);
        assert.equal(response.json.template.outputs[0].simpleText.text, MEDIA_REPLY, String(callbackUrl));
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(calls.length, 0, String(callbackUrl));
        assert.deepEqual(imageFetches, []);
        assert.deepEqual(callbackPosts, []);
    }
});

// 콜백 경로에서 사진을 붙이지 못해도(허용하지 않은 사진 주소, 내려받기 실패) Gemini 는 '이 사진 또는 영상을
// 분석해서 코칭해 주세요' 글만 받고 보지 못한 사진을 분석한 척했다.
test('a photo that could not be attached gets the fixed reply on the callback instead of an invented analysis', async () => {
    const photoUrl = 'https://k.kakaocdn.net/photo.jpg';
    const photoBody = () => ({
        userRequest: {
            utterance: '',
            callbackUrl: KAKAO_CALLBACK_URL,
            params: { media: { url: photoUrl } },
            user: { id: 'kakao-user-1', properties: { nickname: '테스트 사용자' } }
        }
    });
    const analyzePhoto = (prompts) => async (prompt) => {
        prompts.push(prompt);
        return { response: { text: () => '사진 속 샐러드가 좋아 보여요!' } };
    };

    for (const { name, allowed } of [
        { name: 'image URL not allowed', allowed: false },
        { name: 'image download failed', allowed: true }
    ]) {
        const prompts = [];
        const callbackPosts = [];
        const imageFetches = [];
        const router = loadKakaoAiRouter({
            sendMessage: analyzePhoto(prompts),
            isAllowedImageUrl: () => allowed,
            callbackPosts,
            imageFetches
        });

        const ack = await postJsonToRouter(router, photoBody());
        assert.equal(ack.json.useCallback, true, name);
        await waitFor(() => callbackPosts.length > 0);

        assert.equal(callbackPosts.length, 1, name);
        assert.equal(callbackPosts[0].url, KAKAO_CALLBACK_URL, name);
        assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, MEDIA_REPLY, name);
        assert.equal(callbackPosts[0].options.maxRedirects, 0, name);
        assert.equal(prompts.length, 0, name);
        assert.deepEqual(imageFetches, allowed ? [photoUrl] : [], name);
    }

    // 사진을 받았으면 그대로 사진과 함께 Gemini 에 맡긴다.
    const prompts = [];
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: analyzePhoto(prompts),
        isAllowedImageUrl: () => true,
        imageData: Buffer.from('jpeg-bytes'),
        callbackPosts
    });
    await postJsonToRouter(router, photoBody());
    await waitFor(() => callbackPosts.length > 0);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0][1].inlineData.data, Buffer.from('jpeg-bytes').toString('base64'));
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, '사진 속 샐러드가 좋아 보여요!');
});

test('the accepted callback host is logged once, without the one-time address', async () => {
    const infos = [];
    const originalInfo = console.info;
    console.info = (...args) => infos.push(args.join(' '));
    try {
        const callbackPosts = [];
        const router = loadKakaoAiRouter({ sendMessage: async () => ({ response: { text: () => 'AI' } }), callbackPosts });
        await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
        await postJsonToRouter(router, aiBody(KAKAO_CALLBACK_URL));
        await waitFor(() => callbackPosts.length === 2);
    } finally {
        console.info = originalInfo;
    }

    assert.deepEqual(infos.filter((line) => line.includes('callback host')), [
        '[Kakao] Accepted callback host: callback.kakao.com'
    ]);
    assert.doesNotMatch(infos.join('\n'), /one-time-token|\/v1\/reply/);
});

test('a habit log that never finishes does not hold up the callback acknowledgement or the inline answer', { timeout: 5000 }, async () => {
    let habitLogCalls = 0;
    const callbackPosts = [];
    const router = loadKakaoAiRouter({
        sendMessage: async () => ({ response: { text: () => 'AI' } }),
        // Realtime Database 연결이 끊긴 동안의 set() 처럼 끝나지 않는다.
        checkAndLogHabits: () => {
            habitLogCalls += 1;
            return new Promise(() => {});
        },
        callbackPosts
    });
    const body = (callbackUrl) => {
        const kakaoBody = buildKakaoBody('!오늘 운동 뭐 할까');
        if (callbackUrl) kakaoBody.userRequest.callbackUrl = callbackUrl;
        return kakaoBody;
    };

    const inline = await postJsonToRouter(router, body());
    assert.equal(inline.json.template.outputs[0].simpleText.text, 'AI');

    const ack = await postJsonToRouter(router, body(KAKAO_CALLBACK_URL));
    assert.equal(ack.json.useCallback, true);
    await waitFor(() => callbackPosts.length > 0);
    assert.equal(callbackPosts[0].payload.template.outputs[0].simpleText.text, 'AI');
    assert.equal(habitLogCalls, 2);

    // 기록이 실패해도 답은 가고 처리하지 않은 거부(unhandled rejection)가 남지 않는다.
    const failing = loadKakaoAiRouter({
        sendMessage: async () => ({ response: { text: () => 'AI' } }),
        checkAndLogHabits: async () => {
            throw new Error('RTDB unavailable');
        }
    });
    const afterFailure = await postJsonToRouter(failing, body());
    assert.equal(afterFailure.json.template.outputs[0].simpleText.text, 'AI');
});

// ── D6 카카오 스킬 요청 확인 ──
// /api/chat 은 인증이 없다. user.id 가 없으면 모두 'kakao_user' 한 사람으로 합쳐졌고, 본문의 대화명으로
// 옛 매핑(접두사 없는 user_mappings 키)을 찾아 같은 대화명을 쓴 다른 회원의 연결을 가져올 수 있었다.
const KAKAO_BOT_ID = 'bot-haebit-1';

function botBody(utterance, botId) {
    const body = buildKakaoBody(utterance);
    if (botId !== undefined) body.bot = { id: botId, name: '해빛코치' };
    return body;
}

function countingAiRouter(counts, options = {}) {
    return loadKakaoAiRouter({
        getChatSession: (key) => {
            counts.sessions.push(key);
            return { sendMessage: async () => ({ response: { text: () => 'AI' } }) };
        },
        checkAndLogHabits: async () => {
            counts.habitLogs += 1;
        },
        ...options
    });
}

function assertKakaoText(json) {
    assert.equal(json.version, '2.0');
    assert.ok(json.template.outputs[0].simpleText.text);
}

test('a Kakao request without user.id is refused instead of being merged into one shared kakao_user', async () => {
    const counts = { sessions: [], habitLogs: 0 };
    const router = countingAiRouter(counts, { kakaoBotId: '' });

    for (const user of [undefined, {}, { id: '' }, { id: '   ' }, { id: null }]) {
        const body = buildKakaoBody('!오늘 운동했어요');
        if (user === undefined) delete body.userRequest.user;
        else body.userRequest.user = { ...user, properties: { nickname: '김해빛' } };

        const response = await postJsonToRouter(router, body);
        assert.equal(response.status, 400, JSON.stringify(user));
        assertKakaoText(response.json);
    }

    const empty = await postJsonToRouter(router, {});
    assert.equal(empty.status, 400);
    assertKakaoText(empty.json);

    assert.deepEqual(counts.sessions, []);
    assert.equal(counts.habitLogs, 0);
});

test('a user.id or bot.id that is not a string or number is refused instead of being turned into text', async () => {
    const counts = { sessions: [], habitLogs: 0 };
    const router = countingAiRouter(counts, { kakaoBotId: '' });

    // String() 으로 바꾸면 {} 는 '[object Object]' 라는 한 사람이 되고, ['kakao-user-1'] 은 그 회원의 id 가 된다.
    for (const id of [{}, { id: 'kakao-user-1' }, ['kakao-user-1'], true]) {
        const body = buildKakaoBody('!오늘 운동했어요');
        body.userRequest.user.id = id;
        const response = await postJsonToRouter(router, body);
        assert.equal(response.status, 400, JSON.stringify(id));
        assertKakaoText(response.json);
    }
    // JSON 은 1e400 을 Infinity 로 읽는다. 'Infinity' 라는 id 로 받지 않는다.
    const infinite = await postJsonToRouter(router, '{"userRequest":{"utterance":"!오늘 운동했어요","user":{"id":1e400}}}');
    assert.equal(infinite.status, 400);
    assertKakaoText(infinite.json);
    assert.deepEqual(counts.sessions, []);
    assert.equal(counts.habitLogs, 0);

    // 숫자 id 는 문자열로 받는다.
    const numeric = buildKakaoBody('!오늘 운동했어요');
    numeric.userRequest.user.id = 12345;
    const accepted = await postJsonToRouter(router, numeric);
    assert.equal(accepted.status, 200);
    assert.deepEqual(counts.sessions, ['kakao:12345']);

    // KAKAO_BOT_ID 를 배열·객체로 감싼 bot.id 는 String() 으로 같아 보여도 통과하지 못한다.
    const guarded = countingAiRouter(counts, { kakaoBotId: KAKAO_BOT_ID });
    for (const botId of [[KAKAO_BOT_ID], { id: KAKAO_BOT_ID }, {}]) {
        const response = await postJsonToRouter(guarded, botBody('!오늘 운동했어요', botId));
        assert.equal(response.status, 403, JSON.stringify(botId));
        assertKakaoText(response.json);
    }
    assert.deepEqual(counts.sessions, ['kakao:12345']);
});

test('with KAKAO_BOT_ID set, another bot.id gets 403 and the same bot.id passes', async () => {
    const counts = { sessions: [], habitLogs: 0 };
    const router = countingAiRouter(counts, { kakaoBotId: KAKAO_BOT_ID });

    for (const botId of ['other-bot', '', undefined]) {
        const response = await postJsonToRouter(router, botBody('!오늘 운동했어요', botId));
        assert.equal(response.status, 403, String(botId));
        assertKakaoText(response.json);
        // 어떤 값을 기다리는지 응답에 드러내지 않는다.
        assert.doesNotMatch(JSON.stringify(response.json), new RegExp(KAKAO_BOT_ID));
    }
    assert.deepEqual(counts.sessions, []);
    assert.equal(counts.habitLogs, 0);

    const allowed = await postJsonToRouter(router, botBody('!오늘 운동했어요', KAKAO_BOT_ID));
    assert.equal(allowed.status, 200);
    assert.equal(allowed.json.template.outputs[0].simpleText.text, 'AI');
    assert.deepEqual(counts.sessions, ['kakao:kakao-user-1']);
});

test('without KAKAO_BOT_ID nothing is blocked and up to three distinct bot.ids are logged, escaped and capped', async () => {
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warns.push(args.join(' '));
    // 누구나 먼저 요청을 보낼 수 있다. 꾸민 첫 값이 가짜 로그 줄을 만들거나 진짜 bot.id 를 가리면 안 된다.
    const forged = 'x\n[Kakao] KAKAO_BOT_ID is not set; incoming bot.id=fake\u2028y';
    try {
        const counts = { sessions: [], habitLogs: 0 };
        const router = countingAiRouter(counts, { kakaoBotId: '' });

        // bot.id 가 없거나 문자열·숫자가 아닌 요청은 남길 값이 없다. 같은 값은 한 번만, 서로 다른 값은 3개까지 남긴다.
        for (const body of [
            buildKakaoBody('!안녕'),
            botBody('!안녕', ['bot-a']),
            botBody('!안녕', forged),
            botBody('!안녕', 'bot-a'),
            botBody('!안녕', ' bot-a '),
            botBody('!안녕', 'y'.repeat(500)),
            botBody('!안녕', 'bot-d')
        ]) {
            const response = await postJsonToRouter(router, body);
            assert.equal(response.status, 200);
            assert.equal(response.json.template.outputs[0].simpleText.text, 'AI');
        }
    } finally {
        console.warn = originalWarn;
    }

    const logged = warns.filter((line) => line.includes('KAKAO_BOT_ID'));
    assert.deepEqual(logged, [
        '[Kakao] KAKAO_BOT_ID is not set; incoming bot.id="x\\n[Kakao] KAKAO_BOT_ID is not set; incoming bot.id=fake\\u2028y"',
        '[Kakao] KAKAO_BOT_ID is not set; incoming bot.id="bot-a"',
        `[Kakao] KAKAO_BOT_ID is not set; incoming bot.id="${'y'.repeat(79)}`
    ]);
    for (const line of logged) {
        assert.doesNotMatch(line, /[\r\n\u2028\u2029]/);
    }
});

test('KAKAO_BOT_ID is read from the environment, trimmed, and empty when unset', () => {
    const configPath = require.resolve('../config');
    const originalEnv = process.env.KAKAO_BOT_ID;
    const originalCache = require.cache[configPath];

    try {
        process.env.KAKAO_BOT_ID = `  ${KAKAO_BOT_ID}\n`;
        delete require.cache[configPath];
        assert.equal(require('../config').KAKAO_BOT_ID, KAKAO_BOT_ID);

        delete process.env.KAKAO_BOT_ID;
        delete require.cache[configPath];
        assert.equal(require('../config').KAKAO_BOT_ID, '');
    } finally {
        if (originalEnv === undefined) delete process.env.KAKAO_BOT_ID;
        else process.env.KAKAO_BOT_ID = originalEnv;
        delete require.cache[configPath];
        if (originalCache) require.cache[configPath] = originalCache;
    }
});

/** user_mappings 와 연결 토큰만 다루는 가짜 Realtime Database. 경로 그대로 저장하고 읽기·쓰기를 모은다. */
function fakeRtdb(initial = {}) {
    const data = new Map(Object.entries(initial));
    const reads = [];
    const writes = [];
    const db = {
        ref(refPath) {
            return {
                async once() {
                    reads.push(refPath);
                    return { val: () => data.get(refPath) ?? null };
                },
                async set(value) {
                    writes.push(['set', refPath]);
                    data.set(refPath, value);
                },
                async update(value) {
                    writes.push(['update', refPath]);
                    data.set(refPath, { ...data.get(refPath), ...value });
                },
                async remove() {
                    writes.push(['remove', refPath]);
                    data.delete(refPath);
                }
            };
        }
    };
    return { db, data, reads, writes };
}

function loadUserMappingOn(rtdb) {
    return loadWithMocks(path.join(__dirname, '..', 'modules', 'userMapping.js'), {
        'firebase-admin': { database: () => rtdb.db }
    });
}

const VICTIM_MAPPING = Object.freeze({
    googleUid: 'victim-uid',
    googleEmail: 'victim@example.com',
    displayName: '김해빛',
    sender: '김해빛'
});

test('a Kakao member whose nickname matches an old unprefixed mapping does not get that link', async () => {
    // 접두사 없는 옛 대화명 키 '김해빛' 은 다른 회원(MessengerBot 시절)의 연결이다.
    const rtdb = fakeRtdb({ 'user_mappings/김해빛': { ...VICTIM_MAPPING } });
    const userMapping = loadUserMappingOn(rtdb);
    const chatbotConnect = loadWithMocks(path.join(__dirname, '..', 'modules', 'chatbotConnect.js'), {
        'firebase-admin': { database: () => rtdb.db },
        './userMapping': userMapping,
        './appFirebase': {
            verifyAppUserIdToken: async () => ({ uid: 'kakao-member-uid', email: 'member@example.com' })
        }
    });
    const command = (name, extra = {}) => loadWithMocks(path.join(__dirname, '..', 'commands', `${name}.js`), {
        '../modules/userMapping': userMapping,
        ...extra
    });
    const counts = { sessions: [], habitLogs: 0 };
    const router = countingAiRouter(counts, {
        kakaoBotId: '',
        commandMocks: {
            '../commands/myHabits': command('myHabits', {
                '../modules/appFirebase': {
                    getUserRecords: async () => {
                        throw new Error('read the records of the member behind the old nickname key');
                    }
                }
            }),
            '../commands/register': command('register'),
            '../commands/connect': command('connect', { '../modules/chatbotConnect': chatbotConnect })
        }
    });
    const body = (utterance) => {
        const kakaoBody = buildKakaoBody(utterance);
        kakaoBody.userRequest.user = { id: 'kakao-member-1', properties: { nickname: '김해빛' } };
        return kakaoBody;
    };
    const textOf = (response) => response.json.template.outputs[0].simpleText.text;

    const habits = await postJsonToRouter(router, body('!내습관'));
    assert.match(textOf(habits), /김해빛님의 앱 계정 연결을 확인하지 못했어요/);

    const register = await postJsonToRouter(router, body('!등록'));
    assert.match(textOf(register), /^계정 연결 안내/);
    assert.doesNotMatch(textOf(register), /victim@example\.com/);

    const unlink = await postJsonToRouter(router, body('!등록 해제'));
    assert.match(textOf(unlink), /현재 연결된 계정이 없어요/);

    // !연결 은 연결 토큰만 만든다. 앱에서 연결을 마쳐도 이 회원의 kakao: 키에만 쓴다.
    const connect = await postJsonToRouter(router, body('!연결'));
    assert.equal(connect.status, 200);
    const tokenWrites = rtdb.writes.filter(([, refPath]) => refPath.startsWith('chatbot_connect_tokens/'));
    assert.equal(tokenWrites.length, 1);
    assert.deepEqual(rtdb.writes.filter(([, refPath]) => refPath.startsWith('user_mappings/')), []);

    const token = tokenWrites[0][1].slice('chatbot_connect_tokens/'.length);
    const completed = await chatbotConnect.completeChatbotConnect(token, 'app-id-token');
    assert.equal(completed.ok, true);
    assert.equal(rtdb.data.get(`chatbot_connect_tokens/${token}`).replacedExistingMapping, false);

    // 옛 대화명 키는 한 번도 읽지 않았고 그대로 남아 있다.
    assert.deepEqual(
        [...new Set(rtdb.reads.filter((refPath) => refPath.startsWith('user_mappings/')))],
        ['user_mappings/kakao:kakao-member-1']
    );
    assert.deepEqual(rtdb.writes.filter(([, refPath]) => refPath.startsWith('user_mappings/')), [
        ['set', 'user_mappings/kakao:kakao-member-1']
    ]);
    assert.equal(rtdb.data.get('user_mappings/kakao:kakao-member-1').googleUid, 'kakao-member-uid');
    assert.deepEqual(rtdb.data.get('user_mappings/김해빛'), VICTIM_MAPPING);
    assert.deepEqual(counts.sessions, []);
});

test('only Kakao identities skip old nickname keys; MessengerBot still moves them to its own key', async () => {
    const rtdb = fakeRtdb({ 'user_mappings/김해빛': { ...VICTIM_MAPPING } });
    const userMapping = loadUserMappingOn(rtdb);
    const kakaoUser = { platform: 'kakao', userId: 'kakao-member-1', displayName: '김해빛', legacySender: '김해빛' };

    assert.equal(await userMapping.getMapping(kakaoUser), null);
    await userMapping.removeMapping(kakaoUser);
    assert.deepEqual(rtdb.writes, [['remove', 'user_mappings/kakao:kakao-member-1']]);
    assert.deepEqual(rtdb.data.get('user_mappings/김해빛'), VICTIM_MAPPING);

    // MessengerBot 은 대화명이 유일한 식별자라 옛 키를 지금처럼 messengerbot: 키로 옮긴다.
    const migrated = await userMapping.getMapping({
        platform: 'messengerbot',
        userId: '김해빛',
        displayName: '김해빛',
        legacySender: '김해빛'
    });
    assert.equal(migrated.googleUid, 'victim-uid');
    assert.equal(migrated.identityKey, 'messengerbot:김해빛');
    assert.equal(migrated.migratedFrom, '김해빛');
    assert.deepEqual(rtdb.writes.at(-1), ['set', 'user_mappings/messengerbot:김해빛']);
});
