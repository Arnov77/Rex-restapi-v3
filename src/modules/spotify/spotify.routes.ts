import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '@shared/errors.js';
import { spotifyService } from './spotify.service.js';
import {
  SpotifyArtistQuery,
  SpotifyLookupQuery,
  SpotifySearchQuery,
  spotifyKindOf,
  type SpotifyKind,
} from './spotify.schemas.js';

/**
 * Spotify catalog lookups via the Apify Spotify Scraper server interface.
 * Every route accepts either a Spotify URL or a plain name in `q`.
 */
const spotifyRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily Spotify quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'spotify',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Spotify requests',
  });

  const lookupRoute = (kind: SpotifyKind, summary: string) => {
    app.get(
      `/${kind}`,
      {
        preHandler: [limit, quota],
        schema: { tags: ['spotify'], summary, querystring: SpotifyLookupQuery },
      },
      async (req) => {
        const ac = new AbortController();
        req.raw.once('close', () => ac.abort());
        const data = await spotifyService.lookup(kind, req.query, ac.signal);
        return { ok: true as const, data };
      },
    );
  };

  app.get(
    '/artist',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['spotify'],
        summary: 'Spotify artist: monthly listeners, followers, rank, top tracks, optional discography.',
        querystring: SpotifyArtistQuery,
      },
    },
    async (req) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());
      const { q, discography } = req.query;

      // A Spotify link already carries the id; only keyword lookups need a run
      // (run mode is the only path that returns full metrics by name).
      if (spotifyKindOf(q)) {
        const data = await spotifyService.lookup('artist', { q }, ac.signal);
        return { ok: true as const, data };
      }

      const data = await spotifyService.artistByName(q, { discography, signal: ac.signal });
      return { ok: true as const, data };
    },
  );

  app.get(
    '/artist/discography',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['spotify'],
        summary: 'All releases (albums, singles, EPs) of a Spotify artist URL.',
        querystring: SpotifyLookupQuery,
      },
    },
    async (req) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());
      const kind = spotifyKindOf(req.query.q);
      if (kind !== 'artist') {
        throw new AppError(
          400,
          'SPOTIFY_INVALID_INPUT',
          'Provide a Spotify artist URL for discography lookup.',
        );
      }
      const data = await spotifyService.artistDiscography(req.query.q, { signal: ac.signal });
      return { ok: true as const, count: data.length, data };
    },
  );
  lookupRoute('track', 'Spotify track: play count, album, duration, preview URL.');
  lookupRoute('album', 'Spotify album: label, release date, tracks with play counts.');
  lookupRoute('playlist', 'Spotify playlist: owner, followers, tracks.');
  lookupRoute('show', 'Spotify podcast show: publisher, description, cover.');
  lookupRoute('episode', 'Spotify podcast episode: duration, release date, preview.');

  app.get(
    '/search',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['spotify'],
        summary: 'Search Spotify by keyword (tracks, artists, albums, playlists).',
        querystring: SpotifySearchQuery,
      },
    },
    async (req) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());
      const results = await spotifyService.search(req.query, ac.signal);
      return { ok: true as const, count: results.length, data: results };
    },
  );
};

export default spotifyRoutes;
