const test = require('node:test');
const assert = require('node:assert/strict');

const { renderHaebitSharePage, safeHttpUrl } = require('../utils/haebitSharePage');
const {
    buildHaebitSharePayloadFromRecord,
    buildHaebitVideoPayloadFromRecords
} = require('../modules/appFirebase');

test('renderHaebitSharePage escapes public record text and wires login actions', () => {
    const html = renderHaebitSharePage({
        token: 'abc123XY',
        pageTitle: '민수 <script>alert(1)</script>의 하루 해빛 기록',
        subtitle: '식단과 운동을 정리했어요.',
        date: '2026.06.04',
        points: 25,
        tags: ['식단', '운동'],
        inviteUrl: 'https://habitschool.web.app/?ref=ABC123',
        galleryMedia: [{
            url: 'https://cdn.example.com/meal.jpg',
            thumbUrl: 'https://cdn.example.com/meal-thumb.jpg',
            category: '식단',
            label: '아침'
        }],
        sections: [{
            key: 'diet',
            title: '식단',
            summary: '1개 식단 인증',
            ctaLabel: '나도 식단 기록하기',
            media: []
        }]
    });

    assert.match(html, /민수 &lt;script&gt;alert\(1\)&lt;\/script&gt;의 하루 해빛 기록/);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /https:\/\/cdn\.example\.com\/meal-thumb\.jpg/);
    assert.match(html, /data-login-action/);
    assert.match(html, /https:\/\/habitschool\.web\.app\/\?ref=ABC123/);
    assert.match(html, /좋아요/);
    assert.match(html, /댓글 달기/);
    assert.match(html, /나도 식단 기록하기/);
    assert.match(html, /\/video\/abc123XY/);
    assert.match(html, /하루 영상/);
});

test('safeHttpUrl rejects non-http links in public page media', () => {
    assert.equal(safeHttpUrl('javascript:alert(1)'), '');
    assert.equal(safeHttpUrl('data:text/html,hi'), '');
    assert.equal(safeHttpUrl('https://habitschool.web.app/simple/'), 'https://habitschool.web.app/simple/');
});

test('buildHaebitSharePayloadFromRecord respects public share settings', () => {
    const payload = buildHaebitSharePayloadFromRecord('uid-1', {
        id: 'uid-1_2026-06-04',
        date: '2026-06-04',
        userName: '민수',
        shareSettings: {
            hideIdentity: true,
            hideExercise: true
        },
        diet: {
            breakfastUrl: 'https://cdn.example.com/breakfast.jpg'
        },
        exercise: {
            cardioImageUrl: 'https://cdn.example.com/run.jpg'
        },
        metrics: {
            weight: 72,
            glucose: 90
        }
    }, {
        displayName: '민수',
        referralCode: 'ABC123'
    });

    assert.equal(payload.userName, '익명 학생');
    assert.equal(payload.sections.some((section) => section.key === 'diet'), true);
    assert.equal(payload.sections.some((section) => section.key === 'exercise'), false);
    assert.equal(payload.sections.some((section) => section.key === 'metrics'), false);
    assert.equal(payload.galleryMedia.some((media) => media.url.includes('run.jpg')), false);
    assert.equal(payload.inviteUrl, 'https://habitschool.web.app/?ref=ABC123');
});

test('buildHaebitVideoPayloadFromRecords keeps public media across yesterday and today', () => {
    const records = ['2026-06-17', '2026-06-18'].map((date, dayIndex) => ({
        id: `uid-1_${date}`,
        date,
        diet: {
            breakfastUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-breakfast.jpg`,
            lunchUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-lunch.jpg`,
            dinnerUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-dinner.jpg`,
            snackUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-snack.jpg`
        },
        exercise: {
            strengthList: [{
                videoUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-exercise.mp4`,
                videoThumbUrl: `https://firebasestorage.googleapis.com/day-${dayIndex}-exercise.jpg`
            }]
        },
        sleepAndMind: {
            gratitude: `${date} 감사일기`
        }
    }));

    records[0].shareSettings = { hideExercise: true };
    const payload = buildHaebitVideoPayloadFromRecords('uid-1', records, {
        displayName: '민수'
    });

    assert.equal(payload.sourceDays.length, 2);
    assert.equal(payload.gratitudeEntries.length, 2);
    assert.equal(payload.galleryMedia.length, 9);
    assert.deepEqual(
        [...new Set(payload.galleryMedia.map((item) => item.dateLabel))],
        ['2026.06.17', '2026.06.18']
    );
    assert.equal(
        payload.galleryMedia.some((item) => item.url.includes('day-0-exercise.mp4')),
        false
    );
    assert.equal(
        payload.galleryMedia.some((item) => item.url.includes('day-1-exercise.mp4')),
        true
    );
    assert.match(payload.pageTitle, /2/);
});

// 앱이 기록에 넣는 워치 세션 하나. 공개 페이지에는 이름·시간·거리만 나가야 한다.
const WATCH_SESSION = {
    label: '달리기',
    type: 'running',
    startEpochMillis: 1796341800000,
    endEpochMillis: 1796343720000,
    minutes: 32,
    distanceKm: 5.12,
    hr: [141, 152, 163],
    hrAvg: 153,
    hrMax: 171,
    route: [777, 888],
    kcal: 345,
    providerLabel: 'Samsung Health',
    aiAnalysis: '페이스가 고르게 유지됐어요'
};
const watchDay = (healthSessions, extra = {}) => ({
    id: 'uid-1_2026-12-03',
    date: '2026-12-03',
    exercise: { healthSessions },
    awardedPoints: { exercisePoints: 10 },
    ...extra
});
const exerciseMetrics = (log) =>
    buildHaebitSharePayloadFromRecord('uid-1', log, { displayName: '민수' }).sections.find((section) => section.key === 'exercise')?.metrics;

test('a watch workout shows its name, minutes and distance on the share page, and nothing more', () => {
    assert.deepEqual(exerciseMetrics(watchDay([WATCH_SESSION])), [{ label: '달리기', value: '32분 · 5.1km' }]);

    const payload = buildHaebitSharePayloadFromRecord('uid-1', watchDay([WATCH_SESSION]), { displayName: '민수' });
    const html = renderHaebitSharePage({ ...payload, token: 'abc123XY' }).replace(/<style>[\s\S]*?<\/style>/, '');
    assert.match(html, /달리기/);
    assert.match(html, /32분 · 5\.1km/);
    for (const text of [JSON.stringify(payload), html]) {
        assert.doesNotMatch(text, /141|153|171|777|888|345|Samsung|페이스|17963/);
    }

    // 이름은 화면에 그대로 나가지 않는다.
    const hostile = buildHaebitSharePayloadFromRecord('uid-1', watchDay([{ ...WATCH_SESSION, label: '<img src=x>' }]), {});
    assert.doesNotMatch(renderHaebitSharePage({ ...hostile, token: 'abc123XY' }), /<img src=x>/);
});

test('the share page shows only the watch workouts the app gallery would publish', () => {
    // 운동을 숨긴 날. 회원 설정은 진입점에서 기록에 얹힌다(test/public-share-visibility.test.js).
    assert.equal(exerciseMetrics(watchDay([WATCH_SESSION], { shareSettings: { hideExercise: true } })), undefined);

    // 앱은 2026-11-27 밤(v620)부터 갤러리에 싣는다.
    assert.deepEqual(exerciseMetrics(watchDay([WATCH_SESSION], { date: '2026-11-27' })), []);
    assert.equal(exerciseMetrics(watchDay([WATCH_SESSION], { date: '2026-11-28' })).length, 1);

    const values = (...sessions) => exerciseMetrics(watchDay(sessions.map((session) => (session ? { ...WATCH_SESSION, ...session } : session)))).map(({ value }) => value);
    assert.deepEqual(values(null, { minutes: 0 }, { minutes: 601 }, { startEpochMillis: 0 }, { endEpochMillis: WATCH_SESSION.startEpochMillis }), []);
    assert.deepEqual(values({ distanceKm: null }, { distanceKm: 0.04 }, { distanceKm: 301 }, { minutes: 1, distanceKm: undefined }), ['32분', '32분', '32분', '1분']);
    assert.deepEqual(values(...[1, 2, 3, 4, 5, 6].map((minutes) => ({ minutes, distanceKm: null }))), ['1분', '2분', '3분', '4분']);
    assert.deepEqual(exerciseMetrics(watchDay([{ ...WATCH_SESSION, label: '  ' }]))[0].label, '워치 운동');
    assert.deepEqual(exerciseMetrics(watchDay('not a list')), []);
});
