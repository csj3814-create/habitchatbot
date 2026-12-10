const config = require('../config');
const { getMapping, getDisplayName } = require('../modules/userMapping');
const { buildUnlinkedMessage } = require('../modules/chatLink');
const {
    getLatestShareableRecord,
    createHaebitShareToken,
    getHaebitVideoPayload
} = require('../modules/appFirebase');
const {
    getHaebitVideoJobStatus,
    startHaebitVideoJob,
    findHaebitVideoJobShareCode,
    getServableHaebitVideo
} = require('../utils/haebitVideoRenderer');

const NO_VIDEO_PAYLOAD_MESSAGE = '공개 가능한 어제와 오늘 기록을 찾지 못했어요.\n오늘 기록을 공개 설정으로 남긴 뒤 다시 !하루영상 을 입력해 주세요.';

// 같은 회원·같은 날 !하루영상 이 거의 동시에 두 번 들어오면(연달아 입력) 둘 다 '하던 작업 없음'을 보고
// 링크와 렌더를 두 번 만든다. 그 사이에는 시작 과정 하나를 나눠 쓴다.
const startingVideoJobs = new Map();

function buildHaebitShareUrl(token) {
    const baseUrl = String(config.RENDER_URL || '').replace(/\/+$/, '');
    return `${baseUrl}/${encodeURIComponent(token)}`;
}

function buildHaebitVideoUrl(token) {
    const baseUrl = String(config.RENDER_URL || '').replace(/\/+$/, '');
    return `${baseUrl}/video/${encodeURIComponent(token)}`;
}

async function findShareableRecord(user) {
    const displayName = getDisplayName(user);
    const mapping = await getMapping(user);

    if (!mapping) {
        return {
            error: buildUnlinkedMessage(user)
        };
    }

    // 보관(탈퇴 유예) 중이거나 공개할 기록이 없으면 null 이다. 아래 재사용보다 먼저 확인한다.
    const record = await getLatestShareableRecord(mapping.googleUid);
    if (!record) {
        return {
            error: '공유할 하루 기록을 아직 찾지 못했어요.\n오늘 식단, 운동, 마음 기록 중 하나 이상 남긴 뒤 !해빛기록 또는 !해빛영상 을 다시 입력해 주세요.'
        };
    }

    return { displayName, googleUid: mapping.googleUid, record };
}

function createShareToken(user, found) {
    return createHaebitShareToken({
        googleUid: found.googleUid,
        record: found.record,
        kakaoUserKey: user?.userId || ''
    });
}

async function createHaebitShare(user) {
    const found = await findShareableRecord(user);
    if (found.error) {
        return found;
    }

    return { displayName: found.displayName, token: await createShareToken(user, found) };
}

/**
 * 같은 회원·같은 날 영상 작업이 있으면 그 링크를 다시 쓰고, 없으면 새 링크로 작업을 시작한다.
 * 완성된 영상은 링크가 내주기 전과 같은 확인(getServableHaebitVideo: 숨김·보관·내용 변화)을 먼저 거친다.
 * 통과하지 못하면 작업이 지워지므로, 같은 링크로 지금 내용을 다시 만든다.
 */
async function prepareHaebitVideo(user, found, ownerKey) {
    let token = findHaebitVideoJobShareCode(ownerKey);
    if (token && getHaebitVideoJobStatus(token).status === 'ready') {
        await getServableHaebitVideo(token, getHaebitVideoPayload);
    }
    if (!token) {
        token = await createShareToken(user, found);
    }

    let jobStatus = getHaebitVideoJobStatus(token);
    if (jobStatus.status !== 'processing' && jobStatus.status !== 'ready') {
        const payload = await getHaebitVideoPayload(token);
        if (!payload) {
            return { error: NO_VIDEO_PAYLOAD_MESSAGE };
        }
        jobStatus = startHaebitVideoJob(token, payload, { ownerKey });
    }

    return { token, jobStatus };
}

async function handleHaebit(user) {
    const result = await createHaebitShare(user);
    if (result.error) {
        return result.error;
    }

    const { displayName, token } = result;
    const shareUrl = buildHaebitShareUrl(token);

    return [
        `${displayName}님의 해빛 기록 공유 링크예요.`,
        shareUrl,
        '',
        '로그인 없이 하루 기록을 볼 수 있고, 댓글/좋아요/식단/운동을 누르면 해빛스쿨로 이어져요.'
    ].join('\n');
}

async function handleHaebitVideo(user) {
    const found = await findShareableRecord(user);
    if (found.error) {
        return found.error;
    }

    const ownerKey = `${found.googleUid}|${found.record.date}`;
    let starting = startingVideoJobs.get(ownerKey);
    if (!starting) {
        starting = prepareHaebitVideo(user, found, ownerKey)
            .finally(() => startingVideoJobs.delete(ownerKey));
        startingVideoJobs.set(ownerKey, starting);
    }

    let result;
    try {
        result = await starting;
    } catch (error) {
        console.error('[HaebitVideo] failed to queue video job:', error);
        return '영상 만들기를 시작하지 못했어요.\n잠시 뒤 !하루영상 을 다시 입력해 주세요.';
    }
    if (result.error) {
        return result.error;
    }

    const statusCopy = result.jobStatus.status === 'ready'
        ? '영상이 이미 완성되어 링크에서 바로 재생하거나 다운로드할 수 있어요.'
        : '서버가 백그라운드에서 영상을 만들기 시작했어요.';

    return [
        `${found.displayName}님의 어제와 오늘 해빛 영상 준비 링크예요.`,
        buildHaebitVideoUrl(result.token),
        '',
        statusCopy,
        '링크는 진행 상황과 완성된 영상 다운로드만 보여줘요. 링크를 여러 번 열어도 새로 만들지 않아요.',
        '보통 1~2분 정도 걸리며, 기록이 많으면 조금 더 걸릴 수 있어요.'
    ].join('\n');
}

module.exports = {
    handleHaebit,
    handleHaebitVideo,
    buildHaebitShareUrl,
    buildHaebitVideoUrl
};
