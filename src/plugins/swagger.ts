import fp from 'fastify-plugin';
import swagger from '@fastify/swagger';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';
import { mlbbDex } from '@shared/utils/mlbbdex.js';
import { MINECRAFT_ICONS } from '../modules/makers/achievement/achievement.schemas.js';

/** Item names for the MLBB multiselect. Fetched once at boot, then cached. */
let mlbbItemNamesCache: string[] = [];

function mlbbItemNames(): string[] {
  return mlbbItemNamesCache;
}

async function warmMlbbItems(): Promise<void> {
  try {
    const items = await mlbbDex.listItems();
    mlbbItemNamesCache = items.map((i) => i.name);
  } catch {
    /* offline / upstream down: the field stays a free-text input */
  }
}

/**
 * Swagger / OpenAPI auto-generation. Routes only need to declare their
 * schema with Zod and add `tags` + `summary` — docs appear at /docs.
 */
export default fp(
  async (app) => {
    void warmMlbbItems();

    await app.register(swagger, {
      openapi: {
        openapi: '3.1.0',
        info: {
          title: 'Rex API',
          description:
            'A single REST API for media downloaders, AI tools, image generators, ' +
            'games, and web utilities — built for bots, apps, and automations. ' +
            'Every endpoint below is documented and callable directly from this page.',
          version: '3.0.0',
        },
        servers: [{ url: '/', description: 'current host' }],
        components: {
          securitySchemes: {
            apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
            bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          },
        },
        // Order here controls the section order in /docs — grouped roughly by
        // what a new integrator would reach for first (auth/self-service),
        // then by feature area, then operator-only surfaces last.
        tags: [
          { name: 'health', description: 'Liveness and readiness checks.' },
          { name: 'auth', description: 'Register and sign in to get a JWT.' },
          { name: 'me', description: 'Self-service: your profile, API key, and usage.' },
          { name: 'download', description: 'Download media from YouTube, TikTok, Instagram, Spotify, and other platforms.' },
          { name: 'ai', description: 'AI-powered endpoints: chat, image generation, speech-to-text.' },
          { name: 'maker', description: 'Generate images: quote cards, captions, stickers, and similar.' },
          { name: 'tools', description: 'Web utilities: screenshots, OCR, translation, QR codes, background removal, and more.' },
          { name: 'spotify', description: 'Spotify catalog: artists, tracks, albums, playlists, podcasts.' },
          { name: 'search', description: 'Search manga, Pinterest, and song lyrics.' },
          { name: 'shortlink', description: 'Create and manage short URLs.' },
          { name: 'games', description: 'Trivia and word-game endpoints (Indonesian-language content).' },
          { name: 'fun', description: 'Novelty endpoints (Indonesian-language content).' },
          { name: 'api-keys', description: 'Operator: create, rotate, and revoke API keys.' },
          { name: 'admin-users', description: 'Operator: manage registered users.' },
          { name: 'admin', description: 'Operator: sticker pack administration.' },
          { name: 'audit-log', description: 'Operator: view admin action history.' },
        ],
      },

      transform: (args) => {
        const transformed = jsonSchemaTransform(args);

        // ── Multipart upload endpoints ──────────────────────────────────────
        // The dashboard renders a file picker only for a property declared as
        // type=string + format=binary. Zod cannot express that, so the schema
        // is rewritten here for endpoints that accept an upload.
        //
        // A GET cannot carry a body, so only non-GET operations get the file
        // field; the HTTP method lives on the route, not on the document.
        const method = String(args.route?.method ?? '').toUpperCase();
        const uploads: Record<string, string> = {
          '/music-recognize': 'File audio/video (mp3, m4a, aac, wav, ogg, opus, flac, mp4, webm).',
          '/ai/vision': 'File gambar (jpg, png, webp, gif).',
        };

        const upload = Object.entries(uploads).find(([path]) => args.url.includes(path));
        if (upload && method !== 'GET' && method !== 'HEAD') {
          const [, description] = upload;
          const t = transformed.schema as {
            body?: unknown;
            consumes?: string[];
          };
          t.body = {
            type: 'object',
            properties: {
              file: { type: 'string', format: 'binary', description },
            },
          };
          t.consumes = ['multipart/form-data'];
        }

        // ── Enum display labels ────────────────────────────────────────────────
        // Some enum values are stable API contracts (template ids) but read
        // badly in a dropdown. `x-enumNames` carries the human label; the
        // dashboard renders it and still submits the real value.
        if (args.url.includes('/mlbb-card')) {
          const LABELS: Record<string, string[]> = {
            template: ['Template 1', 'Template 2', 'Template 3'],
            medal: ['MVP', 'MVP (Kalah)', 'Emas', 'Perak', 'Perunggu', 'Tanpa Medal'],
            mode: ['Ranked', 'Classic'],
          };
          const params = (transformed.schema as { querystring?: { properties?: Record<string, any> } })
            ?.querystring?.properties;
          if (params) {
            for (const [key, names] of Object.entries(LABELS)) {
              const field = params[key];
              if (field?.enum) field['x-enumNames'] = names;
            }

            // `items` is a comma list in the API. Exposing it as an enum of item
            // names plus the multiselect flag makes the dashboard render
            // checkboxes instead of a free-text box.
            const itemsField = params['items'];
            if (itemsField) {
              const names = mlbbItemNames();
              if (names.length) {
                itemsField.enum = names;
                itemsField['x-enum-multiple'] = true;
                itemsField['x-enum-maxItems'] = 6;
                itemsField['x-enumNames'] = names;
                itemsField.description =
                  'Pilih hingga 6 item (opsional). Nilai dikirim sebagai daftar dipisah koma.';
              }
            }
          }
        }

        // ── Minecraft icon dropdown ────────────────────────────────────────────
        // `icon` accepts a name or an id; listing the names as an enum makes the
        // dashboard render a dropdown. Unknown values still resolve to Diamond.
        {
          const qs = (transformed.schema as { querystring?: { properties?: Record<string, any> } })
            ?.querystring?.properties;
          const iconField = qs?.['icon'];
          if (iconField) {
            const names = Object.keys(MINECRAFT_ICONS).map((k) =>
              k.replace(/\b\w/g, (c) => c.toUpperCase()),
            );
            iconField.enum = names;
            iconField['x-enumNames'] = names;
            iconField.description =
              'Nama ikon Minecraft (Stone, Diamond, Pig, ...). Nama lama yang tidak dikenal otomatis memakai Diamond.';
          }
        }

        // ── Auto multipart/form-data injection ──────────────────────────────────
        // Tambah route baru di sini tanpa perlu blok if terpisah.
        const MULTIPART_ROUTES: Record<string, { description: string; required?: boolean }> = {
          '/exif':      { description: 'Image file (jpeg, png, webp, tiff, heic)', required: true },
          '/stt':       { description: 'Audio file (mp3, mp4, ogg, wav, webm, m4a) — max 25MB. Optional if ?url= is already set.' },
          '/removebg':  { description: 'Image file (jpg, jpeg, png, webp) — max 10MB. Optional if ?image_url= is already set.' },
          '/changebg':  { description: 'Image file (jpg, jpeg, png, webp) — max 10MB. Optional if ?image_url= is already set.' },
          '/ocr':       { description: 'Image file (JPEG, PNG, WebP, GIF, BMP, TIFF, HEIC) — max 20MB. Optional if ?image= is already set.' },
          '/anime':     { description: 'Image file (JPEG, PNG) — max 20MB. Optional if ?image= is already set.' },
          '/hitam':     { description: 'Image file (JPEG, PNG) — max 20MB. Optional if ?image= is already set.' },
          '/tofigure':  { description: 'Image file (JPEG, PNG) — max 20MB. Optional if ?image= is already set.' },
          '/nsfw':      { description: 'Image or video file (JPEG, PNG, GIF, WebP, MP4) — max 20MB. Optional if ?image= is already set.' },
          '/upscaler':  { description: 'Image file (JPEG, PNG, WebP) — max 10MB. Optional if ?image= is already set.' },
          '/smeme':     { description: 'Image, GIF, or video file — max 50MB. Optional if ?url= is already set.' },
          // '/smeme':     { description: 'Image, GIF, or video file — max 50MB. Optional if ?url= is already set.' },
        };

        const matchedRoute = Object.entries(MULTIPART_ROUTES).find(([suffix]) => {
          const url = args.url.replace(/\/$/, '');
          return url === suffix || url.endsWith(suffix);
        });

        if (matchedRoute) {
          const [, { description, required }] = matchedRoute;
          transformed.schema = {
            ...transformed.schema,
            consumes: ['multipart/form-data'],
            body: {
              type: 'object',
              properties: {
                file: { type: 'string', format: 'binary', description },
              },
              ...(required ? { required: ['file'] } : {}),
            },
          };
        }
        
        const isHitamRoute =
          args.url === '/api/tools/hitam/' ||
          args.url === '/api/tools/hitam' ||
          args.url.endsWith('/hitam/') ||
          args.url.endsWith('/hitam');
 
        if (isHitamRoute) {
          transformed.schema = {
            ...transformed.schema,
            consumes: ['multipart/form-data'],
            body: {
              type: 'object',
              properties: {
                file: {
                  type: 'string',
                  format: 'binary',
                  description: 'Image file (JPEG, PNG) — max 20MB. Optional if ?image= is already set.',
                },
              },
            },
          };
        }
        
        const isTofigureRoute =
          args.url === '/api/tools/tofigure/' ||
          args.url === '/api/tools/tofigure' ||
          args.url.endsWith('/tofigure/') ||
          args.url.endsWith('/tofigure');
 
        if (isTofigureRoute) {
          transformed.schema = {
            ...transformed.schema,
            consumes: ['multipart/form-data'],
            body: {
              type: 'object',
              properties: {
                file: {
                  type: 'string',
                  format: 'binary',
                  description: 'Image file (JPEG, PNG) — max 20MB. Optional if ?image= is already set.',
                },
              },
            },
          };
        }

        const isNsfwRoute =
          args.url === '/api/tools/nsfw/' ||
          args.url === '/api/tools/nsfw' ||
          args.url.endsWith('/nsfw/') ||
          args.url.endsWith('/nsfw');
 
        if (isNsfwRoute) {
          transformed.schema = {
            ...transformed.schema,
            consumes: ['multipart/form-data'],
            body: {
              type: 'object',
              properties: {
                file: {
                  type: 'string',
                  format: 'binary',
                  description: 'Image or video file (JPEG, PNG, GIF, WebP, MP4) — max 20MB. Optional if ?image= is already set.',
                },
              },
            },
          };
        }

        return transformed;
      },
    });

    // The document is generated in memory; expose it on an internal path for
    // the dashboard's endpoint browser. /docs itself stays a 404 (app.ts).
    app.get('/internal/openapi/json', { schema: { hide: true } }, async () => app.swagger());

    // The Swagger UI is deliberately NOT served: the dashboard is the only
    // documented surface. The generated document still has to exist because
    // the dashboard fetches it to build its endpoint browser, so it is exposed
    // on an internal path and /docs returns 404 (see app.ts).
    //
    // Serving it here would put routePrefix back at '/docs' — do not. If the
    // UI is ever wanted again for local work, register swaggerUi behind a
    // dev-only check rather than restoring this block as-is.
  },
  { name: 'swagger', dependencies: [] },
);