/**
 * MessengerBot endpoint API key middleware.
 * Accepts either the `x-api-key` header or `apiKey`/`key` query params.
 */

function getProvidedApiKey(req) {
    const headerKey = req.headers['x-api-key'];
    if (typeof headerKey === 'string' && headerKey.trim()) {
        return headerKey.trim();
    }

    const queryKey = req.query?.apiKey || req.query?.key;
    if (typeof queryKey === 'string' && queryKey.trim()) {
        return queryKey.trim();
    }

    return '';
}

// 서버에 키가 있고 요청이 같은 키를 들고 왔을 때만 true. 서버 키가 비어 있으면 언제나 false.
// IP 제한에서 폰 요청을 뺄 때도 이 판단을 쓴다(utils/apiLimiter.js).
function hasValidApiKey(req) {
    const secret = process.env.MESSENGER_API_KEY;
    return Boolean(secret) && getProvidedApiKey(req) === secret;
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
