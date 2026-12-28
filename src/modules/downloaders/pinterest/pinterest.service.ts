import { AppError, BadRequest } from '@shared/errors.js';
import { ssrfSafeFetch } from '@shared/utils/ssrfFetch.js';
import { ytdlpGetInfo } from '../youtube/ytdlp.js';

export interface PinterestResult {
  id: string;
  title: string | null;
  description: string | null;
  author: { name: string; username: string };
  board: string | null;
  thumbnail: string | null;
  media: Array<{ type: 'image' | 'video'; url: string; quality?: string }>;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Resolve pin.it short URL dan normalisasi ke www.pinterest.com. */
async function resolveUrl(url: string): Promise<{ pinId: string; canonical: string }> {
  let resolved = url;

  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* fall through — pin-id regex below will reject */
  }
  if (host === 'pin.it' || host.endsWith('.pin.it')) {
    // SSRF-safe: every redirect hop is validated (no private/metadata IPs).
    const res = await ssrfSafeFetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      timeoutMs: 10_000,
    });
    await res.arrayBuffer().catch(() => {});
    resolved = res.url || url;
  }

  const match = resolved.match(/\/pin\/(\d+)/i);
  if (!match?.[1]) throw BadRequest('Tidak bisa mengekstrak pin ID dari URL ini');

  const pinId = match[1];
  return { pinId, canonical: `https://www.pinterest.com/pin/${pinId}/` };
}

/** Fallback: image pin via oEmbed + konstruksi URL dari CDN pattern. */
async function scrapeImagePin(pinId: string): Promise<PinterestResult> {
  const oembedUrl = `https://www.pinterest.com/oembed.json?url=${encodeURIComponent(`https://www.pinterest.com/pin/${pinId}/`)}`;
  const res = await fetch(oembedUrl, {
    headers: { 'User-Agent': UA, 'Accept': 'application/json' },
  });

  if (!res.ok) throw new Error(`oEmbed gagal: ${res.status}`);
  const text = await res.text();
  const data = JSON.parse(text) as any;

  const thumbnail = data.thumbnail_url as string | undefined;
  if (!thumbnail) throw new Error('Tidak ada gambar di pin ini');

  // Konstruksi semua ukuran dari CDN pattern Pinterest
  // https://i.pinimg.com/236x/aa/bb/cc/hash.jpg → ganti size prefix
  const sizes = ['originals', '736x', '564x', '474x', '236x'];
  const media: PinterestResult['media'] = sizes
    .map((size) => ({
      type: 'image' as const,
      url: thumbnail.replace(/\/\d+x\/|\/originals\//, `/${size}/`),
      quality: size,
    }))
    .filter((m, i, arr) => arr.findIndex((x) => x.url === m.url) === i); // dedup

  return {
    id: pinId,
    title: data.title || null,
    description: null,
    author: {
      name: data.author_name ?? '',
      username: data.author_url?.split('/').filter(Boolean).pop() ?? '',
    },
    board: null,
    thumbnail,
    media,
  };
}

export interface PinterestVideoPin {
  pinId: string;
  /** Canonical pin page — the video is fetched from here, not from an m3u8. */
  pageUrl: string;
  title: string | null;
  author: { name: string; username: string };
  thumbnail: string | null;
}

export async function downloadPinterest(url: string): Promise<PinterestResult> {
  const { pinId, canonical } = await resolveUrl(url);

  // Coba yt-dlp dulu (video pin)
  try {
    const info = await ytdlpGetInfo(canonical);
    if (info.media.length > 0) {
      // Pinterest gives HLS only, and video/audio arrive as separate streams.
      // Those URLs are playlists, not media — returning them with a video
      // content type is what made the player refuse the file. The route
      // downloads and muxes instead, so only images are passed through.
      const images = info.media.filter((m) => m.type === 'image');
      const hasVideo = info.media.some((m) => m.type === 'video');

      if (hasVideo || images.length === 0) {
        throw Object.assign(new Error('PINTEREST_VIDEO_PIN'), {
          __videoPin: true,
          pageUrl: canonical,
          pinMeta: {
            id: pinId,
            title: info.title !== 'Untitled' ? info.title : null,
            author: info.author,
            thumbnail: info.thumbnail,
          },
        });
      }

      return {
        id: pinId,
        title: info.title !== 'Untitled' ? info.title : null,
        description: null,
        author: info.author,
        board: null,
        thumbnail: info.thumbnail,
        media: images.map((m) => ({
          type: 'image' as const,
          url: m.url,
          ...(m.quality ? { quality: m.quality } : {}),
        })),
      };
    }
  } catch (err: any) {
    // Grafik video: rute akan mengunduh + mux sendiri.
    if (err?.__videoPin) throw err;

    const msg = err.message ?? '';

    // Pin yang dihapus / privat: yt-dlp balas 404. Jangan teruskan sebagai 500.
    if (/HTTP Error 404|NotFound/i.test(msg)) {
      throw new AppError(
        404,
        'PINTEREST_PIN_NOT_FOUND',
        `Pin ${pinId} tidak ditemukan (mungkin sudah dihapus atau privat)`,
        undefined,
        'Pin Pinterest itu tidak bisa diakses — kemungkinan sudah dihapus atau privat.',
      );
    }

    // Kalau bukan video pin, fallback ke scraping gambar
    const isImagePin = /no video formats found/i.test(msg);
    if (!isImagePin) throw err;
  }

  // Fallback: image pin via scraping HTML
  return scrapeImagePin(pinId);
}