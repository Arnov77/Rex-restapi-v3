/**
 * Resolve "share page" URLs to the direct file behind them.
 *
 * File hosts (tmpfiles.org and similar) serve an HTML viewer at the link users
 * copy out of the app, and hide the real file behind a tokenised download URL.
 * Handing such a link to an <img> or to a renderer produces a blank picture,
 * because what comes back is HTML, not an image.
 *
 * This helper translates a viewer link into the direct download URL:
 *   - viewer page            -> scrape the host's download link
 *   - stale `/dl/<token>/…`  -> probe it, then re-scrape a fresh token
 *   - `/dl/<id>/<file>`      -> same, since these hosts also accept the short form
 *   - genuine file URLs      -> returned untouched
 *
 * Callers still need their own SSRF protection: this only rewrites the URL, it
 * does not validate where it points. Use `assertPublicUrl` / `ssrfSafeFetch`.
 */

export interface ShareHostRule {
  /** Matches the hostname (suffix match on the registrable domain). */
  host: string;
  /**
   * Extracts the direct file URL from the viewer HTML. Return null when the
   * page does not contain one (expired file, rate limited, layout change).
   */
  extract: (html: string, page: URL) => string | null;
}

/** `<a class="download" href="…">` — the anchor tmpfiles renders for the file. */
function extractAnchorHref(html: string, page: URL): string | null {
  const patterns = [
    /<a[^>]*class=["'][^"']*\bdownload\b[^"']*["'][^>]*href=["']([^"']+)["']/i,
    /<a[^>]*href=["']([^"']*\/(?:dl|download)\/[^"']+)["'][^>]*class=["'][^"']*\bdownload\b[^"']*["']/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern)?.[1];
    if (match) return new URL(match, page).href;
  }
  return null;
}

/** Any direct file link on the page — last resort when the anchor is missing. */
function extractAnyFileLink(html: string, page: URL): string | null {
  const match = html.match(
    /https?:\/\/[^"'\s<>]*?\/dl\/[^"'\s<>]+\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm)/i,
  );
  if (match) return match[0];
  const relative = html.match(/["'](\/dl\/[^"']+\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm))["']/i)?.[1];
  return relative ? new URL(relative, page).href : null;
}

export const SHARE_HOST_RULES: ShareHostRule[] = [
  {
    host: 'tmpfiles.org',
    extract: (html, page) => extractAnchorHref(html, page) ?? extractAnyFileLink(html, page),
  },
];

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const MEDIA_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|mp4|webm)$/i;

function ruleFor(hostname: string): ShareHostRule | undefined {
  const host = hostname.toLowerCase();
  return SHARE_HOST_RULES.find((r) => host === r.host || host.endsWith(`.${r.host}`));
}

function looksLikeDirectFile(pathname: string): boolean {
  return MEDIA_EXT.test(pathname);
}

async function fetchPage(url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(url, {
      signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; RexAPI/3.0)' },
    });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('html')) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function probeIsMedia(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(url, { signal, redirect: 'follow' });
    if (!res.ok) return false;
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    return type.startsWith('image/') || type.startsWith('video/');
  } catch {
    return false;
  }
}

/**
 * Rebuild the viewer URL for a stale `/dl/` link.
 * Both shapes must be handled:
 *   /dl/<token>/<id>/<file>  ->  /<id>/<file>
 *   /dl/<id>/<file>          ->  /<id>/<file>
 */
function viewerUrlFor(page: URL): string | null {
  const segments = page.pathname.split('/').filter(Boolean);
  if (segments[0] !== 'dl') return null;
  const viewerSegments = segments.length >= 4 ? segments.slice(2) : segments.slice(1);
  if (viewerSegments.length < 2) return null;
  return `${page.origin}/${viewerSegments.join('/')}`;
}

/**
 * @returns the direct file URL for known share hosts, or the input unchanged.
 * Never throws: an unresolved URL is returned as-is so callers keep their
 * previous behaviour instead of failing the request outright.
 */
export async function resolveShareUrl(rawUrl: string, signal?: AbortSignal): Promise<string> {
  let page: URL;
  try {
    page = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const rule = ruleFor(page.hostname);
  if (!rule) return rawUrl;

  // A `/dl/` link may be valid or stale — probe before trusting it.
  if (page.pathname.startsWith('/dl/')) {
    if (await probeIsMedia(rawUrl, signal)) return rawUrl;
    const viewer = viewerUrlFor(page);
    if (!viewer) return rawUrl;
    const html = await fetchPage(viewer, signal);
    return (html && rule.extract(html, page)) || rawUrl;
  }

  if (looksLikeDirectFile(page.pathname)) {
    // Ends in .jpg but may still be a viewer page on these hosts, so check the
    // actual response instead of trusting the extension.
    if (await probeIsMedia(rawUrl, signal)) return rawUrl;
  }

  const html = await fetchPage(rawUrl, signal);
  return (html && rule.extract(html, page)) || rawUrl;
}

export { IMAGE_EXT };
