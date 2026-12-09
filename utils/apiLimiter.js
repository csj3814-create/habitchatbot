/**
 * /api/ 전체에 거는 분당 제한.
 *
 * 단톡방 요청은 폰 한 대(MessengerBot R)의 IP로 모두 들어와, 방 전체가 IP 한도(config.RATE_LIMIT_MAX)를 나눠 썼다.
 * 그래서 키가 맞는 /api/messengerbot 요청은 IP 제한에서 빼고 routes/messengerbot.js 에서 보낸 사람별로 센다.
 * 보낸 사람은 요청 본문 값이라 키를 아는 사람은 마음대로 바꿔 보낼 수 있다. 그래서 키가 맞는 요청 전체에도
 * 넉넉한 상한 하나(config.MESSENGERBOT_KEYED_RATE_MAX)를 따로 건다.
 * 키가 없거나 틀린 요청, 다른 경로는 그대로 IP 제한을 받는다.
 */

const rateLimit = require('express-rate-limit');
const config = require('../config');
const { hasValidApiKey } = require('./apiKeyAuth');

const MESSENGERBOT_PATH = '/api/messengerbot';
const LIMIT_MESSAGE = {
    version: '2.0',
    template: {
        outputs: [{ simpleText: { text: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } }]
    }
};

function isKeyedMessengerbotRequest(req) {
    // app.use('/api/', ...) 아래에서 baseUrl 은 '/api', path 는 '/messengerbot' 이다.
    // Express 는 대소문자와 끝 슬래시가 다른 주소('/api/MessengerBot/')도 같은 라우터로 보내므로 여기서도 맞춰 비교한다.
    // 안 그러면 키를 가진 사람이 그런 주소로 IP마다 IP 한도를 더 받아 전체 상한을 넘길 수 있다.
    const path = `${req.baseUrl}${req.path}`.toLowerCase().replace(/\/+$/, '');
    return path === MESSENGERBOT_PATH && hasValidApiKey(req);
}

// app.use 에 그대로 넘기는 미들웨어 배열을 돌려준다. 두 제한은 서로 다른 요청만 세므로 한 요청을 두 번 세지 않는다.
function createApiLimiter({ max, keyedMax = config.MESSENGERBOT_KEYED_RATE_MAX, windowMs = 60 * 1000 }) {
    const common = { windowMs, standardHeaders: true, legacyHeaders: false, message: LIMIT_MESSAGE };

    const ipLimiter = rateLimit({ ...common, max, skip: isKeyedMessengerbotRequest });

    // 키가 맞는 폰 요청은 IP·보낸 사람과 상관없이 모두 한 칸에 센다.
    const keyedLimiter = rateLimit({
        ...common,
        max: keyedMax,
        keyGenerator: () => 'messengerbot-keyed',
        skip: (req) => !isKeyedMessengerbotRequest(req)
    });

    return [ipLimiter, keyedLimiter];
}

module.exports = { createApiLimiter };
