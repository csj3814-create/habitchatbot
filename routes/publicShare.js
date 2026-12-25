/**
 * 로그인 없이 여는 공개 링크: 하루 기록 페이지(/h/:token, /:shareCode)와 해빛 영상
 * (/video/:shareCode, /video/:shareCode/status, /video/:shareCode/start, /v/:shareCode.mp4).
 *
 * 회원이 앱에서 숨기거나 30일 보관(탈퇴 유예)에 들어가면 바로 닫혀야 한다. 그래서
 *  - 기록 페이지는 어디에도 캐시하지 않는다.
 *  - 완성 영상은 내주기 전에 지금 공개된 내용과 렌더할 때의 내용을 비교한다(getServableHaebitVideo).
 *  - 진행 페이지가 「완성」을 보이기 전에 상태 API 도 같은 확인을 한다. 그러지 않으면 페이지는 완성으로
 *    멈추고, 영상 요청만 버려져 재생되지 않는 플레이어가 남는다.
 *
 * 마지막의 /:shareCode 는 한 칸짜리 경로를 모두 받으므로 이 라우터는 index.js 의 다른 한 칸 경로
 * (/, /health) 뒤에 둔다. 공유 코드 모양이 아니면 next() 로 넘긴다.
 */

const { createHash } = require('node:crypto');
const { Router } = require('express');
const rateLimit = require('express-rate-limit');

const HAEBIT_SHARE_CODE_PATTERN = /^[A-Za-z0-9_-]{8,24}$/;

const IDLE_MESSAGE = '아직 서버에서 만들고 있는 영상이 없어요. 채팅방에서 !하루영상 을 다시 입력해 주세요.';

function createDefaultLimiters() {
    return {
        share: rateLimit({
            windowMs: 60 * 1000,
            max: 60,
            standardHeaders: true,
            legacyHeaders: false,
            message: '<h1>잠시 후 다시 시도해 주세요.</h1>'
        }),
        // 한 번 보는 데 조각 요청이 여러 번 온다. 같은 통신사 주소를 쓰는 회원들이 함께 봐도 막히지 않게 따로 센다.
        mp4: rateLimit({
            windowMs: 60 * 1000,
            max: 240,
            standardHeaders: true,
            legacyHeaders: false,
            message: 'try-again-later'
        }),
        video: rateLimit({
            windowMs: 10 * 60 * 1000,
            max: 8,
            standardHeaders: true,
            legacyHeaders: false,
            message: '잠시 후 다시 영상을 만들어 주세요.'
        }),
        status: rateLimit({
            windowMs: 60 * 1000,
            max: 180,
            standardHeaders: true,
            legacyHeaders: false,
            message: { status: 'error', progress: 0, message: '잠시 후 다시 확인해 주세요.' }
        })
    };
}

function readShareCode(req) {
    return String(req.params.token || req.params.shareCode || '').trim();
}

// 완성 영상의 공개 확인(토큰·기록 2건·프로필·보관 읽기)을 같은 영상에 대해 몇 초에 한 번만 한다.
// 상태 API 는 IP 당 분당 180회까지 받으므로, 이게 없으면 요청 수만큼 Firestore 를 읽는다.
// 동시에 들어온 확인은 하나를 나눠 쓰고, 「내줄 수 있다」만 잠깐 기억한다. 못 내주는 결과는 작업을 지우므로
// 다음 확인이 읽기 없이 끝나고, 오류는 기억하지 않는다. 숨긴 뒤 최대 이 시간까지는 영상이 나갈 수 있다.
const VISIBILITY_CHECK_TTL_MS = 5 * 1000;

function createServableCheck(deps, { ttlMs = VISIBILITY_CHECK_TTL_MS, now = Date.now } = {}) {
    // doneAt 은 확인이 끝난 시각. 아직 도는 확인(null)은 얼마나 걸리든 나눠 쓴다.
    const recent = new Map();
    const fresh = (entry, at) => entry.doneAt === null || at - entry.doneAt < ttlMs;
    return function checkServable(shareCode) {
        const at = now();
        const cached = recent.get(shareCode);
        if (cached && fresh(cached, at)) {
            return cached.promise;
        }
        for (const [code, entry] of recent) {
            if (!fresh(entry, at)) recent.delete(code);
        }

        const entry = {
            doneAt: null,
            promise: Promise.resolve().then(() => deps.getServableHaebitVideo(shareCode, deps.getHaebitVideoPayload))
        };
        recent.set(shareCode, entry);
        const forget = () => {
            if (recent.get(shareCode) === entry) recent.delete(shareCode);
        };
        entry.promise.then((video) => {
            if (video) entry.doneAt = now();
            else forget();
        }, forget);
        return entry.promise;
    };
}

/**
 * 완성 영상을 보낸다. iOS(Safari, 카카오톡 안 브라우저)는 영상을 조각(Range)으로 달라고 하고, 206 으로 답하지
 * 않는 서버의 영상은 재생하지 않는다. 조각을 여러 개 달라는 요청에는 전체를 보낸다(RFC 9110 이 허용).
 */
function sendVideo(req, res, video) {
    // 조각마다 같은 값이어야 브라우저가 한 영상의 조각으로 잇는다. express 가 붙이면 조각마다 달라진다.
    const etag = `"${createHash('sha1').update(video).digest('base64url')}"`;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('ETag', etag);
    res.setHeader('Content-Disposition', 'inline; filename="haebit-2days.mp4"');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // If-Range: 그사이 영상을 새로 만들었으면 앞 조각과 이어지지 않으므로 전체를 다시 보낸다.
    const ifRange = req.get('If-Range');
    const ranges = req.method === 'GET' && (!ifRange || ifRange === etag) ? req.range(video.length) : undefined;
    if (ranges === -1) {
        res.setHeader('Content-Range', `bytes */${video.length}`);
        return res.status(416).end();
    }
    if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
        const [{ start, end }] = ranges;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${video.length}`);
        return res.status(206).send(video.subarray(start, end + 1));
    }
    return res.status(200).send(video);
}

function createPublicShareRouter(overrides = {}) {
    const deps = {
        ...require('../modules/appFirebase'),
        ...require('../utils/haebitVideoRenderer'),
        ...require('../utils/haebitSharePage'),
        ...require('../utils/haebitVideoPage'),
        ...overrides
    };
    const limiters = overrides.limiters || createDefaultLimiters();
    const checkServable = createServableCheck(deps, overrides.visibilityCheck);
    const router = Router();

    async function handleHaebitSharePage(req, res, next) {
        const shareCode = readShareCode(req);
        if (!HAEBIT_SHARE_CODE_PATTERN.test(shareCode)) {
            return next();
        }

        // 회원이 숨기거나 보관에 들어가면 바로 닫히고, 다시 공개하면 바로 열려야 하므로 어디에도 캐시하지 않는다.
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'private, no-store');
        try {
            const payload = await deps.getHaebitSharePagePayload(shareCode);
            if (!payload) {
                return res.status(404).send(deps.renderClosedSharePage());
            }

            return res.status(200).send(deps.renderHaebitSharePage(payload));
        } catch (error) {
            console.error('[HaebitShare] render error:', error);
            return res.status(500).send('<h1>잠시 후 다시 시도해 주세요.</h1>');
        }
    }

    router.get('/h/:token', limiters.share, handleHaebitSharePage);

    router.get('/video/:shareCode', limiters.share, (req, res) => {
        const shareCode = readShareCode(req);
        if (!HAEBIT_SHARE_CODE_PATTERN.test(shareCode)) {
            return res.status(404).send('<h1>영상 링크를 확인해 주세요.</h1>');
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(deps.renderHaebitVideoProgressPage({ shareCode }));
    });

    router.post('/video/:shareCode/start', limiters.video, async (req, res) => {
        const shareCode = readShareCode(req);
        if (!HAEBIT_SHARE_CODE_PATTERN.test(shareCode)) {
            return res.status(404).json({
                status: 'error',
                progress: 0,
                message: '영상 링크를 확인해 주세요.'
            });
        }

        const existingJob = deps.getHaebitVideoJobStatus(shareCode);
        if (existingJob.status === 'processing' || existingJob.status === 'ready') {
            return res.status(202).json(existingJob);
        }

        return res.status(409).json({ status: 'idle', progress: 0, message: IDLE_MESSAGE });
    });

    router.get('/video/:shareCode/status', limiters.status, async (req, res) => {
        const shareCode = readShareCode(req);
        if (!HAEBIT_SHARE_CODE_PATTERN.test(shareCode)) {
            return res.status(404).json({ status: 'error', progress: 0, message: '영상 링크를 확인해 주세요.' });
        }

        res.setHeader('Cache-Control', 'no-store');
        if (deps.getHaebitVideoJobStatus(shareCode).status === 'ready') {
            // 「완성」을 알리기 전에 지금도 내줄 수 있는지 본다. 안 되면 작업이 지워져 idle 로 답한다.
            try {
                await checkServable(shareCode);
            } catch (error) {
                console.error('[HaebitVideo] visibility check failed:', error.message);
                return res.status(200).json({ status: 'error', progress: 0, message: '잠시 후 다시 확인해 주세요.' });
            }
        }
        return res.status(200).json(deps.getHaebitVideoJobStatus(shareCode));
    });

    router.get('/v/:shareCode.mp4', limiters.mp4, async (req, res) => {
        const shareCode = readShareCode(req);
        if (!HAEBIT_SHARE_CODE_PATTERN.test(shareCode)) {
            return res.status(404).send('not-found');
        }

        let video;
        try {
            video = await checkServable(shareCode);
        } catch (error) {
            console.error('[HaebitVideo] visibility check failed:', error.message);
            return res.status(503).send('try-again-later');
        }

        if (!video) {
            return res.redirect(302, `/video/${encodeURIComponent(shareCode)}`);
        }

        return sendVideo(req, res, video);
    });

    router.get('/:shareCode', limiters.share, handleHaebitSharePage);

    return router;
}

module.exports = { createPublicShareRouter, HAEBIT_SHARE_CODE_PATTERN };
