import { setDefaultResultOrder } from 'node:dns';
setDefaultResultOrder('ipv4first');

import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { resolve } from 'node:path';

import { loadEnv } from './config/env.js';
import errorHandler from './plugins/errorHandler.js';
import supabasePlugin from './plugins/supabase.js';
import swaggerPlugin from './plugins/swagger.js';
import requestLogPlugin from './plugins/requestLog.js';
import authPlugin from './plugins/auth.js';
import rateLimitPlugin from './plugins/rateLimit.js';
import quotaPlugin from './plugins/quota.js';
import healthRoutes from './modules/health/health.routes.js';
import authRoutes from './modules/auth/auth.routes.js';
import apiKeyRoutes from './modules/apiKeys/apiKeys.routes.js';
import { closeAllProxyDispatchers } from './shared/http/proxyDispatcher.js';

//========[Tools]=======
import screenshotRoutes from './modules/tools/screenshot/screenshot.routes.js';
import presetFinderRoutes from './modules/tools/preset/presetFinder.routes.js';
import tgstickerRoutes from './modules/tools/tgsticker/sticker.routes.js';
import exifRoutes from './modules/tools/exif/exif.routes.js';
import shortlinkRoutes from './modules/tools/shortlinks/shortlinks.routes.js';
import qrRoutes from './modules/tools/qr/qr.routes.js';
import iplookupRoutes from './modules/tools/iplookup/iplookup.routes.js';
import translateRoutes from './modules/tools/translate/translate.routes.js';
import { shortlinksService } from './modules/tools/shortlinks/shortlinks.service.js';
// import hitamRoutes from './modules/tools/hitam/skinfilter.routes.js';
import removebgRoutes from './modules/tools/removebg/removebg.routes.js';
import changebgRoutes from './modules/tools/removebg/changebg.routes.js';
import ttsRoutes from './modules/tools/tts/tts.routes.js';
import ocrRoutes from './modules/tools/ocr/ocr.routes.js';
import animeRoutes from './modules/tools/anime/anime.routes.js';
import upscalerRoutes from './modules/tools/upscaler/upscaler.routes.js';
import hitamRoutes from './modules/tools/hitam/hitam.routes.js';
import tofigureRoutes from './modules/tools/tofigure/tofigure.routes.js';
import nsfwRoutes from './modules/tools/nsfw/nsfw.routes.js';
import randomMemeRoutes from './modules/tools/randomsticker/randomsticker.routes.js';
import randomStickerAdminRoutes from './modules/tools/randomsticker/randomsticker.admin.routes.js';
import combineRoutes from './modules/tools/combine/combine.routes.js';
import amRoutes from './modules/tools/am/am.routes.js';

//=========[Makers]========
import bratRoutes from './modules/makers/brat/brat.routes.js';
import quoteRoutes from './modules/makers/quote/quote.routes.js';
import welcomeRoutes from './modules/makers/welcome/welcome.routes.js';
import musicRoutes from './modules/tools/music/music.routes.js';
import iqcRoutes from './modules/makers/iqc/iqc.routes.js';
import qcRoutes from './modules/makers/qc/qc.routes.js';
import miqRoutes from './modules/makers/miq/miq.routes.js';
import smemeRoutes from './modules/makers/smeme/smeme.routes.js';
import lqRoutes from './modules/makers/lq/lq.routes.js';
import vcRoutes from './modules/makers/vc/vc.routes.js';
import achievementRoutes from './modules/makers/achievement/achievement.routes.js';
import captionRoutes from './modules/makers/caption/caption.routes.js';
import spotifyMetaRoutes from './modules/spotify/spotify.routes.js';
import mlbbCardRoutes from './modules/makers/mlbbcard/mlbbcard.routes.js';
import fakeffRoutes from './modules/makers/fakeff/fakeff.routes.js';
import fakeffduoRoutes from './modules/makers/fakeffduo/fakeffduo.routes.js';
import fakeffsquadRoutes from './modules/makers/fakeffsquad/fakeffsquad.routes.js';
import fakecallRoutes from './modules/makers/fakecall/fakecall.routes.js';
import visionRoutes from './modules/ai/vision/vision.routes.js';

//=======[AI]=======
import imagegenRoutes from './modules/ai/imagegen/imagegen.routes.js';
import sttRoutes from './modules/ai/stt/stt.routes.js';
import muslimAiRoutes from './modules/ai/muslim/muslimAi.routes.js';
import heruRoutes from './modules/ai/heru/heru.routes.js';

//======[DOWNLOADERS]========
import proxyRoutes from './modules/downloaders/_proxy/proxy.routes.js';
import shortRoutes from './modules/downloaders/_proxy/short.routes.js';
import tiktokRoutes from './modules/downloaders/tiktok/tiktok.routes.js';
import twitterRoutes from './modules/downloaders/twitter/twitter.routes.js';
import instagramRoutes from './modules/downloaders/instagram/instagram.routes.js';
import facebookRoutes from './modules/downloaders/facebook/facebook.routes.js';
import youtubeRoutes from './modules/downloaders/youtube/youtube.routes.js';
import ytmp3Routes from './modules/downloaders/youtube/ytmp3.routes.js';
import ytplayRoutes from './modules/downloaders/youtube/ytplay.routes.js';
import ttmp3Routes from './modules/downloaders/tiktok/ttmp3.routes.js';
import igmp3Routes from './modules/downloaders/instagram/igmp3.routes.js';
import pinterestRoutes from './modules/downloaders/pinterest/pinterest.routes.js';
import mediafireRoutes from './modules/downloaders/mediafire/mediafire.routes.js';
import spotifyRoutes from './modules/downloaders/spotify/spotify.routes.js';
import soundCloudRoutes from './modules/downloaders/soundcloud/soundcloud.routes.js';
import deezLoadRoutes from './modules/downloaders/deezload/deezload.routes.js';

//======[SEARCH]======
import pinSearch from './modules/search/pinterest/pinterest.routes.js';
import mangaRoutes from './modules/search/manga/manga.routes.js';
import lyricsRoutes from './modules/search/lyrics/lyrics.routes.js';

//=======[GAMES]=======
import asahotakRoutes from './modules/games/asahotak/asahotak.routes.js';
import caklontongRoutes from './modules/games/caklontong/caklontong.routes.js';
import family100Routes from './modules/games/family100/family100.routes.js';
import siapakahakuRoutes from './modules/games/siapakahaku/siapakahaku.routes.js';
import susunkataRoutes from './modules/games/susunkata/susunkata.routes.js';
import tebakbenderaRoutes from './modules/games/tebakbendera/tebakbendera.routes.js';
import tebakbendera2Routes from './modules/games/tebakbendera2/tebakbendera2.routes.js';
import tebakgambarRoutes from './modules/games/tebakgambar/tebakgambar.routes.js';
import tebakkabupatenRoutes from './modules/games/tebakkabupaten/tebakkabupaten.routes.js';
import tebakkalimatRoutes from './modules/games/tebakkalimat/tebakkalimat.routes.js';
import tebakkataRoutes from './modules/games/tebakkata/tebakkata.routes.js';
import tebakkimiaRoutes from './modules/games/tebakkimia/tebakkimia.routes.js';
import tebaklirikRoutes from './modules/games/tebaklirik/tebaklirik.routes.js';
import tebaktebakanRoutes from './modules/games/tebaktebakan/tebaktebakan.routes.js';
import tekatekiRoutes from './modules/games/tekateki/tekateki.routes.js';
import lengkapikalimatRoutes from './modules/games/lengkapiklimat/lengkapikalimat.routes.js';
import tebaklogoRoutes from './modules/games/tebaklogo/tebaklogo.routes.js';

//=================[FUN]=================
import cekkodamRoutes from './modules/fun/cek-kodam/cekkodam.routes.js';
import cekprimbonRoutes from './modules/fun/primbon/primbon.routes.js';

//=================[MYINSTANT]=================
import myInstantRoutes from './modules/myinstant/myinstants.routes.js';

//============≠====[STALK]=======≠=======
import instagramStalkRoutes from './modules/stalk/instagram/instagramStalk.routes.js';
import tiktokStalkRoutes from './modules/stalk/tiktok/tiktokStalk.routes.js';
import githubStalkRoutes from './modules/stalk/github/githubStalk.routes.js';
import youtubeStalkRoutes from './modules/stalk/youtube/youtubeStalk.routes.js';
import facebookStalkRoutes from './modules/stalk/facebook/facebookStalk.routes.js';

//===============================================
import meRoutes from './modules/me/me.routes.js';
import auditLogRoutes from './modules/auditLog/auditLog.routes.js';
import adminUsersRoutes from './modules/adminUsers/adminUsers.routes.js';
import changelogRoutes from '@modules/changelog/changelog.routes.js';
import requestLogRoutes from '@modules/requestLog/requestLog.routes.js';
import { initShortStore, sweep as sweepShortLinks } from './modules/downloaders/_proxy/short-store.js';
import { initLogger } from './shared/logger.js';
import { getBrowser, shutdown as shutdownBrowser } from './shared/browser/browserManager.js';

export interface BuildOpts {
  logger?: boolean;
}

export async function buildApp(opts: BuildOpts = {}): Promise<FastifyInstance> {
  const env = loadEnv();

  const trustProxy: boolean | string =
    env.TRUSTED_PROXIES.trim() === '*' ? true : env.TRUSTED_PROXIES;

  const app = Fastify({
    logger: opts.logger
      ? {
          level: env.LOG_LEVEL,
          transport:
            env.NODE_ENV === 'development'
              ? { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } }
              : undefined,
        }
      : false,
    trustProxy,
    bodyLimit: 10 * 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(errorHandler);
  await app.register(import('@fastify/sensible'));

  const corsOrigins = env.CORS_ORIGINS.trim();
  const corsWildcard = corsOrigins === '*';

  if (corsWildcard && env.NODE_ENV === 'production') {
    app.log.warn('WARNING: CORS_ORIGINS=* in production is a security risk! Set explicit origins.');
  }

  const resolvedOrigins = corsWildcard
    ? true
    : corsOrigins
      ? corsOrigins.split(',').map((s) => s.trim()).filter(Boolean)
      : false; // default kosong = tolak semua cross-origin request

  await app.register(import('@fastify/cors'), {
    origin: resolvedOrigins,
    credentials: !corsWildcard,
  });
  await app.register(import('@fastify/helmet'), {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'", // required for importmap + ld+json inline scripts
          'https://esm.sh',
          'https://static.cloudflareinsights.com',
        ],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://esm.sh', 'https://fonts.googleapis.com'],
        imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
        // Dashboard previews render video/audio responses from object URLs;
        // without media-src they inherit default-src 'self' and get blocked.
        mediaSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'", 'https://esm.sh', 'https://sahnaelftuqutevwoinj.supabase.co'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        objectSrc: ["'none'"],
        frameSrc: ["'none'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },
    frameguard: { action: 'deny' },
  });

  await app.register(import('@fastify/under-pressure'), {
    maxEventLoopDelay: 1000,
    maxHeapUsedBytes: 0,
    maxRssBytes: 1024 * 1024 * 1024,
    maxEventLoopUtilization: 0.95,
    retryAfter: 30,
    exposeStatusRoute: false,
    healthCheckInterval: 5000,
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', String(req.id));
  });

  await app.register(supabasePlugin);
  // /p/<id> links must resolve on any instance and outlive a restart.
  initShortStore(app.supabase, app.log);
  // Modules without a Fastify handle log through the app logger, not console.
  initLogger(app.log);
  await app.register(swaggerPlugin);
  await app.register(requestLogPlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(quotaPlugin);

  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024, // 20MB
      files: 1,
    },
  });

  // Routes
  await app.register(healthRoutes, { prefix: '/api' });
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(apiKeyRoutes, { prefix: '/api/keys' });
  
  //=======[Tools]=======
  await app.register(screenshotRoutes, { prefix: '/api/tools/screenshot' });
  await app.register(presetFinderRoutes, { prefix: '/api/tools/preset-finder' });
  await app.register(exifRoutes, { prefix: '/api/tools/exif' });
  await app.register(shortlinkRoutes, { prefix: '/api/tools/shortlink' });
  await app.register(qrRoutes, { prefix: '/api/tools/qr' });
  await app.register(iplookupRoutes, { prefix: '/api/tools/iplookup' });
  await app.register(translateRoutes, { prefix: '/api/tools/translate' });
  await app.register(ttsRoutes, { prefix: '/api/tools/tts' });
  await app.register(removebgRoutes, { prefix: '/api/tools/removebg' });
  await app.register(changebgRoutes, { prefix: '/api/tools/changebg' });
  await app.register(ocrRoutes, { prefix: '/api/tools/ocr' });
  await app.register(animeRoutes, { prefix: '/api/tools/anime' });
  await app.register(upscalerRoutes, { prefix: '/api/tools/upscaler' });
  await app.register(hitamRoutes, { prefix: '/api/tools/hitam' });
  await app.register(tofigureRoutes, { prefix: '/api/tools/tofigure' });
  await app.register(nsfwRoutes, { prefix: '/api/tools/nsfw' });
  await app.register(randomMemeRoutes, { prefix: '/api/tools/random-sticker' });
  await app.register(randomStickerAdminRoutes, { prefix: '/api/admin/randomSticker/packs' });
  await app.register(combineRoutes, { prefix: '/api/tools/combine' });
  await app.register(amRoutes, { prefix: '/api/tools/am' });
  
  //=======[MAKERS]=======
  await app.register(tgstickerRoutes, { prefix: '/api/maker/tgsticker' });
  await app.register(bratRoutes, { prefix: '/api/maker/brat' });
  // Kept at the old path too: existing bots and links point here.
  await app.register(quoteRoutes, { prefix: '/api/maker/xquote' });
  await app.register(quoteRoutes, { prefix: '/api/maker/quote' });
  await app.register(welcomeRoutes, { prefix: '/api/maker/welcome' });
  await app.register(musicRoutes, { prefix: '/api/tools/music-recognize' });
  await app.register(iqcRoutes, { prefix: '/api/maker/iqc' });
  await app.register(qcRoutes, { prefix: '/api/maker/qc' });
  await app.register(miqRoutes, { prefix: '/api/maker/miq' });
  await app.register(smemeRoutes, { prefix: '/api/maker/smeme' });
  await app.register(lqRoutes, { prefix: '/api/maker/lq' });
  await app.register(achievementRoutes, { prefix: '/api/maker/achievement' });
  await app.register(vcRoutes, { prefix: '/api/maker/vc' });
  await app.register(captionRoutes, { prefix: '/api/maker/caption' });

  //=======[SPOTIFY METADATA]=======
  await app.register(spotifyMetaRoutes, { prefix: '/api/spotify' });
  await app.register(mlbbCardRoutes, { prefix: '/api/maker/mlbb-card' });
  await app.register(fakeffRoutes, { prefix: '/api/maker/fakeff' });
  await app.register(fakeffduoRoutes, { prefix: '/api/maker/fakeffduo' });
  await app.register(fakeffsquadRoutes, { prefix: '/api/maker/fakeffsquad' });
  await app.register(fakecallRoutes, { prefix: '/api/maker/fakecall' });
  await app.register(visionRoutes, { prefix: '/api/ai/vision' });
  
  //=======[AI]======
  await app.register(imagegenRoutes, { prefix: '/api/ai/imagegen' });
  await app.register(sttRoutes, { prefix: '/api/ai/stt' });
  await app.register(muslimAiRoutes, { prefix: '/api/ai/muslim-ai' });
  await app.register(heruRoutes, { prefix: '/api/ai/heru-ai' });
  
  //======[DOWNLOADERS]=======
  await app.register(proxyRoutes, { prefix: '/api/downloader/proxy' });
  await app.register(shortRoutes, { prefix: '/p' });
  await app.register(tiktokRoutes, { prefix: '/api/downloader/tiktok' });
  await app.register(twitterRoutes, { prefix: '/api/downloader/twitter' });
  await app.register(instagramRoutes, { prefix: '/api/downloader/instagram' });
  await app.register(facebookRoutes, { prefix: '/api/downloader/facebook' });
  await app.register(youtubeRoutes, { prefix: '/api/downloader/youtube' });
  await app.register(ytmp3Routes, { prefix: '/api/downloader/ytmp3' });
  await app.register(ytplayRoutes, { prefix: '/api/downloader/ytplay' });
  await app.register(ttmp3Routes, { prefix: '/api/downloader/ttmp3' });
  await app.register(igmp3Routes, { prefix: '/api/downloader/igmp3' });
  await app.register(pinterestRoutes, { prefix: '/api/downloader/pinterest' });
  await app.register(mediafireRoutes, { prefix: '/api/downloader/mediafire' });
  await app.register(spotifyRoutes, { prefix: '/api/downloader/spotify' });
  await app.register(soundCloudRoutes, { prefix: '/api/downloader/soundcloud' });
  await app.register(deezLoadRoutes, { prefix: '/api/downloader/deezload' });
  
  //======[SEARCH]=====
  await app.register(pinSearch, { prefix: '/api/search/pinterest' });
  await app.register(mangaRoutes, { prefix: '/api/search/manga' });
  await app.register(lyricsRoutes, { prefix: '/api/search/lyrics' });

  //========[GAMES]=======
  await app.register(asahotakRoutes, { prefix: '/api/games/asahotak' });
  await app.register(caklontongRoutes, { prefix: '/api/games/caklontong' });
  await app.register(family100Routes, { prefix: '/api/games/family100' });
  await app.register(siapakahakuRoutes, { prefix: '/api/games/siapakahaku' });
  await app.register(susunkataRoutes, { prefix: '/api/games/susunkata' });
  await app.register(tebakbenderaRoutes, { prefix: '/api/games/tebakbendera' });
  await app.register(tebakbendera2Routes, { prefix: '/api/games/tebakbendera2' });
  await app.register(tebakgambarRoutes, { prefix: '/api/games/tebakgambar' });
  await app.register(tebakkabupatenRoutes, { prefix: '/api/games/tebakkabupaten' });
  await app.register(tebakkalimatRoutes, { prefix: '/api/games/tebakkalimat' });
  await app.register(tebakkataRoutes, { prefix: '/api/games/tebakkata' });
  await app.register(tebakkimiaRoutes, { prefix: '/api/games/tebakkimia' });
  await app.register(tebaklirikRoutes, { prefix: '/api/games/tebaklirik' });
  await app.register(tebaktebakanRoutes, { prefix: '/api/games/tebaktebakan' });
  await app.register(tekatekiRoutes, { prefix: '/api/games/tekateki' });
  await app.register(lengkapikalimatRoutes, { prefix: '/api/games/lengkapikalimat' });
  await app.register(tebaklogoRoutes, { prefix: '/api/games/tebaklogo' });

  //=================[FUN]=================
  await app.register(cekkodamRoutes, { prefix: '/api/fun/cek-kodam' });
  await app.register(cekprimbonRoutes, { prefix: '/api/fun/primbon' });

  //=================[MYINSTANT]=================
  await app.register(myInstantRoutes, { prefix: '/api/myinstant' });

  //============≠====[STALK]=======≠=======
  await app.register(instagramStalkRoutes, { prefix: '/api/stalk/instagram-stalk' });
  await app.register(tiktokStalkRoutes, { prefix: '/api/stalk/tiktok-stalk' });
  await app.register(githubStalkRoutes, { prefix: '/api/stalk/github-stalk' });
  await app.register(youtubeStalkRoutes, { prefix: '/api/stalk/youtube-stalk' });
  await app.register(facebookStalkRoutes, { prefix: '/api/stalk/facebook-stalk' });

  //============≠===========≠========
  await app.register(meRoutes, { prefix: '/api/me' });
  await app.register(auditLogRoutes, { prefix: '/api/keys/audit-log' });
  await app.register(adminUsersRoutes, { prefix: '/api/admin/users' });
  await app.register(changelogRoutes, { prefix: '/api/changelog' });
  await app.register(requestLogRoutes, { prefix: '/api/me/requests' });

  // Shortlink redirect
  const resolveAndRedirect = async (
    req: { params: unknown },
    reply: { header: (k: string, v: string) => any; code: (n: number) => any },
  ) => {
    const { id } = req.params as { id: string };
    const svc = shortlinksService(app.supabase);
    try {
      const link = await svc.resolve(id);
      const parsedUrl = new URL(link.url);
      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        return (reply as any).code(400).send("Invalid redirect target");
      }
      return (reply as any).header("cache-control", "no-store").redirect(link.url, 302);
    } catch {
      return (reply as any).code(404).send('Shortlink not found or expired');
    }
  };

  app.get('/s/:id', { schema: { hide: true } }, resolveAndRedirect as any);

  const staticRoot = env.STATIC_DIR ?? resolve(process.cwd(), 'public');
  await app.register(import('@fastify/static'), {
    root: staticRoot,
    wildcard: false,
  });

  // /docs used to be the Swagger UI. It is retired (the dashboard is the only
  // endpoint browser), but old links and bookmarks still point here — send
  // them to the dashboard instead of a dead end. 301 so search engines and
  // browsers update their copy.
  app.get('/docs', { schema: { hide: true } }, (_req, reply) =>
    reply.redirect('/dashboard#endpoints', 301),
  );
  app.get('/docs/*', { schema: { hide: true } }, (_req, reply) =>
    reply.redirect('/dashboard#endpoints', 301),
  );

  const HTML_PAGES = ['dashboard', 'login', 'admin', 'privacy', 'terms', 'reset'] as const;
  for (const page of HTML_PAGES) {
    app.get(
      `/${page}`,
      { schema: { hide: true } },
      (_req, reply) => {
        // The shell references versioned-at-deploy assets; caching it hides
        // every later deploy behind a stale copy (a stale dashboard kept
        // calling the retired /docs/json and showed a JSON parse error).
        reply.header('cache-control', 'no-cache, must-revalidate');
        return reply.sendFile(`${page}.html`);
      },
    );
  }

  if (env.SHORTLINK_BASE_URL) {
    app.get('/:id', { schema: { hide: true } }, async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!/^[A-Za-z0-9_-]{3,32}$/.test(id)) {
        return reply.code(404).send('Not found');
      }
      return resolveAndRedirect(req as any, reply as any);
    });
  }

  void getBrowser().catch((err) => app.log.warn({ err }, 'browser pre-warm failed'));

  // Expired /p/<id> rows would otherwise accumulate forever now that they
  // live in the database rather than process memory.
  const shortSweep = setInterval(() => {
    void sweepShortLinks().catch((err) => app.log.warn({ err }, 'short link sweep failed'));
  }, 5 * 60 * 1000);
  shortSweep.unref();

  app.addHook('onClose', async () => {
    clearInterval(shortSweep);
    await shutdownBrowser();
    await closeAllProxyDispatchers();
  });

  return app;
}
