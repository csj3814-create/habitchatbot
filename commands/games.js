/**
 * !게임 — 오늘 방에서 같이 할 게임 하나. 「!게임 식당」처럼 이름을 붙이면 그 게임.
 *
 * 하루에 하나만 골라야 방 사람들이 같은 이야기를 한다. 공개된 우리 게임이 날마다 돌아가며 나온다.
 * 방의 예약 알림으로 올리는 것이 주된 쓰임이다. 회원이 명령을 직접 치는 일은 드물다
 * (2026-12-18~24 직접 친 명령 1번, 예약 !오늘 6번).
 *
 * 게임 목록과 순위표는 로그인 없이 누구나 보는 공개 주소에서 읽고, 회원 정보는 보내지 않는다.
 * 게임으로 포인트나 HBT 를 주지 않는다. HBT 는 사고팔 수 있어 게임 결과를 돈으로 바꾸는 길이 된다
 * (앱 js/game-card.js, 게임 사이트 docs/design.md 18절). 문구에도 보상 얘기를 넣지 않는다.
 */

const ARCADE_URL = 'https://game.habitschool.kr';
const REQUEST_TIMEOUT_MS = 8000;
const DAY_MS = 86400000;

// 우리가 만든 게임만 적는다. 게임 사이트에는 남이 올린 게임도 공개될 수 있어, 여기 없는 게임은 방에 알리지 않는다.
// 새 게임이 나오면 여기에 한 칸을 더한다. title·hook 은 게임 사이트 lib/game-art.ts 와 lib/game-parts.ts 를 줄인 것이고,
// together 는 게임 안에 실제로 있는 단추와 규칙만 적는다(2026-12-25 각 게임 코드로 확인).
// path 는 게임 사이트의 짧은 주소다. 없으면 slug 가 주소다. slug 가 garden 인 놀이는 해빛 정원 안에 있어,
// 정원이 공개된 동안 함께 나온다. 비슷한 게임이 며칠씩 이어지지 않게 섞어 두었다.
// LATCHLINE 은 재미가 떨어져 뺐다(2026-12-24 사용자 결정).
const GAMES = [
    {
        slug: 'sand-giant',
        path: 'sand',
        title: '모래 거인',
        names: ['모래', '거인', 'sand'],
        hook: '모래에 묻힌 청동 거인의 눈, 손, 심장을 차례로 깨워요',
        together: '거인이 눈을 뜨면 「오늘의 90초 발굴」이 열려요. 모두 같은 벽화를 파니 점수로 겨뤄요.'
    },
    {
        slug: 'neon-glide',
        path: 'neon',
        title: 'NEON GLIDE',
        names: ['네온', 'neon'],
        hook: '누르면 오르고 떼면 내려가요. 기둥에 붙을수록 고득점',
        together: '날마다 모두 같은 코스를 날아요. 점수를 방에 올려 겨뤄요.'
    },
    {
        slug: 'garden',
        path: 'flick',
        title: '해빛 알까기',
        names: ['알까기', 'flick'],
        hook: '친구를 뒤로 당겼다 놓아 심술 구름을 풀어 줘요'
    },
    {
        slug: 'lighthouse',
        title: '등대섬',
        names: ['등대', 'lighthouse'],
        hook: '물에 잠긴 세상, 마지막 등대를 밝히고 섬을 키워요',
        together: '섬을 키우면 「폭풍 속 발전기」가 열려요. 그날은 모두 같은 폭풍이라 점수로 겨룰 수 있어요.'
    },
    {
        slug: 'garden',
        path: 'fish',
        title: '해빛 낚시',
        names: ['낚시', 'fish'],
        hook: '그림자 앞에 던지고, 줄다리기로 바다의 주인을 낚아요',
        together: '물때는 날마다 바뀌고 모두에게 같아요. 누가 더 큰 물고기를 낚나 겨뤄요.'
    },
    {
        slug: 'third-sun',
        path: 'sun',
        title: 'THIRDSUN',
        names: ['third', '써드', '서드', '태양'],
        hook: '기지를 짓고 군대를 길러 태양의 빛을 되찾아요',
        together: '구글로 로그인하고 「온라인 대전」에서 「친구 부르기」를 눌러요. 나온 코드를 방에 올리면 1:1로 붙을 수 있어요.'
    },
    {
        slug: 'garden',
        title: '해빛 정원',
        names: ['정원', 'garden'],
        hook: '습관을 기록하고, 씨앗을 모아 하늘 섬 정원을 키워요',
        together: '해빛스쿨과 연결하고 반을 만든 뒤, 초대 코드를 방에 올려요. 서른 명까지 나무 하나를 같이 키워요.'
    },
    {
        slug: 'wirebell',
        title: 'WIREBELL',
        names: ['와이어', 'wire'],
        hook: '줄 사이를 날며 튕기면 비행이 노래가 돼요'
    },
    {
        slug: 'garden',
        path: 'dig',
        title: '해빛 발굴',
        names: ['발굴', '공룡', 'dig'],
        hook: '숫자를 읽어 땅속 뼈를 찾고, 공룡 열 마리를 맞춰요',
        together: '땅 상태는 날마다 바뀌고 모두에게 같아요. 누가 공룡을 더 많이 맞추나 겨뤄요.'
    },
    {
        slug: 'diner',
        title: '해빛 식당',
        names: ['식당', 'diner'],
        hook: '아침에 장 보고, 점심 러시를 버티며 월세를 벌어요',
        together: '하루 장사를 마치면 「오늘의 러시」가 열려요. 모두 같은 손님을 받으니 누가 많이 버나 겨뤄요.'
    },
    {
        slug: 'garden',
        path: 'run',
        title: '해빛 달리기',
        names: ['달리기', 'run'],
        hook: '하늘 섬 길을 달리며 꽃잎과 씨앗을 모아요'
    }
];

async function getJson(fetchImpl, path) {
    const response = await fetchImpl(`${ARCADE_URL}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

/** 지금 공개된 우리 게임. 목록을 못 읽으면 모두 공개된 것으로 보고, 기록 줄만 빠진다. */
async function loadLiveGames(fetchImpl) {
    try {
        // 12 는 이 주소가 한 번에 주는 최대다. 공개 게임이 그보다 많아지면 뒤의 게임이 빠진다.
        const { games } = await getJson(fetchImpl, '/api/recommend?limit=12');
        const idBySlug = new Map(games.map(({ slug, id }) => [slug, id]));
        const live = GAMES.filter(({ slug }) => idBySlug.has(slug)).map((game) => ({ ...game, id: idBySlug.get(game.slug) }));
        if (live.length === 0) throw new Error('none of our games are live');
        return live;
    } catch (error) {
        console.warn('[Games] Game list failed:', error.message);
        return GAMES;
    }
}

/** 순위표 이름. 닉네임을 정하지 않은 사람은 자동 이름(p + 16진수 12자)이라 그대로 쓰지 않는다. */
function displayName(name) {
    const text = String(name || '').replace(/\s+/g, ' ').trim();
    if (!text || /^p[0-9a-f]{12}$/.test(text)) return '이름 없는 고수';
    // 점이 있으면 카톡이 링크로 만들 수 있다(예: abc.com).
    return text.replace(/\./g, ' ').slice(0, 20);
}

/** 1위 줄. 순위표를 못 읽었거나 점수가 없는 게임이면 빈 글이다. */
async function leaderLine(fetchImpl, game) {
    if (!game.id) return '';
    try {
        const board = await getJson(fetchImpl, `/api/leaderboard?gameId=${encodeURIComponent(game.id)}&board=all`);
        const first = board.top[0];
        return first ? `👑 최고 기록 ${displayName(first.name)} ${Number(first.best).toLocaleString('ko-KR')}점` : '';
    } catch (error) {
        console.warn('[Games] Leaderboard failed:', error.message);
        return '';
    }
}

/** 게임으로 바로 가는 짧은 주소. 카톡 미리보기에 그 게임 그림이 한국어로 나온다(게임 사이트 docs/design.md 48절). */
const gameUrl = ({ slug, path = slug }) => `${ARCADE_URL}/${path}`;

const squash = (text) => text.toLowerCase().replace(/\s+/g, '');

/** 「정원 낚시」처럼 둘이 맞으면 정원 안의 그 놀이를 고른다. 「모래 거인 발굴」은 모래 거인이다. */
function findGame(games, wanted) {
    const text = squash(wanted);
    const matches = games.filter(({ names }) => names.some((name) => text.includes(name)));
    return matches.find(({ slug, path }) => slug === matches[0].slug && path) || matches[0];
}

/**
 * 「게임」, 「게임 식당」, 「게임 neon glide」. 「게임 중독이 걱정돼요」, 「게임 말고 달리기 추천해 줘」 같은 질문은
 * 게임 명령이 아니라 코치에게 간다: 여러 낱말이면 게임 이름으로 시작해야 한다.
 */
function isGameCommand(command) {
    if (command === '게임' || command === '오늘의게임') return true;
    if (!command.startsWith('게임 ')) return false;
    const wanted = command.slice(3).trim();
    if (!/\s/.test(wanted)) return true;
    return GAMES.some(({ title, names }) => [title, ...names].some((name) => squash(wanted).startsWith(squash(name))));
}

/** 게임 사이트의 하루와 같이 UTC 0시(한국 아침 9시)에 바뀐다. */
const gameOfTheDay = (games, now) => games[Math.floor(now / DAY_MS) % games.length];

/** 날마다 나가는 !오늘 답에 싣는 짧은 줄. !게임 과 같은 게임이고, 게임 사이트가 답하지 않아도 이름과 주소는 나온다. */
async function todaysGameLines({ fetchImpl = fetch, now = Date.now() } = {}) {
    const game = gameOfTheDay(await loadLiveGames(fetchImpl), now);
    return [`🎮 오늘의 게임: ${game.title}`, await leaderLine(fetchImpl, game), gameUrl(game)].filter(Boolean).join('\n');
}

async function handleGames(wanted = '', { fetchImpl = fetch, now = Date.now() } = {}) {
    const games = await loadLiveGames(fetchImpl);
    const asked = findGame(games, wanted);
    const game = asked || gameOfTheDay(games, now);

    const others = games.filter((other) => other !== game).map(({ title }) => title);

    return [
        wanted && !asked && '그 이름의 게임은 못 찾았어요. 대신 오늘의 게임이에요.\n',
        asked ? `🎮 ${game.title}` : `🎮 오늘 같이 할 게임: ${game.title}`,
        game.hook,
        await leaderLine(fetchImpl, game),
        game.together && `\n🤝 ${game.together}`,
        `\n로그인 없이 바로 시작해요\n${gameUrl(game)}`,
        '\n📸 한 판 마치면 위에 뜨는 「로그인하고 자랑하기」를 눌러 방에 올려 주세요!',
        others.length > 0 && `\n다른 게임: ${others.join(', ')}\n「!게임 ${games.find((other) => other !== game).names[0]}」처럼 치면 알려 드려요.`
    ].filter(Boolean).join('\n');
}

module.exports = { handleGames, todaysGameLines, isGameCommand, GAMES };
