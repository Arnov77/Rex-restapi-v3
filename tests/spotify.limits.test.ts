import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';

// A playlist used to be downloaded in full, three yt-dlp processes at a time,
// with no cap and no total deadline: a 2,000-track playlist held one request
// for hours. Now a hard track cap and a wall-clock deadline bound the work.

const execFileMock = vi.fn();
vi.mock('node:child_process', () => ({ execFile: (...args: unknown[]) => execFileMock(...args) }));

const parseFileMock = vi.fn();
vi.mock('music-metadata', () => ({ parseFile: (...a: unknown[]) => parseFileMock(...a) }));

const storeMock = vi.fn(() => 'fileid1');
vi.mock('../src/modules/downloaders/spotify/spotify.store.js', () => ({
  storeSpotifyFile: (...a: unknown[]) => storeMock(...(a as [])),
}));

vi.mock('../src/modules/downloaders/_proxy/proxy.token.js', () => ({
  shortProxyUrl: () => 'https://api.example.com/p/x',
}));

vi.mock('../src/modules/downloaders/youtube/ytdlp.js', () => ({
  getProxyArgs: () => [],
  YTDLP_CLIENT_ARGS_FALLBACK: [],
}));

process.env.SPOTIFY_CLIENT_ID = 'id';
process.env.SPOTIFY_CLIENT_SECRET = 'secret';

/** Spotify embed HTML carrying `n` tracks. */
function embedHtml(n: number): string {
  const trackList = Array.from({ length: n }, (_, i) => ({
    title: `Song ${i}`,
    subtitle: 'Artist',
    duration: 1000,
    uri: `spotify:track:track${i}`,
  }));
  const payload = { props: { pageProps: { state: { data: { entity: { name: 'Big Playlist', trackList } } } } } };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script>`;
}

let embedTracks = 0;

beforeEach(() => {
  vi.clearAllMocks();
  embedTracks = 0;

  // Spotify token + embed + track-batch enrichment endpoints.
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const u = String(url);
    if (u.includes('accounts.spotify.com')) {
      return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    }
    if (u.includes('/embed/playlist/')) {
      return new Response(embedHtml(embedTracks), { status: 200 });
    }
    if (u.includes('/v1/tracks?')) {
      const ids = new URL(u).searchParams.get('ids')?.split(',') ?? [];
      return new Response(JSON.stringify({ tracks: ids.map(() => ({ album: { name: 'Album' } })) }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });

  // Mimic yt-dlp writing the output file.
  execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: any) => {
    const outIdx = args.indexOf('--output');
    const template = outIdx >= 0 ? (args[outIdx + 1] ?? '') : '';
    const file = template.replace('%(ext)s', 'm4a');
    // Write nothing; downloadTrack's readdirSync check is exercised below.
    cb(null, '', '');
    void file;
  });
});

const { downloadSpotify, MAX_TRACKS } = await import('../src/modules/downloaders/spotify/spotify.service.js');

describe('spotify playlist limits', () => {
  it('rejects a playlist larger than the track cap without downloading anything', async () => {
    embedTracks = MAX_TRACKS + 1;

    await expect(
      downloadSpotify('https://open.spotify.com/playlist/PLAYLISTID123', 'https://api.example.com'),
    ).rejects.toThrow(/maksimal \d+ track|too large|413|track/i);

    // The cap must trip before any yt-dlp process is spawned.
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('stops before processing every track once the deadline passes', async () => {
    embedTracks = 6; // 2 batches of 3
    vi.useFakeTimers();
    try {
      // Each yt-dlp spawn burns 5 minutes of wall clock and writes its output
      // file, so batch one succeeds and batch two is what the deadline stops.
      execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: any) => {
        const outIdx = args.indexOf('--output');
        const template = outIdx >= 0 ? args[outIdx + 1]! : '';
        writeFileSync(template.replace('%(ext)s', 'm4a'), 'audio');
        vi.advanceTimersByTime(5 * 60 * 1000);
        cb(null, '', '');
      });

      const err = await downloadSpotify(
        'https://open.spotify.com/playlist/PLAYLISTID123',
        'https://api.example.com',
      ).catch((e) => e);

      expect(err?.statusCode).toBe(504);
      // Only the first batch ran; the deadline stopped it before batch two.
      expect(execFileMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
