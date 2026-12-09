/**
 * /api/ 전체에 거는 IP 기준 분당 제한(config.RATE_LIMIT_MAX).
 *
 * 단톡방 요청은 폰 한 대(MessengerBot R)의 IP로 모두 들어와, 방 전체가 이 한도를 나눠 썼다.
 * 그래서 키가 맞는 /api/messengerbot 요청은 여기서 빼고 routes/messengerbot.js 에서 보낸 사람별로 센다.
 * 키가 없거나 틀린 요청, 다른 경로는 그대로 IP 제한을 받는다.
 */

const rateLimit = require('express-rate-limit');
const { hasValidApiKey } = require('./apiKeyAuth');

const MESSENGERBOT_PATH = '/api/messengerbot';

function isKeyedMessengerbotRequest(req) {
    // app.use('/api/', ...) 아래에서 baseUrl 은 '/api', path 는 '/messengerbot' 이다.
    // 대소문자나 끝 슬래시가 다른 주소는 빼 주지 않는다(폰은 정확한 주소만 쓴다).
    return `${req.baseUrl}${req.path}` === MESSENGERBOT_PATH && hasValidApiKey(req);
}

function createApiLimiter({ max, windowMs = 60 * 1000 }) {
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        skip: isKeyedMessengerbotRequest,
        message: {
            version: '2.0',
            template: {
                outputs: [{ simpleText: { text: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } }]
            }
        }
    });
}

module.exports = { createApiLimiter };
