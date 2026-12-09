/**
 * Refresh data/videoCatalog.json from the two 출연 영상 playlists.
 * Runs weekly in .github/workflows/update-video-catalog.yml; run it by hand
 * to pick up a new video sooner.
 *
 *   node scripts/update_video_catalog.js
 *
 * These playlists use the short `PL` + 11 id format, which YouTube's RSS feed
 * rejects (HTTP 500/404), so this reads the playlist page and
 * follows the web client's continuation calls instead. The result is committed
 * so the server never scrapes YouTube itself; it embeds these titles at boot
 * (utils/videoCatalog.js).
 *
 * Each playlist is decided on its own (decidePlaylist), so one bad fetch no
 * longer holds back the other. When a playlist is kept as it was, the file is
 * still written and the script exits with STALE_EXIT_CODE; the workflow
 * commits what did update and then opens an issue.
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const PLAYLISTS = [
    { id: 'PLdVWJNYK0Cg8', kind: 'long' },
    { id: 'PLG8W47QZ3yXg', kind: 'shorts' }
];

const OUTPUT_PATH = path.join(__dirname, '..', 'data', 'videoCatalog.json');
const USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const REPLACE_RATIO = 0.8;
// Kept in step with the "Refresh catalog" step of update-video-catalog.yml.
const STALE_EXIT_CODE = 2;

function collect(node, videos, continuations) {
    if (!node || typeof node !== 'object') return;

    const lockup = node.lockupViewModel;
    if (lockup?.contentId) {
        videos.push({
            id: lockup.contentId,
            title: lockup.metadata?.lockupMetadataViewModel?.title?.content || ''
        });
    }

    const shorts = node.shortsLockupViewModel;
    if (shorts) {
        const id = shorts.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
        if (id) videos.push({ id, title: shorts.overlayMetadata?.primaryText?.content || '' });
    }

    if (node.continuationCommand?.token) continuations.push(node.continuationCommand.token);

    for (const key of Object.keys(node)) collect(node[key], videos, continuations);
}

async function fetchPlaylist(playlistId) {
    const page = await axios.get(`https://www.youtube.com/playlist?list=${playlistId}&hl=ko`, {
        headers: { 'user-agent': USER_AGENT, 'accept-language': 'ko-KR' },
        responseType: 'text'
    });
    const html = page.data;
    const initialData = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
    const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
    const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
    if (!initialData || !apiKey || !clientVersion) {
        throw new Error(`Playlist page layout changed: ${playlistId}`);
    }

    const videos = [];
    const pending = [];
    collect(JSON.parse(initialData[1]), videos, pending);

    const seen = new Set();
    while (pending.length) {
        const token = pending.shift();
        if (seen.has(token)) continue;
        seen.add(token);

        const response = await axios.post(
            `https://www.youtube.com/youtubei/v1/browse?key=${apiKey[1]}`,
            {
                context: { client: { clientName: 'WEB', clientVersion: clientVersion[1], hl: 'ko', gl: 'KR' } },
                continuation: token
            },
            { headers: { 'user-agent': USER_AGENT } }
        );
        collect(response.data, videos, pending);
    }

    return [...new Map(videos.map((video) => [video.id, video])).values()];
}

function loadExisting() {
    try {
        return JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
    } catch {
        return [];
    }
}

/**
 * One playlist's next entries. `fetched` is this run's list as YouTube gave it
 * (newest first), or null when the fetch failed; `existing` is the playlist's
 * current entries in catalog order. `action` is 'replaced', 'merged' or 'kept'.
 */
function decidePlaylist(fetched, existing) {
    if (!fetched) return { videos: existing, action: 'kept' };

    // Close to the old count: take it as is, so a few real removals go through.
    if (fetched.length >= existing.length * REPLACE_RATIO) {
        return { videos: fetched, action: 'replaced' };
    }

    // Fewer than before. Since 2026-11 the shorts page gives only its newest
    // 100 and the continuation comes back empty, so put those first and keep
    // the older ones it no longer shows. With no id in common there may be a
    // gap in between, or this is a consent wall / half-rendered page: never
    // shrink the list on that, keep it as it was.
    // A merge cannot tell a short removed from the playlist from an older one
    // the page no longer shows, so a removed short stays in the catalog until
    // it is removed by hand.
    const fetchedIds = new Set(fetched.map((video) => video.id));
    if (!existing.some((video) => fetchedIds.has(video.id))) {
        return { videos: existing, action: 'kept' };
    }
    return {
        videos: [...fetched, ...existing.filter((video) => !fetchedIds.has(video.id))],
        action: 'merged'
    };
}

/**
 * The next catalog, one playlist at a time: a playlist that fails or comes
 * back unusable keeps its entries and the others still update.
 */
async function buildCatalog(existing, { fetchVideos = fetchPlaylist, playlists = PLAYLISTS } = {}) {
    const catalog = [];
    const results = [];

    for (const playlist of playlists) {
        const label = `${playlist.id} (${playlist.kind})`;
        const before = existing.filter((video) => video.kind === playlist.kind);
        let fetched = null;
        let error = null;
        try {
            fetched = (await fetchVideos(playlist.id)).map((video) => ({
                kind: playlist.kind,
                id: video.id,
                title: video.title
            }));
        } catch (fetchError) {
            error = fetchError;
        }

        const { videos, action } = decidePlaylist(fetched, before);
        let message = `${label}: ${videos.length} videos (was ${before.length})`;
        if (error) {
            message = `${label}: fetch failed (${error.message}). Kept ${before.length} videos.`;
        } else if (action === 'kept') {
            message = `${label}: got ${fetched.length} videos, had ${before.length}, none in common. Not overwriting.`;
        } else if (action === 'merged') {
            message += `: got the newest ${fetched.length}, kept ${videos.length - fetched.length} older ones`;
        }

        catalog.push(...videos);
        results.push({ kind: playlist.kind, action, message });
    }

    return { catalog, results };
}

/** STALE_EXIT_CODE when any playlist was kept as it was, otherwise 0. */
function exitCodeFor(results) {
    return results.some((result) => result.action === 'kept') ? STALE_EXIT_CODE : 0;
}

async function main() {
    const existing = loadExisting();
    const { catalog, results } = await buildCatalog(existing);
    results.forEach(({ action, message }) => (action === 'kept' ? console.warn : console.log)(message));

    const known = new Set(existing.map((video) => video.id));
    const added = catalog.filter((video) => !known.has(video.id));
    added.forEach((video) => console.log(`+ ${video.kind} ${video.id} ${video.title}`));

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(catalog, null, 1)}\n`);
    console.log(`Wrote ${catalog.length} videos (${added.length} new) to ${OUTPUT_PATH}`);

    const exitCode = exitCodeFor(results);
    if (exitCode !== 0) {
        console.warn(`A playlist was kept as it was (exit ${exitCode}).`);
        process.exitCode = exitCode;
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}

module.exports = { PLAYLISTS, STALE_EXIT_CODE, buildCatalog, decidePlaylist, exitCodeFor };
