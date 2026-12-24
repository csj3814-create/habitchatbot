// 사용 횟수에는 정해진 이름과 숫자만 남는다. 대화명·본문·연결 코드는 들어가지 않고, 세지 못해도 답은 간다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const admin = require('firebase-admin');
const { createMessengerbotRouter, resolveCommandName } = require('../routes/messengerbot');
const { countBotEvent } = require('../modules/botMetrics');
const { handleCommandList } = require('../commands/guide');
const { summarizeUsage, formatUsage } = require('../scripts/kpi');
const { getKstDateStr } = require('../modules/statsHelpers');

const FREE_QUESTION = '자유질문';

/** admin.database() 를 가짜로 바꾸고, 적힌 [경로, 값] 을 돌려준다. */
async function withFakeDatabase(set, run) {
    const original = Object.getOwnPropertyDescriptor(admin, 'database');
    const writes = [];
    const database = () => ({
        ref: (refPath) => ({
            set: (value) => {
                writes.push([refPath, value]);
                return set();
            },
            once: async () => ({ val: () => null })
        })
    });
    database.ServerValue = { increment: (by) => ({ increment: by }) };
    Object.defineProperty(admin, 'database', { value: database, configurable: true });
    try {
        await run();
    } finally {
        if (original) Object.defineProperty(admin, 'database', original);
        else delete admin.database;
    }
    return writes;
}

/** 키 확인을 뺀 라우터의 마지막 처리기를 바로 부른다. */
async function send(msg, sender = '홍길동') {
    const router = createMessengerbotRouter({
        getChatSession: () => ({ sendMessage: async () => ({ response: { text: () => '답' } }) })
    });
    const handler = router.stack[0].route.stack.at(-1).handle;
    let body;
    await handler({ body: { msg, sender } }, {
        json(value) { body = value; return this; },
        status() { return this; }
    });
    return body;
}

test('every command the route answers has a name to count', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'messengerbot.js'), 'utf8');
    const routed = [...source.matchAll(/command === '([^']+)'/g)].map((match) => match[1]);
    assert.ok(routed.length > 30);

    const listed = [...(await handleCommandList()).split('궁금한 것은')[0].matchAll(/!(\S+)/g)].map((match) => match[1].toLowerCase());
    for (const command of [...routed, ...listed, '토큰', '지난주순위', '지난달']) {
        assert.notEqual(resolveCommandName(command), FREE_QUESTION, command);
    }
});

test('what a member types never becomes a name', () => {
    assert.equal(resolveCommandName('연결 abcd1234'), '연결');
    assert.equal(resolveCommandName('연결 해제'), '연결해제');
    assert.equal(resolveCommandName('게임 식당'), '게임');
    assert.equal(resolveCommandName('게임 중독이 걱정돼요'), FREE_QUESTION);
    assert.equal(resolveCommandName('친구 abc123'), '친구');
    assert.equal(resolveCommandName('지난주베스트'), '지난주베스트');
    assert.equal(resolveCommandName('요즘 잠이 안 와요'), FREE_QUESTION);
    assert.equal(resolveCommandName('constructor'), FREE_QUESTION);
    assert.equal(resolveCommandName(''), FREE_QUESTION);
});

test('a command adds one to the day, and the scheduled notice is counted apart', async () => {
    const writes = await withFakeDatabase(async () => {}, async () => {
        assert.ok((await send('!안내')).reply);
        await send('!안내', '오픈채팅봇');
        await send('!홍길동인데 혈당이 높아요');
    });
    const day = `bot_metrics/${getKstDateStr()}`;
    assert.deepEqual(writes, [
        [`${day}/commands/안내`, { increment: 1 }],
        [`${day}/scheduled/안내`, { increment: 1 }],
        [`${day}/commands/${FREE_QUESTION}`, { increment: 1 }]
    ]);
});

test('a failed or stuck count does not hold back the answer', async () => {
    await withFakeDatabase(async () => { throw new Error('denied'); }, async () => {
        assert.ok((await send('!안내')).reply);
        await countBotEvent('commands', '안내');
    });
    await withFakeDatabase(() => new Promise(() => {}), async () => {
        assert.ok((await send('!안내')).reply);
    });
    // firebase 가 준비되지 않아 admin.database() 가 바로 던져도 같다.
    await countBotEvent('commands', '안내');
});

test('the usage report adds up the days', () => {
    const usage = summarizeUsage({
        '2026-12-16': { commands: { 내습관: 2, 자유질문: 5 }, scheduled: { 오늘: 1 } },
        '2026-12-17': { commands: { 내습관: 1 }, links: { ok: 2, expired: 1 } }
    });
    assert.equal(formatUsage(usage), [
        '명령 사용(횟수가 있는 2일): 8번 (자유질문 5, 내습관 3)',
        '예약 알림: 1번 (오늘 1)',
        '연결 코드 결과: ok 2, expired 1'
    ].join('\n'));
    assert.match(formatUsage(summarizeUsage(null)), /0일\): 0번 \(없음\)/);
});
