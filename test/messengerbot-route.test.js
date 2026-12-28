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

function buildRouterMocks(overrides = {}) {
    return {
        '../utils/apiKeyAuth': {
            apiKeyAuth: (req, res, next) => next()
        },
        '../utils/chatIdentity': {
            createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                platform,
                userId,
                displayName,
                legacySender,
                room
            })
        },
        '../commands/games': { handleGames: async (wanted) => `GAMES:${wanted}`, isGameCommand: require('../commands/games').isGameCommand },
        '../commands/today': { handleToday: async () => 'TODAY' },
        '../commands/morning': { handleMorning: async () => 'MORNING' },
        '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
        '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
        '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
        '../commands/ranking': { handleRanking: async () => 'RANK' },
        '../commands/bestRecords': {
            resolveBestRecordsPeriod: () => null,
            handleBestRecords: async () => 'BEST'
        },
        '../commands/youtubeRecommendation': {
            handleYoutubeRecommendation: async () => 'YOUTUBE'
        },
        '../commands/guide': {
            handleGuide: async () => 'GUIDE',
            handleApp: async () => 'APP'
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
        '../commands/groupLink': {
            handleGroupLink: async () => 'GROUP_LINK',
            buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
        },
        '../commands/share': {
            handleShare: async () => ({ type: 'text', text: 'SHARE' })
        },
        '../commands/haebit': {
            handleHaebit: async () => 'HAEBIT',
            handleHaebitVideo: async () => 'HAEBIT_VIDEO'
        },
        '../modules/appFirebase': {
            getUserRecords: async () => []
        },
        '../modules/userMapping': {
            getMapping: async () => null,
            getDisplayName: (user) => user.displayName
        },
        '../modules/statsHelpers': {
            ...require('../modules/statsHelpers'),
            hasDiet: () => false,
            hasExercise: () => false,
            hasMind: () => false,
            getKstDateStr: () => '2026-12-03'
        },
        ...overrides
    };
}

test('messengerbot dispatches commands from any room, by design', async () => {
    // Documents accepted behavior, not an aspiration. MessengerBot R v0.7.29a
    // reports `room` as the notification title, which is the speaker's nickname
    // for this open chat, so `room` cannot identify a room and nothing here
    // filters on it. Room separation is an operating agreement: 해빛스쿨 uses
    // `!`, 해피닥터 uses `~`. If this test ever starts failing because a room
    // check was added, confirm a stable room identifier exists first.
    let dispatched = 0;

    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks({
            '../commands/today': {
                handleToday: async () => {
                    dispatched += 1;
                    return 'TODAY';
                }
            }
        })
    );

    const router = createMessengerbotRouter({
        getChatSession() {
            throw new Error('getChatSession should not be called for a fixed command');
        }
    });

    // The same open chat reports a different `room` per speaker.
    for (const room of ['릴리', 'Lemon', '최석재 응급의학과 전문의 유퀴즈 의사', '', undefined]) {
        const response = await postJsonToRouter(router, {
            room,
            msg: '!오늘',
            sender: '테스트 사용자',
            isGroupChat: true
        });

        assert.equal(response.status, 200, `unexpected status for room ${JSON.stringify(room)}`);
        assert.equal(response.json.reply, 'TODAY');
    }

    assert.equal(dispatched, 5);
});

test('messengerbot answers a bare !연결 with a guide and hands coded link commands to the group linker', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for blocked commands');
            }
        },
        getChatSession() {
            throw new Error('getChatSession should not be called for blocked commands');
        }
    });

    // `!연결` with no code must never emit a magic link into a shared room:
    // anyone reading could click it and attach their own account to this nickname.
    const connectResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!연결',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(connectResponse.status, 200);
    assert.equal(connectResponse.json.reply, 'LINK_GUIDE');
    assert.doesNotMatch(JSON.stringify(connectResponse.json), /http/);

    // A code, however, is proof the speaker already holds it.
    for (const msg of ['!연결 ABCD1234', '!등록 ABCD1234', '!연결 해제', '!등록 해제']) {
        const response = await postJsonToRouter(router, {
            room: 'open-chat',
            msg,
            sender: '테스트 사용자',
            isGroupChat: false
        });

        assert.equal(response.status, 200, `unexpected status for ${msg}`);
        assert.equal(response.json.reply, 'GROUP_LINK', `unexpected reply for ${msg}`);
    }
});

test('messengerbot never logs a submitted link code', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );

    const router = createMessengerbotRouter({
        getChatSession() {
            throw new Error('getChatSession should not be called for link commands');
        }
    });

    const logged = [];
    const originalLog = console.log;
    console.log = (...args) => logged.push(args.join(' '));

    try {
        await postJsonToRouter(router, {
            room: 'open-chat',
            msg: '!연결 SECRET12',
            sender: '테스트 사용자',
            isGroupChat: false
        });
    } finally {
        console.log = originalLog;
    }

    assert.ok(logged.length > 0, 'the request should still be logged');
    for (const line of logged) {
        assert.doesNotMatch(line, /SECRET12/);
    }
    assert.ok(logged.some((line) => line.includes('!연결 (+8 chars)')));
});

test('messengerbot logs which command was used but never the words that follow it', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    const router = createMessengerbotRouter({
        getChatSession: () => ({ sendMessage: async () => ({ response: { text: () => 'AI' } }) })
    });

    const logged = [];
    const originalLog = console.log;
    console.log = (...args) => logged.push(args.join(' '));
    try {
        for (const msg of ['!내습관', '!친구 QWE789', '!당뇨약 먹는데 혈당 210 나왔어요', '!연결ZXCV5678', '!운동 무릎 수술했는데 해도 되나요']) {
            await postJsonToRouter(router, { room: '해빛회원', msg, sender: '해빛회원', isGroupChat: false });
        }
    } finally {
        console.log = originalLog;
    }

    const received = logged.filter((line) => line.includes('Message:')).map((line) => line.split('Message: ')[1]);
    assert.deepEqual(received, ['!내습관', '!친구 (+6 chars)', 'free text (19 chars)', 'free text (10 chars)', '!운동 (+15 chars)']);
    assert.doesNotMatch(logged.join('\n'), /당뇨|210|QWE789|ZXCV5678|무릎/);
});

test('every command !명령어 lists, and every alias, is answered without asking Gemini', async () => {
    const guide = require('../commands/guide');
    const { COMMAND_NAMES } = require('../utils/logSafeMessage');
    const { resolveBestRecordsPeriod } = require('../commands/bestRecords');
    const mocks = buildRouterMocks();
    Object.assign(mocks['../commands/guide'], { handleCommandList: guide.handleCommandList });
    mocks['../commands/bestRecords'].resolveBestRecordsPeriod = resolveBestRecordsPeriod;
    mocks['../commands/staticVideos'] = require('../commands/staticVideos');
    mocks['../commands/changelog'] = { handleChangelog: async () => 'CHANGELOG' };
    mocks['../commands/hbt'] = { ...require('../commands/hbt'), handleHbt: async () => 'HBT' };
    const { createMessengerbotRouter } = loadWithMocks(path.join(__dirname, '..', 'routes', 'messengerbot.js'), mocks);
    const asked = [];
    const router = createMessengerbotRouter({
        getChatSession: () => {
            asked.push('session');
            return { sendMessage: async () => ({ response: { text: () => 'AI' } }) };
        },
        senderLimit: { max: 1000 }
    });
    const send = (msg) => postJsonToRouter(router, { room: 'r', msg, sender: '회원', isGroupChat: false });

    const list = (await send('!명령어')).json.reply;
    const listed = [...list.split('궁금한 것은')[0].matchAll(/!([가-힣A-Za-z]+)/g)].map((match) => match[1]);
    for (const name of ['게임', 'HBT', '업데이트', '순위', '식단', '연결', '명상', '지난달베스트']) {
        assert.ok(listed.includes(name), `!명령어 should list !${name}`);
    }
    // 카톡은 500자쯤에서 「전체보기」로 접는다.
    assert.ok(list.length <= 480, `command list is ${list.length} chars`);

    for (const name of new Set([...listed, ...COMMAND_NAMES])) {
        const response = await send(`!${name}`);
        assert.equal(response.status, 200);
        assert.deepEqual(asked, [], `!${name} went to Gemini`);
        assert.notEqual(response.json.reply, 'AI');
    }
});

test('!연결해제 written as one word unlinks instead of going to the coach', async () => {
    const mocks = buildRouterMocks();
    const calls = [];
    mocks['../commands/groupLink'].handleGroupLink = async (user, args) => {
        calls.push(args);
        return 'UNLINKED';
    };
    const { createMessengerbotRouter } = loadWithMocks(path.join(__dirname, '..', 'routes', 'messengerbot.js'), mocks);
    const router = createMessengerbotRouter({ getChatSession: () => { throw new Error('must not reach Gemini'); } });

    for (const msg of ['!연결해제', '!등록해제', '!연결 해제']) {
        const response = await postJsonToRouter(router, { room: 'r', msg, sender: '회원', isGroupChat: false });
        assert.equal(response.json.reply, 'UNLINKED');
    }
    assert.deepEqual(calls, ['해제', '해제', '해제']);
});

test('messengerbot freeform prompt uses student honorific guidance', async () => {
    const { CATALOG, formatVideoRecommendation } = require('../utils/videoCatalog');
    let capturedPrompt = null;
    let videoQuestion = null;

    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for freeform prompts');
            }
        },
        videoMatcher: {
            async buildCandidatePrompt(question) {
                videoQuestion = question;
                return '[추천 후보 영상]\nVIDEO_CANDIDATES';
            }
        },
        getChatSession() {
            return {
                async sendMessage(prompt) {
                    capturedPrompt = prompt;
                    return {
                        response: {
                            text: () => `AI\n[영상:${CATALOG[0].id}]`
                        }
                    };
                }
            };
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '안녕하세요',
        sender: '최석재 코치',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.equal(
        response.json.reply,
        `AI\n\n💡 !연결 하면 내 앱 기록으로 맞춤 코칭해 드려요.\n\n${formatVideoRecommendation(CATALOG[0])}`
    );
    assert.equal(videoQuestion, '안녕하세요');
    assert.match(
        capturedPrompt,
        /\n\n\[추천 후보 영상\]\nVIDEO_CANDIDATES\n\[단톡방 답변이에요\. 본문은 공백 포함 250자 이내[^\n]*\]\n\n사용자 메시지: 안녕하세요$/
    );
    // 길이 제한 때문에 응급 증상 안내가 잘리면 안 된다.
    // 실제 호출에서 저혈당 답이 150자로 줄며 「입에 아무것도 넣지 말고 바로 119」를 뺐다(2026-12-05).
    assert.match(capturedPrompt, /\[단톡방 답변이에요\.[^\n]*단, 응급 증상이나 위험 수치 안내는 이 길이 제한을 따르지 말고[^\n]*입에 아무것도 넣지 말고 바로 119[^\n]*한 문장도 빼지 말고 쓰세요\.\]/);
    assert.doesNotMatch(capturedPrompt, /!연결 안내/);
    assert.match(capturedPrompt, /해빛스쿨 학생/);
    assert.match(capturedPrompt, /'최석재님'/);
    assert.match(capturedPrompt, /절대 '최석재 코치님', '코치님', '선생님'이라고 부르지 마세요/);
    assert.doesNotMatch(capturedPrompt, /이름을 부를 때는 '최석재 코치님'/);
});

test('messengerbot keeps weight and glucose out of the group room', async () => {
    let habitsOptions = null;
    let capturedPrompt = null;

    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks({
            '../commands/myHabits': {
                handleMyHabits: async (user, options) => {
                    habitsOptions = options;
                    return 'HABITS';
                }
            },
            '../modules/appFirebase': {
                // 앱이 운동 포인트를 준 날이다. 맵이 없으면 기록한 날이 아니라(activity-days.js)
                // 코치에게 넘길 운동 줄이 없어 아래 검사가 아무것도 확인하지 못한다.
                getUserRecords: async () => [{
                    date: '2026-12-03',
                    exercise: { cardioList: [{ imageUrl: 'https://example.com/run.jpg' }] },
                    metrics: { weight: 71.4, glucose: 132 },
                    awardedPoints: { exercisePoints: 10 }
                }],
                getUserProfile: async () => null
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            }
        })
    );

    const router = createMessengerbotRouter({
        getChatSession() {
            return {
                async sendMessage(prompt) {
                    capturedPrompt = prompt;
                    return { response: { text: () => 'AI' } };
                }
            };
        }
    });

    const habits = await postJsonToRouter(router, { room: 'open-chat', msg: '!내습관', sender: '김해빛' });
    assert.equal(habits.json.reply, 'HABITS');
    assert.deepEqual(habitsOptions, { sharedRoom: true });

    const coach = await postJsonToRouter(router, { room: 'open-chat', msg: '오늘 운동 어땠어요?', sender: '김해빛' });
    assert.equal(coach.status, 200);
    assert.match(capturedPrompt, /운동: 유산소 1개/);
    assert.doesNotMatch(capturedPrompt, /체중|혈당|71\.4|132/);
});

// 연결된 회원이 자유 질문을 했을 때 코치에게 가는 프롬프트. 오늘은 2026-12-03 이다.
async function promptFor(records, { getUserProfile = async () => ({}), recordLimits = [] } = {}) {
    let capturedPrompt = null;
    const { hidesInSharedRoom } = require('../modules/appFirebase');
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks({
            '../modules/appFirebase': {
                getUserRecords: async (uid, limit) => {
                    recordLimits.push(limit);
                    return records;
                },
                getUserProfile,
                hidesInSharedRoom
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                ...require('../modules/statsHelpers'),
                getKstDateStr: () => '2026-12-03'
            }
        })
    );
    const router = createMessengerbotRouter({
        getChatSession() {
            return {
                async sendMessage(prompt) {
                    capturedPrompt = prompt;
                    return { response: { text: () => 'AI' } };
                }
            };
        }
    });
    await postJsonToRouter(router, { room: 'open-chat', msg: '잘하고 있나요?', sender: '김해빛' });
    return capturedPrompt;
}

test('messengerbot coach context counts watch sleep and a gratitude journal written with mind sharing off', async () => {
    const prompt = await promptFor([{
        date: '2026-12-03',
        sleepAndMind: {
            sleepHours: 7,
            sleepSync: { source: 'health_connect', wakeDate: '2026-12-03', sleepHours: 7 },
            gratitude: ''
        },
        gratitudeWritten: true,
        awardedPoints: { mindPoints: 20 }
    }]);
    assert.match(prompt, /마음: 수면, 감사/);
});

test('messengerbot coach context says only that a hidden diet was recorded', async () => {
    const records = [{
        date: '2026-12-03',
        diet: { breakfastUrl: 'https://example.com/b.jpg', lunchUrl: 'https://example.com/l.jpg' },
        dietAnalysis: {
            breakfast: { version: 2, mealType: 'meal', checks: { vegetables: false, protein: true, ultraprocessed: true, carbs: true, sodium: true } }
        },
        awardedPoints: { dietPoints: 20 }
    }];
    const lastRecord = (prompt) => prompt.split('마지막 기록일: 2026-12-03\n')[1].split('\n')[0];

    assert.equal(lastRecord(await promptFor(records)), '식단: 사진 2장, 등급 A, 아쉬운 점: 채소');
    for (const getUserProfile of [
        async () => ({ settings: { shareSettings: { hideDiet: true } } }),
        async () => { throw new Error('UNAVAILABLE'); },
        async () => null
    ]) {
        assert.equal(lastRecord(await promptFor(records, { getUserProfile })), '식단: 기록 있음');
    }
});

test('messengerbot coach context counts the last 3 calendar days, not the last 3 records', async () => {
    const lunch = { diet: { lunchUrl: 'https://example.com/l.jpg' }, awardedPoints: { diet: true } };

    const recent = await promptFor([
        { date: '2026-11-20', ...lunch },
        { date: '2026-12-02', ...lunch },
        { date: '2026-12-03', ...lunch }
    ]);
    assert.match(recent, /최근 3일 기록: 식단 2일 \/ 운동 0일 \/ 마음 0일/);

    const stale = await promptFor([
        { date: '2026-11-10', ...lunch },
        { date: '2026-11-20', ...lunch },
        { date: '2026-11-28', ...lunch }
    ]);
    assert.match(stale, /최근 3일 기록 없음\(마지막 기록 5일 전\)/);
    assert.doesNotMatch(stale, /식단 \d일/);

    // 오늘 아침 체중만 적었다: 체중만 있는 문서는 기록한 날이 아니라 마지막 기록은 어제다.
    // 체중은 빼도 최근 3일 줄은 남는다.
    const weighInOnly = await promptFor([
        { date: '2026-12-02', ...lunch },
        { date: '2026-12-03', metrics: { weight: 70 } }
    ]);
    assert.match(weighInOnly, /마지막 기록일: 2026-12-02\n/);
    assert.match(weighInOnly, /최근 3일 기록: 식단 1일/);
    assert.doesNotMatch(weighInOnly, /체중|70kg/);

    // 한국보다 날짜가 앞선 곳의 회원이 「내일」 날짜로 남긴 기록도 센다. '-1일 전'이 되지 않는다.
    const ahead = await promptFor([
        { date: '2026-11-20', ...lunch },
        { date: '2026-12-04', ...lunch }
    ]);
    assert.match(ahead, /최근 3일 기록: 식단 1일/);
    assert.doesNotMatch(ahead, /-\d+일 전/);
});

test('messengerbot coach context skips the document saved by opening the app and keeps hidden watch details out', async () => {
    // 어제 워치로 달렸고(앱 v620, 유산소 10P), 오늘은 앱을 열기만 해서 2,000보 문서가 생겼다(v507).
    const records = [
        { date: '2026-11-30', diet: { lunchUrl: 'https://example.com/l.jpg' }, awardedPoints: { diet: true } },
        { date: '2026-12-01', diet: { lunchUrl: 'https://example.com/l.jpg' }, awardedPoints: { diet: true } },
        {
            date: '2026-12-02',
            exercise: {
                healthSessions: [{
                    label: '달리기',
                    minutes: 32,
                    distanceKm: 5.1,
                    route: [120, 340],
                    hrAvg: 153,
                    aiAnalysis: '페이스가 고르게 유지됐어요'
                }]
            },
            steps: { count: 9200 },
            awardedPoints: { exercisePoints: 10 }
        },
        { date: '2026-12-03', steps: { count: 2000 } }
    ];

    const recordLimits = [];
    const shared = await promptFor(records, { recordLimits });
    // 자동 저장 문서가 한 자리를 차지해도 최근 3일(12-01~12-03)의 기록한 날을 모두 읽는다.
    assert.deepEqual(recordLimits, [4]);
    assert.match(shared, /\[최근 앱 기록\]\n마지막 기록일: 2026-12-02\n운동: 달리기 32분 5\.1km, 걸음 9,200보\n/);
    assert.match(shared, /최근 3일 기록: 식단 1일 \/ 운동 1일 \/ 마음 0일/);
    assert.doesNotMatch(shared, /2,000|153|340|페이스/);

    // 코치 답은 방에 그대로 올라간다. 운동을 숨긴 회원이나 설정을 못 읽은 회원은 건수만 넘긴다.
    for (const getUserProfile of [
        async () => ({ settings: { shareSettings: { hideExercise: true } } }),
        async () => { throw new Error('UNAVAILABLE'); }
    ]) {
        const hidden = await promptFor(records, { getUserProfile });
        assert.match(hidden, /마지막 기록일: 2026-12-02\n운동: 워치 운동 1건\n/);
        assert.doesNotMatch(hidden, /달리기|32분|5\.1km|9,200/);
    }
});

test('messengerbot tells the coach which tabs a Runbickers app member has', async () => {
    const records = [{ date: '2026-12-02', exercise: { cardioList: [{}] }, awardedPoints: { exercisePoints: 10 } }];
    const cover = (status) => async () => ({ partnerCover: { id: 'runbickers', status } });

    const active = await promptFor(records, { getUserProfile: cover('active') });
    assert.match(active, /런비커스 앱 사용 중/);
    assert.match(active, /최근 3일 기록: 운동 1일/);
    assert.doesNotMatch(active, /식단 \d일|마음 \d일/);
    // 기록이 하나도 없어도 알려 준다.
    assert.match(await promptFor([], { getUserProfile: cover('active') }), /런비커스 앱 사용 중/);

    const released = await promptFor(records, { getUserProfile: cover('released') });
    assert.doesNotMatch(released, /런비커스 앱 사용 중/);
    assert.match(released, /식단 0일 \/ 운동 1일 \/ 마음 0일/);
});

test('messengerbot hands !식단, !운동 and !마음 the group-room privacy rule', async () => {
    let dietOptions = null;
    let options = null;
    let mindOptions = null;
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks({
            '../commands/categoryHabits': {
                handleDiet: async (user, getChatSession, opts) => {
                    dietOptions = opts;
                    return 'DIET';
                },
                handleExercise: async (user, getChatSession, opts) => {
                    options = opts;
                    return 'EXERCISE';
                },
                handleMind: async (user, getChatSession, opts) => {
                    mindOptions = opts;
                    return 'MIND';
                }
            }
        })
    );
    const router = createMessengerbotRouter({ getChatSession: () => null });
    const response = await postJsonToRouter(router, { room: 'open-chat', msg: '!운동', sender: '김해빛' });
    assert.equal(response.json.reply, 'EXERCISE');
    // 코칭은 자유 질문과 같은 40초까지만 기다린다(폰은 60초에 포기한다).
    assert.deepEqual(options, { sharedRoom: true, coachingTimeoutMs: 40000 });

    // 마음을 숨긴 회원의 잔 시간을 빼려면 !마음 도 방에서 온 것을 알아야 한다.
    const mind = await postJsonToRouter(router, { room: 'open-chat', msg: '!마음', sender: '김해빛' });
    assert.equal(mind.json.reply, 'MIND');
    assert.deepEqual(mindOptions, { sharedRoom: true, coachingTimeoutMs: 40000 });

    const diet = await postJsonToRouter(router, { room: 'open-chat', msg: '!식단', sender: '김해빛' });
    assert.equal(diet.json.reply, 'DIET');
    assert.deepEqual(dietOptions, { sharedRoom: true, coachingTimeoutMs: 40000 });
});

test('messengerbot answers 200 with an apology when something fails, so the phone still posts it', async () => {
    // 폰 스크립트(Jsoup)는 2xx가 아닌 응답을 예외로 버린다. 500이면 방에 아무것도 안 올라간다.
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    const router = createMessengerbotRouter({
        getChatSession() {
            return {
                async sendMessage() {
                    throw new Error('503 Service Unavailable');
                }
            };
        }
    });

    const response = await postJsonToRouter(router, { room: 'open-chat', msg: '안녕하세요', sender: '김해빛' });
    assert.equal(response.status, 200);
    assert.match(response.json.reply, /일시적인 오류가 발생했어요/);
});

test('messengerbot answers with the apology instead of an empty reply', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    for (const text of ['', '  \n', '[영상:AAAAAAAAAAA]']) {
        const router = createMessengerbotRouter({
            getChatSession: () => ({ sendMessage: async () => ({ response: { text: () => text } }) })
        });
        const response = await postJsonToRouter(router, { room: 'open-chat', msg: '안녕하세요', sender: '김해빛' });
        assert.equal(response.status, 200);
        assert.match(response.json.reply, /일시적인 오류가 발생했어요/);
    }
});

test('a second question from the same sender waits for the first, inside its own time limit', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    let running = 0;
    let mostAtOnce = 0;
    const timeouts = [];
    const session = {
        async sendMessage(prompt, { timeout }) {
            running += 1;
            mostAtOnce = Math.max(mostAtOnce, running);
            timeouts.push(timeout);
            await new Promise((resolve) => setTimeout(resolve, 100));
            running -= 1;
            return { response: { text: () => '답' } };
        }
    };
    const router = createMessengerbotRouter({ getChatSession: () => session });
    const ask = (msg) => postJsonToRouter(router, { room: 'open-chat', msg, sender: '김해빛' });
    const replies = await Promise.all([ask('아침에 뭐 먹을까요?'), ask('점심은요?')]);

    assert.ok(replies.every(({ json }) => json.reply.startsWith('답')));
    assert.equal(mostAtOnce, 1);
    assert.ok(timeouts[1] <= 40000 - 50, `the wait counts: ${timeouts[1]}`);
});

// 방 요청은 폰 한 대의 IP로 들어와 IP 제한에서 뺐다(utils/apiLimiter.js). 대신 보낸 사람별로 센다.
test('messengerbot limits each sender per minute: one short notice, then silence', async () => {
    let clock = 1000;
    let dispatched = 0;
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks({
            '../commands/today': {
                handleToday: async () => {
                    dispatched += 1;
                    return 'TODAY';
                }
            }
        })
    );
    const router = createMessengerbotRouter({
        getChatSession() {
            throw new Error('getChatSession should not be called for !오늘');
        },
        senderLimit: { max: 3, now: () => clock }
    });
    const ask = async (sender) => {
        const response = await postJsonToRouter(router, { room: 'open-chat', msg: '!오늘', sender });
        // 폰 스크립트가 예외 없이 읽도록 제한에 걸려도 200 으로 답한다.
        assert.equal(response.status, 200);
        return response.json.reply;
    };

    for (let i = 0; i < 3; i += 1) {
        assert.equal(await ask('김해빛'), 'TODAY');
    }

    // 넘긴 첫 번에만 짧게 안내하고, 그 뒤로는 빈 답이라 폰이 방에 아무것도 올리지 않는다.
    const notice = await ask('김해빛');
    assert.match(notice, /1분 뒤에 다시/);
    assert.ok(notice.length < 60, `notice should stay short, got ${notice.length} chars`);
    assert.equal(await ask('김해빛'), '');
    assert.equal(await ask('김해빛'), '');
    assert.equal(dispatched, 3);

    // 다른 사람은 따로 센다.
    assert.equal(await ask('이해빛'), 'TODAY');

    // 1분이 지나면 다시 답하고, 안내도 그 창에서 다시 한 번 할 수 있다.
    clock += 60 * 1000;
    for (let i = 0; i < 3; i += 1) {
        assert.equal(await ask('김해빛'), 'TODAY');
    }
    assert.match(await ask('김해빛'), /1분 뒤에 다시/);
    assert.equal(await ask('김해빛'), '');
});

test('messengerbot lets a sender ask 10 times a minute by default', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    const router = createMessengerbotRouter({ getChatSession: () => null });

    for (let i = 1; i <= 10; i += 1) {
        const response = await postJsonToRouter(router, { room: 'open-chat', msg: '!오늘', sender: '김해빛' });
        assert.equal(response.json.reply, 'TODAY', `request ${i}`);
    }
    const over = await postJsonToRouter(router, { room: 'open-chat', msg: '!오늘', sender: '김해빛' });
    assert.match(over.json.reply, /1분 뒤에 다시/);
});

test('the sender limiter forgets senders whose minute has passed', () => {
    const { createSenderLimiter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    let clock = 0;
    const limiter = createSenderLimiter({ max: 1, windowMs: 60 * 1000, now: () => clock });

    for (let i = 0; i < 500; i += 1) {
        assert.equal(limiter.check(`회원${i}`), 'ok');
    }
    assert.equal(limiter.size(), 500);

    // 1분 뒤 한 사람이 말하면 지난 창은 모두 지워지고 그 사람만 남는다.
    clock += 60 * 1000;
    assert.equal(limiter.check('회원0'), 'ok');
    assert.equal(limiter.size(), 1);

    // 창 안에서는 세던 것을 그대로 센다.
    clock += 30 * 1000;
    assert.equal(limiter.check('회원0'), 'notice');
    assert.equal(limiter.check('회원0'), 'silent');
    assert.equal(limiter.check('회원1'), 'ok');
    assert.equal(limiter.size(), 2);
});

test('the sender limiter keys on at most the first 64 characters of the sender', () => {
    const { createSenderLimiter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        buildRouterMocks()
    );
    const limiter = createSenderLimiter({ max: 1, windowMs: 60 * 1000, now: () => 0 });
    const first64 = '해'.repeat(64);

    // 본문의 sender 는 아주 길게 올 수 있다. 앞 64자가 같으면 한 사람으로 센다.
    assert.equal(limiter.check(`${first64}${'x'.repeat(100000)}`), 'ok');
    assert.equal(limiter.check(`${first64}y`), 'notice');
    assert.equal(limiter.check(first64), 'silent');
    assert.equal(limiter.size(), 1);

    // 64자 안에서 다르면 다른 사람이다(카톡 대화명은 이보다 짧다).
    assert.equal(limiter.check(`${'해'.repeat(63)}빛`), 'ok');
    assert.equal(limiter.size(), 2);
});

test('messengerbot share command replies with the app share-card link only', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE_LINK' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for share command');
            }
        },
        getChatSession() {
            throw new Error('getChatSession should not be called for share command');
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!공유',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.equal(response.json.reply, 'SHARE_LINK');
    // The follow-up bubble carried the invite line under the rendered image.
    // With no image there is one message and nothing to follow it with.
    assert.equal(response.json.followups, undefined);
});

test('messengerbot routes static video links and haebit record alias without Gemini', async () => {
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'https://habitchatbot.onrender.com/abc123XY',
                handleHaebitVideo: async () => 'https://habitchatbot.onrender.com/video/abc123XY'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for static video or haebit commands');
            }
        },
        getChatSession() {
            throw new Error('getChatSession should not be called for static video or haebit commands');
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!해빛',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.match(response.json.reply, /https:\/\/youtu\.be\/kusU9zROdhc/);

    const meditationResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!명상',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(meditationResponse.status, 200);
    assert.match(meditationResponse.json.reply, /https:\/\/youtu\.be\/dcftmD1qVDs/);

    const storiesResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!이야기',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(storiesResponse.status, 200);
    assert.match(storiesResponse.json.reply, /https:\/\/habitschool\.kr\/stories$/);

    const recordResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!해빛기록',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(recordResponse.status, 200);
    assert.equal(recordResponse.json.reply, 'https://habitchatbot.onrender.com/abc123XY');

    const videoResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!해빛영상',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(videoResponse.status, 200);
    assert.equal(videoResponse.json.reply, 'https://habitchatbot.onrender.com/video/abc123XY');
});

test('messengerbot routes scheduled best-record commands without Gemini', async () => {
    let capturedPeriod = null;
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/bestRecords': {
                resolveBestRecordsPeriod: (command) => (
                    String(command).split(/\r?\n/)[0].replace(/\s+/g, '') === '지난주베스트' ? 'week' : null
                ),
                handleBestRecords: async (period) => {
                    capturedPeriod = period;
                    return 'BEST_RECORDS';
                }
            },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for scheduled best commands');
            }
        },
        getChatSession() {
            throw new Error('getChatSession should not be called for scheduled best commands');
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!지난주베스트\n지난 한 주의 베스트 3를 발표합니다.',
        sender: '오픈채팅봇',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.equal(capturedPeriod, 'week');
    assert.equal(response.json.reply, 'BEST_RECORDS');
});

test('messengerbot routes YouTube recommendation commands without Gemini', async () => {
    let recommendationCalls = 0;
    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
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
            '../commands/changelog': {
                handleChangelog: async () => 'CHANGELOG'
            },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        db: {
            ref() {
                throw new Error('db.ref should not be called for YouTube recommendation commands');
            }
        },
        getChatSession() {
            throw new Error('getChatSession should not be called for YouTube recommendation commands');
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!추천영상',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.equal(recommendationCalls, 1);
    assert.equal(response.json.reply, 'YOUTUBE_RECOMMENDATION');

    const changelogResponse = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!업데이트',
        sender: '테스트 사용자',
        isGroupChat: false
    });

    assert.equal(changelogResponse.json.reply, 'CHANGELOG');
});

test('messengerbot answers with a retry hint when Gemini times out', async () => {
    const { GoogleGenerativeAIAbortError } = require('@google/generative-ai');
    let sendOptions = null;

    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': {
                apiKeyAuth: (req, res, next) => next()
            },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform,
                    userId,
                    displayName,
                    legacySender,
                    room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': {
                handleGuide: async () => 'GUIDE',
                handleApp: async () => 'APP'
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
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': {
                handleShare: async () => ({ type: 'text', text: 'SHARE' })
            },
            '../commands/haebit': {
                handleHaebit: async () => 'HAEBIT',
                handleHaebitVideo: async () => 'HAEBIT_VIDEO'
            },
            '../modules/appFirebase': {
                getUserRecords: async () => []
            },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasMind: () => false
            }
        }
    );

    const router = createMessengerbotRouter({
        getChatSession() {
            return {
                async sendMessage(prompt, options) {
                    sendOptions = options;
                    throw new GoogleGenerativeAIAbortError('Request aborted');
                }
            };
        }
    });

    const response = await postJsonToRouter(router, {
        room: 'open-chat',
        msg: '!오늘 뭐 먹을까요',
        sender: '회원',
        isGroupChat: false
    });

    assert.equal(response.status, 200);
    assert.match(response.json.reply, /다시 질문해 주세요/);
    // 앞 질문이 없으면 40초를 거의 그대로 준다.
    assert.ok(sendOptions.timeout > 39000 && sendOptions.timeout <= 40000, `timeout ${sendOptions.timeout}`);
});

// 480자 상한은 영상 링크를 지키려는 것이다. 응급 안내는 끝쪽 안전 문장까지 다 나가야 한다.
test('messengerbot keeps a long emergency answer whole but still trims other long answers', async () => {
    const emergency = '저혈당이 의심돼요. '
        + '정신이 또렷하고 삼킬 수 있을 때만 지금 바로 당분을 드시고 15분 뒤에 다시 재 보세요. '.repeat(10)
        + '삼키지 못하거나 의식이 흐리면 입에 아무것도 넣지 말고 바로 119에 전화하세요.';
    const ordinary = '물을 자주 나눠 드시면 좋아요. '.repeat(40).trim();
    assert.ok(emergency.length > 480 && emergency.length < 1000, `emergency length ${emergency.length}`);
    assert.ok(ordinary.length > 480);
    let answer = null;

    const { createMessengerbotRouter } = loadWithMocks(
        path.join(__dirname, '..', 'routes', 'messengerbot.js'),
        {
            '../utils/apiKeyAuth': { apiKeyAuth: (req, res, next) => next() },
            '../utils/chatIdentity': {
                createChatIdentity: ({ platform, userId, displayName, legacySender, room }) => ({
                    platform, userId, displayName, legacySender, room
                })
            },
            '../commands/today': { handleToday: async () => 'TODAY' },
            '../commands/myHabits': { handleMyHabits: async () => 'HABITS' },
            '../commands/weekly': { handleWeekly: async () => 'WEEKLY' },
            '../commands/classStatus': { handleClassStatus: async () => 'CLASS' },
            '../commands/ranking': { handleRanking: async () => 'RANK' },
            '../commands/guide': { handleGuide: async () => 'GUIDE', handleApp: async () => 'APP' },
            '../commands/categoryHabits': {
                handleDiet: async () => 'DIET',
                handleExercise: async () => 'EXERCISE',
                handleMind: async () => 'MIND'
            },
            '../commands/addFriend': { handleAddFriend: async () => 'FRIEND', handleMyCode: async () => 'MYCODE' },
            '../commands/groupLink': {
                handleGroupLink: async () => 'GROUP_LINK',
                buildGroupLinkGuideMessage: () => 'LINK_GUIDE'
            },
            '../commands/share': { handleShare: async () => ({ type: 'text', text: 'SHARE' }) },
            '../commands/haebit': { handleHaebit: async () => 'HAEBIT', handleHaebitVideo: async () => 'HAEBIT_VIDEO' },
            '../modules/appFirebase': { getUserRecords: async () => [] },
            '../modules/userMapping': { getMapping: async () => null, getDisplayName: (user) => user.displayName },
            '../modules/statsHelpers': { hasDiet: () => false, hasExercise: () => false, hasMind: () => false }
        }
    );
    const router = createMessengerbotRouter({
        getChatSession() {
            return { async sendMessage() { return { response: { text: () => answer } }; } };
        }
    });
    const ask = async (text) => {
        answer = text;
        const response = await postJsonToRouter(router, { room: 'open-chat', msg: '!질문', sender: '회원', isGroupChat: false });
        assert.equal(response.status, 200);
        return response.json.reply;
    };

    assert.equal(await ask(emergency), emergency);
    const trimmed = await ask(ordinary);
    assert.ok(trimmed.length <= 480, `ordinary length ${trimmed.length}`);
    assert.ok(trimmed.endsWith('좋아요.'));
});

test('!게임 passes on the name after it, and the scheduled notice passes none', async () => {
    const { createMessengerbotRouter } = loadWithMocks(path.join(__dirname, '..', 'routes', 'messengerbot.js'), buildRouterMocks());
    const router = createMessengerbotRouter({ getChatSession: () => { throw new Error('should not ask Gemini'); }, senderLimit: { max: 1000 } });
    const send = async (msg, sender) => (await postJsonToRouter(router, { room: 'r', msg, sender, isGroupChat: false })).json.reply;
    assert.equal(await send('!게임', '오픈채팅봇'), 'GAMES:');
    // 예약 알림은 안내 글 첫 줄에 명령을 얹어 쓴다. 폰 스크립트는 `!` 를 뗀 본문 전체를 보낸다.
    assert.equal(await send('게임\n\n점심 맛있게 드세요!\n식단 사진도 올려 주세요', '오픈채팅봇'), 'GAMES:');
    assert.equal(await send('!게임 \r\n점심 맛있게 드세요!', '오픈채팅봇'), 'GAMES:');
    assert.equal(await send('!게임 해빛 식당', '회원'), 'GAMES:해빛 식당');
});

test('!아침 answers the notice whose first line it is, and leaves questions about breakfast to the coach', async () => {
    const { createMessengerbotRouter } = loadWithMocks(path.join(__dirname, '..', 'routes', 'messengerbot.js'), buildRouterMocks());
    const asked = [];
    const router = createMessengerbotRouter({
        getChatSession: () => {
            asked.push('session');
            return { sendMessage: async () => ({ response: { text: () => 'AI' } }) };
        },
        senderLimit: { max: 1000 }
    });
    const send = async (msg, sender) => (await postJsonToRouter(router, { room: 'r', msg, sender, isGroupChat: false })).json.reply;
    assert.equal(await send('아침\n\n좋은 아침이에요!\n오늘도 힘내요', '오픈채팅봇'), 'MORNING');
    assert.equal(await send('!아침', '회원'), 'MORNING');
    assert.deepEqual(asked, []);
    assert.notEqual(await send('!아침 뭐 먹을까요', '회원'), 'MORNING');
    assert.deepEqual(asked, ['session']);
});
