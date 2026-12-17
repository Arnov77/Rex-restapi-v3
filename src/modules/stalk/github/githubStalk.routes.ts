import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { GithubStalkQuery, GithubStalkResponse } from './githubStalk.schemas.js';
import { stalkGithub } from './githubStalk.service.js';

const githubStalkRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'github-stalk',
    windowSec: 60,
    max: 20,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many GitHub stalk requests, try again shortly.',
  });

  app.get('/', {
    preHandler: [limit],
    schema: {
      tags: ['stalk'],
      summary: "Look up a GitHub profile's bio, repos, and follower count.",
      querystring: GithubStalkQuery,
      response: { 200: GithubStalkResponse },
    },
  }, async (req) => stalkGithub(req.query.username));
};

export default githubStalkRoutes;
