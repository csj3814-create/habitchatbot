/**
 * Resolve public labels for leaderboard entries.
 * Avoid generic placeholders when an app account id is available.
 */

const { getUserProfilesByIds } = require('./appFirebase');
const { getAllMappings } = require('./userMapping');

function cleanText(value) {
    return String(value || '').trim();
}

function isGenericLabel(value) {
    const text = cleanText(value);
    if (!text) return true;

    return [
        '사용자',
        '회원',
        '참여자',
        '해빛 학생',
        '익명 학생'
    ].includes(text)
        || /^사용자\s*\d+$/u.test(text)
        || /^회원\s*\d+$/u.test(text)
        || /^참여자\s*\d+$/u.test(text);
}

function firstUsefulLabel(...values) {
    for (const value of values) {
        const text = cleanText(value);
        if (!isGenericLabel(text)) {
            return text;
        }
    }

    return '';
}

function accountLabelFromEmail(email) {
    const text = cleanText(email);
    if (!text || !text.includes('@')) {
        return '';
    }

    const localPart = text.split('@')[0].trim();
    return localPart ? `계정 ${localPart}` : '';
}

function shortUidLabel(uid) {
    const text = cleanText(uid);
    if (!text) {
        return 'ID 미확인';
    }

    return `ID ${text.slice(0, 8)}`;
}

function resolveLeaderboardLabel({ uid, entry = {}, mapping = {}, profile = {} }) {
    const name = firstUsefulLabel(
        profile.customDisplayName,
        profile.displayName,
        profile.name,
        profile.nickname,
        mapping.displayName,
        mapping.sender,
        mapping.nickname,
        entry.displayName,
        entry.userName,
        entry.userDisplayName,
        entry.nickname
    );

    if (name) {
        return name;
    }

    const accountLabel = accountLabelFromEmail(
        profile.email
        || profile.googleEmail
        || profile.accountEmail
        || mapping.googleEmail
        || mapping.email
        || entry.email
        || entry.googleEmail
        || entry.userEmail
    );

    return accountLabel || shortUidLabel(uid || entry.uid);
}

// 해빛 배지: 앱에서 대표로 단 배지를 이름 앞에 붙인다.
// 앱 서버(habitschool functions/global-rewards.js)만 displayBadge·displayBadgeEmoji 를 쓴다.
// 그 배지를 지금도 가졌는지(globalBadges) 한 번 더 보고, 이모지 자리에 글자·숫자가 오면 붙이지 않는다.
const MAX_BADGE_EMOJI_LENGTH = 8;

function getDisplayBadgeEmoji(profile) {
    const id = cleanText(profile?.displayBadge);
    const emoji = cleanText(profile?.displayBadgeEmoji);
    const owned = profile?.globalBadges && typeof profile.globalBadges === 'object'
        && Object.prototype.hasOwnProperty.call(profile.globalBadges, id);
    if (!id || !emoji || !owned) return '';
    if (emoji.length > MAX_BADGE_EMOJI_LENGTH || /[\p{L}\p{N}]/u.test(emoji)) return '';
    return emoji;
}

function withDisplayBadge(label, profile) {
    const emoji = getDisplayBadgeEmoji(profile);
    return emoji ? `${emoji} ${label}` : label;
}

// 이름 숨기기: 앱의 갤러리 공개 설정은 회원 단위다(users/{uid}.settings.shareSettings, 앱 v607).
// 이름을 숨긴 회원은 앱 갤러리와 주간 순위에서 「익명 학생」으로 보이고 배지도 붙지 않는다.
// 단톡방 순위도 같게 한다.
const ANONYMOUS_LABEL = '익명 학생';

// 회원 단위 설정이 있으면 그것만 본다 — 옛 기록에 남은 플래그로 회원이 고른 '보이기'를 뒤집지 않는다.
// 회원 단위 설정이 없는 회원(v607 뒤로 설정을 저장한 적 없음)은 앱 갤러리처럼 기록의 설정을 따르되,
// 지금의 선택에 가장 가까운 최신 기록을 본다(entry.latestRecordHidesIdentity, buildLeaderboardFromRecords).
function hidesIdentity(profile, entry) {
    const accountSettings = profile?.settings?.shareSettings;
    if (accountSettings && typeof accountSettings === 'object') {
        return accountSettings.hideIdentity === true;
    }
    return entry?.latestRecordHidesIdentity === true;
}

/**
 * 순위에 쓸 uid → 이름표.
 *
 * 회원 문서를 못 읽은 uid 는 이름을 숨겼는지 알 수 없다. 단톡방에 한 번 나간 이름은 되돌릴 수 없으니
 * 배지 없이 「익명 학생」으로 둔다(매핑 닉네임·계정 메일·옛 기록의 이름으로 채우지 않는다).
 * 회원 문서가 없는 uid 도 같다. 앱은 30일 보관(탈퇴 유예) 중인 회원의 users/{uid} 를 account_holds 로
 * 옮긴다(habitschool functions/account-deletion.js). 회원 설정을 모르면 가리는 hidesInSharedRoom 과 같은 규칙이다.
 * keepNameOnReadFailure: 본인에게 답하는 !내습관용. 못 읽은 uid 를 결과에서 빼서, 부른 쪽이
 * 이미 가진 이름(보낸 사람의 대화명)을 그대로 쓰게 한다.
 */
async function loadLeaderboardLabels(entries = [], { keepNameOnReadFailure = false } = {}) {
    const entryByUid = {};
    const uids = [];

    entries.forEach((entry) => {
        const uid = cleanText(entry?.uid || entry?.userId);
        if (!uid || entryByUid[uid]) {
            return;
        }

        entryByUid[uid] = entry;
        uids.push(uid);
    });

    if (uids.length === 0) {
        return {};
    }

    let mappings = {};
    try {
        mappings = await getAllMappings();
    } catch (error) {
        console.warn('[LeaderboardLabels] Failed to load mappings:', error.message);
    }

    const mappingByUid = {};
    Object.values(mappings || {}).forEach((mapping) => {
        if (mapping?.googleUid && !mappingByUid[mapping.googleUid]) {
            mappingByUid[mapping.googleUid] = mapping;
        }
    });

    let profiles = {};
    let failedUids = new Set(uids);
    try {
        ({ profiles, failedUids } = await getUserProfilesByIds(uids));
    } catch (error) {
        console.warn('[LeaderboardLabels] Failed to load profiles:', error.message);
    }

    return uids.reduce((labels, uid) => {
        // 문서 없음도 못 읽은 것처럼 다룬다(위 설명, account_holds).
        if (failedUids.has(uid) || !profiles[uid]) {
            if (!keepNameOnReadFailure) {
                labels[uid] = ANONYMOUS_LABEL;
            }
            return labels;
        }
        if (hidesIdentity(profiles[uid], entryByUid[uid])) {
            labels[uid] = ANONYMOUS_LABEL;
            return labels;
        }
        labels[uid] = withDisplayBadge(resolveLeaderboardLabel({
            uid,
            entry: entryByUid[uid],
            mapping: mappingByUid[uid],
            profile: profiles[uid]
        }), profiles[uid]);
        return labels;
    }, {});
}

module.exports = {
    loadLeaderboardLabels,
    withDisplayBadge,
    hidesIdentity,
    resolveLeaderboardLabel,
    accountLabelFromEmail,
    shortUidLabel
};
