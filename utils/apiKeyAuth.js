/**
 * MessengerBot endpoint API key middleware.
 * 키는 `x-api-key` 헤더로만 받는다. 주소에 넣은 키는 서버와 중간 서버의 접속 기록에 남는다.
 */

const crypto = require('node:crypto');

function getProvidedApiKey(req) {
    const headerKey = req.headers['x-api-key'];
    return typeof headerKey === 'string' ? headerKey.trim() : '';
}

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

// 서버에 키가 있고 요청이 같은 키를 들고 왔을 때만 true. 서버 키가 비어 있으면 언제나 false.
// IP 제한에서 폰 요청을 뺄 때도 이 판단을 쓴다(utils/apiLimiter.js).
function hasValidApiKey(req) {
    const secret = process.env.MESSENGER_API_KEY;
    const provided = getProvidedApiKey(req);
    if (!secret || !provided) return false;
    // 몇 글자가 맞았는지 응답 시간으로 새지 않게 비교한다. timingSafeEqual 은 길이가 다르면 오류를 내므로
    // 길이가 늘 같은 해시끼리 견준다.
    return crypto.timingSafeEqual(sha256(provided), sha256(secret));
}

function apiKeyAuth(req, res, next) {
    if (!process.env.MESSENGER_API_KEY) {
        console.error('[Auth] MESSENGER_API_KEY is not configured. Rejecting request.');
        return res.status(503).json({ error: 'Server authentication is not configured.' });
    }

    if (!hasValidApiKey(req)) {
        console.warn(`[Auth] Invalid API key attempt from IP: ${req.ip}`);
        return res.status(401).json({ error: 'Authentication failed: invalid API key.' });
    }

    next();
}

module.exports = { apiKeyAuth, hasValidApiKey };
