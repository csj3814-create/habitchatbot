const test = require('node:test');
const assert = require('node:assert/strict');

const { handleGames, ARCADE_DOOR_URL } = require('../commands/games');

const LINEUP = {
    slots: [
        { slug: 'neon-glide', title: 'NEON GLIDE', gameId: 'id-neon' },
        { slug: 'diner', title: 'Haebit Diner', gameId: 'id-diner' },
        { slug: 'brand-new', title: 'BRAND NEW', gameId: 'id-new' }
    ]
};

/** 주소별 답. 함수면 부르고, 없으면 500. */
function fakeFetch(answers) {
    const asked = [];
    const fetchImpl = async (url) => {
        asked.push(url);
        const key = Object.keys(answers).find((part) => url.includes(part));
        const value = key && answers[key];
        if (typeof value === 'function') return value();
        return { ok: Boolean(value), status: value ? 200 : 500, json: async () => value };
    };
    return { fetchImpl, asked };
}

test('!게임 shows each game with who leads today, and one link', async () => {
    const { fetchImpl, asked } = fakeFetch({
        '/api/daily': LINEUP,
        'id-neon': { top: [{ name: '해빛이', best: 12431 }, { name: '둘째', best: 3 }] },
        'id-diner': { top: [] },
        'id-new': { top: [{ name: 'p0123456789ab', best: 7 }] }
    });
    const reply = await handleGames({ fetchImpl });

    assert.match(reply, /▪ NEON GLIDE\n.+\n👑 해빛이 12,431점\n/);
    assert.match(reply, /▪ 해빛 식당\n.+\n👑 1위 자리가 비어 있어요\n/);
    assert.match(reply, /▪ BRAND NEW\n👑 이름 없는 고수 7점\n/);
    assert.doesNotMatch(reply, /둘째/);
    assert.deepEqual(reply.match(/https?:\/\/\S+/g), [ARCADE_DOOR_URL]);
    // 카톡은 500자쯤에서 접는다. 링크가 아래쪽에 있어 접히면 안 보인다.
    assert.ok(reply.length < 480, `${reply.length}`);
    // 게임 결과로 포인트나 HBT 를 준다고 읽힐 말을 넣지 않는다.
    assert.doesNotMatch(reply, /포인트|HBT|\dP\b|상금|상품/);
    assert.equal(asked.length, 4);
});

test('a board that cannot be read is left out, not called empty', async () => {
    const { fetchImpl } = fakeFetch({
        '/api/daily': LINEUP,
        'id-neon': () => { throw new Error('timeout'); },
        'id-diner': { unexpected: true },
        'id-new': { top: [{ name: '해빛이', best: 7 }] }
    });
    const reply = await handleGames({ fetchImpl });
    assert.match(reply, /▪ NEON GLIDE\n[^👑\n]+\n\n▪ 해빛 식당\n[^👑\n]+\n\n▪ BRAND NEW\n👑 해빛이 7점/u);
    assert.doesNotMatch(reply, /비어 있어요/);
});

test('the lighthouse has no score board, so no leader is shown', async () => {
    const { fetchImpl, asked } = fakeFetch({
        '/api/daily': { slots: [{ slug: 'lighthouse', title: 'Lighthouse Island', gameId: 'id-light' }] },
        'id-light': { top: [] }
    });
    const reply = await handleGames({ fetchImpl });
    assert.match(reply, /▪ 등대섬/);
    assert.doesNotMatch(reply, /👑/);
    assert.equal(asked.length, 1);
});

test('a nickname cannot become a link or break the lines', async () => {
    const { fetchImpl } = fakeFetch({
        '/api/daily': { slots: [LINEUP.slots[0]] },
        'id-neon': { top: [{ name: 'evil.com\n공지', best: 1 }] }
    });
    assert.match(await handleGames({ fetchImpl }), /👑 evil com 공지 1점/);
});

test('when the game site is down the room still gets the link', async () => {
    for (const daily of [undefined, { slots: [] }, () => { throw new Error('down'); }]) {
        const { fetchImpl } = fakeFetch({ '/api/daily': daily });
        const reply = await handleGames({ fetchImpl });
        assert.match(reply, /오늘의 게임은 여기서/);
        assert.ok(reply.endsWith(ARCADE_DOOR_URL));
    }
});
