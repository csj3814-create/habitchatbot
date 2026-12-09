const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

const video = (kind, id) => ({ kind, id, title: `title ${id}` });
const videos = (kind, prefix, count) =>
    Array.from({ length: count }, (_, i) => video(kind, `${prefix}${String(i).padStart(10, '0')}`));
const ids = (list) => list.map((item) => item.id);

// Stub the network before loading: requiring the script must not run main().
// A stray request hangs and fails the test instead of reaching YouTube.
const get = test.mock.method(axios, 'get', () => new Promise(() => {}));
const post = test.mock.method(axios, 'post', () => new Promise(() => {}));
const exitCodeBefore = process.exitCode;
const script = require('../scripts/update_video_catalog');

test('requiring the script neither runs main nor touches the network', async () => {
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(get.mock.callCount(), 0);
    assert.equal(post.mock.callCount(), 0);
    assert.equal(process.exitCode, exitCodeBefore);
});

test('a short fetch that overlaps keeps the older entries after the new ones', () => {
    // 2026-12-09 shorts: the page gives the newest 100, 85 new + the first 15 we had.
    const existing = videos('shorts', 'o', 204);
    const fresh = videos('shorts', 'n', 85);
    const fetched = [...fresh, ...existing.slice(0, 15)];

    const { videos: result, action } = script.decidePlaylist(fetched, existing);

    assert.equal(action, 'merged');
    assert.equal(result.length, 289);
    assert.deepEqual(ids(result), [...ids(fresh), ...ids(existing)]);
    assert.equal(new Set(ids(result)).size, result.length);
});

test('a merge puts the fetched order first and the rest in their old order', () => {
    const [a, b, c, d, e, f, g, h, i, j] = videos('shorts', 'x', 10);
    const n = video('shorts', 'nnnnnnnnnnn');

    const { videos: result, action } = script.decidePlaylist([n, c, a], [a, b, c, d, e, f, g, h, i, j]);

    assert.equal(action, 'merged');
    assert.deepEqual(result, [n, c, a, b, d, e, f, g, h, i, j]);
});

test('a short fetch with nothing in common keeps the old list', () => {
    const existing = videos('shorts', 'o', 10);

    for (const fetched of [videos('shorts', 'n', 5), []]) {
        const { videos: result, action } = script.decidePlaylist(fetched, existing);

        assert.equal(action, 'kept');
        assert.deepEqual(result, existing);
    }
});

test('a fetch of at least 80% replaces the list, removals included', () => {
    const existing = videos('long', 'o', 10);
    const fetched = [video('long', 'nnnnnnnnnnn'), ...existing.slice(0, 7)];

    const { videos: result, action } = script.decidePlaylist(fetched, existing);

    assert.equal(action, 'replaced');
    assert.deepEqual(result, fetched);
});

test('a failed fetch keeps that playlist and lets the other one update', async () => {
    const oldLong = videos('long', 'l', 10);
    const oldShorts = videos('shorts', 's', 10);
    const newLong = [video('long', 'nnnnnnnnnnn'), ...oldLong];
    const playlists = [
        { id: 'PL_LONG', kind: 'long' },
        { id: 'PL_SHORTS', kind: 'shorts' }
    ];
    const fetchVideos = async (playlistId) => {
        if (playlistId === 'PL_SHORTS') throw new Error('HTTP 500');
        return newLong.map(({ id, title }) => ({ id, title }));
    };

    const { catalog, results } = await script.buildCatalog([...oldLong, ...oldShorts], {
        fetchVideos,
        playlists
    });

    assert.deepEqual(catalog, [...newLong, ...oldShorts]);
    assert.deepEqual(results.map((result) => result.action), ['replaced', 'kept']);
    assert.match(results[1].message, /PL_SHORTS \(shorts\).*HTTP 500/);
});

test('a playlist that comes back empty is kept and says so', async () => {
    const oldShorts = videos('shorts', 's', 10);

    const { catalog, results } = await script.buildCatalog(oldShorts, {
        fetchVideos: async () => [],
        playlists: [{ id: 'PL_SHORTS', kind: 'shorts' }]
    });

    assert.deepEqual(catalog, oldShorts);
    assert.equal(results[0].action, 'kept');
    assert.match(results[0].message, /got 0 videos, had 10.*Not overwriting/);
});

test('any kept playlist exits with STALE_EXIT_CODE, replaced or merged with 0', () => {
    const results = (...actions) => actions.map((action) => ({ kind: 'shorts', action, message: '' }));

    // update-video-catalog.yml checks for exit 2.
    assert.equal(script.STALE_EXIT_CODE, 2);
    assert.equal(script.exitCodeFor(results('replaced', 'merged')), 0);
    assert.equal(script.exitCodeFor(results('replaced', 'kept')), script.STALE_EXIT_CODE);
    assert.equal(script.exitCodeFor(results('kept', 'merged')), script.STALE_EXIT_CODE);
    assert.equal(script.exitCodeFor(results('kept')), script.STALE_EXIT_CODE);
});
