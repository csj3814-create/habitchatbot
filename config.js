/**
 * Centralized server configuration.
 */

module.exports = {
    PORT: process.env.PORT || 3000,
    // gemini-2.5-flash 는 2026-12-01 종료 후 이 모델로 자동 전환되고 있었다(2026-12-04 modelVersion 확인).
    // 바꿀 때는 tasks/gemini-model-checklist.md 를 돌린다.
    GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    SESSION_TTL_MS: parseInt(process.env.SESSION_TTL_MS, 10) || 1000 * 60 * 60 * 2,
    // 코치 대화에서 기억하는 질문·답 쌍의 수. 넘으면 오래된 것부터 잊는다.
    CHAT_HISTORY_MAX_TURNS: parseInt(process.env.CHAT_HISTORY_MAX_TURNS, 10) || 10,
    SELF_PING_INTERVAL_MS: parseInt(process.env.SELF_PING_INTERVAL_MS, 10) || 10 * 60 * 1000,
    SELF_PING_SLEEP_START_HOUR_KST:
        parseInt(process.env.SELF_PING_SLEEP_START_HOUR_KST, 10) || 1,
    SELF_PING_SLEEP_END_HOUR_KST:
        parseInt(process.env.SELF_PING_SLEEP_END_HOUR_KST, 10) || 7,
    RENDER_URL: process.env.RENDER_URL || 'https://habitchatbot.onrender.com',
    KAKAO_CHANNEL_URL: process.env.KAKAO_CHANNEL_URL || 'https://pf.kakao.com/_QDZZX',
    KAKAO_CHANNEL_CHAT_URL: process.env.KAKAO_CHANNEL_CHAT_URL || 'https://pf.kakao.com/_QDZZX/chat',
    // 카카오 1:1 채널의 봇 ID. 비어 있으면 /api/chat 을 열지 않는다(index.js). 있으면 bot.id 가 다른 요청은 403.
    KAKAO_BOT_ID: (process.env.KAKAO_BOT_ID || '').trim(),
    RATE_LIMIT_MAX: parseInt(process.env.RATE_LIMIT_MAX, 10) || 30,
    // 단톡방(/api/messengerbot) 보낸 사람 한 명이 1분에 받을 수 있는 답 수. 넘으면 한 번만 안내하고 조용히 둔다.
    SENDER_RATE_LIMIT_MAX: parseInt(process.env.SENDER_RATE_LIMIT_MAX, 10) || 10,
    // 키가 맞는 /api/messengerbot 요청 전체의 분당 상한. 방 인원(약 270명)이 1분에 한 번씩 다 불러도 넘지 않게 잡았다.
    MESSENGERBOT_KEYED_RATE_MAX: parseInt(process.env.MESSENGERBOT_KEYED_RATE_MAX, 10) || 300,
    DAILY_YOUTUBE_RECOMMENDATION_ENABLED:
        process.env.DAILY_YOUTUBE_RECOMMENDATION_ENABLED !== 'false',
    DAILY_YOUTUBE_PLAYLIST_ID:
        process.env.DAILY_YOUTUBE_PLAYLIST_ID || 'PLdVWJNYK0Cg8',
    // Privacy policy: unlinked MessengerBot chat data is deleted after 30 days.
    RETENTION_DAYS: (() => {
        const parsed = parseInt(process.env.RETENTION_DAYS, 10);
        return Number.isNaN(parsed) ? 30 : parsed;
    })(),
    RETENTION_PURGE_ENABLED: process.env.RETENTION_PURGE_ENABLED !== 'false',
    RETENTION_INTERVAL_MS: parseInt(process.env.RETENTION_INTERVAL_MS, 10) || 24 * 60 * 60 * 1000,
    // 탈퇴 회원 연결 정보 정리는 앱 Auth 에 없는 계정이 이 건수를 넘고 20%도 넘으면 멈춘다.
    // 실제 탈퇴가 몰려 멈췄을 때 확인한 뒤 한 번만 올리고 되돌린다(README 참고).
    RETENTION_MAX_DELETED_ACCOUNTS: (() => {
        const parsed = parseInt(process.env.RETENTION_MAX_DELETED_ACCOUNTS, 10);
        return Number.isNaN(parsed) || parsed < 0 ? 3 : parsed;
    })(),
    FIREBASE_DB_URL:
        process.env.FIREBASE_DB_URL ||
        'https://habitchatbot-default-rtdb.asia-southeast1.firebasedatabase.app/'
};
