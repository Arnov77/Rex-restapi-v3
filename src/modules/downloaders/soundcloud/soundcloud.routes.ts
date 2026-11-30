import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { SoundcloudQuery, SoundcloudResponse } from './soundcloud.schemas.js';
import { downloadSoundcloud } from './soundcloud.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const soundcloudRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'soundcloud',
    windowSec: 60,
    max: 15,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many SoundCloud download requests',
  });
  const quota = app.quota({ message: 'Daily SoundCloud download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a SoundCloud track.',
        querystring: SoundcloudQuery,
        response: { 200: SoundcloudResponse },
      },
    },
    async (req) => {
      const result = await downloadSoundcloud(req.query.url);
      const base = publicBaseUrl(req);

      const url = await shortProxyUrl(base, result.audioUrl, {
        filename: `${result.title}.mp3`,
        contentType: 'audio/mpeg',
      });

      return {
        ok: true as const,
        data: {
          title: result.title,
          author: result.author,
          thumbnail: result.thumbnail,
          duration: result.duration,
          url,
          format: 'mp3' as const,
        },
      };
    },
  );
};

export default soundcloudRoutes;