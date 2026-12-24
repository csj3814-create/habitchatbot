/**
 * !게임 — 게임 사이트(game.habitschool.kr)의 오늘의 게임과 게임마다 지금 1위.
 *
 * 방의 예약 알림으로 올리는 것이 주된 쓰임이다. 회원이 명령을 직접 치는 일은 드물다
 * (2026-12-18~24 직접 친 명령 1번, 예약 !오늘 6번).
 *
 * 순위표와 라인업은 로그인 없이 누구나 보는 공개 주소에서 읽고, 회원 정보는 보내지 않는다.
 * 게임으로 포인트나 HBT 를 주지 않는다. HBT 는 사고팔 수 있어 게임 결과를 돈으로 바꾸는 길이 된다
 * (앱 js/game-card.js, 게임 사이트 docs/design.md 18절). 문구에도 보상 얘기를 넣지 않는다.
 */

const ARCADE_URL = 'https://game.habitschool.kr';
// 해빛스쿨 회원용 입구. lang=ko 를 붙여야 카톡 미리보기가 한국어로 나온다.
const ARCADE_DOOR_URL = `${ARCADE_URL}/hs?lang=ko`;
const REQUEST_TIMEOUT_MS = 8000;

// 게임 사이트 lib/game-art.ts 의 한국어 이름과 한 줄 설명을 줄인 것. 여기 없는 새 게임은 사이트가 주는 이름만 쓴다.
const GAMES = {
    'neon-glide': { hook: '누르면 오르고, 떼면 내려가요' },
    latchline: { hook: '줄을 걸고 버티다 딱 맞는 순간에 놓아요' },
    wirebell: { hook: '줄을 튕기며 날면 비행이 노래가 돼요' },
    diner: { title: '해빛 식당', hook: '점심 러시를 버티며 손님상을 차려요' },
    lighthouse: { title: '등대섬', hook: '마지막 등대를 밝히고 섬을 키워요' },
    garden: { title: '해빛 정원', hook: '달리며 씨앗을 모아 정원을 키워요' }
};

async function getJson(fetchImpl, path) {
    const response = await fetchImpl(`${ARCADE_URL}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

/** 순위표 이름. 닉네임을 정하지 않은 사람은 자동 이름(p + 16진수 12자)이라 그대로 쓰지 않는다. */
function displayName(name) {
    const text = String(name || '').replace(/\s+/g, ' ').trim();
    if (!text || /^p[0-9a-f]{12}$/.test(text)) return '이름 없는 고수';
    // 점이 있으면 카톡이 링크로 만들 수 있다(예: abc.com).
    return text.replace(/\./g, ' ').slice(0, 20);
}

/** 그 게임의 오늘 1위 줄. 순위표를 못 읽으면 빈 글이다 — 「아직 비어 있다」고 틀리게 말하지 않는다. */
async function leaderLine(fetchImpl, gameId) {
    try {
        const board = await getJson(fetchImpl, `/api/leaderboard?gameId=${encodeURIComponent(gameId)}&board=today`);
        const first = board.top[0];
        if (!first) return '👑 1위 자리가 비어 있어요';
        return `👑 ${displayName(first.name)} ${Number(first.best).toLocaleString('ko-KR')}점`;
    } catch (error) {
        console.warn('[Games] Leaderboard failed:', error.message);
        return '';
    }
}

async function handleGames({ fetchImpl = fetch } = {}) {
    let slots;
    try {
        ({ slots } = await getJson(fetchImpl, '/api/daily'));
        if (!Array.isArray(slots) || slots.length === 0) throw new Error('no games today');
    } catch (error) {
        console.warn('[Games] Lineup failed:', error.message);
        return `🎮 해빛 게임\n\n오늘의 게임은 여기서 바로 할 수 있어요\n${ARCADE_DOOR_URL}`;
    }

    const blocks = await Promise.all(slots.map(async ({ slug, title, gameId }) => {
        const game = Object.hasOwn(GAMES, slug) ? GAMES[slug] : {};
        // 등대섬은 점수로 겨루지 않아 오늘의 순위표가 늘 비어 있다(게임 사이트 docs/design.md 45절).
        const leader = slug === 'lighthouse' ? '' : await leaderLine(fetchImpl, gameId);
        return [`▪ ${game.title || title}`, game.hook, leader].filter(Boolean).join('\n');
    }));

    return `🎮 오늘의 해빛 게임
모두 똑같은 판으로 겨뤄요

${blocks.join('\n\n')}

한 판 하기 (로그인 없이도 돼요)
${ARCADE_DOOR_URL}

구글로 로그인하면 순위에 올라요.
새 판은 매일 아침 9시에 열려요.`;
}

module.exports = { handleGames, ARCADE_DOOR_URL };
