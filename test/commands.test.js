const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// today.js 가 함께 부른다. 먼저 불러 두지 않으면 가짜 statsHelpers 를 문 채 남아 뒤의 테스트가 깨진다.
require('../commands/morning');
const { shiftDateStr } = require('../modules/statsHelpers');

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
        return require(resolvedTarget);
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

function createSnapshot(id, data) {
    return {
        id,
        exists: data !== null && data !== undefined,
        data: () => data
    };
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value || {}));
}

function getNestedValue(root, pathText) {
    return String(pathText || '')
        .split('/')
        .filter(Boolean)
        .reduce((node, key) => (node ? node[key] : undefined), root);
}

function setNestedValue(root, pathText, value) {
    const keys = String(pathText || '').split('/').filter(Boolean);
    let node = root;

    keys.slice(0, -1).forEach((key) => {
        if (!node[key] || typeof node[key] !== 'object') {
            node[key] = {};
        }
        node = node[key];
    });

    node[keys.at(-1)] = value;
}

function createFakeRealtimeDb(initial = {}) {
    const state = cloneJson(initial);

    return {
        state,
        ref(pathText) {
            return {
                async once(eventName) {
                    assert.equal(eventName, 'value');
                    return {
                        val: () => getNestedValue(state, pathText)
                    };
                },
                async update(updates) {
                    Object.entries(updates || {}).forEach(([childPath, value]) => {
                        setNestedValue(state, `${pathText}/${childPath}`, value);
                    });
                }
            };
        }
    };
}

function createFakeFriendDb({ myUid, myData, targetUid, targetData, friendshipData }) {
    const writes = [];
    let notificationId = 0;
    const friendshipId = [myUid, targetUid].sort().join('__');

    return {
        writes,
        collection(name) {
            if (name === 'users') {
                return {
                    where(field, operator, value) {
                        assert.equal(field, 'referralCode');
                        assert.equal(operator, '==');

                        return {
                            limit(count) {
                                assert.equal(count, 1);

                                return {
                                    async get() {
                                        if (targetData && value === targetData.referralCode) {
                                            return {
                                                empty: false,
                                                docs: [{ id: targetUid, data: () => targetData }]
                                            };
                                        }

                                        return { empty: true, docs: [] };
                                    }
                                };
                            }
                        };
                    }
                };
            }

            if (name === 'notifications') {
                return {
                    doc() {
                        notificationId += 1;
                        return { path: `notifications/${notificationId}` };
                    }
                };
            }

            throw new Error(`Unexpected collection: ${name}`);
        },
        doc(docPath) {
            return { path: docPath };
        },
        async runTransaction(handler) {
            const txWrites = [];
            const tx = {
                async get(ref) {
                    if (ref.path === `users/${myUid}`) {
                        return createSnapshot(myUid, myData);
                    }

                    if (ref.path === `users/${targetUid}`) {
                        return createSnapshot(targetUid, targetData);
                    }

                    if (ref.path === `friendships/${friendshipId}`) {
                        return createSnapshot(friendshipId, friendshipData);
                    }

                    throw new Error(`Unexpected tx.get path: ${ref.path}`);
                },
                set(ref, data, options) {
                    txWrites.push({ path: ref.path, data, options });
                }
            };

            const result = await handler(tx);
            writes.push(...txWrites);
            return result;
        }
    };
}

const adminMock = {
    firestore: {
        FieldValue: {
            serverTimestamp: () => 'SERVER_TIMESTAMP',
            arrayUnion: (...values) => ({ __arrayUnion: values })
        },
        Timestamp: {
            fromDate: (date) => ({
                toMillis: () => date.getTime(),
                iso: date.toISOString()
            })
        }
    }
};

function findWrite(writes, path) {
    return writes.find((write) => write.path === path);
}

test('handleRegister shows link-code guidance for an unlinked user', async () => {
    const { handleRegister } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'register.js'),
        {
            '../modules/appFirebase': {
                consumeChatbotLinkCode: async () => null
            },
            '../modules/userMapping': {
                registerUser: async () => {},
                getMapping: async () => null,
                removeMapping: async () => {},
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleRegister({ displayName: '테스트' }, '');
    assert.match(result, /!등록 ABCD1234/);
    assert.match(result, /!연결/);
});

test('handleRegister consumes a valid code and stores the mapping', async () => {
    let capturedRegistration = null;

    const { handleRegister } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'register.js'),
        {
            '../modules/appFirebase': {
                consumeChatbotLinkCode: async (code) => {
                    assert.equal(code, 'ABCD1234');
                    return {
                        ok: true,
                        user: {
                            uid: 'app-user-1',
                            email: 'linked@example.com',
                            displayName: '연결 사용자'
                        }
                    };
                }
            },
            '../modules/userMapping': {
                registerUser: async (...args) => {
                    capturedRegistration = args;
                },
                getMapping: async () => null,
                removeMapping: async () => {},
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const user = { displayName: '채팅 사용자', platform: 'kakao', userId: 'kakao-1' };
    const result = await handleRegister(user, 'abcd1234');

    assert.match(result, /!내습관/);
    assert.deepEqual(capturedRegistration.slice(0, 3), [user, 'linked@example.com', 'app-user-1']);
    assert.equal(capturedRegistration[3].linkSource, 'kakao-code');
});

test('handleRegister distinguishes expired, unknown, and unavailable link codes', async () => {
    const replies = new Map();

    for (const reason of ['expired', 'not_found', 'unavailable']) {
        const { handleRegister } = loadWithMocks(
            path.join(__dirname, '..', 'commands', 'register.js'),
            {
                '../modules/appFirebase': {
                    consumeChatbotLinkCode: async () => ({ ok: false, reason })
                },
                '../modules/userMapping': {
                    registerUser: async () => {
                        throw new Error(`must not register on a "${reason}" verdict`);
                    },
                    getMapping: async () => null,
                    removeMapping: async () => {},
                    getDisplayName: (user) => user.displayName
                }
            }
        );

        const reply = await handleRegister(
            { displayName: '채팅 사용자', platform: 'kakao', userId: 'kakao-1' },
            'ABCD1234'
        );

        assert.doesNotMatch(reply, /연결 완료/, `"${reason}" must not read as success`);
        assert.doesNotMatch(reply, /ABCD1234/, `"${reason}" must not echo the code`);
        replies.set(reason, reply);
    }

    assert.equal(new Set(replies.values()).size, 3, 'each reason needs its own guidance');
    assert.match(replies.get('expired'), /만료/);
    assert.match(replies.get('not_found'), /이미 사용했거나/);
});

test('handleMyCode returns an invite link and fallback friend code', async () => {
    const { handleMyCode } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'addFriend.js'),
        {
            'firebase-admin': adminMock,
            '../modules/appFirebase': {
                initAppFirebase: () => ({
                    doc(docPath) {
                        assert.equal(docPath, 'users/app-user-1');
                        return {
                            async get() {
                                return createSnapshot('app-user-1', {
                                    referralCode: 'ABC123',
                                    displayName: '초대 사용자'
                                });
                            }
                        };
                    }
                })
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleMyCode({ displayName: '테스트 사용자' });

    assert.match(result, /https:\/\/habitschool\.web\.app\/\?ref=ABC123/);
    // The room needs the code itself and the one command that uses it. The
    // invite link only matters for someone who has not signed up yet, so it
    // stays last rather than leading.
    assert.match(result, /친구 코드/);
    assert.match(result, /^ABC123$/m);
    assert.match(result, /!친구 ABC123/);
    assert.ok(
        result.indexOf('ABC123') < result.indexOf('https://'),
        'the code should come before the invite link'
    );
});

test('handleAddFriend allows a new request even when the user already has many friends', async () => {
    const db = createFakeFriendDb({
        myUid: 'me',
        myData: {
            referralCode: 'ME0001',
            displayName: '나',
            friends: Array.from({ length: 10 }, (_, index) => `friend-${index}`)
        },
        targetUid: 'target',
        targetData: {
            referralCode: 'ABC123',
            displayName: '상대',
            friends: []
        },
        friendshipData: null
    });

    const { handleAddFriend } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'addFriend.js'),
        {
            'firebase-admin': adminMock,
            '../modules/appFirebase': {
                initAppFirebase: () => db
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleAddFriend({ displayName: '보내는 사람' }, 'ABC123');

    assert.match(result, /친구 요청을 보냈어요/);
    assert.ok(db.writes.some((write) => write.path.startsWith('friendships/')));
    assert.ok(db.writes.some((write) => write.path.startsWith('notifications/')));
});

test('handleAddFriend no longer mentions a global max-friends cap when users are already connected', async () => {
    const db = createFakeFriendDb({
        myUid: 'me',
        myData: {
            referralCode: 'ME0001',
            displayName: '나',
            friends: ['target']
        },
        targetUid: 'target',
        targetData: {
            referralCode: 'ABC123',
            displayName: '상대',
            friends: ['me']
        },
        friendshipData: {
            status: 'active'
        }
    });

    const { handleAddFriend } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'addFriend.js'),
        {
            'firebase-admin': adminMock,
            '../modules/appFirebase': {
                initAppFirebase: () => db
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleAddFriend({ displayName: '보내는 사람' }, 'ABC123');

    assert.match(result, /현재 친구 1명/);
    assert.doesNotMatch(result, /\/3/);

    // 이미 이어진 문서에는 쓰지 않는다. 수락한 시각이 남아 있고, 명령을 다시 쳐도 알림이 쌓이지 않는다.
    assert.deepEqual(db.writes.map((write) => write.path).sort(), ['users/me', 'users/target']);
});

test('handleAddFriend repairs a friendship that only the two friend lists know, without announcing it', async () => {
    const handle = (friendshipData, myFriends = ['target']) => {
        const db = createFakeFriendDb({
            myUid: 'me',
            myData: { referralCode: 'ME0001', displayName: '나', friends: myFriends },
            targetUid: 'target',
            targetData: { referralCode: 'ABC123', displayName: '상대', friends: ['me'] },
            friendshipData
        });
        const { handleAddFriend } = loadWithMocks(path.join(__dirname, '..', 'commands', 'addFriend.js'), {
            'firebase-admin': adminMock,
            '../modules/appFirebase': { initAppFirebase: () => db },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        });
        return handleAddFriend({ displayName: '보내는 사람' }, 'ABC123').then((reply) => ({ reply, db }));
    };

    for (const friendshipData of [null, { status: 'pending', pendingForUid: 'target', requesterUid: 'me' }]) {
        const { reply, db } = await handle(friendshipData);
        assert.match(reply, /이미 친구예요/);
        const { data } = findWrite(db.writes, 'friendships/me__target');
        assert.deepEqual([data.status, data.pendingForUid, data.expiresAt], ['active', null, null]);
        // 언제 수락했는지는 모르므로 적지 않는다.
        assert.ok(!('acceptedAt' in data) && !('respondedAt' in data));
        assert.ok(!db.writes.some((write) => write.path.startsWith('notifications/')));
    }

    // 문서는 이어져 있는데 내 목록에만 빠져 있어도 '이미 친구예요 / 친구 0명'이라고 하지 않는다.
    const { reply } = await handle({ status: 'active' }, []);
    assert.match(reply, /이미 친구예요\.\n현재 친구 1명/);
});

test('!친구 does not name a member who hides their name, but the app still gets it', async () => {
    const ask = async (targetData, getUserRecords, friendshipData = null) => {
        const db = createFakeFriendDb({
            myUid: 'me',
            myData: { referralCode: 'ME0001', displayName: '나', friends: [] },
            targetUid: 'target',
            targetData: { referralCode: 'ABC123', displayName: '홍길동', friends: [], ...targetData },
            friendshipData
        });
        const { handleAddFriend } = loadWithMocks(path.join(__dirname, '..', 'commands', 'addFriend.js'), {
            'firebase-admin': adminMock,
            '../modules/appFirebase': { initAppFirebase: () => db, getUserRecords },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        });
        return { reply: await handleAddFriend({ displayName: '보내는 사람' }, 'ABC123'), db };
    };
    const notRead = async () => { throw new Error('must not read records'); };
    const records = (hideIdentity) => async () => [
        { date: '2026-12-08', shareSettings: { hideIdentity } },
        { date: '2026-12-09', steps: { count: 900 } }
    ];
    const setting = (hideIdentity) => ({ settings: { shareSettings: { hideIdentity } } });

    const hidden = await ask(setting(true), notRead);
    assert.match(hidden.reply, /^그 회원에게 친구 요청을 보냈어요\.\n\n그 회원이 !친구 ME0001 를 입력하면/);
    assert.doesNotMatch(hidden.reply, /홍길동/);
    assert.equal(findWrite(hidden.db.writes, 'friendships/me__target').data.userNames.target, '홍길동');

    const pendingForMe = { status: 'pending', requesterUid: 'target', pendingForUid: 'me', expiresAt: { toMillis: () => Date.now() + 60000 } };
    for (const friendshipData of [pendingForMe, { status: 'active' }]) {
        const { reply } = await ask(setting(true), notRead, friendshipData);
        assert.match(reply, /^그 회원과/);
        assert.doesNotMatch(reply, /홍길동/);
    }

    assert.match((await ask(setting(false), notRead)).reply, /^홍길동님에게 친구 요청을 보냈어요/);
    // 회원 설정이 없으면 순위처럼 설정이 적힌 최근 기록을 본다. 그것도 못 읽으면 이름을 쓰지 않는다.
    assert.match((await ask({}, records(false))).reply, /^홍길동님에게/);
    assert.match((await ask({}, records(true))).reply, /^그 회원에게/);
    assert.match((await ask({}, async () => { throw new Error('unavailable'); })).reply, /^그 회원에게/);
    // 이름 칸이 메일 주소인 회원도 방에서는 부르지 않는다.
    const address = (await ask({ ...setting(false), displayName: 'someone@example.com' }, notRead)).reply;
    assert.match(address, /^그 회원에게/);
    assert.doesNotMatch(address, /@/);
});

test('handleAddFriend completes the friendship when both sides requested it', async () => {
    // The target already asked for this pairing, so `pendingForUid` is me. Both
    // members had to type the other's code, so nothing should be left for the app.
    const db = createFakeFriendDb({
        myUid: 'me',
        myData: { referralCode: 'ME0001', displayName: '나', friends: [] },
        targetUid: 'target',
        targetData: { referralCode: 'ABC123', displayName: '상대', friends: [] },
        friendshipData: {
            status: 'pending',
            requesterUid: 'target',
            pendingForUid: 'me',
            expiresAt: { toMillis: () => Date.now() + 60 * 60 * 1000 }
        }
    });

    const { handleAddFriend } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'addFriend.js'),
        {
            'firebase-admin': adminMock,
            '../modules/appFirebase': { initAppFirebase: () => db },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleAddFriend({ displayName: '보내는 사람' }, 'ABC123');

    assert.match(result, /친구가 됐어요/);
    assert.doesNotMatch(result, /앱에서 수락/, 'both sides already consented, so do not send them to the app');

    const friendship = findWrite(db.writes, 'friendships/me__target');
    assert.equal(friendship?.data?.status, 'active');
    // 앱에서 수락했을 때와 같은 칸(respondFriendRequest). 누가 요청했는지는 앱 푸시가 보므로 바꾸지 않는다.
    assert.ok(friendship.data.acceptedAt && friendship.data.respondedAt);
    assert.equal(friendship.data.pendingForUid, null);
    assert.equal(friendship.data.expiresAt, null);
    assert.deepEqual(
        Object.keys(friendship.data).filter((key) => ['requesterUid', 'requesterName', 'requestedAt', 'source', 'activatedAt'].includes(key)),
        []
    );

    // 둘 다 앱 알림함에서 상대의 이름으로 본다.
    const notifications = db.writes.filter((write) => write.path.startsWith('notifications/')).map((write) => write.data);
    assert.deepEqual(
        notifications.map(({ postOwnerId, type, fromUserId, fromUserName, friendshipId, source }) =>
            [postOwnerId, type, fromUserId, fromUserName, friendshipId, source]),
        [
            ['target', 'friend_connected', 'me', '나', 'me__target', 'chatbot'],
            ['me', 'friend_connected', 'target', '상대', 'me__target', 'chatbot']
        ]
    );
    assert.ok(notifications.every((notification) => notification.createdAt));

    // The app treats users.friends as a cache of the friendship doc, so both
    // sides must be updated together.
    assert.deepEqual(findWrite(db.writes, 'users/me')?.data?.friends, { __arrayUnion: ['target'] });
    assert.deepEqual(findWrite(db.writes, 'users/target')?.data?.friends, { __arrayUnion: ['me'] });
});

test('handleAddFriend still waits when only one side has requested', async () => {
    const db = createFakeFriendDb({
        myUid: 'me',
        myData: { referralCode: 'ME0001', displayName: '나', friends: [] },
        targetUid: 'target',
        targetData: { referralCode: 'ABC123', displayName: '상대', friends: [] },
        friendshipData: null
    });

    const { handleAddFriend } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'addFriend.js'),
        {
            'firebase-admin': adminMock,
            '../modules/appFirebase': { initAppFirebase: () => db },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'me' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleAddFriend({ displayName: '보내는 사람' }, 'ABC123');

    assert.match(result, /요청을 보냈어요/);
    // Tell the other member the one command that finishes it from the room.
    assert.match(result, /!친구 ME0001/);
    assert.equal(findWrite(db.writes, 'friendships/me__target')?.data?.status, 'pending');
    assert.equal(findWrite(db.writes, 'users/me'), undefined, 'a one-sided request must not create a friendship');

    const notifications = db.writes.filter((write) => write.path.startsWith('notifications/')).map((write) => write.data);
    assert.equal(notifications.length, 1);
    const { postOwnerId, type, fromUserId, fromUserName, source, expiresAt } = notifications[0];
    assert.deepEqual([postOwnerId, type, fromUserId, fromUserName, source], ['target', 'friend_request', 'me', '나', 'chatbot']);
    assert.ok(expiresAt);
});

test('handleShare asks the user to link their account first', async () => {
    const { handleShare } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'share.js'),
        {
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleShare({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.equal(result.type, 'text');
    assert.match(result.text, /앱 계정을 연결하면 볼 수 있어요/);
    assert.match(result.text, /!연결 ABCD1234/);
});

test('handleShare sends the member to the app share card, not a rendered image', async () => {
    const { handleShare } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'share.js'),
        {
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            }
        }
    );

    const result = await handleShare({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.equal(result.type, 'text');
    // focus=share lands on the card itself; the gallery alone leaves it below the fold.
    assert.match(result.text, /habitschool\.web\.app/);
    assert.match(result.text, /focus=share/);
    assert.match(result.text, /tab=gallery/);
    // Nothing is rendered on this server any more, so no image URL should appear.
    assert.doesNotMatch(result.text, /\.png/);
    assert.doesNotMatch(result.text, /api\/share-card/);
});

test('handleHaebit asks the user to link their account first', async () => {
    const { handleHaebit } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'haebit.js'),
        {
            '../config': { RENDER_URL: 'https://habitchatbot.example.com' },
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/appFirebase': {
                getLatestShareableRecord: async () => null,
                createHaebitShareToken: async () => 'unused'
            }
        }
    );

    const result = await handleHaebit({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.match(result, /앱 계정을 연결하면 볼 수 있어요/);
    assert.match(result, /!연결 ABCD1234/);
});

test('handleHaebit explains when no shareable record exists yet', async () => {
    const { handleHaebit } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'haebit.js'),
        {
            '../config': { RENDER_URL: 'https://habitchatbot.example.com' },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/appFirebase': {
                getLatestShareableRecord: async () => null,
                createHaebitShareToken: async () => 'unused'
            }
        }
    );

    const result = await handleHaebit({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.match(result, /공유할 하루 기록/);
    assert.match(result, /!해빛/);
});

test('handleHaebit returns a persistent public gallery link', async () => {
    const record = { id: 'app-user-1_2026-06-04', date: '2026-06-04' };

    const { handleHaebit } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'haebit.js'),
        {
            '../config': { RENDER_URL: 'https://habitchatbot.example.com/' },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/appFirebase': {
                getLatestShareableRecord: async (googleUid) => {
                    assert.equal(googleUid, 'app-user-1');
                    return record;
                },
                createHaebitShareToken: async (input) => {
                    // 대화명(userId)은 링크에 저장하지 않는다.
                    assert.deepEqual(input, { googleUid: 'app-user-1', record });
                    return 'abc123XY';
                }
            }
        }
    );

    const result = await handleHaebit({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.match(result, /테스트 사용자님의 해빛 기록 공유 링크/);
    assert.match(result, /https:\/\/habitchatbot\.example\.com\/abc123XY/);
    assert.match(result, /댓글\/좋아요\/식단\/운동/);
});

test('handleHaebitVideo starts a background job and returns a public status link', async () => {
    const record = { id: 'app-user-1_2026-06-18', date: '2026-06-18' };

    const { handleHaebitVideo } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'haebit.js'),
        {
            '../config': { RENDER_URL: 'https://habitchatbot.example.com/' },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/appFirebase': {
                getLatestShareableRecord: async () => record,
                createHaebitShareToken: async () => 'video123',
                getHaebitVideoPayload: async (token) => {
                    assert.equal(token, 'video123');
                    return { title: 'video payload' };
                }
            },
            '../utils/haebitVideoRenderer': {
                findHaebitVideoJobShareCode: (ownerKey) => {
                    assert.equal(ownerKey, 'app-user-1|2026-06-18');
                    return null;
                },
                getServableHaebitVideo: async () => {
                    throw new Error('there is no finished video to check');
                },
                getHaebitVideoJobStatus: (token) => {
                    assert.equal(token, 'video123');
                    return { status: 'idle', progress: 0 };
                },
                startHaebitVideoJob: (token, payload, options) => {
                    assert.equal(token, 'video123');
                    assert.deepEqual(payload, { title: 'video payload' });
                    assert.equal(options.ownerKey, 'app-user-1|2026-06-18');
                    return { status: 'processing', progress: 1 };
                }
            }
        }
    );

    const result = await handleHaebitVideo({ displayName: '테스트 사용자', userId: 'kakao-1' });

    assert.match(result, /어제와 오늘 해빛 영상 준비 링크/);
    assert.match(result, /https:\/\/habitchatbot\.example\.com\/video\/video123/);
    assert.match(result, /백그라운드에서 영상을 만들기 시작/);
    assert.match(result, /링크를 여러 번 열어도 새로 만들지 않아요/);
    assert.match(result, /1~2분/);
});

// 예전에는 !하루영상 마다 새 공유 코드를 만들어서, 같은 회원이 다시 치면 매번 새로 렌더했다.
// 진짜 작업 관리(utils/haebitVideoRenderer)로 돌리고 렌더 함수만 바꿔 끼운다.
test('handleHaebitVideo reuses the member’s job for the same day instead of rendering again', async () => {
    const renderer = require('../utils/haebitVideoRenderer');
    const renders = [];
    let tokenCount = 0;
    let recordDate = '2026-12-04';
    let visibleTitle = '기록 v1';

    const { handleHaebitVideo } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'haebit.js'),
        {
            '../config': { RENDER_URL: 'https://habitchatbot.example.com/' },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'reuse-uid' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/appFirebase': {
                getLatestShareableRecord: async () => ({ id: `reuse-uid_${recordDate}`, date: recordDate }),
                createHaebitShareToken: async ({ record }) => {
                    assert.equal(record.date, recordDate);
                    tokenCount += 1;
                    return `reuse${String(tokenCount).padStart(3, '0')}`;
                },
                // 숨김·보관·내용 변화를 반영한 지금 내용. null 이면 공개할 게 없다.
                getHaebitVideoPayload: async (token) => (visibleTitle ? { token, title: visibleTitle, galleryMedia: [] } : null)
            },
            '../utils/haebitVideoRenderer': {
                ...renderer,
                startHaebitVideoJob: (token, payload, options) => renderer.startHaebitVideoJob(token, payload, {
                    ...options,
                    renderVideo: () => new Promise((resolve) => {
                        renders.push({ token, title: payload.title, resolve });
                    })
                })
            }
        }
    );
    const user = { displayName: '재사용 회원', userId: 'kakao-reuse' };
    const waitReady = async (token) => {
        for (let i = 0; i < 200 && renderer.getHaebitVideoJobStatus(token).status !== 'ready'; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        assert.equal(renderer.getHaebitVideoJobStatus(token).status, 'ready');
    };

    // 연달아 두 번 입력해도 링크 하나, 렌더 한 번.
    const [first, second] = await Promise.all([handleHaebitVideo(user), handleHaebitVideo(user)]);
    assert.equal(tokenCount, 1);
    assert.equal(renders.length, 1);
    assert.match(first, /\/video\/reuse001/);
    assert.equal(second, first);

    // 만드는 동안 다시 쳐도 같은 작업.
    assert.equal(await handleHaebitVideo(user), first);
    assert.equal(renders.length, 1);

    // 완성 뒤 다시 치면 그 영상을 그대로 안내한다.
    renders[0].resolve(Buffer.from('v1'));
    await waitReady('reuse001');
    const ready = await handleHaebitVideo(user);
    assert.match(ready, /\/video\/reuse001/);
    assert.match(ready, /이미 완성/);
    assert.equal(renders.length, 1);
    assert.equal(tokenCount, 1);

    // 그사이 기록이 바뀌었으면 옛 영상을 내주지 않고 같은 링크로 지금 내용을 다시 만든다.
    visibleTitle = '기록 v2';
    const changed = await handleHaebitVideo(user);
    assert.match(changed, /\/video\/reuse001/);
    assert.match(changed, /만들기 시작/);
    assert.equal(renders.length, 2);
    assert.equal(renders[1].title, '기록 v2');
    assert.equal(tokenCount, 1);
    renders[1].resolve(Buffer.from('v2'));
    await waitReady('reuse001');

    // 회원이 숨기면 완성 영상도 다시 쓰지 않는다(작업이 지워진다).
    visibleTitle = null;
    assert.match(await handleHaebitVideo(user), /공개 가능한 어제와 오늘 기록을 찾지 못했어요/);
    assert.equal(renderer.getHaebitVideoJobStatus('reuse001').status, 'idle');
    assert.equal(renders.length, 2);

    // 다음 날 기록이면 다른 작업이다.
    visibleTitle = '다음 날';
    recordDate = '2026-12-05';
    assert.match(await handleHaebitVideo(user), /\/video\/reuse002/);
    assert.equal(tokenCount, 2);
    assert.equal(renders.length, 3);
    renders[2].resolve(Buffer.from('next'));
    await waitReady('reuse002');
});

test('static video commands return the requested YouTube links', () => {
    const {
        handleHaebitIntroVideo,
        handleMeditationVideo
    } = require('../commands/staticVideos');

    assert.match(handleMeditationVideo(), /명상의 장점/);
    assert.match(handleMeditationVideo(), /https:\/\/youtu\.be\/dcftmD1qVDs/);
    assert.match(handleHaebitIntroVideo(), /해빛스쿨/);
    assert.match(handleHaebitIntroVideo(), /https:\/\/youtu\.be\/kusU9zROdhc/);
});

test('!이야기 points to the stories page', () => {
    const { handleHaebitStories } = require('../commands/staticVideos');

    assert.match(handleHaebitStories(), /해빛 가족/);
    assert.match(handleHaebitStories(), /https:\/\/habitschool\.kr\/stories$/);
});

test('handleConnect returns a deep-link card for an unlinked user', async () => {
    const { handleConnect } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'connect.js'),
        {
            '../modules/userMapping': {
                getMapping: async () => null,
                getDisplayName: (user) => user.displayName
            },
            '../modules/chatbotConnect': {
                createChatbotConnectToken: async (user) => {
                    assert.equal(user.userId, 'kakao-1');
                    return {
                        token: 'connect-token-1',
                        expiresAt: '2026-04-05T00:10:00.000Z',
                        webLinkUrl: 'https://habitschool.web.app/?chatbotConnectToken=connect-token-1#profile'
                    };
                }
            }
        }
    );

    const result = await handleConnect({ displayName: '테스트 사용자', userId: 'kakao-1', platform: 'kakao' });

    assert.equal(result.type, 'connect-card');
    assert.equal(result.webLinkUrl, 'https://habitschool.web.app/?chatbotConnectToken=connect-token-1#profile');
    assert.equal(result.expiresAt, '2026-04-05T00:10:00.000Z');
});

test('handleConnect explains when the user is already linked', async () => {
    const { handleConnect } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'connect.js'),
        {
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1', googleEmail: 'linked@example.com' }),
                getDisplayName: (user) => user.displayName
            },
            '../modules/chatbotConnect': {
                createChatbotConnectToken: async () => {
                    throw new Error('should not be called');
                }
            }
        }
    );

    const result = await handleConnect({ displayName: '테스트 사용자', userId: 'kakao-1', platform: 'kakao' });

    assert.equal(result.type, 'text');
    assert.match(result.text, /!등록/);
    assert.match(result.text, /!연결/);
});

test('handleGuide explains the step-by-step participation flow', async () => {
    const { handleGuide } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'guide.js'),
        {}
    );

    const result = await handleGuide('테스트 사용자');

    assert.match(result, /해빛코치 참여 안내/);
    assert.match(result, /1\. 아래 링크를 눌러서 들어가세요/);
    assert.match(result, /https:\/\/habitschool\.kr\/\n/);
    assert.doesNotMatch(result, /simple|심플/);
    assert.match(result, /첫 기록을 남기면 200P/);
    assert.match(result, /2\. 구글 로그인을 하세요/);
    // 처음 온 안드로이드 회원에게는 앱도 플레이 스토어를 먼저 권한다(2026-11-21). 아이폰·PC 는 웹 앱 설치다.
    assert.match(result, /안드로이드로 처음 오셨으면 플레이 스토어/);
    assert.match(result, /아이폰·PC는 내 기록 탭에서 홈 화면에 앱 설치/);
    assert.match(result, /!명령어 - 전체 명령어 보기/);
    // 카카오 1:1 은 300자에서 자른다. 넘으면 명령어 목록이 잘려 나간다.
    assert.ok(result.length <= 300, `guide is ${result.length} chars`);
    assert.match(result, /4\. 매일의 식단 운동 마음을 기록하세요/);
    assert.match(result, /챗봇에서 바로 써보세요/);
    assert.match(result, /!오늘 - 오늘 기록 요약/);
    assert.match(result, /!내습관 - 내 기록 보기/);
    assert.match(result, /!주간 - 주간 리포트/);
    assert.match(result, /!공유 - 인증 카드 만들기/);
    assert.doesNotMatch(result, /!연결/);
});

test('handleApp keeps the app-start copy short and points to the web app', async () => {
    const { handleApp } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'guide.js'),
        {}
    );

    const result = await handleApp();

    assert.match(result, /해빛스쿨 앱 안내/);
    assert.match(result, /https:\/\/habitschool\.kr\/\n/);
    // 앱 v615·v616: 첫 기록 선물 200P, 해빛 코칭 처음 300P, 소모임 완주 500P
    assert.match(result, /첫 기록을 남기면 200P/);
    assert.match(result, /해빛 코칭.*처음 300P/);
    assert.match(result, /14번 채우면 500P/);
    assert.doesNotMatch(result, /simple|심플/);
    assert.match(result, /play\.google\.com\/store\/apps\/details\?id=com\.habitschool\.app/);
    assert.match(result, /!오늘 !내습관 !주간 !공유/);
    assert.doesNotMatch(result, /!연결/);
});

test('loadLeaderboardLabels uses the app name or the linked nickname, and never an e-mail or account id', async () => {
    const { loadLeaderboardLabels } = loadWithMocks(
        path.join(__dirname, '..', 'modules', 'leaderboardLabels.js'),
        {
            './appFirebase': {
                getUserProfilesByIds: async (uids) => {
                    assert.deepEqual(uids, ['profile-uid', 'mapping-uid', 'email-uid', 'address-uid', 'linked-address-uid', 'fallback-uid', 'no-doc-uid']);
                    return {
                        profiles: {
                            'profile-uid': {
                                customDisplayName: '프로필이름',
                                email: 'profile@example.com'
                            },
                            // 이름 칸이 비어 있는 회원 문서
                            'mapping-uid': {},
                            'email-uid': {
                                displayName: '사용자',
                                email: 'emailuser@example.com'
                            },
                            // 이름 칸이 메일 주소인 회원
                            'address-uid': { displayName: 'someone@example.com', email: 'someone@example.com' },
                            'linked-address-uid': { displayName: 'other@example.com' },
                            'fallback-uid': {}
                        },
                        failedUids: new Set()
                    };
                }
            },
            './userMapping': {
                getAllMappings: async () => ({
                    one: {
                        googleUid: 'mapping-uid',
                        displayName: '매핑이름',
                        googleEmail: 'mapping@example.com'
                    },
                    linked: { googleUid: 'linked-address-uid', displayName: '카톡이름' },
                    two: {
                        googleUid: 'no-doc-uid',
                        displayName: '카톡닉',
                        googleEmail: 'secret.mail@example.com'
                    }
                })
            }
        }
    );

    const labels = await loadLeaderboardLabels([
        { uid: 'profile-uid', displayName: '참여자 1' },
        { uid: 'mapping-uid' },
        { uid: 'email-uid', email: 'emailuser@example.com' },
        { uid: 'address-uid', displayName: 'someone@example.com' },
        { uid: 'linked-address-uid' },
        { uid: 'fallback-uid' },
        { uid: 'no-doc-uid', displayName: '옛실명' }
    ]);

    assert.deepEqual(labels, {
        'profile-uid': '프로필이름',
        'mapping-uid': '매핑이름',
        'email-uid': '익명 학생',
        'address-uid': '익명 학생',
        'linked-address-uid': '카톡이름',
        'fallback-uid': '익명 학생',
        // 회원 문서가 없다(30일 보관 중이면 앱이 account_holds 로 옮긴다). 이름 숨김을 모르니 못 읽은 것과 같다.
        'no-doc-uid': '익명 학생'
    });
});

test('handleRanking uses resolved labels instead of participant placeholders', async () => {
    const { handleRanking } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'ranking.js'),
        {
            '../modules/appFirebase': {
                getWeeklyLeaderboard: async () => [
                    { uid: 'uid-name', diet: 7, exercise: 5, mind: 7, score: 21.5 },
                    { uid: 'uid-account', diet: 5, exercise: 4, mind: 5, score: 16 },
                    { uid: 'uid-fallback', diet: 3, exercise: 2, mind: 3, score: 9 }
                ]
            },
            '../modules/leaderboardLabels': {
                loadLeaderboardLabels: async (entries) => {
                    assert.deepEqual(entries.map((entry) => entry.uid), ['uid-name', 'uid-account', 'uid-fallback']);
                    return {
                        'uid-name': '김해빛',
                        'uid-account': '계정 routine',
                        'uid-fallback': 'ID uid-fall'
                    };
                }
            },
            '../modules/statsHelpers': {
                getKstDateStr: () => '2026-06-03'
            }
        }
    );

    const result = await handleRanking();

    assert.match(result, /김해빛/);
    assert.match(result, /계정 routine/);
    assert.match(result, /ID uid-fall/);
    assert.doesNotMatch(result, /참여자 \d+/);
    // 앱 갤러리 「이번 주 열심 학생」과 이름이 겹치지 않고, 왜 다른지 한 줄로 말한다.
    assert.match(result, /^최근 7일 기록 순위 \(05\/28~06\/03\)/);
    assert.match(result, /열심 학생\(갤러리\)·MVP\(내 기록\)는 포인트와 댓글·반응으로 세서/);
});

test('handleMyHabits uses the resolved app name for linked users with generic chat names', async () => {
    const { handleMyHabits } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'myHabits.js'),
        {
            '../modules/appFirebase': {
                getUserRecords: async () => [
                    {
                        date: '2026-06-02',
                        diet: { breakfastUrl: 'https://example.com/b.jpg' },
                        exercise: { cardioList: [{ imageUrl: 'https://example.com/e.jpg' }] },
                        sleepAndMind: { gratitude: '감사합니다' }
                    }
                ]
            },
            '../modules/userMapping': {
                getMapping: async () => ({
                    googleUid: 'app-user-1',
                    googleEmail: 'routine@example.com'
                }),
                getDisplayName: () => '사용자'
            },
            '../modules/leaderboardLabels': {
                loadLeaderboardLabels: async (entries) => {
                    assert.deepEqual(entries, [{
                        uid: 'app-user-1',
                        displayName: '사용자',
                        latestRecordHidesIdentity: false
                    }]);
                    return { 'app-user-1': '앱이름' };
                }
            },
            '../modules/statsHelpers': {
                // 이 테스트가 다루지 않는 판정(기록한 날, 운동 세부 등)은 실제 규칙을 쓴다.
                ...require('../modules/statsHelpers'),
                hasDiet: (record) => Boolean(record.diet),
                hasExercise: (record) => Boolean(record.exercise),
                hasSleep: () => false,
                // 감사 판정은 실제 규칙을 쓴다(마음 공유를 끈 날의 gratitudeWritten 포함).
                hasGratitude: require('../modules/statsHelpers').hasGratitude,
                hasMeditation: () => false,
                describeSleep: () => null,
                getKstDateStr: () => '2026-06-02',
                recordsInLastDays: (records) => records,
                resolveMemberToday: (records, today) => today,
                countDays: (records, predicate) => records.filter(predicate).length,
                progressBar: (count) => `${count}/7일`,
                resolveStreak: () => 1
            }
        }
    );

    const result = await handleMyHabits({ displayName: '사용자' });

    assert.match(result, /앱이름님의 습관 현황/);
    assert.doesNotMatch(result, /사용자님의 습관 현황/);
});

// 단톡방은 약 200명이 본다. 체중·혈당(앱 방침의 민감정보)과 마음을 숨긴 회원의 감사일기는 싣지 않는다.
function loadMyHabitsForPrivacy({ record, profile = null, profileFails = false }) {
    const { normalizeShareSettings, resolveEffectiveShareSettings } = require('../modules/appFirebase');
    return loadWithMocks(
        path.join(__dirname, '..', 'commands', 'myHabits.js'),
        {
            '../modules/appFirebase': {
                getUserRecords: async () => [record],
                getUserProfile: async () => {
                    if (profileFails) throw new Error('UNAVAILABLE');
                    return profile;
                },
                normalizeShareSettings,
                resolveEffectiveShareSettings
            },
            '../modules/userMapping': {
                getMapping: async () => ({ googleUid: 'app-user-1' }),
                getDisplayName: () => '김해빛'
            },
            '../modules/leaderboardLabels': {
                loadLeaderboardLabels: async () => ({ 'app-user-1': '김해빛' })
            }
        }
    ).handleMyHabits;
}

const PRIVATE_RECORD = {
    date: '2026-12-03',
    sleepAndMind: { gratitude: '가족과 저녁을 먹어서 감사해요' },
    metrics: { weight: 71.4, glucose: 132 },
    shareSettings: {}
};

test('the group room never shows weight or glucose and points to the app', async () => {
    const handleMyHabits = loadMyHabitsForPrivacy({ record: PRIVATE_RECORD, profile: {} });

    const room = await handleMyHabits({ displayName: '김해빛' }, { sharedRoom: true });
    assert.doesNotMatch(room, /71\.4|kg|132/);
    assert.match(room, /체중·혈당은 앱에서 볼 수 있어요/);
    assert.doesNotMatch(room, /1:1/);

    const direct = await handleMyHabits({ displayName: '김해빛' });
    assert.match(direct, /체중 71\.4kg \| 혈당 132/);
    assert.doesNotMatch(direct, /앱에서 볼 수 있어요/);

    const noMetrics = await loadMyHabitsForPrivacy({ record: { ...PRIVATE_RECORD, metrics: {} }, profile: {} })(
        { displayName: '김해빛' }, { sharedRoom: true }
    );
    assert.doesNotMatch(noMetrics, /체중·혈당/);
});

test('the group room quotes gratitude only when the member shares their mind', async () => {
    const quote = /감사: "가족과 저녁을/;

    const shared = await loadMyHabitsForPrivacy({ record: PRIVATE_RECORD, profile: {} })(
        { displayName: '김해빛' }, { sharedRoom: true }
    );
    assert.match(shared, quote);

    // 그날은 공개로 저장했지만 나중에 회원 설정에서 마음을 숨겼다(앱 v607).
    const hiddenLater = loadMyHabitsForPrivacy({
        record: PRIVATE_RECORD,
        profile: { settings: { shareSettings: { hideMind: true } } }
    });
    const room = await hiddenLater({ displayName: '김해빛' }, { sharedRoom: true });
    assert.doesNotMatch(room, quote);
    assert.match(room, /감사: 기록 있음/);
    // 1:1 에서는 본인에게 그대로 보인다.
    assert.match(await hiddenLater({ displayName: '김해빛' }), quote);

    // 설정을 못 읽으면 방에는 인용하지 않는다.
    const unknown = await loadMyHabitsForPrivacy({ record: PRIVATE_RECORD, profileFails: true })(
        { displayName: '김해빛' }, { sharedRoom: true }
    );
    assert.doesNotMatch(unknown, quote);
    assert.match(unknown, /감사: 기록 있음/);

    // 회원 문서가 없다: 30일 보관 중이면 앱이 users 문서를 account_holds 로 옮긴다. 회원 설정을 모르니 인용하지 않는다.
    const held = loadMyHabitsForPrivacy({ record: PRIVATE_RECORD, profile: null });
    const heldRoom = await held({ displayName: '김해빛' }, { sharedRoom: true });
    assert.doesNotMatch(heldRoom, quote);
    assert.match(heldRoom, /감사: 기록 있음/);
    assert.match(await held({ displayName: '김해빛' }), quote);
});

// 앱 갤러리는 2026-07-11~10-15 에 쓴 감사일기와 영어 앱(gratitudeLocale 'en')에서 10-21 전에 쓴 글을
// 싣지 않는다(habitschool functions/gallery-posts.js). 공개된 적 없는 글이라 방에도 인용하지 않는다.
test('the group room never quotes gratitude from the days the app keeps it unpublished', async () => {
    const quote = /감사: "가족과 저녁을/;
    const member = { displayName: '김해빛' };
    const options = { todayStr: '2026-12-03' };

    for (const record of [
        { ...PRIVATE_RECORD, date: '2026-09-20' },
        { ...PRIVATE_RECORD, date: '2026-10-18', gratitudeLocale: 'en' }
    ]) {
        const handleMyHabits = loadMyHabitsForPrivacy({ record, profile: {} });
        const room = await handleMyHabits(member, { ...options, sharedRoom: true });
        assert.doesNotMatch(room, quote, record.date);
        assert.match(room, /감사: 기록 있음/, record.date);
        // 1:1 에서는 본인에게 그대로 보인다.
        assert.match(await handleMyHabits(member, options), quote, record.date);
    }

    // 같은 10-18 이라도 한국어 앱의 글은 앱이 싣는다(10-16 부터). 영어 앱은 10-21 부터.
    for (const record of [
        { ...PRIVATE_RECORD, date: '2026-10-18' },
        { ...PRIVATE_RECORD, date: '2026-10-21', gratitudeLocale: 'en' }
    ]) {
        const room = await loadMyHabitsForPrivacy({ record, profile: {} })(member, { ...options, sharedRoom: true });
        assert.match(room, quote, record.date);
    }
});

test('handleBestRecords summarizes the previous Monday-Sunday top 3', async () => {
    const queriedRanges = [];
    const { handleBestRecords } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'bestRecords.js'),
        {
            '../modules/appFirebase': {
                getLeaderboardByDateRange: async (startDate, endDate) => {
                    queriedRanges.push({ startDate, endDate });
                    return [
                        { uid: 'uid-b', displayName: '앱사용자B', diet: 5, exercise: 4, mind: 5, activeDays: 6, totalActivities: 14, score: 16 },
                        { uid: 'uid-a', displayName: '앱사용자A', diet: 7, exercise: 5, mind: 6, activeDays: 7, totalActivities: 18, score: 20.5 },
                        { uid: 'uid-c', displayName: '앱사용자C', diet: 4, exercise: 3, mind: 4, activeDays: 5, totalActivities: 11, score: 12.5 },
                        { uid: 'uid-d', displayName: '앱사용자D', diet: 1, exercise: 1, mind: 1, activeDays: 1, totalActivities: 3, score: 3.5 }
                    ];
                }
            },
            '../modules/leaderboardLabels': {
                ANONYMOUS_LABEL: '익명 학생',
                loadLeaderboardLabels: async (entries) => {
                    assert.deepEqual(entries.map((entry) => entry.uid), ['uid-a', 'uid-b', 'uid-c']);
                    return {
                        'uid-a': '김해빛',
                        'uid-b': '이루틴'
                    };
                }
            }
        }
    );

    const result = await handleBestRecords('week', {
        now: new Date('2026-05-25T08:00:00+09:00')
    });

    assert.deepEqual(queriedRanges, [{ startDate: '2026-05-18', endDate: '2026-05-24' }]);
    assert.match(result, /지난 한 주 베스트 3 \(5\/18~5\/24\)/);
    assert.match(result, /🥇 김해빛 - 20\.5점/);
    assert.match(result, /🥈 이루틴 - 16점/);
    // 이름표가 없으면 기록에 남은 이름으로 채우지 않는다.
    assert.match(result, /🥉 익명 학생 - 12\.5점/);
    assert.match(result, /총 4명 참여 \| 평균 13\.1점/);
    assert.match(result, /만점 24\.5점/);
});

test('the brief best records, for the nightly !오늘, name the top 3 in one line each and the command for the rest', async () => {
    let leaderboard = ['a', 'b', 'c', 'd'].map((uid, i) => ({ uid, displayName: `앱이름${uid}`, diet: 1, activeDays: 1, totalActivities: 1, score: 20.5 - i }));
    const { handleBestRecords } = loadWithMocks(path.join(__dirname, '..', 'commands', 'bestRecords.js'), {
        '../modules/appFirebase': { getLeaderboardByDateRange: async () => leaderboard },
        '../modules/leaderboardLabels': { ANONYMOUS_LABEL: '익명 학생', loadLeaderboardLabels: async () => ({ a: '김해빛', b: '이루틴', c: '박기록' }) }
    });
    const now = new Date('2026-06-01T22:30:00+09:00');
    assert.equal(
        await handleBestRecords('week', { now, brief: true }),
        '🏆 지난 한 주 베스트 3 (5/25~5/31)\n🥇 김해빛 20.5점\n🥈 이루틴 19.5점\n🥉 박기록 18.5점\n총 4명 참여 · 자세히 !지난주베스트'
    );
    assert.match(await handleBestRecords('month', { now, brief: true }), /^🏆 지난 한 달 베스트 3 \(2026년 5월\)\n[^]+ · 자세히 !지난달베스트$/);
    leaderboard = [];
    assert.match(await handleBestRecords('week', { now, brief: true }), /아직 집계할 기록이 없어요/);
});

test('handleBestRecords summarizes the previous calendar month', async () => {
    const queriedRanges = [];
    const { handleBestRecords } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'bestRecords.js'),
        {
            '../modules/appFirebase': {
                getLeaderboardByDateRange: async (startDate, endDate) => {
                    queriedRanges.push({ startDate, endDate });
                    return [
                        { uid: 'uid-a', diet: 30, exercise: 28, mind: 29, activeDays: 30, totalActivities: 87, score: 101 }
                    ];
                }
            },
            '../modules/leaderboardLabels': {
                loadLeaderboardLabels: async () => ({ 'uid-a': '월간왕' })
            }
        }
    );

    const result = await handleBestRecords('month', {
        now: new Date('2026-05-01T08:00:00+09:00')
    });

    assert.deepEqual(queriedRanges, [{ startDate: '2026-04-01', endDate: '2026-04-30' }]);
    assert.match(result, /지난 한 달 베스트 3 \(2026년 4월\)/);
    assert.match(result, /🥇 월간왕 - 101점/);
    assert.match(result, /만점 105점/);
});

test('resolveBestRecordsPeriod accepts compact and spaced scheduled commands', async () => {
    const { resolveBestRecordsPeriod } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'bestRecords.js'),
        {
            '../modules/appFirebase': {
                getLeaderboardByDateRange: async () => []
            },
            '../modules/leaderboardLabels': {
                loadLeaderboardLabels: async () => ({})
            }
        }
    );

    assert.equal(resolveBestRecordsPeriod('지난주베스트'), 'week');
    assert.equal(resolveBestRecordsPeriod('지난주 베스트'), 'week');
    assert.equal(resolveBestRecordsPeriod('월간 베스트'), 'month');
    assert.equal(resolveBestRecordsPeriod('지난주베스트\n지난 한 주의 베스트 3를 발표합니다.'), 'week');
    assert.equal(resolveBestRecordsPeriod('지난주\n지난 한 주의 베스트 3를 발표합니다.'), 'week');
    assert.equal(resolveBestRecordsPeriod('지난달베스트\n지난달 기록 성적입니다.'), 'month');
    assert.equal(resolveBestRecordsPeriod('월간베스트\n지난달 기록 성적입니다.'), 'month');
    assert.equal(resolveBestRecordsPeriod('오늘'), null);
});

test('config uses the current requested YouTube recommendation playlist by default', () => {
    const configPath = require.resolve('../config');
    const originalEnv = process.env.DAILY_YOUTUBE_PLAYLIST_ID;
    const originalCache = require.cache[configPath];

    delete process.env.DAILY_YOUTUBE_PLAYLIST_ID;
    delete require.cache[configPath];

    try {
        const config = require('../config');
        assert.equal(config.DAILY_YOUTUBE_PLAYLIST_ID, 'PLdVWJNYK0Cg8');
    } finally {
        if (originalEnv === undefined) {
            delete process.env.DAILY_YOUTUBE_PLAYLIST_ID;
        } else {
            process.env.DAILY_YOUTUBE_PLAYLIST_ID = originalEnv;
        }

        delete require.cache[configPath];
        if (originalCache) {
            require.cache[configPath] = originalCache;
        }
    }
});

test('handleYoutubeRecommendation recommends catalog long-form videos in order and reuses the same-day choice', async () => {
    const { handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
    const db = createFakeRealtimeDb();
    const catalog = [
        { code: 'S1', kind: 'shorts', id: 'shorts12345', title: '쇼츠는 추천하지 않아요 #쇼츠' },
        { code: 'L1', kind: 'long', id: 'first123456', title: '첫 번째 응급실 이야기 | 최석재 #최석재 #응급' },
        { code: 'L2', kind: 'long', id: 'second12345', title: '두 번째 응급실 이야기' }
    ];

    const first = await handleYoutubeRecommendation({
        db,
        catalog,
        playlistId: 'PL_TEST',
        dateStr: '2026-07-02'
    });
    const second = await handleYoutubeRecommendation({
        db,
        catalog: [...catalog].reverse(),
        playlistId: 'PL_TEST',
        dateStr: '2026-07-02'
    });

    assert.equal(first, '오늘의 추천 영상\n첫 번째 응급실 이야기 | 최석재\nhttps://youtu.be/first123456');
    assert.equal(second, first);
    assert.equal(
        db.state.daily_youtube_recommendations.PL_TEST.dates['2026-07-02'].videoId,
        'first123456'
    );
});

test('handleYoutubeRecommendation skips videos that were already recommended before', async () => {
    const { handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
    const db = createFakeRealtimeDb({
        daily_youtube_recommendations: {
            PL_TEST: {
                videos: {
                    first123456: { firstRecommendedDate: '2026-07-01' }
                }
            }
        }
    });

    const result = await handleYoutubeRecommendation({
        db,
        playlistId: 'PL_TEST',
        dateStr: '2026-07-02',
        catalog: [
            { code: 'L1', kind: 'long', id: 'first123456', title: '이미 추천한 영상' },
            { code: 'L2', kind: 'long', id: 'second12345', title: '아직 추천하지 않은 영상' }
        ]
    });

    assert.match(result, /아직 추천하지 않은 영상/);
    assert.doesNotMatch(result, /이미 추천한 영상/);
    assert.equal(
        db.state.daily_youtube_recommendations.PL_TEST.dates['2026-07-02'].videoId,
        'second12345'
    );
});

test('handleYoutubeRecommendation does not repeat once every catalog video has been recommended', async () => {
    const { handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
    const db = createFakeRealtimeDb({
        daily_youtube_recommendations: {
            PL_TEST: {
                videos: {
                    first123456: { firstRecommendedDate: '2026-07-01' },
                    second12345: { firstRecommendedDate: '2026-07-02' }
                }
            }
        }
    });

    const result = await handleYoutubeRecommendation({
        db,
        playlistId: 'PL_TEST',
        dateStr: '2026-07-03',
        catalog: [
            { code: 'L1', kind: 'long', id: 'first123456', title: '이미 추천한 영상' },
            { code: 'L2', kind: 'long', id: 'second12345', title: '이것도 추천한 영상' }
        ]
    });

    assert.match(result, /아직 새로 추천할 영상이 없어요/);
    assert.equal(db.state.daily_youtube_recommendations.PL_TEST.dates?.['2026-07-03'], undefined);
});

test('handleYoutubeRecommendation uses the committed catalog by default', async () => {
    const { handleYoutubeRecommendation, getCatalogVideos } = require('../commands/youtubeRecommendation');
    const { CATALOG } = require('../utils/videoCatalog');
    const db = createFakeRealtimeDb();
    const firstLong = CATALOG.find((video) => video.kind === 'long');

    const result = await handleYoutubeRecommendation({
        db,
        playlistId: 'PL_TEST',
        dateStr: '2026-07-02'
    });

    assert.ok(getCatalogVideos().length > 0);
    assert.ok(getCatalogVideos().every((video) => video.url.startsWith('https://youtu.be/')));
    assert.match(result, new RegExp(`https://youtu\.be/${firstLong.id}$`));
});

test('handleToday appends a YouTube recommendation on ordinary KST dates', async () => {
    let recommendationCalls = 0;
    const { handleToday } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'today.js'),
        {
            '../modules/appFirebase': {
                getGalleryByDate: async () => []
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasSleep: () => false,
                hasGratitude: () => false,
                hasMeditation: () => false,
                isActiveLog: () => true,
                getKstDateStr: () => '2026-06-09'
            },
            './bestRecords': {
                handleBestRecords: async () => {
                    throw new Error('best records should not run on an ordinary date');
                }
            },
            './games': { todaysGameLines: async () => 'GAME' },
            './youtubeRecommendation': {
                handleYoutubeRecommendation: async (options) => {
                    recommendationCalls += 1;
                    assert.equal(options.now.toISOString(), '2026-06-09T13:30:00.000Z');
                    return 'YOUTUBE_REC';
                }
            }
        }
    );

    const result = await handleToday('테스트 사용자', {
        now: new Date('2026-06-09T22:30:00+09:00')
    });

    assert.equal(recommendationCalls, 1);
    assert.match(result, /YOUTUBE_REC/);
    assert.doesNotMatch(result, /BEST_/);
});

test('handleToday puts the game before the app address on empty and ordinary days and keeps the YouTube block last', async () => {
    const { SHORT_APP_URL } = require('../commands/guide');
    const loadToday = (logs) => loadWithMocks(
        path.join(__dirname, '..', 'commands', 'today.js'),
        {
            '../modules/appFirebase': {
                getGalleryByDate: async () => logs,
                getActivityBetween: async () => [],
                hasActivityBefore: async () => false,
                getStreakTier: async () => null
            },
            '../modules/statsHelpers': {
                ...require('../modules/statsHelpers'),
                hasDiet: () => true,
                hasExercise: () => false,
                hasSleep: () => false,
                hasGratitude: () => false,
                hasMeditation: () => false,
                isActiveLog: () => true,
                getKstDateStr: () => '2026-06-09'
            },
            './bestRecords': {
                handleBestRecords: async () => {
                    throw new Error('best records should not run on an ordinary date');
                }
            },
            './games': { todaysGameLines: async () => 'GAME' },
            './youtubeRecommendation': {
                handleYoutubeRecommendation: async () => 'YOUTUBE_REC'
            }
        }
    );
    const now = new Date('2026-06-09T22:30:00+09:00');

    const empty = await loadToday([]).handleToday('테스트 사용자', { now });
    assert.equal(
        empty,
        '📋 해빛스쿨 오늘의 기록 (6/9)\n━━━━━━━━━━━━━━━\n아직 오늘 기록이 없어요!\n\nGAME\n\n' +
            '🌟 첫 번째로 앱에 기록해보세요!\n오늘의 식단, 운동, 감사일기를 남겨보세요 💪\n' +
            `${SHORT_APP_URL}\n\nYOUTUBE_REC`
    );

    const ordinary = await loadToday([{ userId: 'a' }, { userId: 'b' }]).handleToday('테스트 사용자', { now });
    assert.match(ordinary, /👥 2명이 기록했어요\n🥗 식단 2 · 🏃 운동 0 · 😴 수면 0\n📝 감사일기 0\n/);
    // 유튜브 블록은 예전처럼 빈 줄 하나 뒤 맨 끝에 붙는다.
    assert.ok(
        ordinary.endsWith(`🌱 처음 기록한 분 2명\n\nGAME\n\n📱 사진 한 장, 감사 한 줄이면 오늘도 기록이에요\n${SHORT_APP_URL}\n\nYOUTUBE_REC`),
        `unexpected ending: ${JSON.stringify(ordinary.slice(-120))}`
    );
});

test('an ordinary !오늘 with its game and its video fits before the KakaoTalk fold', async () => {
    const { getCatalogVideos, handleYoutubeRecommendation } = require('../commands/youtubeRecommendation');
    const { videoId, title } = getCatalogVideos().sort((a, b) => b.title.length - a.title.length)[0];
    const catalog = [{ code: 'L1', kind: 'long', id: videoId, title }];
    const { todaysGameLines, GAMES } = require('../commands/games');
    const fetchImpl = async (url) => ({
        ok: true,
        json: async () => url.includes('/api/recommend')
            ? { games: GAMES.map(({ slug }) => ({ slug, id: slug })) }
            : { top: [{ name: '가'.repeat(30), best: 123456789 }] }
    });
    const { handleToday } = loadWithMocks(path.join(__dirname, '..', 'commands', 'today.js'), {
        '../modules/appFirebase': {
            getGalleryByDate: async () => Array.from({ length: 200 }, (_, i) => ({ userId: `u${i}`, awardedPoints: { diet: true, exercise: true, mind: true } })),
            // 어제 기록은 100명(그 가운데 50명은 그제도), 오늘 온 나머지 100명 가운데 절반이 돌아온 사람이다.
            getActivityBetween: async (from, to) => [
                ...Array.from({ length: 100 }, (_, i) => ({ userId: `u${i}`, date: to })),
                ...Array.from({ length: 50 }, (_, i) => ({ userId: `u${i}`, date: shiftDateStr(to, -1) }))
            ],
            hasActivityBefore: async (userId) => Number(userId.slice(1)) % 2 === 0,
            getStreakTier: async () => ({ label: '100일 이상', count: 100 })
        },
        '../modules/statsHelpers': {
            ...require('../modules/statsHelpers'),
            ...Object.fromEntries(['hasDiet', 'hasExercise', 'hasSleep', 'hasGratitude', 'hasMeditation', 'isActiveLog'].map((name) => [name, () => true]))
        },
        './youtubeRecommendation': { handleYoutubeRecommendation: (options) => handleYoutubeRecommendation({ ...options, enabled: true, db: createFakeRealtimeDb(), catalog }) },
        './games': { todaysGameLines: ({ now }) => todaysGameLines({ fetchImpl, now }) }
    });
    for (let day = 0; day < GAMES.length; day += 1) {
        // 2027-01-05(화)부터 열하루: 월요일(11일)은 주간 베스트가 붙어 뺀다.
        const now = new Date(Date.parse('2027-01-05T22:30:00+09:00') + day * 86400000);
        const weekday = now.getUTCDay();
        if (weekday === 1) continue;
        const week = { 0: '🤝 이번 주 3번: 채운 분 50명\n', 2: '' }[weekday] ?? '🤝 이번 주 3번: 채운 분 50명 · 한 번 남은 분 50명\n';
        assert.ok((await handleToday('해빛이', { now })).includes(`돌아온 분 50명\n${week}🔥`));
        const reply = await handleToday('해빛이', { now });
        assert.match(reply, /👥 200명이 기록했어요 \(어제 100명\)\n[^]+\n☀️ 오늘의 한 가지 「..」 200명\n🌱 처음 기록한 분 50명 · 👋 돌아온 분 50명\n(?:🤝 .+\n)?🔥 .+\n\n🎮 오늘의 게임: .+\n👑 .+\nhttps:\/\/game\.habitschool\.kr\/\w+\n\n👏 .+\nhttps:\/\/habitschool\.kr\/\n/);
        // 카톡 미리보기는 글의 첫 링크로 만든다.
        assert.match(reply.match(/https?:\/\/\S+/)[0], /^https:\/\/game\.habitschool\.kr\/\w+$/);
        // 긴 영상 제목은 여기서만 줄인다. !영상추천 은 제목을 그대로 말한다.
        assert.ok(reply.includes(`\n${title.slice(0, 40)}`) && !reply.includes(title) && /…\nhttps:\/\/youtu\.be\//.test(reply));
        assert.ok(reply.length <= 480, `${reply.length}: ${reply}`);
    }
    assert.ok((await handleYoutubeRecommendation({ enabled: true, db: createFakeRealtimeDb(), catalog })).includes(title));
});

test('handleToday appends weekly best records on KST Mondays', async () => {
    const queriedDates = [];
    const bestCalls = [];
    const { handleToday } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'today.js'),
        {
            '../modules/appFirebase': {
                getGalleryByDate: async (dateStr) => {
                    queriedDates.push(dateStr);
                    return [];
                }
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasSleep: () => false,
                hasGratitude: () => false,
                hasMeditation: () => false,
                isActiveLog: () => true,
                getKstDateStr: () => '2026-06-08'
            },
            './bestRecords': {
                handleBestRecords: async (period, options) => {
                    bestCalls.push({ period, now: options.now.toISOString() });
                    return `BEST_${period}`;
                }
            },
            './games': { todaysGameLines: async () => 'GAME' },
            './youtubeRecommendation': {
                handleYoutubeRecommendation: async () => 'YOUTUBE_REC'
            }
        }
    );

    const now = new Date('2026-06-08T22:30:00+09:00');
    const result = await handleToday('테스트 사용자', { now });

    assert.deepEqual(queriedDates, ['2026-06-08']);
    assert.deepEqual(bestCalls, [{ period: 'week', now: now.toISOString() }]);
    assert.match(result, /아직 오늘 기록이 없어요/);
    assert.match(result, /BEST_week/);
    assert.match(result, /YOUTUBE_REC/);
    assert.doesNotMatch(result, /BEST_month/);
});

test('handleToday appends monthly best records on KST first day of month', async () => {
    const bestCalls = [];
    const { handleToday } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'today.js'),
        {
            '../modules/appFirebase': {
                getGalleryByDate: async () => []
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasSleep: () => false,
                hasGratitude: () => false,
                hasMeditation: () => false,
                isActiveLog: () => true,
                getKstDateStr: () => '2026-07-01'
            },
            './bestRecords': {
                handleBestRecords: async (period, options) => {
                    assert.equal(options.brief, true);
                    bestCalls.push(period);
                    return `BEST_${period}`;
                }
            },
            './games': { todaysGameLines: async () => 'GAME' },
            './youtubeRecommendation': {
                handleYoutubeRecommendation: async () => 'YOUTUBE_REC'
            }
        }
    );

    const result = await handleToday('테스트 사용자', {
        now: new Date('2026-07-01T22:30:00+09:00')
    });

    assert.deepEqual(bestCalls, ['month']);
    assert.match(result, /BEST_month/);
    assert.match(result, /YOUTUBE_REC/);
    assert.doesNotMatch(result, /BEST_week/);
});

test('handleToday appends both weekly and monthly best records when KST date is Monday and the first', async () => {
    const bestCalls = [];
    const { handleToday } = loadWithMocks(
        path.join(__dirname, '..', 'commands', 'today.js'),
        {
            '../modules/appFirebase': {
                getGalleryByDate: async () => []
            },
            '../modules/statsHelpers': {
                hasDiet: () => false,
                hasExercise: () => false,
                hasSleep: () => false,
                hasGratitude: () => false,
                hasMeditation: () => false,
                isActiveLog: () => true,
                getKstDateStr: () => '2026-06-01'
            },
            './bestRecords': {
                handleBestRecords: async (period) => {
                    bestCalls.push(period);
                    return `BEST_${period}`;
                }
            },
            './games': { todaysGameLines: async () => 'GAME' },
            './youtubeRecommendation': {
                handleYoutubeRecommendation: async () => 'YOUTUBE_REC'
            }
        }
    );

    const result = await handleToday('테스트 사용자', {
        now: new Date('2026-06-01T22:30:00+09:00')
    });

    assert.deepEqual(bestCalls, ['week', 'month']);
    assert.match(result, /GAME\n\n[^]+\n\nBEST_week\n\nBEST_month\n\nYOUTUBE_REC/);
});
