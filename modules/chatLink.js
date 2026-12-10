/**
 * Account linking boundary for chat platforms.
 *
 * MessengerBot gives us a KakaoTalk *display name* as the only identifier for a
 * speaker. That is not a stable account id:
 *
 *   - if a member renames themselves, their link silently stops matching
 *   - if two members pick the same nickname, they collide
 *
 * The link code proves identity at link time, so linking itself is safe. What is
 * not safe is spreading the "nickname is a unique key" assumption across the
 * codebase. Every decision that depends on it lives in this module, so moving to
 * a stable identifier later means changing one boundary.
 */

const { consumeChatbotLinkCode } = require('./appFirebase');
const {
    registerUser,
    getMapping,
    getDisplayName,
    buildIdentityKey,
    findMappingsByGoogleUid,
    removeMappingByKey
} = require('./userMapping');

const LINK_CODE_REGEX = /^[A-Z0-9]{8}$/;

function normalizeLinkCode(value) {
    return String(value || '').trim().toUpperCase();
}

function isLinkCodeShaped(value) {
    return LINK_CODE_REGEX.test(normalizeLinkCode(value));
}

/**
 * Establish a link from a proven app account to the speaker's current nickname.
 *
 * Outcomes:
 *   ok                        new link
 *   ok_moved                  same app account was linked under another nickname
 *   invalid_format            not an 8-char code
 *   nickname_already_linked   this nickname already has an account; refuse rather
 *                             than silently overwrite, and do not spend the code
 *   expired / not_found / unavailable  from the code lookup
 */
async function linkByCode({ user, code, linkSource = 'unknown' }) {
    const displayName = getDisplayName(user);
    const normalizedCode = normalizeLinkCode(code);

    if (!isLinkCodeShaped(normalizedCode)) {
        return { ok: false, reason: 'invalid_format', displayName };
    }

    // Check the nickname first so a mistyped attempt on an already-linked
    // nickname does not burn a still-valid code.
    const existing = await getMapping(user);
    if (existing) {
        return { ok: false, reason: 'nickname_already_linked', displayName };
    }

    const verdict = await consumeChatbotLinkCode(normalizedCode);
    if (!verdict.ok) {
        return { ok: false, reason: verdict.reason, displayName };
    }

    const appUser = verdict.user;
    const targetKey = buildIdentityKey(user);

    // Does this app account already sit under a different nickname? If so the
    // member most likely renamed themselves. The code proved they own the
    // account, so moving the link is correct — but record where it came from
    // instead of leaving a second, stale mapping behind. Only a key on this same
    // platform (or an old platform-less nickname key) can be a rename: the
    // member's Kakao 1:1 link is a separate link and must stay.
    const platform = user?.platform || 'legacy';
    const isOtherPlatform = (mapping) => Boolean(mapping?.platform) && mapping.platform !== 'legacy' && mapping.platform !== platform;
    const priorMappings = await findMappingsByGoogleUid(appUser.uid);
    const staleMappings = priorMappings.filter((entry) => entry.key !== targetKey && !isOtherPlatform(entry.mapping));
    const previousIdentityKey = staleMappings.length > 0 ? staleMappings[0].key : null;

    await registerUser(user, appUser.email || '이메일 정보 없음', appUser.uid, {
        linkSource,
        previousIdentityKey: previousIdentityKey || undefined
    });

    for (const entry of staleMappings) {
        await removeMappingByKey(entry.key);
    }

    return {
        ok: true,
        reason: previousIdentityKey ? 'ok_moved' : 'ok',
        displayName,
        movedFromDisplayName: previousIdentityKey
            ? (staleMappings[0].mapping?.linkedDisplayName || staleMappings[0].mapping?.displayName || null)
            : null
    };
}

/**
 * Single place that answers "is this speaker linked?".
 * Callers must not query `user_mappings` by nickname themselves.
 */
async function resolveLinkedAccount(user) {
    const mapping = await getMapping(user);

    return mapping
        ? { status: 'linked', mapping }
        : { status: 'unlinked', mapping: null };
}

// 앱에서 연결 코드를 만드는 자리(habitschool index.html #profile-group-friends, 「👥 친구·초대」 묶음 맨 위
// 「해빛코치 계정 연결」 카드)와 하는 일. 앱의 「복사하기」는 '!연결 코드' 한 줄을 통째로 복사한다.
const LINK_STEPS = `1. 해빛스쿨 앱 프로필의 「친구·초대」에서 연결 코드 만들기
2. 복사해서 여기에 그대로 붙여넣기 (예: !연결 ABCD1234)`;

/**
 * Copy for "we cannot find your account".
 *
 * Deliberately does not claim the link "broke": a renamed member and a
 * first-time speaker look identical to the server, so asserting a broken link
 * would be a lie to anyone who never linked. Most people who see this are
 * linking for the first time, so the steps come first and the nickname note last.
 */
function buildUnlinkedMessage(user) {
    const displayName = getDisplayName(user);

    return `${displayName}님, 앱 계정을 연결하면 볼 수 있어요.

${LINK_STEPS}

연결했는데도 이 안내가 나오면 카톡 닉네임이 바뀌어서일 수 있어요. 같은 방법으로 다시 연결하면 돼요.`;
}

module.exports = {
    linkByCode,
    resolveLinkedAccount,
    buildUnlinkedMessage,
    LINK_STEPS,
    isLinkCodeShaped,
    normalizeLinkCode,
    LINK_CODE_REGEX
};
