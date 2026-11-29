import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  SearchQuery,
  RegionQuery,
  DetailQuery,
  UserQuery,
  PageQuery,
  SoundListResponse,
  SoundDetailResponse,
} from './myinstants.schemas.js';
import {
  searchSounds,
  getTrending,
  getBest,
  getRecent,
  getSoundDetail,
  getUserUploads,
  getUserFavorites,
} from './myinstants.service.js';

const myinstantsRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'myinstants',
    windowSec: 60,
    max: 30,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many MyInstants requests',
  });

  // ── GET /search?q=&page= ────────────────────────────────────────────────────
  app.get(
    '/search',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: 'Search sounds by keyword.',
        querystring: SearchQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { q, page } = req.query;
      const data = await searchSounds(q, page);
      return { ok: true as const, data };
    },
  );

  // ── GET /trending?q=&page= ──────────────────────────────────────────────────
  app.get(
    '/trending',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: 'Trending sounds by region code (e.g. "id", "us", "br").',
        querystring: RegionQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { q, page } = req.query;
      const data = await getTrending(q, page);
      return { ok: true as const, data };
    },
  );

  // ── GET /best?q=&page= ──────────────────────────────────────────────────────
  app.get(
    '/best',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: 'Best-of-all-time sounds by region code.',
        querystring: RegionQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { q, page } = req.query;
      const data = await getBest(q, page);
      return { ok: true as const, data };
    },
  );

  // ── GET /recent?page= ───────────────────────────────────────────────────────
  app.get(
    '/recent',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: 'Recently uploaded sounds.',
        querystring: PageQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { page } = req.query;
      const data = await getRecent(page);
      return { ok: true as const, data };
    },
  );

  // ── GET /detail?id= ─────────────────────────────────────────────────────────
  app.get(
    '/detail',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: 'Full details for a single sound by its ID.',
        querystring: DetailQuery,
        response: { 200: SoundDetailResponse },
      },
    },
    async (req) => {
      const { id } = req.query;
      const data = await getSoundDetail(id);
      return { ok: true as const, data };
    },
  );

  // ── GET /uploaded?username=&page= ───────────────────────────────────────────
  app.get(
    '/uploaded',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: "Sounds uploaded by a MyInstants user.",
        querystring: UserQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { username, page } = req.query;
      const data = await getUserUploads(username, page);
      return { ok: true as const, data };
    },
  );

  // ── GET /favorites?username=&page= ──────────────────────────────────────────
  app.get(
    '/favorites',
    {
      preHandler: [limit],
      schema: {
        tags: ['myinstants'],
        summary: "Sounds favorited by a MyInstants user.",
        querystring: UserQuery,
        response: { 200: SoundListResponse },
      },
    },
    async (req) => {
      const { username, page } = req.query;
      const data = await getUserFavorites(username, page);
      return { ok: true as const, data };
    },
  );
};

export default myinstantsRoutes;
