/**
 * Firebase helpers for reading Habits School app data.
 */

const admin = require('firebase-admin');
const crypto = require('node:crypto');

const { hasDiet, hasExercise, hasMind, isActiveLog, isGratitudeQuotableOn } = require('./statsHelpers');
const { DIET_SLOTS, DIET_SLOT_LABELS } = require('./dietGrades');
const { buildHabitsSchoolInviteUrl, getHabitsSchoolGalleryUrl } = require('../utils/appLinks');
const { hasEmailAddress } = require('../utils/emailAddress');

const DEFAULT_SHARE_SETTINGS = {
    hideIdentity: false,
    hideDate: false,
    hideDiet: false,
    hideExercise: false,
    hidePoints: false,
    hideMind: false
};

const MAX_SHARE_MEDIA_COUNT = 4;
const MAX_GALLERY_MEDIA_COUNT = 12;
const HAEBIT_VIDEO_DAY_COUNT = 2;
const HAEBIT_VIDEO_MEDIA_LIMIT = 20;
let appDb = null;

function getHabitsSchoolApp() {
    try {
        return admin.app('habitsSchoolApp');
    } catch (_) {
        const db = initAppFirebase();
        if (!db) {
            return null;
        }
        return admin.app('habitsSchoolApp');
    }
}

// 앱 프로젝트의 Firebase Auth(탈퇴 회원 정리에 쓴다). 앱 Firebase 설정이 없으면 null.
function getAppAuth() {
    const appInstance = getHabitsSchoolApp();
    return appInstance ? appInstance.auth() : null;
}

async function verifyAppUserIdToken(idToken) {
    const normalizedToken = String(idToken || '').trim();
    if (!normalizedToken) {
        return null;
    }

    const appInstance = getHabitsSchoolApp();
    if (!appInstance) {
        return null;
    }

    try {
        const decoded = await appInstance.auth().verifyIdToken(normalizedToken);
        const userRecord = await appInstance.auth().getUser(decoded.uid);

        return {
            uid: userRecord.uid,
            email: userRecord.email || decoded.email || null,
            displayName: userRecord.displayName || decoded.name || null
        };
    } catch (error) {
        console.warn('[AppFirebase] Failed to verify app user id token:', error.message);
        return null;
    }
}

function getRealtimeDb() {
    return admin.database();
}

function normalizeChatbotLinkCode(value) {
    return String(value || '').trim().toUpperCase();
}

/**
 * Firestore timestamps do not survive `new Date(value)`.
 *
 * The Habits School app writes `chatbotLinkCodeExpiresAt` with
 * `admin.firestore.Timestamp.fromDate(...)` (functions/runtime.js), and
 * `new Date(<Timestamp>)` yields Invalid Date. Parsing it naively made every
 * freshly generated code look expired, so `!등록 <코드>` rejected valid codes.
 *
 * Accepts the Timestamp object, its serialized `{seconds, nanoseconds}` form,
 * a Date, an epoch number, and an ISO string.
 *
 * @returns {number} epoch milliseconds, or NaN when the value is unusable
 */
function toEpochMs(value) {
    if (value === null || value === undefined) {
        return NaN;
    }

    if (typeof value.toDate === 'function') {
        const asDate = value.toDate();
        return asDate instanceof Date ? asDate.getTime() : NaN;
    }

    if (value instanceof Date) {
        return value.getTime();
    }

    if (typeof value === 'object') {
        const seconds = value.seconds ?? value._seconds;
        const nanoseconds = value.nanoseconds ?? value._nanoseconds ?? 0;

        if (typeof seconds === 'number') {
            return seconds * 1000 + Math.floor(nanoseconds / 1e6);
        }

        return NaN;
    }

    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : NaN;
    }

    return new Date(value).getTime();
}

function getDefaultShareSettings() {
    return { ...DEFAULT_SHARE_SETTINGS };
}

function normalizeShareSettings(raw) {
    const normalized = getDefaultShareSettings();
    if (!raw || typeof raw !== 'object') {
        return normalized;
    }

    Object.keys(DEFAULT_SHARE_SETTINGS).forEach((key) => {
        normalized[key] = raw[key] === true;
    });

    if (!('hideMind' in raw) && raw.hideMindText === true) {
        normalized.hideMind = true;
    }

    return normalized;
}

/**
 * 회원 단위 공개 설정을 그날 기록의 설정보다 먼저 쓴다 — 앱 v607(2026-11-18)과 같은 규칙
 * (habitschool functions/gallery-posts.js resolveEffectiveShareSettings 를 그대로 옮김).
 * 회원이 설정을 바꿔도 지난 daily_logs.shareSettings 는 그대로 남으므로, 기록 설정만 보면
 * 나중에 숨긴 이름·사진·감사일기가 공개 링크로 보인다.
 * 다만 식단·운동·마음을 모두 숨긴 기록은 갤러리에서 「공유 취소」한 글이라 그 선택을 지킨다.
 */
function resolveEffectiveShareSettings(logSettings, accountSettings) {
    if (!accountSettings || typeof accountSettings !== 'object') return logSettings;
    const log = normalizeShareSettings(logSettings);
    if (log.hideDiet && log.hideExercise && log.hideMind) return logSettings;
    const base = logSettings && typeof logSettings === 'object' ? { ...logSettings } : {};
    for (const key of Object.keys(DEFAULT_SHARE_SETTINGS)) base[key] = accountSettings[key] === true;
    return base;
}

/**
 * 단톡방에서 그날 기록의 한 분야를 가려야 하는지(key 는 'hideExercise' 같은 공개 설정 이름).
 * 회원 문서를 못 읽었거나 없으면(30일 보관 중이면 앱이 users 문서를 옮긴다) 회원 설정을 모르므로
 * 가린다. 방에 한 번 나간 것은 되돌릴 수 없다.
 * @param {object|null} profile 읽은 회원 문서. 읽기 실패·문서 없음은 null.
 */
function hidesInSharedRoom(record, profile, key) {
    if (!profile || typeof profile !== 'object') return true;
    const effective = resolveEffectiveShareSettings(record?.shareSettings, profile.settings?.shareSettings);
    return normalizeShareSettings(effective)[key] === true;
}

/** 기록에 유효 공개 설정을 얹는다. 아래 빌더들은 record.shareSettings 만 보므로 진입점에서 한 번만 부른다. */
function withEffectiveShareSettings(record, userProfile) {
    if (!record) return record;
    return {
        ...record,
        shareSettings: resolveEffectiveShareSettings(record.shareSettings, userProfile?.settings?.shareSettings)
    };
}

function formatShareDate(dateStr) {
    if (!dateStr) {
        return '';
    }

    return String(dateStr).replace(/-/g, '.');
}

function getAppGalleryUrl() {
    return getHabitsSchoolGalleryUrl();
}

function getShareDisplayName(userProfile, fallback = '해빛 학생') {
    return [userProfile?.customDisplayName, userProfile?.displayName, fallback]
        .find((name) => name && !hasEmailAddress(name)) || '해빛 학생';
}

function trimText(value) {
    return String(value || '').trim();
}

// 공개 링크(!해빛기록 카드·페이지, !하루영상)에 싣는 감사일기. 앱 갤러리가 싣지 않는 날짜의 글은
// 빈 값이다(isGratitudeQuotableOn). 그런 날은 감사일기만으로 '마음' 태그나 공유할 기록이 되지 않는다.
function getMindJournal(log) {
    if (!isGratitudeQuotableOn(log?.date, log?.gratitudeLocale)) return '';
    return trimText(log?.sleepAndMind?.gratitudeJournal || log?.sleepAndMind?.gratitude);
}

// 숨긴 분야의 포인트는 세지 않는다. 앱 갤러리도 0 으로 둔다
// (habitschool functions/gallery-posts.js normalizeAwardedPoints).
function getSharePoints(log, settings = normalizeShareSettings(log?.shareSettings)) {
    const awarded = log?.awardedPoints || {};
    const shown = [
        !settings.hideDiet && { points: awarded.dietPoints, flag: awarded.diet, flagPoints: 10 },
        !settings.hideExercise && { points: awarded.exercisePoints, flag: awarded.exercise, flagPoints: 15 },
        !settings.hideMind && { points: awarded.mindPoints, flag: awarded.mind, flagPoints: 5 }
    ].filter(Boolean);

    return shown.reduce((sum, { points }) => sum + (points || 0), 0)
        || shown.reduce((sum, { flag, flagPoints }) => sum + (flag ? flagPoints : 0), 0);
}

function extractShareMedia(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log) {
        return [];
    }

    const items = [];
    const seen = new Set();

    const addMedia = (url, category, type = null) => {
        const normalizedUrl = trimText(url);
        if (!normalizedUrl || seen.has(normalizedUrl)) {
            return;
        }

        seen.add(normalizedUrl);
        items.push({
            url: normalizedUrl,
            category,
            type: type || (/\.(mp4|mov|webm)(\?|$)/i.test(normalizedUrl) ? 'video' : 'image')
        });
    };

    if (log.diet && !settings.hideDiet) {
        DIET_SLOTS.forEach((meal) => {
            addMedia(log.diet[`${meal}ThumbUrl`] || log.diet[`${meal}Url`], '식단');
        });
    }

    if (log.exercise && !settings.hideExercise) {
        if (Array.isArray(log.exercise.cardioList) && log.exercise.cardioList.length > 0) {
            log.exercise.cardioList.forEach((item) => {
                addMedia(item?.imageThumbUrl || item?.imageUrl, '운동');
            });
        } else {
            addMedia(log.exercise.cardioImageThumbUrl || log.exercise.cardioImageUrl, '운동');
        }

        if (Array.isArray(log.exercise.strengthList) && log.exercise.strengthList.length > 0) {
            log.exercise.strengthList.forEach((item) => {
                addMedia(
                    item?.videoThumbUrl || item?.videoUrl,
                    '운동',
                    item?.videoThumbUrl ? 'image' : 'video'
                );
            });
        } else {
            addMedia(
                log.exercise.strengthVideoThumbUrl || log.exercise.strengthVideoUrl,
                '운동',
                log.exercise.strengthVideoThumbUrl ? 'image' : 'video'
            );
        }
    }

    if (!settings.hideMind) {
        addMedia(log.sleepAndMind?.sleepImageThumbUrl || log.sleepAndMind?.sleepImageUrl, '마음');
    }

    return items.slice(0, MAX_SHARE_MEDIA_COUNT);
}

function getMediaType(url) {
    return /\.(mp4|mov|webm)(\?|$)/i.test(trimText(url)) ? 'video' : 'image';
}

function addGalleryMedia(items, seen, { url, thumbUrl = '', category, label = '', type = '' }) {
    const normalizedUrl = trimText(url);
    const normalizedThumbUrl = trimText(thumbUrl);
    const displayUrl = normalizedThumbUrl || normalizedUrl;

    if (!displayUrl || seen.has(displayUrl)) {
        return null;
    }

    seen.add(displayUrl);

    const item = {
        url: normalizedUrl || displayUrl,
        thumbUrl: displayUrl,
        category,
        label,
        type: type || getMediaType(normalizedUrl || displayUrl)
    };

    items.push(item);
    return item;
}

function buildDietGalleryItems(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log?.diet || settings.hideDiet) {
        return [];
    }

    const items = [];
    const seen = new Set();
    // 앱 식단 칸 6개(2026-11-20 4칸 → 6칸). 라벨은 순서 — 앱 화면과 같다.
    DIET_SLOTS.forEach((key) => {
        const label = DIET_SLOT_LABELS[key];
        const media = addGalleryMedia(items, seen, {
            url: log.diet[`${key}Url`],
            thumbUrl: log.diet[`${key}ThumbUrl`],
            category: '식단',
            label
        });

        if (media) {
            media.title = label;
        }
    });

    return items;
}

function buildExerciseGalleryItems(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log?.exercise || settings.hideExercise) {
        return [];
    }

    const items = [];
    const seen = new Set();
    const cardioList = Array.isArray(log.exercise.cardioList) ? log.exercise.cardioList : [];
    const strengthList = Array.isArray(log.exercise.strengthList) ? log.exercise.strengthList : [];

    if (cardioList.length > 0) {
        cardioList.forEach((entry, index) => {
            const media = addGalleryMedia(items, seen, {
                url: entry?.imageUrl,
                thumbUrl: entry?.imageThumbUrl,
                category: '운동',
                label: entry?.name || `유산소 ${index + 1}`
            });

            if (media) {
                media.title = media.label;
            }
        });
    } else {
        const media = addGalleryMedia(items, seen, {
            url: log.exercise.cardioImageUrl,
            thumbUrl: log.exercise.cardioImageThumbUrl,
            category: '운동',
            label: '유산소'
        });

        if (media) {
            media.title = '유산소';
        }
    }

    if (strengthList.length > 0) {
        strengthList.forEach((entry, index) => {
            const media = addGalleryMedia(items, seen, {
                url: entry?.videoUrl,
                thumbUrl: entry?.videoThumbUrl,
                category: '운동',
                label: entry?.name || `근력 ${index + 1}`,
                type: 'video'
            });

            if (media) {
                media.title = media.label;
            }
        });
    } else {
        const media = addGalleryMedia(items, seen, {
            url: log.exercise.strengthVideoUrl,
            thumbUrl: log.exercise.strengthVideoThumbUrl,
            category: '운동',
            label: '근력',
            type: log.exercise.strengthVideoUrl || log.exercise.strengthVideoThumbUrl ? 'video' : ''
        });

        if (media) {
            media.title = '근력';
        }
    }

    return items;
}

function buildMindGalleryItems(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log?.sleepAndMind || settings.hideMind) {
        return [];
    }

    const items = [];
    const seen = new Set();
    const sleepMedia = addGalleryMedia(items, seen, {
        url: log.sleepAndMind.sleepImageUrl,
        thumbUrl: log.sleepAndMind.sleepImageThumbUrl,
        category: '마음',
        label: '수면'
    });

    if (sleepMedia) {
        sleepMedia.title = '수면';
    }

    return items;
}

function buildShareGalleryMedia(
    log,
    settings = normalizeShareSettings(log?.shareSettings),
    limit = MAX_GALLERY_MEDIA_COUNT
) {
    const items = [
        ...buildDietGalleryItems(log, settings),
        ...buildExerciseGalleryItems(log, settings),
        ...buildMindGalleryItems(log, settings)
    ];

    return Number.isFinite(limit) ? items.slice(0, Math.max(0, limit)) : items;
}

function formatGalleryMetric(label, value, unit = '') {
    const normalizedValue = trimText(value);
    if (!normalizedValue) {
        return null;
    }

    return {
        label,
        value: unit && !normalizedValue.endsWith(unit) ? `${normalizedValue}${unit}` : normalizedValue
    };
}

// 공개 페이지의 워치 운동: 앱 갤러리가 싣는 세션만(habitschool functions/gallery-posts.js normalizeHealthSessions),
// 그중 이름·시간·거리만. 로그인 없이 열리는 페이지라 심박·경로·시작 시각은 싣지 않는다.
// 앱은 2026-11-27 밤(v620)부터 갤러리에 싣는다. 그 전 날짜는 기록에 있어도 갤러리에 없어 여기도 싣지 않는다.
const WATCH_PUBLIC_FROM = '2026-11-28';
const WATCH_SESSIONS_SCANNED = 12;
const MAX_WATCH_METRICS = 4;

function boundedNumber(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function buildWatchExerciseMetrics(log) {
    const sessions = log?.exercise?.healthSessions;
    if (!Array.isArray(sessions) || !(trimText(log.date) >= WATCH_PUBLIC_FROM)) return [];

    return sessions.slice(0, WATCH_SESSIONS_SCANNED).map((session) => {
        const start = boundedNumber(session?.startEpochMillis, 1, 8.64e15);
        const end = boundedNumber(session?.endEpochMillis, 1, 8.64e15);
        const minutes = boundedNumber(session?.minutes, 1, 600);
        if (start === null || end === null || end <= start || minutes === null) return null;
        const label = (typeof session.label === 'string' ? session.label.trim().slice(0, 20) : '') || '워치 운동';
        const distanceKm = Math.round((boundedNumber(session.distanceKm, 0.01, 300) ?? 0) * 10) / 10;
        return { label, value: `${Math.round(minutes)}분${distanceKm > 0 ? ` · ${distanceKm}km` : ''}` };
    }).filter(Boolean).slice(0, MAX_WATCH_METRICS);
}

function buildShareGallerySections(log, settings = normalizeShareSettings(log?.shareSettings)) {
    const sections = [];

    if (log?.diet && !settings.hideDiet) {
        const media = buildDietGalleryItems(log, settings);
        sections.push({
            key: 'diet',
            title: '식단',
            summary: media.length > 0 ? `${media.length}개 식단 인증` : '식단 기록 완료',
            ctaLabel: '나도 식단 기록하기',
            media
        });
    }

    if (log?.exercise && !settings.hideExercise) {
        const media = buildExerciseGalleryItems(log, settings);
        const cardioCount = Array.isArray(log.exercise.cardioList) ? log.exercise.cardioList.length : (log.exercise.cardioImageUrl ? 1 : 0);
        const strengthCount = Array.isArray(log.exercise.strengthList) ? log.exercise.strengthList.length : (log.exercise.strengthVideoUrl ? 1 : 0);
        const metrics = [
            formatGalleryMetric('유산소', cardioCount || ''),
            formatGalleryMetric('근력', strengthCount || ''),
            ...buildWatchExerciseMetrics(log)
        ].filter(Boolean);

        sections.push({
            key: 'exercise',
            title: '운동',
            summary: media.length > 0 ? `${media.length}개 운동 인증` : '운동 기록 완료',
            ctaLabel: '나도 운동 인증하기',
            metrics,
            media
        });
    }

    if (log?.sleepAndMind && !settings.hideMind) {
        const media = buildMindGalleryItems(log, settings);
        const gratitudeText = getMindJournal(log);
        const metrics = [
            log.sleepAndMind.meditationDone === true ? { label: '명상', value: '완료' } : null,
            log.sleepAndMind.sleepHours ? formatGalleryMetric('수면', log.sleepAndMind.sleepHours, 'h') : null
        ].filter(Boolean);

        sections.push({
            key: 'mind',
            title: '마음',
            summary: gratitudeText ? gratitudeText : '마음 기록 완료',
            ctaLabel: '나도 마음 기록하기',
            metrics,
            media
        });
    }

    return sections;
}

function getShareCategoryTags(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log) {
        return [];
    }

    const tags = [];
    const dietMedia = extractShareMedia({ diet: log.diet }, { ...getDefaultShareSettings(), hideDiet: false, hideExercise: true, hideMind: true });
    const exerciseMedia = extractShareMedia({ exercise: log.exercise }, { ...getDefaultShareSettings(), hideDiet: true, hideExercise: false, hideMind: true });
    const mindMedia = extractShareMedia({ sleepAndMind: log.sleepAndMind }, { ...getDefaultShareSettings(), hideDiet: true, hideExercise: true, hideMind: false });

    if (!settings.hideDiet && (dietMedia.length > 0 || log.diet)) tags.push('식단');
    if (!settings.hideExercise && (exerciseMedia.length > 0 || log.exercise)) tags.push('운동');
    if (!settings.hideMind && (mindMedia.length > 0 || getMindJournal(log) || log?.sleepAndMind?.meditationDone)) tags.push('마음');

    const streak = Number(log.currentStreak || 0);
    if (streak > 0) {
        tags.push(`${streak}일 연속`);
    }

    return tags.slice(0, 4);
}

function buildShareSubtitle(log, tags = []) {
    if (!log) {
        return '오늘 기록한 흐름을 한 장으로 정리했어요.';
    }

    if (tags.length > 0) {
        const categoryTags = tags.filter((tag) => !tag.includes('연속'));
        if (categoryTags.length > 0) {
            return `오늘 ${categoryTags.join(' · ')} 흐름을 한 장으로 남겼어요.`;
        }
    }

    return '오늘의 해빛 흐름을 카드로 정리했어요.';
}

function isShareableRecord(log, settings = normalizeShareSettings(log?.shareSettings)) {
    if (!log) {
        return false;
    }

    // 세 분야를 모두 숨긴 기록은 공유를 취소한 것이다. 포인트만 남은 페이지를 열지 않는다.
    if (settings.hideDiet && settings.hideExercise && settings.hideMind) {
        return false;
    }

    if (extractShareMedia(log, settings).length > 0) {
        return true;
    }

    if (!settings.hideMind && (getMindJournal(log) || log?.sleepAndMind?.meditationDone)) {
        return true;
    }

    if (!settings.hidePoints && getSharePoints(log, settings) > 0) {
        return true;
    }

    return false;
}

function buildShareCardPayloadFromRecord(googleUid, record, userProfile) {
    if (!record) {
        return null;
    }

    const settings = normalizeShareSettings(record.shareSettings);
    const streak = Number(record.currentStreak || userProfile?.currentStreak || 0);
    const mergedRecord = streak === record.currentStreak ? record : { ...record, currentStreak: streak };
    const displayName = getShareDisplayName(userProfile, record.userName || '해빛 학생');
    const tags = getShareCategoryTags(mergedRecord, settings);
    const points = getSharePoints(mergedRecord, settings);
    const media = extractShareMedia(mergedRecord, settings);

    return {
        uid: googleUid,
        userName: settings.hideIdentity ? '익명 학생' : displayName,
        title: settings.hideIdentity ? '오늘의 해빛 루틴' : `${displayName}의 해빛 루틴`,
        subtitle: buildShareSubtitle(mergedRecord, tags),
        date: settings.hideDate ? '' : formatShareDate(mergedRecord.date),
        points: settings.hidePoints ? null : points,
        tags,
        shareSettings: settings,
        media,
        recordDate: mergedRecord.date || '',
        gratitudeText: settings.hideMind ? '' : getMindJournal(mergedRecord),
        meditationDone: !settings.hideMind && mergedRecord?.sleepAndMind?.meditationDone === true,
        currentStreak: streak,
        referralCode: trimText(userProfile?.referralCode),
        inviteUrl: trimText(userProfile?.referralCode) ? buildHabitsSchoolInviteUrl(userProfile.referralCode) : '',
        appUrl: getAppGalleryUrl()
    };
}

function generateHaebitShareToken() {
    return crypto.randomBytes(6).toString('base64url');
}

function initAppFirebase() {
    if (appDb) return appDb;

    try {
        let appServiceAccount;
        try {
            appServiceAccount = require('../appServiceAccountKey.json');
        } catch (_) {
            try {
                appServiceAccount = require('/etc/secrets/appServiceAccountKey.json');
            } catch (__) {
                if (process.env.APP_FIREBASE_KEY) {
                    appServiceAccount = JSON.parse(process.env.APP_FIREBASE_KEY);
                } else {
                    console.warn('[AppFirebase] appServiceAccountKey.json not found');
                    return null;
                }
            }
        }

        const appInstance = admin.initializeApp({
            credential: admin.credential.cert(appServiceAccount)
        }, 'habitsSchoolApp');

        appDb = appInstance.firestore();
        console.log('[AppFirebase] Habits School Firestore connected');
        return appDb;
    } catch (error) {
        console.error('[AppFirebase] Failed to initialize app Firebase:', error.message);
        return null;
    }
}

/**
 * 탈퇴하며 "30일 보관 후 삭제"를 고른 회원의 uid.
 *
 * 앱은 보관 중인 회원의 프로필·갤러리를 account_holds/{uid} 로 옮기지만 daily_logs 는
 * 제자리에 둔다(habitschool functions/account-deletion.js — "본인·관리자만 읽으므로").
 * 이 봇은 daily_logs 를 직접 읽어 방에 보여 주므로, 여기서 빼지 않으면 "보관하는 동안
 * 다른 회원에게 보이지 않는다"는 방침이 단톡방에서만 지켜지지 않는다.
 *
 * 못 읽으면 빈 목록으로 답한다 — 순위 전체를 막을 일은 아니고, 다음 조회에서 다시 읽는다.
 */
const HELD_ACCOUNTS_TTL_MS = 10 * 60 * 1000;
let heldAccountsCache = null;
let heldAccountsCacheTime = 0;

async function getHeldAccountUids(db, now = Date.now()) {
    if (heldAccountsCache && (now - heldAccountsCacheTime) < HELD_ACCOUNTS_TTL_MS) {
        return heldAccountsCache;
    }

    try {
        const snapshot = await db.collection('account_holds').select().get();
        heldAccountsCache = new Set(snapshot.docs.map((doc) => doc.id));
        heldAccountsCacheTime = now;
        return heldAccountsCache;
    } catch (error) {
        console.warn('[AppFirebase] Could not load held accounts:', error.message);
        return new Set();
    }
}

/**
 * 공개 링크(!해빛기록 페이지·!하루영상)용 보관 확인: account_holds/{uid} 문서 하나만 읽는다.
 *
 * 방 집계(getHeldAccountUids)와 달리 못 읽으면 오류를 그대로 던지고 캐시하지 않는다.
 * 여기서 틀리면 보관 중인 회원의 사진과 감사일기가 로그인 없이 보인다.
 * 앱 DB 연결이 없으면 기록도 읽지 못해 아무것도 보이지 않으므로 false 로 둔다.
 */
async function isAccountHeld(googleUid) {
    const db = initAppFirebase();
    if (!db) return false;
    const snapshot = await db.collection('account_holds').doc(googleUid).get();
    return snapshot.exists === true;
}

/** 방에 보여 줄 집계용 기록. 보관 중인 회원의 기록은 뺀다. */
async function loadRoomVisibleLogs(db, query) {
    const [snapshot, heldUids] = await Promise.all([query.get(), getHeldAccountUids(db)]);
    return snapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((log) => !heldUids.has(log.userId));
}

/**
 * 병원 QR 로 들어온 회원(users/{uid}.clinicId)의 uid.
 *
 * 앱은 병원 회원에게 단톡방 띠를 보이지 않고, 갤러리 글에도 병원 소속을 적지 않는다
 * (habitschool functions/gallery-posts.js — 누가 어느 병원 환자인지 드러나지 않게).
 * 그런데 순위는 이름을 단톡방에 올리므로, 병원 회원은 순위에서 뺀다(대표 2026-11-24).
 * 인원수만 세는 !오늘·!주간 통계에는 그대로 둔다 — 이름이 나가지 않는다.
 *
 * 못 읽으면 순위를 내지 않는다. 보관 회원 목록과 달리, 여기서 틀리면 환자 이름이 방에 나간다.
 * 실패는 캐시하지 않으니 다음 조회에서 다시 읽는다.
 */
const CLINIC_MEMBERS_TTL_MS = 10 * 60 * 1000;
let clinicMembersCache = null;
let clinicMembersCacheTime = 0;

async function getClinicMemberUids(db, now = Date.now()) {
    if (clinicMembersCache && (now - clinicMembersCacheTime) < CLINIC_MEMBERS_TTL_MS) {
        return clinicMembersCache;
    }

    // 앱은 병원 연결을 끊을 때 clinicId 를 지운다(js/auth.js). 남아 있는 값은 병원 이름 문자열이다.
    const snapshot = await db.collection('users').where('clinicId', '>', '').select().get();
    clinicMembersCache = new Set(snapshot.docs.map((doc) => doc.id));
    clinicMembersCacheTime = now;
    return clinicMembersCache;
}

/** 순위용 기록: 방에 보여 줄 기록에서 병원 회원을 더 뺀다. */
async function loadLeaderboardLogs(db, query) {
    const [logs, clinicUids] = await Promise.all([
        loadRoomVisibleLogs(db, query),
        getClinicMemberUids(db)
    ]);
    return logs.filter((log) => !clinicUids.has(log.userId));
}

function toPositiveRate(value) {
    const rate = Number(value);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * mining_rate_history 최근 문서들(최신 순)에서 지금 체인에 걸린 전환 비율(1P 당 HBT)을 고른다.
 *
 * 앱의 주간 작업(habitschool functions/runtime.js adjustMiningRate·saveRateHistory)은 온체인 반영에
 * 실패한 주에도 목표 newRate 를 chain_error 로 남긴다. newRate 만 보면 체인은 그대로인데 바뀐 비율을
 * 방에 안내하게 되므로 status 를 보고 고른다.
 *  - success, txHash 가 있는 manual, no_change: 그 실행이 체인에 둔 값 = newRate.
 *    (앱은 한도 초과로 이분 탐색해 목표보다 덜 바꿔도 목표 newRate 를 남긴다. 그런 주는 실제와 조금 다를 수 있다.)
 *  - chain_error, error, txHash 가 없는 manual: 체인은 그대로다. 그 실행이 읽은 체인 값 previousRate 를
 *    쓰고, 체인을 읽기 전에 실패해 previousRate 가 없으면 더 옛 문서를 본다.
 *  - evaluating: 도는 중이거나 멈춘 실행. merge 로 지난 실행의 값이 남아 있을 수 있어 건너뛴다.
 *  - status 가 없는 옛 기록: no_change 처럼 newRate 를 쓴다(2026-12-04 운영 24건은 모두 status 가 있었다).
 *  - 체인 값을 알 수 없으면(모르는 status, 반영됐다는데 newRate 가 없음) 옛 문서로 내려가지 않고 null.
 *
 * @param {Array<object>} entries 최신 문서가 앞에 오는 기록들({ weekId, status, newRate, previousRate, txHash, phase })
 * @returns {{weekId: string, rate: number, phase: number|null}|null} 고를 게 없으면 null — 비율 줄을 뺀다.
 */
function pickEffectiveMiningRate(entries = []) {
    for (const entry of entries) {
        if (!entry) continue;
        const status = entry.status ? String(entry.status) : 'no_change';
        if (status === 'evaluating') continue;

        let rate;
        if (status === 'success' || status === 'no_change' || (status === 'manual' && entry.txHash)) {
            rate = toPositiveRate(entry.newRate);
        } else if (status === 'chain_error' || status === 'error' || status === 'manual') {
            rate = toPositiveRate(entry.previousRate);
            if (rate === null) continue;
        } else {
            return null;
        }

        if (rate === null) return null;
        return { weekId: entry.weekId, rate, phase: Number(entry.phase) || null };
    }
    return null;
}

/**
 * 현재 포인트 → HBT 전환 비율 (1P 당 HBT).
 *
 * 앱의 전환은 그때그때 체인의 currentRate 를 읽는다. 그 값은 주간 작업(또는 관리자 수동 실행)이
 * 체인에 반영했을 때만 바뀌므로, 체인을 부르지 않고 mining_rate_history 에서 반영된 값을 고른다
 * (pickEffectiveMiningRate). 못 읽거나 고를 게 없으면 null — 비율 줄만 빼고 답한다.
 */
const MINING_RATE_TTL_MS = 60 * 60 * 1000;
let miningRateCache = null;
let miningRateCacheTime = 0;

async function getLatestMiningRate(now = Date.now()) {
    if (miningRateCache && (now - miningRateCacheTime) < MINING_RATE_TTL_MS) {
        return miningRateCache;
    }

    const db = initAppFirebase();
    if (!db) return null;

    try {
        const snapshot = await db.collection('mining_rate_history')
            .orderBy('timestamp', 'desc')
            .limit(4)
            .get();
        const effective = pickEffectiveMiningRate(
            snapshot.docs.map((doc) => ({ weekId: doc.id, ...doc.data() }))
        );
        if (!effective) return null;

        miningRateCache = effective;
        miningRateCacheTime = now;
        return miningRateCache;
    } catch (error) {
        console.warn('[AppFirebase] Could not load the HBT rate:', error.message);
        return null;
    }
}

// 앱은 100일 이상이 3명이 안 되면 한 달 이상으로 내리고, 그마저 없으면 한두 명이어도 적는다. 방에는 3명부터 싣는다.
const STREAK_TIER_MIN_PEOPLE = 3;

/**
 * 지금 연속 기록을 잇고 있는 사람 수. 앱 서버가 매시간 세어 둔 값이다(habitschool functions/runtime.js
 * computeCommunityStats, functions/community-stats.js pickStreakTier). 같은 문서에 회원 이름이 있어
 * (bestStreakName, ranked 등) 쓸 칸만 읽는다.
 * 오늘(KST) 센 값이 아니면 쓰지 않는다. 매달 1일도 쓰지 않는다: 앱이 그달 기록이 있는 회원만 세므로 아직
 * 기록하지 않은 회원의 긴 연속이 빠진다. 못 읽으면 null 이고, 부르는 쪽은 줄만 뺀다.
 * @returns {Promise<{label: string, count: number}|null>}
 */
async function getStreakTier(dateStr) {
    if (String(dateStr).endsWith('-01')) return null;
    const db = initAppFirebase();
    if (!db) return null;

    try {
        const [snapshot] = await db.getAll(db.doc('meta/communityStats'), { fieldMask: ['streakTier', 'updatedAt'] });
        const { streakTier, updatedAt } = (snapshot.exists && snapshot.data()) || {};
        const updatedMs = toEpochMs(updatedAt);
        if (Number.isNaN(updatedMs)
            || new Date(updatedMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }) !== dateStr) return null;

        const label = typeof streakTier?.label === 'string' ? streakTier.label.trim() : '';
        const count = Number(streakTier?.count);
        return label && Number.isInteger(count) && count >= STREAK_TIER_MIN_PEOPLE ? { label, count } : null;
    } catch (error) {
        console.warn('[AppFirebase] Could not load the streak tier:', error.message);
        return null;
    }
}

async function getGalleryByDate(dateStr) {
    const db = initAppFirebase();
    if (!db) return [];

    try {
        return await loadRoomVisibleLogs(db, db.collection('daily_logs').where('date', '==', dateStr));
    } catch (error) {
        console.error(`[AppFirebase] Failed to load gallery for ${dateStr}:`, error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

// 누가 언제 어느 분야로 포인트를 받았는지만 읽는다. 사진, 글, 수치는 가져오지 않는다.
const ACTIVITY_FIELDS = ['userId', 'date', 'awardedPoints', 'awarded'];

/** from~to(YYYY-MM-DD) 의 방 집계용 활동. 인원을 셀 때만 쓴다. 못 읽으면 던진다. */
async function getActivityBetween(from, to) {
    const db = initAppFirebase();
    if (!db) throw new Error('App Firestore is not connected');
    return loadRoomVisibleLogs(db, db.collection('daily_logs')
        .where('date', '>=', from)
        .where('date', '<=', to)
        .select(...ACTIVITY_FIELDS));
}

/**
 * 그 날짜보다 앞서 이 회원이 기록한 날이 있는지. 못 읽으면 던진다.
 * 보관(탈퇴 유예) 회원은 거르지 않는다. 방 집계용 목록(loadRoomVisibleLogs)에 든 회원만 넘긴다.
 * 최근 몇 건으로 자르지 않는다. 앱을 열기만 한 날의 문서가 이어지면 오래된 회원이 처음인 사람이 된다.
 */
async function hasActivityBefore(googleUid, dateStr) {
    const db = initAppFirebase();
    if (!db) throw new Error('App Firestore is not connected');
    const snapshot = await db.collection('daily_logs')
        .where('userId', '==', googleUid)
        .where('date', '<', dateStr)
        .select(...ACTIVITY_FIELDS)
        .get();
    return snapshot.docs.some((doc) => isActiveLog(doc.data()));
}

/**
 * 회원 본인의 명령과 AI 답이 쓰는 최근 기록. 답은 단톡방에 올라간다.
 * 보관(탈퇴 유예) 중이면 앱이 처리를 멈추기로 했으므로 기록이 없는 것과 같다. 탈퇴 신청을 방에 알리지 않게 까닭은 말하지 않는다.
 */
async function getUserRecords(googleUid, days = 7) {
    const db = initAppFirebase();
    if (!db) return [];

    try {
        const [snapshot, held] = await Promise.all([
            db.collection('daily_logs')
                .where('userId', '==', googleUid)
                .orderBy('date', 'desc')
                .limit(days)
                .get(),
            isAccountHeld(googleUid)
        ]);
        if (held) return [];

        const records = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        records.reverse();
        return records;
    } catch (error) {
        console.error(`[AppFirebase] Failed to load user records (uid=${googleUid}, days=${days}):`, error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

async function getUserRecordByDate(googleUid, dateStr) {
    const db = initAppFirebase();
    if (!db) return null;

    try {
        const docId = `${googleUid}_${dateStr}`;
        const docRef = await db.collection('daily_logs').doc(docId).get();
        if (!docRef.exists) return null;
        return { id: docRef.id, ...docRef.data() };
    } catch (error) {
        console.error(`[AppFirebase] Failed to load user record (uid=${googleUid}, date=${dateStr}):`, error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

async function getUserProfile(googleUid) {
    const db = initAppFirebase();
    if (!db) return null;

    try {
        const docRef = await db.collection('users').doc(googleUid).get();
        if (!docRef.exists) return null;
        return { id: docRef.id, ...docRef.data() };
    } catch (error) {
        console.error(`[AppFirebase] Failed to load user profile (uid=${googleUid}):`, error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

async function getWeeklyStats() {
    const db = initAppFirebase();
    if (!db) return null;

    try {
        const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
        const dates = [];
        for (let i = 6; i >= 0; i -= 1) {
            const date = new Date(`${todayStr}T00:00:00+09:00`);
            date.setDate(date.getDate() - i);
            dates.push(date.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }));
        }

        const allLogs = await loadRoomVisibleLogs(db, db.collection('daily_logs').where('date', 'in', dates));
        // 참여자·총 기록·일별 추이는 기록한 날(포인트 받은 날, 앱 v627)만 센다. 앱을 열기만 해서
        // 저장된 걸음 문서나 체중만 적은 문서가 참여로 잡혔다. 분야별 건수는 hasDiet 등이 이미
        // 포인트를 따르므로 그대로 둔다.
        const activeLogs = allLogs.filter(isActiveLog);

        return {
            totalRecords: activeLogs.length,
            uniqueUsers: new Set(activeLogs.map((log) => log.userId)).size,
            dietCount: allLogs.filter(hasDiet).length,
            exerciseCount: allLogs.filter(hasExercise).length,
            mindCount: allLogs.filter(hasMind).length,
            dates,
            dailyBreakdown: dates.map((date) => {
                const dayLogs = activeLogs.filter((log) => log.date === date);
                return {
                    date,
                    total: dayLogs.length,
                    users: new Set(dayLogs.map((log) => log.userId)).size
                };
            })
        };
    } catch (error) {
        console.error('[AppFirebase] Failed to load weekly stats:', error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

function buildLeaderboardFromRecords(records) {
    const userScores = {};

    records.forEach((record) => {
        const uid = record.userId;
        if (!uid) return;

        if (!userScores[uid]) {
            userScores[uid] = {
                uid,
                diet: 0,
                exercise: 0,
                mind: 0,
                totalRecords: 0,
                activeDates: new Set(),
                displayName: '',
                latestDate: null,
                latestRecordHidesIdentity: false
            };
        }

        const entry = userScores[uid];

        // 회원 단위 공개 설정이 없는 회원은 최신 기록의 이름 숨김을 따른다(leaderboardLabels hidesIdentity).
        // 공개 설정이 없는 문서는 보지 않는다. Health Connect·체중 자동 저장은 shareSettings 없이 문서를
        // 쓰므로(habitschool js/app-core.js) 그 문서가 어제 숨긴 이름을 '숨김 아님'으로 되돌리면 안 된다.
        const recordDate = String(record.date || '');
        const hasShareSettings = Boolean(record.shareSettings) && typeof record.shareSettings === 'object';
        if (hasShareSettings && (entry.latestDate === null || recordDate > entry.latestDate)) {
            entry.latestDate = recordDate;
            entry.latestRecordHidesIdentity = record.shareSettings?.hideIdentity === true;
        }

        const hasDietRecord = hasDiet(record);
        const hasExerciseRecord = hasExercise(record);
        const hasMindRecord = hasMind(record);

        if (hasDietRecord) entry.diet += 1;
        if (hasExerciseRecord) entry.exercise += 1;
        if (hasMindRecord) entry.mind += 1;
        if (hasDietRecord || hasExerciseRecord || hasMindRecord) {
            entry.activeDates.add(record.date);
        }

        entry.totalRecords += 1;

        if (!entry.displayName) {
            entry.displayName = trimText(
                record.customDisplayName
                || record.userName
                || record.displayName
                || record.userDisplayName
                || record.nickname
            );
        }
    });

    return Object.values(userScores).map((entry) => ({
        uid: entry.uid,
        displayName: entry.displayName,
        diet: entry.diet,
        exercise: entry.exercise,
        mind: entry.mind,
        activeDays: entry.activeDates.size,
        totalRecords: entry.totalRecords,
        totalActivities: entry.diet + entry.exercise + entry.mind,
        latestRecordHidesIdentity: entry.latestRecordHidesIdentity,
        score: Math.round((entry.diet * 1 + entry.exercise * 1.5 + entry.mind) * 10) / 10
    }));
}

/**
 * 회원 문서 여러 개를 문서마다 따로 읽는다.
 *
 * 순위 이름표는 이 문서의 이름 숨김(settings.shareSettings.hideIdentity)을 본다. 못 읽은 회원을
 * '문서 없음'과 같게 다루면 숨긴 이름이 단톡방에 나가므로, 못 읽은 uid 는 failedUids 로 따로 돌려준다.
 * 한 문서가 실패해도 나머지는 그대로 쓴다. 앱 DB 연결이 없으면 모두 못 읽은 것으로 본다.
 *
 * @returns {Promise<{profiles: Object<string, object>, failedUids: Set<string>}>}
 *   profiles 에는 있는 문서만, failedUids 에는 읽다 실패한 uid 만 들어 있다.
 */
async function getUserProfilesByIds(uids = []) {
    const uniqueUids = [...new Set(uids.map((uid) => trimText(uid)).filter(Boolean))];
    const db = initAppFirebase();
    if (!db) return { profiles: {}, failedUids: new Set(uniqueUids) };

    const results = await Promise.allSettled(uniqueUids.map(async (uid) => {
        const docRef = await db.collection('users').doc(uid).get();
        return docRef.exists ? { id: docRef.id, ...docRef.data() } : null;
    }));

    const profiles = {};
    const failedUids = new Set();
    let firstError = null;
    results.forEach((result, index) => {
        const uid = uniqueUids[index];
        if (result.status === 'rejected') {
            failedUids.add(uid);
            firstError = firstError || result.reason;
        } else if (result.value) {
            profiles[uid] = result.value;
        }
    });

    if (failedUids.size > 0) {
        console.warn(
            `[AppFirebase] Could not load ${failedUids.size} of ${uniqueUids.length} user profiles:`,
            firstError?.message || firstError
        );
    }

    return { profiles, failedUids };
}

async function getWeeklyLeaderboard() {
    const db = initAppFirebase();
    if (!db) return [];

    try {
        const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
        const dates = [];
        for (let i = 6; i >= 0; i -= 1) {
            const date = new Date(`${todayStr}T00:00:00+09:00`);
            date.setDate(date.getDate() - i);
            dates.push(date.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }));
        }

        return buildLeaderboardFromRecords(
            await loadLeaderboardLogs(db, db.collection('daily_logs').where('date', 'in', dates))
        );
    } catch (error) {
        console.error('[AppFirebase] Failed to load weekly leaderboard:', error.message);
        throw new Error('앱 서버 연결에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.');
    }
}

/**
 * 지난주·지난달 순위 집계. 한 달이면 기록 수백 건을 통째로 읽으므로, 매달 1일과 월요일에 여럿이 !오늘 을
 * 부를 때마다 다시 읽지 않게 10분 동안 둔다. 마지막 날 기록은 다음 날까지 고칠 수 있어 더 오래 두지 않는다.
 * 보관 회원·병원 회원을 빼기 전의 집계를 두고, 빼는 일은 부를 때마다 한다. 뺀 것을 두면 방금 탈퇴하거나
 * 병원에 연결한 회원이 10분 동안 순위에 남는다.
 */
const RANGE_LEADERBOARD_TTL_MS = 10 * 60 * 1000;
const rangeLeaderboardCache = new Map();

function loadRangeLeaderboard(db, startDate, endDate, now = Date.now()) {
    for (const [key, entry] of rangeLeaderboardCache) {
        if (now - entry.loadedAt >= RANGE_LEADERBOARD_TTL_MS) rangeLeaderboardCache.delete(key);
    }

    const key = `${startDate}|${endDate}`;
    const cached = rangeLeaderboardCache.get(key);
    if (cached) return cached.rows;

    const rows = db.collection('daily_logs')
        .where('date', '>=', startDate)
        .where('date', '<=', endDate)
        .orderBy('date', 'asc')
        .get()
        .then((snapshot) => buildLeaderboardFromRecords(snapshot.docs.map((doc) => doc.data())));
    // 읽는 중에 또 부르면 같은 읽기를 기다린다. 실패는 두지 않는다.
    rangeLeaderboardCache.set(key, { rows, loadedAt: now });
    rows.catch(() => rangeLeaderboardCache.delete(key));
    return rows;
}

async function getLeaderboardByDateRange(startDate, endDate) {
    const db = initAppFirebase();
    if (!db) return [];

    if (!startDate || !endDate || startDate > endDate) {
        return [];
    }

    try {
        const [rows, heldUids, clinicUids] = await Promise.all([
            loadRangeLeaderboard(db, startDate, endDate),
            getHeldAccountUids(db),
            getClinicMemberUids(db)
        ]);
        return rows.filter(({ uid }) => !heldUids.has(uid) && !clinicUids.has(uid));
    } catch (error) {
        console.error(`[AppFirebase] Failed to load leaderboard (${startDate}~${endDate}):`, error.message);
        throw new Error('앱 기록 순위를 확인하는 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.');
    }
}

/**
 * Consume an app-issued link code.
 *
 * Returns a verdict rather than a bare null so callers can tell the member what
 * to actually fix. Note that a code which was already used is indistinguishable
 * from one that never existed: a successful consume deletes the `chatbotLinkCode`
 * field below, so there is nothing left to match on. Both surface as `not_found`.
 *
 * @returns {Promise<{ok: true, user: {uid, email, displayName}}
 *                  | {ok: false, reason: 'not_found'|'expired'|'unavailable'}>}
 */
async function consumeChatbotLinkCode(linkCode) {
    const db = initAppFirebase();
    if (!db) return { ok: false, reason: 'unavailable' };

    const normalizedCode = normalizeChatbotLinkCode(linkCode);
    if (!normalizedCode) {
        return { ok: false, reason: 'not_found' };
    }

    // Read and write are reported separately. Both can fail with the same
    // PERMISSION_DENIED, and knowing which one failed is the difference between
    // "the service account cannot see Firestore" and "it is read-only".
    // Never log the code itself in any branch.
    let snapshot;
    try {
        snapshot = await db.collection('users')
            .where('chatbotLinkCode', '==', normalizedCode)
            .limit(1)
            .get();
    } catch (error) {
        console.error('[AppFirebase] Link code lookup failed (READ users):', error.message);
        return { ok: false, reason: 'unavailable' };
    }

    if (snapshot.empty) {
        return { ok: false, reason: 'not_found' };
    }

    const userDoc = snapshot.docs[0];
    const userData = userDoc.data();
    const expiresAtMs = toEpochMs(userData.chatbotLinkCodeExpiresAt);

    if (Number.isNaN(expiresAtMs) || expiresAtMs < Date.now()) {
        // Leave the stale fields in place; the app overwrites them when the
        // member generates a replacement code.
        return { ok: false, reason: 'expired' };
    }

    let authRecord = null;
    const appInstance = getHabitsSchoolApp();
    if (appInstance) {
        try {
            authRecord = await appInstance.auth().getUser(userDoc.id);
        } catch (error) {
            console.warn('[AppFirebase] Failed to load auth record for link code:', error.message);
        }
    }

    // Consuming the code is what makes it single-use. If this write fails the
    // code stays valid, so the link must fail too rather than leave a live code
    // behind. Fixing a denial here is an IAM change (the Admin SDK bypasses
    // Firestore security rules), not a code change.
    try {
        await userDoc.ref.set({
            chatbotLinkCode: admin.firestore.FieldValue.delete(),
            chatbotLinkCodeExpiresAt: admin.firestore.FieldValue.delete(),
            chatbotLinkCodeGeneratedAt: admin.firestore.FieldValue.delete(),
            chatbotLinkCodeLastUsedAt: new Date().toISOString()
        }, { merge: true });
    } catch (error) {
        console.error('[AppFirebase] Link code consume failed (WRITE users doc):', error.message);
        return { ok: false, reason: 'unavailable' };
    }

    return {
        ok: true,
        user: {
            uid: userDoc.id,
            email: authRecord?.email || userData.email || null,
            displayName: userData.customDisplayName || userData.displayName || authRecord?.displayName || null
        }
    };
}

async function getLatestShareableRecord(googleUid, days = 14) {
    const db = initAppFirebase();
    if (!db) {
        return null;
    }

    try {
        const [snapshot, userProfile, held] = await Promise.all([
            db.collection('daily_logs')
                .where('userId', '==', googleUid)
                .orderBy('date', 'desc')
                .limit(days)
                .get(),
            getUserProfile(googleUid),
            isAccountHeld(googleUid)
        ]);

        if (held || !userProfile) {
            return null;
        }

        for (const doc of snapshot.docs) {
            const record = withEffectiveShareSettings({ id: doc.id, ...doc.data() }, userProfile);
            if (isShareableRecord(record)) {
                return record;
            }
        }

        return null;
    } catch (error) {
        console.error(`[AppFirebase] Failed to load latest shareable record (uid=${googleUid}):`, error.message);
        throw new Error('공유할 기록을 확인하는 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.');
    }
}

function buildHaebitSharePayloadFromRecord(googleUid, record, userProfile) {
    const cardPayload = buildShareCardPayloadFromRecord(googleUid, record, userProfile);
    if (!cardPayload) {
        return null;
    }

    const settings = normalizeShareSettings(record.shareSettings);
    const galleryMedia = buildShareGalleryMedia(record, settings);

    return {
        ...cardPayload,
        pageTitle: `${cardPayload.userName}의 하루 해빛 기록`,
        galleryMedia: galleryMedia.length > 0 ? galleryMedia : cardPayload.media,
        sections: buildShareGallerySections(record, settings),
        recordId: record.id || `${googleUid}_${record.date || ''}`
    };
}

function getDateRangeEndingAt(dateStr, count = 3) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimText(dateStr));
    if (!match) {
        return [];
    }

    const [, year, month, day] = match;
    const end = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const dates = [];

    for (let offset = count - 1; offset >= 0; offset -= 1) {
        const date = new Date(end);
        date.setUTCDate(date.getUTCDate() - offset);
        dates.push(date.toISOString().slice(0, 10));
    }

    return dates;
}

function collectHaebitVideoMedia(days, limit = HAEBIT_VIDEO_MEDIA_LIMIT) {
    return days
        .flatMap((day) => day.media.map((media) => ({
            ...media,
            dateLabel: day.date
        })))
        .slice(0, limit);
}

function buildHaebitVideoPayloadFromRecords(googleUid, records, userProfile) {
    const days = (Array.isArray(records) ? records : [])
        .filter(Boolean)
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
        .map((record) => {
            const settings = normalizeShareSettings(record.shareSettings);
            if (!isShareableRecord(record, settings)) {
                return null;
            }

            const payload = buildHaebitSharePayloadFromRecord(googleUid, record, userProfile);
            return {
                date: payload.date,
                recordDate: record.date || '',
                media: buildShareGalleryMedia(record, settings, Number.POSITIVE_INFINITY),
                gratitudeText: payload.gratitudeText,
                tags: payload.tags,
                hideIdentity: payload.shareSettings.hideIdentity,
                payload
            };
        })
        .filter(Boolean);

    if (days.length === 0) {
        return null;
    }

    const latest = days.at(-1).payload;
    const hideIdentity = days.some((day) => day.hideIdentity);
    const userName = hideIdentity ? '익명 학생' : latest.userName;
    const visibleDates = days.map((day) => day.date).filter(Boolean);
    const tags = [...new Set(days.flatMap((day) => day.tags))].slice(0, 4);
    const dayLabel = days.length >= 2 ? `${days.length}일` : '하루';

    return {
        ...latest,
        userName,
        title: hideIdentity ? `최근 ${dayLabel} 해빛 루틴` : `${userName}의 ${dayLabel} 해빛 루틴`,
        pageTitle: hideIdentity ? `최근 ${dayLabel} 해빛 기록` : `${userName}의 최근 ${dayLabel} 해빛 기록`,
        subtitle: `${dayLabel} 동안의 사진, 운동 영상, 감사일기를 가볍게 한 편으로 모았어요.`,
        date: visibleDates.length > 1
            ? `${visibleDates[0]} ~ ${visibleDates.at(-1)}`
            : (visibleDates[0] || ''),
        tags,
        galleryMedia: collectHaebitVideoMedia(days),
        gratitudeEntries: days
            .filter((day) => day.gratitudeText)
            .map((day) => ({
                date: day.date,
                text: day.gratitudeText
            })),
        sourceDays: days.map((day) => ({
            date: day.date,
            recordDate: day.recordDate,
            mediaCount: day.media.length,
            hasGratitude: Boolean(day.gratitudeText)
        })),
        recordDate: days.at(-1).recordDate
    };
}

async function createHaebitShareToken({ googleUid, record }) {
    const normalizedUid = trimText(googleUid);
    const recordDate = trimText(record?.date);

    if (!normalizedUid || !recordDate) {
        throw new Error('Cannot create a Haebit share token without uid and record date.');
    }

    const now = Date.now();
    const payload = {
        googleUid: normalizedUid,
        recordId: trimText(record?.id) || `${normalizedUid}_${recordDate}`,
        recordDate,
        createdAt: new Date(now).toISOString(),
        lastAccessedAt: null
    };

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const token = generateHaebitShareToken();
        const tokenRef = getRealtimeDb().ref(`haebit_share_tokens/${token}`);
        const snapshot = await tokenRef.once('value');

        if (!snapshot.val()) {
            await tokenRef.set(payload);
            return token;
        }
    }

    throw new Error('Could not create a unique Haebit share code.');
}

async function getHaebitShareToken(token) {
    const normalizedToken = trimText(token);
    if (!normalizedToken) {
        return null;
    }

    const tokenRef = getRealtimeDb().ref(`haebit_share_tokens/${normalizedToken}`);
    const snapshot = await tokenRef.once('value');
    const data = snapshot.val();

    if (!data?.googleUid || !data?.recordDate) {
        return null;
    }

    if (typeof tokenRef.update === 'function') {
        Promise.resolve(tokenRef.update({ lastAccessedAt: new Date().toISOString() })).catch(() => {});
    }

    return {
        token: normalizedToken,
        googleUid: data.googleUid,
        recordId: data.recordId || '',
        recordDate: data.recordDate,
        createdAt: data.createdAt || null
    };
}

async function getHaebitSharePagePayload(token) {
    const tokenData = await getHaebitShareToken(token);
    if (!tokenData) {
        return null;
    }

    // 프로필이나 보관 확인을 못 읽으면 던진다(페이지는 500). 기록 설정만으로 되돌아가지 않는다.
    const [rawRecord, userProfile, held] = await Promise.all([
        getUserRecordByDate(tokenData.googleUid, tokenData.recordDate),
        getUserProfile(tokenData.googleUid),
        isAccountHeld(tokenData.googleUid)
    ]);

    // 회원 문서가 없으면 무엇을 숨겼는지 알 수 없다. 공개 링크는 열지 않는다.
    if (held || !userProfile) {
        return null;
    }

    const record = withEffectiveShareSettings(rawRecord, userProfile);
    if (!record || !isShareableRecord(record)) {
        return null;
    }

    return {
        ...buildHaebitSharePayloadFromRecord(tokenData.googleUid, record, userProfile),
        token: tokenData.token,
        shareCreatedAt: tokenData.createdAt
    };
}

async function getHaebitVideoPayload(token) {
    const tokenData = await getHaebitShareToken(token);
    if (!tokenData) {
        return null;
    }

    const dates = getDateRangeEndingAt(tokenData.recordDate, HAEBIT_VIDEO_DAY_COUNT);
    const [records, userProfile, held] = await Promise.all([
        Promise.all(dates.map((date) => getUserRecordByDate(tokenData.googleUid, date))),
        getUserProfile(tokenData.googleUid),
        isAccountHeld(tokenData.googleUid)
    ]);

    if (held || !userProfile) {
        return null;
    }

    const payload = buildHaebitVideoPayloadFromRecords(
        tokenData.googleUid,
        records.map((record) => withEffectiveShareSettings(record, userProfile)),
        userProfile
    );

    if (!payload) {
        return null;
    }

    return {
        ...payload,
        token: tokenData.token,
        shareCreatedAt: tokenData.createdAt
    };
}

module.exports = {
    initAppFirebase,
    getAppAuth,
    getGalleryByDate,
    getActivityBetween,
    hasActivityBefore,
    getStreakTier,
    getUserRecords,
    getUserRecordByDate,
    getUserProfile,
    getUserProfilesByIds,
    getLatestMiningRate,
    pickEffectiveMiningRate,
    getWeeklyStats,
    getWeeklyLeaderboard,
    getLeaderboardByDateRange,
    consumeChatbotLinkCode,
    toEpochMs,
    getLatestShareableRecord,
    extractShareMedia,
    buildHaebitSharePayloadFromRecord,
    buildHaebitVideoPayloadFromRecords,
    createHaebitShareToken,
    getHaebitShareToken,
    getHaebitSharePagePayload,
    getHaebitVideoPayload,
    normalizeShareSettings,
    resolveEffectiveShareSettings,
    hidesInSharedRoom,
    withEffectiveShareSettings,
    isShareableRecord,
    isAccountHeld,
    getSharePoints,
    verifyAppUserIdToken
};
