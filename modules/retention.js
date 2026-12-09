/**
 * Retention enforcement for chat-derived data.
 *
 * The published privacy policy promises that MessengerBot data belonging to
 * someone who never linked an app account is deleted after 30 days. Writing that
 * promise down without running the deletion would itself be the violation, so
 * this job exists to make it true.
 *
 * Scope is deliberately narrow:
 *   - only Realtime DB keys under `users/` prefixed `messengerbot:`
 *   - only keys with no entry in `user_mappings` (i.e. never linked)
 *   - plus expired connect tokens, which are otherwise only cleaned lazily on
 *     read and therefore linger forever if nobody opens them
 *   - 앱에서 탈퇴(Auth 계정 삭제)한 회원의 user_mappings·haebit_share_tokens
 *     (purgeDeletedAccountLinks, 앱 방침 6-가)
 */

const MESSENGERBOT_KEY_PREFIX = 'messengerbot:';

// Both hold short-lived tokens keyed by `expiresAt`. `share_card_tokens` is left
// over from the server-rendered share card, which `!공유` no longer uses; nothing
// creates new ones, so this sweep drains what remains.
const EXPIRING_TOKEN_PATHS = ['chatbot_connect_tokens', 'share_card_tokens'];

// 앱 Auth getUsers 한 번에 물을 수 있는 최대 uid 수(firebase-admin 제한).
const AUTH_LOOKUP_BATCH_SIZE = 100;
// 없는 계정이 이 건수를 넘고 조회한 uid 의 이 비율도 넘으면 지우지 않는다.
// 건수는 RETENTION_MAX_DELETED_ACCOUNTS 로 바꿀 수 있다(실제 탈퇴가 몰려 멈췄을 때 확인 후 한 번 올린다).
const DEFAULT_MAX_DELETED_ACCOUNTS = 3;
const MAX_MISSING_RATIO = 0.2;

// 0 이상의 정수만 받는다. 잘못된 값이면 기본값으로 둔다(멈춤 기준이 사라져 한꺼번에 지우는 일이 없게).
function toMaxDeletedAccounts(value) {
    return Number.isInteger(value) && value >= 0 ? value : DEFAULT_MAX_DELETED_ACCOUNTS;
}

function toTimestampMs(value) {
    if (!value) {
        return NaN;
    }

    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? NaN : parsed;
}

/**
 * Newest activity for one chat-record node, or NaN when it cannot be determined.
 * An unreadable/empty node is treated as having no activity, which makes it
 * eligible for deletion rather than immortal.
 */
function latestRecordTimestamp(userNode) {
    const records = userNode?.records;

    if (!records || typeof records !== 'object') {
        return NaN;
    }

    let newest = NaN;

    for (const record of Object.values(records)) {
        const stamp = toTimestampMs(record?.timestamp);
        if (!Number.isNaN(stamp) && (Number.isNaN(newest) || stamp > newest)) {
            newest = stamp;
        }
    }

    return newest;
}

function isExpiredForRetention(newestMs, cutoffMs) {
    // No usable timestamp at all -> nothing proves it is recent, so purge it.
    return Number.isNaN(newestMs) || newestMs < cutoffMs;
}

async function purgeUnlinkedChatData(db, { retentionDays = 30, now = Date.now() } = {}) {
    const cutoffMs = now - retentionDays * 24 * 60 * 60 * 1000;
    const summary = { scanned: 0, deletedUsers: 0, deletedTokens: 0 };

    const [usersSnapshot, mappingsSnapshot] = await Promise.all([
        db.ref('users').once('value'),
        db.ref('user_mappings').once('value')
    ]);

    const users = usersSnapshot.val() || {};
    const mappings = mappingsSnapshot.val() || {};

    for (const [key, node] of Object.entries(users)) {
        if (!key.startsWith(MESSENGERBOT_KEY_PREFIX)) {
            continue;
        }

        summary.scanned += 1;

        // Linked members are out of scope: the policy covers people who never
        // completed a link.
        if (mappings[key]) {
            continue;
        }

        if (!isExpiredForRetention(latestRecordTimestamp(node), cutoffMs)) {
            continue;
        }

        await db.ref(`users/${key}`).remove();
        summary.deletedUsers += 1;
    }

    for (const tokenPath of EXPIRING_TOKEN_PATHS) {
        const tokensSnapshot = await db.ref(tokenPath).once('value');
        const tokens = tokensSnapshot.val() || {};

        for (const [token, data] of Object.entries(tokens)) {
            const expiresAtMs = toTimestampMs(data?.expiresAt);

            if (!Number.isNaN(expiresAtMs) && expiresAtMs >= now) {
                continue;
            }

            await db.ref(`${tokenPath}/${token}`).remove();
            summary.deletedTokens += 1;
        }
    }

    return summary;
}

// 앱 Auth 가 받는 uid(1~128자 문자열)만 쓴다. 맞지 않는 값 하나 때문에 조회 전체가 실패하지 않게,
// 그런 항목은 묻지도 지우지도 않는다.
function readGoogleUid(node) {
    const uid = node?.googleUid;
    return typeof uid === 'string' && uid.length > 0 && uid.length <= 128 ? uid : '';
}

/**
 * 앱에서 탈퇴한 회원의 챗봇 연결 정보(user_mappings)와 공유 링크(haebit_share_tokens)를 지운다.
 *
 * 앱 방침 6-가는 탈퇴하면 '카카오톡 단체 채팅방 연결 정보'를 지운다고 하지만, 앱의 탈퇴 처리는
 * 이 봇의 RTDB 를 건드리지 않는다. 그래서 여기서 앱 Auth 에 계정이 없는 uid 의 것을 지운다.
 * users 문서가 아니라 Auth 로 판단한다: 30일 보관 중인 회원은 Auth 계정이 남아 있고 마지막에 지워진다.
 *
 * 멈춤(fail closed):
 *   - 모든 uid 를 조회한 뒤에만 지운다. getUsers 가 한 번이라도 실패하면 예외가 그대로 나가고 아무것도 지우지 않는다.
 *   - 없는 계정이 maxDeletedAccounts(기본 3)건을 넘고 조회한 uid 의 20%도 넘으면 지우지 않는다
 *     (자격 증명이 다른 프로젝트를 가리키는 등. 실제 탈퇴가 몰려도 멈춘다).
 *
 * @param {object} db Realtime DB (`ref(path).once('value')`, `ref(path).remove()`)
 * @param {object} options
 * @param {(identifiers: {uid: string}[]) => Promise<{notFound: {uid: string}[]}>} options.getUsers 앱 Auth getUsers
 * @param {number} [options.maxDeletedAccounts] 멈춤 기준 건수(기본 3)
 */
async function purgeDeletedAccountLinks(db, { getUsers, maxDeletedAccounts = DEFAULT_MAX_DELETED_ACCOUNTS }) {
    const maxMissing = toMaxDeletedAccounts(maxDeletedAccounts);
    const summary = { queried: 0, notFound: 0, deletedMappings: 0, deletedShareTokens: 0, stopped: false };

    const [mappingsSnapshot, shareTokensSnapshot] = await Promise.all([
        db.ref('user_mappings').once('value'),
        db.ref('haebit_share_tokens').once('value')
    ]);

    const mappings = mappingsSnapshot.val() || {};
    const shareTokens = shareTokensSnapshot.val() || {};

    const uids = [...new Set(
        [...Object.values(mappings), ...Object.values(shareTokens)].map(readGoogleUid).filter(Boolean)
    )];
    summary.queried = uids.length;

    const missing = new Set();

    for (let start = 0; start < uids.length; start += AUTH_LOOKUP_BATCH_SIZE) {
        const batch = uids.slice(start, start + AUTH_LOOKUP_BATCH_SIZE);
        const result = await getUsers(batch.map((uid) => ({ uid })));

        for (const identifier of result?.notFound || []) {
            if (batch.includes(identifier?.uid)) {
                missing.add(identifier.uid);
            }
        }
    }

    summary.notFound = missing.size;

    if (missing.size > maxMissing && missing.size > uids.length * MAX_MISSING_RATIO) {
        summary.stopped = true;
        return summary;
    }

    for (const [key, mapping] of Object.entries(mappings)) {
        const uid = readGoogleUid(mapping);
        if (!missing.has(uid)) {
            continue;
        }

        // 조회하는 동안 이 키가 새 계정으로 다시 연결됐을 수 있다. 지우기 직전에 다시 읽어 같은 uid 일 때만 지운다.
        const currentSnapshot = await db.ref(`user_mappings/${key}`).once('value');
        if (readGoogleUid(currentSnapshot.val()) !== uid) {
            continue;
        }

        await db.ref(`user_mappings/${key}`).remove();
        summary.deletedMappings += 1;
    }

    for (const [token, data] of Object.entries(shareTokens)) {
        if (missing.has(readGoogleUid(data))) {
            await db.ref(`haebit_share_tokens/${token}`).remove();
            summary.deletedShareTokens += 1;
        }
    }

    return summary;
}

/**
 * Wraps the purge so a scheduled caller cannot stack overlapping runs and never
 * crashes the process on a transient database error.
 *
 * `getAppAuth` 는 앱 프로젝트의 Firebase Auth(없으면 null)를 돌려준다. 없으면 탈퇴 회원 정리를 건너뛴다.
 * 두 정리는 따로 실패한다: 한쪽이 실패해도 다른 쪽은 돈다.
 * `maxDeletedAccounts` 는 탈퇴 회원 정리의 멈춤 기준 건수다(config.RETENTION_MAX_DELETED_ACCOUNTS).
 */
function createRetentionRunner(db, { retentionDays = 30, getAppAuth = null, maxDeletedAccounts = DEFAULT_MAX_DELETED_ACCOUNTS } = {}) {
    const maxMissing = toMaxDeletedAccounts(maxDeletedAccounts);
    let running = false;

    async function runUnlinkedPurge() {
        try {
            const summary = await purgeUnlinkedChatData(db, { retentionDays });
            // Counts only. Never log the nicknames themselves.
            console.log(
                `[Retention] Scanned ${summary.scanned} unlinked-eligible nodes, ` +
                `deleted ${summary.deletedUsers} chat records and ${summary.deletedTokens} expired connect tokens.`
            );
            return summary;
        } catch (error) {
            console.error('[Retention] Purge failed:', error.message);
            return null;
        }
    }

    // 로그는 건수만 남긴다(uid·이메일·대화명·토큰을 남기지 않는다).
    async function runDeletedAccountPurge() {
        try {
            const appAuth = getAppAuth ? getAppAuth() : null;
            if (!appAuth) {
                console.warn('[Retention] App Firebase is not configured; skipped deleted-account link cleanup.');
                return;
            }

            const summary = await purgeDeletedAccountLinks(db, {
                getUsers: (identifiers) => appAuth.getUsers(identifiers),
                maxDeletedAccounts: maxMissing
            });

            if (summary.stopped) {
                // 멈춘 실행은 아무것도 지우지 않고 건수만 남긴다. 두 원인 중 어느 쪽인지 사람이 확인해야 한다.
                console.warn(
                    `[Retention] ${summary.notFound} of ${summary.queried} linked app accounts were not found ` +
                    `(more than ${maxMissing} and ${MAX_MISSING_RATIO * 100}%). Deleted nothing. ` +
                    'Either that many members really deleted their app accounts, or the app credentials ' +
                    'point at another Firebase project. After checking, set RETENTION_MAX_DELETED_ACCOUNTS ' +
                    `to ${summary.notFound} for one run, then set it back.`
                );
                return;
            }

            console.log(
                `[Retention] Checked ${summary.queried} linked app accounts, ${summary.notFound} deleted from the app; ` +
                `removed ${summary.deletedMappings} chat links and ${summary.deletedShareTokens} share tokens.`
            );
        } catch (error) {
            console.error('[Retention] Deleted-account link cleanup failed:', error.message);
        }
    }

    return async function runRetention() {
        if (running) {
            console.log('[Retention] Previous run still in progress; skipping.');
            return null;
        }

        running = true;

        try {
            const summary = await runUnlinkedPurge();
            await runDeletedAccountPurge();
            return summary;
        } finally {
            running = false;
        }
    };
}

module.exports = {
    purgeUnlinkedChatData,
    purgeDeletedAccountLinks,
    createRetentionRunner,
    latestRecordTimestamp,
    isExpiredForRetention,
    MESSENGERBOT_KEY_PREFIX
};
