import './setupEnv.js';
import { describe, expect, it } from 'vitest';

// ytplay decides between "download this URL" and "search for this text" using
// the same exact-hostname check as the other YouTube routes (it used to carry
// its own copy). These assertions pin that routing so the shared helper and
// the local leave it unchanged.

describe('isYoutubeHost (ytplay routing)', () => {
  const cases: Array<[string, boolean]> = [
    // Real YouTube URLs are treated as direct URLs.
    ['https://youtube.com/watch?v=x', true],
    ['https://www.youtube.com/watch?v=x', true],
    ['https://m.youtube.com/watch?v=x', true],
    ['https://youtu.be/abc', true],
    ['https://www.youtube-nocookie.com/embed/x', true],
    ['https://YOUTUBE.COM/watch?v=x', true],
    // Everything else falls through to a ytsearch query.
    ['https://notyoutube.com/x', false],
    ['https://youtube.com.evil.example/x', false],
    ['https://youtube.com@evil.example/x', false],
    ['https://evil.example/?youtube.com', false],
    ['hindia everything u are', false],
    ['', false],
  ];

  it.each(cases)('isYoutubeHost(%s) === %s', async (input, expected) => {
    const { isYoutubeHost } = await import('../src/modules/downloaders/youtube/youtube.schemas.js');
    expect(isYoutubeHost(input)).toBe(expected);
  });
});
