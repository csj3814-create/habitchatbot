const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const sharp = require('sharp');
const {
    buildEnergeticBgmWav,
    buildImageSegmentArgs,
    buildVideoSegmentArgs,
    buildVideoTimeline,
    isAllowedMediaUrl,
    renderHaebitVideo,
    startHaebitVideoJob,
    getHaebitVideoJobStatus,
    getCompletedHaebitVideo,
    findHaebitVideoJobShareCode
} = require('../utils/haebitVideoRenderer');

const execFileAsync = promisify(execFile);

test('buildEnergeticBgmWav creates a stereo PCM soundtrack', () => {
    const wav = buildEnergeticBgmWav(2);

    assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(wav.readUInt16LE(22), 2);
    assert.equal(wav.readUInt32LE(24), 44100);
    assert.ok(wav.length > 300000);
});

test('buildVideoTimeline keeps all media and paginates gratitude text', () => {
    const longJournal = '오늘 하루 함께해 준 사람들과 건강하게 움직일 수 있었던 시간에 감사합니다. '.repeat(5).trim();
    const timeline = buildVideoTimeline({
        date: '2026.06.18',
        pageTitle: '민수의 하루 해빛 기록',
        subtitle: '식단과 운동을 기록했어요.',
        tags: ['식단', '운동'],
        gratitudeEntries: [
            { date: '2026.06.16', text: longJournal },
            { date: '2026.06.18', text: '셋째 날 감사일기' }
        ],
        galleryMedia: Array.from({ length: 30 }, (_, index) => ({
            type: index === 1 ? 'video' : 'image',
            url: `https://firebasestorage.googleapis.com/v0/b/example/o/${index}`,
            category: '기록',
            label: String(index + 1),
            dateLabel: `2026.06.${16 + (index % 3)}`
        }))
    });

    assert.equal(timeline[0].kind, 'text');
    const mediaSlides = timeline.filter((item) => item.kind === 'image' || item.kind === 'video');
    const gratitudeSlides = timeline.filter((item) => item.layout === 'gratitude');
    assert.equal(mediaSlides.length, 20);
    assert.ok(mediaSlides.filter((item) => item.kind === 'image').every((item) => item.duration < 2.2));
    assert.ok(mediaSlides.filter((item) => item.kind === 'video').every((item) => item.duration < 5));
    assert.ok(gratitudeSlides.length > 2);
    assert.equal(
        gratitudeSlides
            .filter((item) => item.eyebrow.includes('2026.06.16'))
            .map((item) => item.body)
            .join(' '),
        longJournal
    );
    assert.equal(timeline.at(-1).eyebrow, '오늘도 해빛 완료');
});

test('video jobs expose monotonic progress and completed output', async () => {
    const shareCode = 'job123XY';
    const status = startHaebitVideoJob(shareCode, { title: '테스트' }, {
        renderVideo: async (payload, { onProgress }) => {
            assert.equal(payload.title, '테스트');
            onProgress(20, '사진을 준비하고 있어요.');
            await new Promise((resolve) => setTimeout(resolve, 5));
            onProgress(80, '영상과 음악을 합치고 있어요.');
            return Buffer.from('video');
        }
    });

    assert.equal(status.status, 'processing');
    assert.ok(getHaebitVideoJobStatus(shareCode).progress >= 20);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const completed = getHaebitVideoJobStatus(shareCode);
    assert.equal(completed.status, 'ready');
    assert.equal(completed.progress, 100);
    assert.deepEqual(getCompletedHaebitVideo(shareCode), Buffer.from('video'));
});

// Render 인스턴스에서 FFmpeg 가 CPU 수만큼 스레드(와 프레임 버퍼)를 띄우지 않게 디코더·인코더 모두 한 스레드로 돌린다.
test('image and video segments decode and encode FFmpeg with one thread', () => {
    const imageArgs = buildImageSegmentArgs('in/slide.png', 'out/image.mp4', 2.4);
    const videoArgs = buildVideoSegmentArgs('in/clip.mp4', 'in/frame.png', 'out/video.mp4', 4);

    // 디코더 쪽: 해당 입력의 -i 바로 앞
    const beforeInput = (args, inputPath) => {
        const index = args.indexOf(inputPath);
        return args.slice(index - 3, index);
    };
    assert.deepEqual(beforeInput(imageArgs, 'in/slide.png'), ['-threads', '1', '-i']);
    // 영상 장면은 입력이 둘이다. 반복하는 배경 PNG 와 운동 영상 모두 디코더를 한 스레드로.
    assert.deepEqual(beforeInput(videoArgs, 'in/frame.png'), ['-threads', '1', '-i']);
    assert.deepEqual(beforeInput(videoArgs, 'in/clip.mp4'), ['-threads', '1', '-i']);

    // 인코더 쪽: 맨 끝 출력 경로 바로 앞
    assert.equal(imageArgs.at(-1), 'out/image.mp4');
    assert.deepEqual(imageArgs.slice(-3, -1), ['-threads', '1']);
    assert.equal(videoArgs.at(-1), 'out/video.mp4');
    assert.deepEqual(videoArgs.slice(-3, -1), ['-threads', '1']);
});

test('isAllowedMediaUrl only accepts configured HTTPS storage hosts', () => {
    assert.equal(isAllowedMediaUrl('https://firebasestorage.googleapis.com/v0/b/example/o/a.jpg'), true);
    assert.equal(isAllowedMediaUrl('https://storage.googleapis.com/example/a.mp4'), true);
    assert.equal(isAllowedMediaUrl('http://firebasestorage.googleapis.com/a.jpg'), false);
    assert.equal(isAllowedMediaUrl('https://example.com/a.jpg'), false);
});

test('renderHaebitVideo creates a playable MP4 from Korean text slides', { timeout: 120000 }, async () => {
    const video = await renderHaebitVideo({
        date: '2026.06.18',
        pageTitle: '테스트 사용자의 하루 해빛 기록',
        subtitle: '오늘의 작은 습관을 영상으로 정리했어요.',
        tags: ['식단', '마음'],
        gratitudeText: '오늘도 건강하게 하루를 마칠 수 있어 감사합니다.',
        galleryMedia: []
    });

    assert.ok(video.length > 10000);
    assert.ok(video.indexOf(Buffer.from('ftyp')) >= 0);
    assert.ok(video.indexOf(Buffer.from('ftyp')) < 32);
    assert.ok(video.indexOf(Buffer.from('mp4a')) > 0);
});

test('renderHaebitVideo combines a photo and exercise clip', { timeout: 120000 }, async () => {
    const video = await renderHaebitVideo({
        date: '2026.06.18',
        pageTitle: '미디어가 있는 하루 기록',
        subtitle: '사진과 운동 영상을 함께 정리했어요.',
        tags: ['식단', '운동'],
        galleryMedia: [
            {
                type: 'image',
                url: 'https://firebasestorage.googleapis.com/photo.jpg',
                category: '식단',
                label: '점심'
            },
            {
                type: 'video',
                url: 'https://firebasestorage.googleapis.com/exercise.mp4',
                category: '운동',
                label: '근력'
            }
        ]
    }, {
        downloadMedia: async (url, filePath, type) => {
            if (type === 'image') {
                await sharp({
                    create: {
                        width: 480,
                        height: 640,
                        channels: 3,
                        background: '#1F8A70'
                    }
                }).jpeg().toFile(filePath);
                return filePath;
            }

            await execFileAsync(ffmpegInstaller.path, [
                '-y',
                '-f', 'lavfi',
                '-i', 'color=c=0xE44F36:s=320x240:d=1',
                '-an',
                '-c:v', 'libx264',
                '-pix_fmt', 'yuv420p',
                filePath
            ]);
            return filePath;
        }
    });

    assert.ok(video.length > 10000);
    assert.ok(video.indexOf(Buffer.from('ftyp')) >= 0);
    assert.ok(video.indexOf(Buffer.from('mp4a')) > 0);
});

// ── 렌더는 서버 전체에서 한 번에 하나 ──
// 예전에는 !하루영상 마다 바로 렌더를 시작해서, 여러 명이 겹치면 FFmpeg 와 원본 파일이 한꺼번에 메모리에 올라갔다.
async function waitUntil(check, timeoutMs = 2000) {
    const startedAt = Date.now();
    while (!check()) {
        if (Date.now() - startedAt > timeoutMs) throw new Error('timed out waiting');
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

test('when two members ask at once only one render runs; the next starts when it ends, even after a failure', async () => {
    const started = [];
    const finish = {};
    const render = (name) => async (payload, { onProgress }) => {
        started.push(name);
        onProgress(10, `${name} 장면을 만들고 있어요.`);
        return new Promise((resolve, reject) => {
            finish[name] = { resolve, reject };
        });
    };

    startHaebitVideoJob('slotA001', { title: 'A' }, { renderVideo: render('A') });
    const waiting = startHaebitVideoJob('slotB001', { title: 'B' }, { renderVideo: render('B') });
    startHaebitVideoJob('slotC001', { title: 'C' }, { renderVideo: render('C') });

    assert.deepEqual(started, ['A']);
    assert.equal(waiting.status, 'processing');
    assert.match(waiting.message, /차례가 되면/);

    // 앞 렌더가 실패해도 자리는 돌아온다.
    finish.A.reject(new Error('FFmpeg exited with code 1'));
    await waitUntil(() => started.length === 2);
    assert.deepEqual(started, ['A', 'B']);
    assert.equal(getHaebitVideoJobStatus('slotB001').message, 'B 장면을 만들고 있어요.');
    assert.equal(getHaebitVideoJobStatus('slotC001').status, 'processing');

    finish.B.resolve(Buffer.from('B'));
    await waitUntil(() => started.length === 3);
    assert.deepEqual(started, ['A', 'B', 'C']);
    finish.C.resolve(Buffer.from('C'));
    await waitUntil(() => getHaebitVideoJobStatus('slotC001').status === 'ready');
    assert.deepEqual(getCompletedHaebitVideo('slotB001'), Buffer.from('B'));
});

test('a member’s rendering or finished job can be found again by uid and date', async () => {
    let finishRender;
    startHaebitVideoJob('ownerA01', { title: '오늘' }, {
        ownerKey: 'uid-1|2026-12-04',
        renderVideo: () => new Promise((resolve) => {
            finishRender = resolve;
        })
    });

    assert.equal(findHaebitVideoJobShareCode('uid-1|2026-12-04'), 'ownerA01');
    assert.equal(findHaebitVideoJobShareCode('uid-1|2026-12-03'), null);
    assert.equal(findHaebitVideoJobShareCode('uid-2|2026-12-04'), null);
    assert.equal(findHaebitVideoJobShareCode(''), null);

    finishRender(Buffer.from('video'));
    await waitUntil(() => getHaebitVideoJobStatus('ownerA01').status === 'ready');
    assert.equal(findHaebitVideoJobShareCode('uid-1|2026-12-04'), 'ownerA01');

    // 실패한 작업은 다시 쓰지 않는다(새로 만든다).
    startHaebitVideoJob('ownerB01', { title: '실패' }, {
        ownerKey: 'uid-3|2026-12-04',
        renderVideo: async () => {
            throw new Error('boom');
        }
    });
    await waitUntil(() => getHaebitVideoJobStatus('ownerB01').status === 'error');
    assert.equal(findHaebitVideoJobShareCode('uid-3|2026-12-04'), null);
});

// ── 완성 영상 캐시 상한은 완성된 작업만 센다 ──
// 예전에는 차례를 기다리는 작업까지 센 전체 수에 상한(2)을 걸어서, 둘이 기다리면 막 완성된 영상이 바로 지워졌다.
test('a video finished while two others wait stays ready; once they finish the oldest finished one is dropped', async () => {
    const started = [];
    const finish = {};
    const render = (name) => async () => {
        started.push(name);
        return new Promise((resolve) => {
            finish[name] = resolve;
        });
    };

    startHaebitVideoJob('cacheA01', { title: 'A' }, { renderVideo: render('A'), ownerKey: 'uid-a|2026-12-04' });
    startHaebitVideoJob('cacheB01', { title: 'B' }, { renderVideo: render('B'), ownerKey: 'uid-b|2026-12-04' });
    startHaebitVideoJob('cacheC01', { title: 'C' }, { renderVideo: render('C'), ownerKey: 'uid-c|2026-12-04' });
    assert.deepEqual(started, ['A']);

    finish.A(Buffer.from('A'));
    await waitUntil(() => started.length === 2);
    assert.equal(getHaebitVideoJobStatus('cacheA01').status, 'ready');
    assert.deepEqual(getCompletedHaebitVideo('cacheA01'), Buffer.from('A'));
    assert.equal(findHaebitVideoJobShareCode('uid-a|2026-12-04'), 'cacheA01');
    assert.equal(getHaebitVideoJobStatus('cacheC01').status, 'processing');

    finish.B(Buffer.from('B'));
    await waitUntil(() => started.length === 3);
    finish.C(Buffer.from('C'));
    await waitUntil(() => getHaebitVideoJobStatus('cacheC01').status === 'ready');

    // 완성본은 둘까지만 둔다. 가장 먼저 끝난 A 가 빠진다.
    assert.equal(getHaebitVideoJobStatus('cacheA01').status, 'idle');
    assert.equal(findHaebitVideoJobShareCode('uid-a|2026-12-04'), null);
    assert.deepEqual(getCompletedHaebitVideo('cacheB01'), Buffer.from('B'));
    assert.deepEqual(getCompletedHaebitVideo('cacheC01'), Buffer.from('C'));
});

test('a failed job retried on the same code counts from when it finished, not from when it was first queued', async () => {
    const later = (value) => async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return Buffer.from(value);
    };

    startHaebitVideoJob('retryA01', { title: 'A' }, {
        renderVideo: async () => {
            throw new Error('boom');
        }
    });
    await waitUntil(() => getHaebitVideoJobStatus('retryA01').status === 'error');
    startHaebitVideoJob('retryB01', { title: 'B' }, { renderVideo: later('B') });
    await waitUntil(() => getHaebitVideoJobStatus('retryB01').status === 'ready');

    // 같은 코드로 다시 만들면 Map 안 자리는 처음 그대로다. 끝난 시각으로 지워야 방금 완성된 A 가 남는다.
    startHaebitVideoJob('retryA01', { title: 'A' }, { renderVideo: later('A') });
    await waitUntil(() => getHaebitVideoJobStatus('retryA01').status === 'ready');
    startHaebitVideoJob('retryC01', { title: 'C' }, { renderVideo: later('C') });
    await waitUntil(() => getHaebitVideoJobStatus('retryC01').status === 'ready');

    assert.equal(getHaebitVideoJobStatus('retryB01').status, 'idle');
    assert.deepEqual(getCompletedHaebitVideo('retryA01'), Buffer.from('A'));
    assert.deepEqual(getCompletedHaebitVideo('retryC01'), Buffer.from('C'));
});

// 실패한 작업은 버퍼가 없고, !하루영상 을 다시 치면 실패한 작업 대신 새 작업이 생긴다. 예전에는 실패도 상한에
// 세어서, 두 번 실패하는 사이에 다른 회원의 완성 영상이 지워졌다.
test('two failed renders do not push another member’s finished video out of the cache', async () => {
    startHaebitVideoJob('keepA001', { title: 'A' }, {
        ownerKey: 'uid-keep|2026-12-04',
        renderVideo: async () => Buffer.from('A')
    });
    await waitUntil(() => getHaebitVideoJobStatus('keepA001').status === 'ready');

    for (const shareCode of ['failB001', 'failB002']) {
        startHaebitVideoJob(shareCode, { title: '실패' }, {
            ownerKey: 'uid-fail|2026-12-04',
            renderVideo: async () => {
                throw new Error('boom');
            }
        });
        await waitUntil(() => getHaebitVideoJobStatus(shareCode).status === 'error');
    }

    assert.equal(getHaebitVideoJobStatus('keepA001').status, 'ready');
    assert.deepEqual(getCompletedHaebitVideo('keepA001'), Buffer.from('A'));
    assert.equal(findHaebitVideoJobShareCode('uid-keep|2026-12-04'), 'keepA001');
    // 실패는 상한으로 지우지 않고 만료로만 지운다.
    assert.equal(getHaebitVideoJobStatus('failB001').status, 'error');
});
