# Rex API

A single REST API for media downloaders, AI tools, image generators, games,
and web utilities — built for bots, apps, and automations. Fastify +
TypeScript, Supabase for persistence, and a live Swagger UI at `/docs` for
every endpoint below.

- **Live docs / try it out:** `/docs`
- **Dashboard (sign up, get a key, test endpoints):** `/dashboard`
- **Stack:** Fastify · TypeScript · Zod · Supabase

This README has three parts:

1. **[Using the API](#using-the-api)** — for anyone calling the hosted API.
2. **[Self-hosting](#self-hosting)** — local setup and the production stack;
   the full deployment guide is [docs/deploy.md](docs/deploy.md).
3. **[Development](#development)** — for working on this codebase.

---

## Using the API

### Authentication

Every request is authenticated with an API key, sent as a header:

```
X-API-Key: rex_xxxxxxxxxxxxxxxxxxxx
```

Get a key by registering an account through `/dashboard` (or `/api/auth/register`).
Unauthenticated requests are allowed on most endpoints too, at a lower,
IP-based daily quota — good for quick testing, not for production traffic.

### Quick example

```bash
curl "https://your-host/api/downloader/youtube?url=https://youtu.be/dQw4w9WgXcQ" \
  -H "X-API-Key: rex_xxxxxxxxxxxxxxxxxxxx"
```

Every endpoint follows the same response shape:

```json
{ "ok": true, "data": { ... } }
```

or, on error:

```json
{ "ok": false, "error": { "message": "..." } }
```

### Endpoint categories

The full, always-current list — with request/response schemas you can run
directly from the browser — lives at `/docs`. Here's the map of what's
available, grouped by base path:

| Base path | What's there |
|---|---|
| `/api/downloader/*` | YouTube, TikTok, Instagram, Facebook, Twitter/X, Pinterest, SoundCloud, Spotify, MediaFire — video/audio downloads and MP3 extraction |
| `/api/ai/*` | AI chat assistant, Islamic-knowledge assistant, image generation, speech-to-text |
| `/api/maker/*` | Image generators — quote cards, caption cards, meme stickers, Telegram stickers, achievement cards |
| `/api/tools/*` | Web utilities — screenshots, OCR, translation, text-to-speech, QR codes, EXIF metadata, background removal, IP lookup, shortlinks, NSFW detection |
| `/api/search/*` | Manga and Pinterest search |
| `/api/games/*` | Trivia and word-game endpoints (Indonesian-language content) |
| `/api/fun/*` | Novelty endpoints (Indonesian-language content) |
| `/api/me/*` | Self-service: your profile, API key, and daily usage |
| `/api/auth/*` | Register and sign in |

Operator-only endpoints (`/api/keys/*`, `/api/admin/*`) require a master key
and are documented in `/docs` as well, but aren't meant for public callers.

### Rate limits and quotas

| Tier | Rate limit | Daily quota |
|---|---|---|
| Anonymous (no key) | Shared per-IP budget | `ANON_DAILY_QUOTA` per IP |
| Registered user key | Per-endpoint | Enforced, per your plan |
| Master key (operator) | None | Unlimited |

Check your current usage anytime at `/api/me/usage` or on the `/profile` page.

---

## Self-hosting

Run your own instance. The step-by-step deployment guide, including Docker,
PM2, database setup, YouTube cookies, Spotify (DeezLoad), and troubleshooting,
lives in [docs/deploy.md](docs/deploy.md).

### Local quick start

```bash
cp .env.example .env
openssl rand -hex 32   # API_KEY_ENC_KEY
npm install
npm run dev
```

- Landing page: http://localhost:3000/
- Dashboard: http://localhost:3000/dashboard
- Admin console: http://localhost:3000/admin
- Swagger docs: http://localhost:3000/docs

At minimum, `.env` needs `JWT_SECRET`, `API_KEY_ENC_KEY`, `SUPABASE_URL`, and
`SUPABASE_SERVICE_ROLE_KEY`. Apply `supabase/schema.sql` and every migration
first, see [database](docs/deploy.md#3-database). Every other key is
documented in `.env.example`.

### Production

```bash
# requires .env and the database step; see docs/deploy.md
touch cookies.txt               # empty until you have YouTube cookies
docker compose up -d --build    # api, bgutil, cobalt
```

The stack runs on one network with a shared `downloads/` volume. DeezLoad
(Spotify) is opt-in: `docker compose --profile deezload up -d --build`.
`PUBLIC_BASE_URL` is required when `NODE_ENV=production`; the server refuses
to start without it.
Full sequence: [run with Docker](docs/deploy.md#7-run-with-docker-recommended).

Prefer Node with PM2? See
[run with Node + PM2](docs/deploy.md#8-run-with-node--pm2).

---

## Development

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Hot reload via `tsx watch` |
| `npm run build` | Compile to `dist/` via `tsc` |
| `npm run copy-assets` | Copy maker font assets + `data/` into `dist/` — only needed for a manual (non-Docker) production run; the Dockerfile copies the maker assets itself |
| `npm start` | Run `dist/server.js` |
| `npm test` | Run vitest |
| `npm run typecheck` | TypeScript check only |
| `npm run lint` | ESLint |
| `npm run format` | Prettier, writes in place |

### Project layout

```
src/
├── server.ts
├── app.ts                    # buildApp() — registers plugins + routes
├── bootstrap.ts              # first-start master API key provisioning
├── config/env.ts             # zod-validated env loader
├── plugins/                  # cross-cutting Fastify plugins
│   ├── auth.ts
│   ├── errorHandler.ts
│   ├── quota.ts
│   ├── rateLimit.ts
│   ├── supabase.ts
│   └── swagger.ts
├── shared/
│   ├── errors.ts
│   ├── geminiRotator.ts      # Gemini API key rotation
│   ├── groqRotator.ts        # Groq API key rotation
│   ├── serpapiRotator.ts
│   ├── browser/
│   └── utils/                # lruCache, ssrfGuard, netscapeCookies
└── modules/
    ├── health/
    ├── auth/
    ├── apiKeys/
    ├── auditLog/
    ├── adminUsers/
    ├── me/
    ├── quota/
    ├── rateLimit/
    ├── ai/
    │   ├── heru/             # AI chat (Hermes)
    │   ├── imagegen/         # Image generation (Cloudflare Workers AI)
    │   ├── muslim/           # Islamic-knowledge AI assistant
    │   └── stt/              # Speech-to-text (Groq Whisper)
    ├── downloaders/
    │   ├── youtube/          # yt-dlp wrapper
    │   ├── tiktok/
    │   ├── instagram/
    │   ├── facebook/
    │   ├── twitter/
    │   ├── pinterest/
    │   ├── soundcloud/
    │   ├── spotify/
    │   ├── mediafire/
    │   └── _proxy/           # Signed streaming proxy
    ├── makers/
    │   ├── brat/
    │   ├── quote/
    │   ├── smeme/
    │   ├── miq/
    │   ├── iqc/
    │   ├── lq/
    │   ├── qc/
    │   └── vc/
    ├── fun/
    │   ├── cek-kodam/
    │   └── primbon/
    ├── games/                # Trivia, word games, and similar (Indonesian content)
    ├── search/
    │   ├── manga/
    │   └── pinterest/
    └── tools/
        ├── screenshot/
        ├── exif/
        ├── shortlinks/
        ├── tgsticker/
        ├── qr/
        ├── nsfw/
        ├── ocr/
        ├── translate/
        ├── tts/
        ├── iplookup/
        ├── removebg/
        ├── hitam/
        ├── anime/
        ├── memesticker/
        ├── randomsticker/
        └── tofigure/
python/
└── deezload/
    ├── deezload_service.py           # FastAPI service
    ├── requirements.txt
    ├── .env
    ├── .env.example
    ├── logs/                         # Runtime logs (gitignored)
    ├── venv/                         # Virtual environment (gitignored)
    ├── __pycache__/                  # Auto-generated (gitignored)
    ├── sesi_scraper.session          # Telegram session (generated, gitignored)
    └── sesi_scraper.session-journal  # SQLite journal (auto-generated)
tests/
supabase/schema.sql
supabase/migrations/
data/                         # MaxMind .mmdb files (gitignored)
```

### Conventions

- **Routes** — declare Zod schemas; Swagger docs are generated from them automatically. Route paths are mounted under a module-specific prefix in `src/app.ts` — check there for the canonical path, since a route file's own path comments can drift.
- **Services** — business logic, throw `AppError`.
- **Repositories** — the only layer that touches `app.supabase`.
- **Plugins** — use `fastify-plugin` (`fp`) so decorators are visible to the parent scope.
- **User-facing text is English.** Error messages, Swagger descriptions, and UI copy are all English so the API and dashboard are usable outside Indonesia. Code comments can be in either language. The one deliberate exception is `games/*` and `fun/*` content — those endpoints serve Indonesian-language trivia and novelty content by design, and translating the content itself would defeat their purpose.

### Errors

`AppError(statusCode, code, message, details?, userMessage?)` — `message` is
logged internally and never sent to the client; `userMessage` (if provided)
is what the caller actually sees. If you don't pass `userMessage`, the
caller gets a generic message for that status code (see
`defaultUserMessage` in `src/shared/errors.ts`). When a specific reason is
useful to the caller (e.g. "this slug is taken"), pass it explicitly as
`userMessage` — don't rely on `message` reaching them, because it won't.

---

## Tier policy

| Tier | Rate limit | Daily quota |
|---|---|---|
| Master key | None | Unlimited |
| User key (`dailyLimit: null`) | Per-endpoint | Unlimited |
| User key (numeric `dailyLimit`) | Per-endpoint | Enforced |
| Anonymous (no key) | Shared budget | `ANON_DAILY_QUOTA` per IP |
