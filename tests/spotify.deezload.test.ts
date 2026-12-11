import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Spotify downloads now go through the DeezLoad Telegram service:
//   track            -> POST /download/spotify
//   album / playlist -> POST /download/spotify/collection
//   bare song title  -> POST /download (inline search)

const deezloadMock = vi.fn();
const trackMock = vi.fn();
const collectionMock = vi.fn();
vi.mock('../src/modules/downloaders/deezload/deezload.service.js', () => ({
  downloadDeezload: (...args: unknown[]) => deezloadMock(...args),
  downloadDeezloadSpotify: (...args: unknown[]) => trackMock(...args),
  downloadDeezloadSpotifyCollection: (...args: unknown[]) => collectionMock(...args),
}));

const storeMock = vi.fn(() => 'fileid1');
vi.mock('../src/modules/downloaders/spotify/spotify.store.js', () => ({
  storeSpotifyFile: (...args: unknown[]) => storeMock(...(args as [])),
  contentTypeFor: () => 'audio/flac',
}));

vi.mock('../src/modules/downloaders/_proxy/proxy.token.js', () => ({
  shortProxyUrl: async () => 'https://api.example.com/p/x',
}));

const base = 'https://api.example.com';

function file(title: string, description: string | null, name: string, duration: number | null = null) {
  return {
    success: true,
    file_path: `/downloads/${name}`,
    file_name: name,
    file_token: 'token',
    title,
    description,
    duration,
  };
}

const { downloadSpotify } = await import('../src/modules/downloaders/spotify/spotify.service.js');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('spotify -> DeezLoad routing', () => {
  it('sends a track URL to /download/spotify and normalizes it', async () => {
    trackMock.mockResolvedValue(file('Song', 'Artist', 'song.flac', 210));

    const result = await downloadSpotify('https://open.spotify.com/intl-id/track/TRACK123?si=x', base);

    expect(trackMock).toHaveBeenCalledWith('https://open.spotify.com/track/TRACK123');
    expect(collectionMock).not.toHaveBeenCalled();
    expect(result.type).toBe('track');
    expect(result.tracks).toEqual([
      {
        title: 'Song',
        artist: 'Artist',
        album: null,
        playlist: null,
        duration: 210,
        url: 'https://api.example.com/p/x',
      },
    ]);
    expect(storeMock).toHaveBeenCalledWith('/downloads/song.flac', 'song.flac');
  });

  it('sends an album URL to /download/spotify/collection', async () => {
    collectionMock.mockResolvedValue({
      success: true,
      type: 'album',
      total: 2,
      jumlah: 2,
      lengkap: true,
      files: [file('One', 'Artist', 'one.flac'), file('Two', 'Artist', 'two.flac')],
    });

    const result = await downloadSpotify('https://open.spotify.com/album/ALBUM123', base);

    expect(collectionMock).toHaveBeenCalledWith('https://open.spotify.com/album/ALBUM123');
    expect(trackMock).not.toHaveBeenCalled();
    expect(result.type).toBe('album');
    expect(result.tracks.map((t) => t.title)).toEqual(['One', 'Two']);
  });

  it('sends a playlist URL to /download/spotify/collection', async () => {
    collectionMock.mockResolvedValue({
      success: true,
      type: 'playlist',
      total: 1,
      jumlah: 1,
      lengkap: true,
      files: [file('Only', 'Artist', 'only.flac')],
    });

    const result = await downloadSpotify('https://open.spotify.com/playlist/PLAYLIST123', base);

    expect(collectionMock).toHaveBeenCalledWith('https://open.spotify.com/playlist/PLAYLIST123');
    expect(trackMock).not.toHaveBeenCalled();
    expect(result.type).toBe('playlist');
    expect(result.tracks).toHaveLength(1);
  });

  it('sends a bare song title to /download', async () => {
    deezloadMock.mockResolvedValue(file('Golden Hour', 'Artist: JVKE\nAlbum: Golden Hour', 'golden.flac'));

    const result = await downloadSpotify('Golden Hour', base);

    expect(deezloadMock).toHaveBeenCalledWith('Golden Hour', undefined);
    expect(trackMock).not.toHaveBeenCalled();
    expect(collectionMock).not.toHaveBeenCalled();
    expect(result.type).toBe('track');
    expect(result.tracks[0]).toMatchObject({
      title: 'Golden Hour',
      artist: 'JVKE',
      album: 'Golden Hour',
    });
  });

  it('splits "title - artist" before calling /download', async () => {
    deezloadMock.mockResolvedValue(file('Golden Hour', 'Artist: JVKE', 'golden.flac'));

    await downloadSpotify('Golden Hour - JVKE', base);

    expect(deezloadMock).toHaveBeenCalledWith('Golden Hour', 'JVKE');
    expect(trackMock).not.toHaveBeenCalled();
  });
});
