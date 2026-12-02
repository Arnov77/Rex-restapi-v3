# Deployment runbook

This is the sequence for putting Rex API on a server: Docker (recommended),
plain Node with PM2, and the optional YouTube and Spotify helpers. Every step
is one action, in the order that works.

Not covered here: calling the API (see [README](../README.md#using-the-api))
and working on the code (see [README](../README.md#development)). Every
configuration key, with defaults, lives in
[`.env.example`](../.env.example).

Legend, per command. Tags combine where a step is more than one thing.

| Tag | Meaning |
|---|---|
| `[safe]` | Read-only or local. Run anytime. |
| `[operator]` | Writes production state: database, containers, services. |
| `[manual]` | Leaves the terminal: browser, Telegram, DNS, reverse proxy. |

## TL;DR

```bash
# 1. config
cp .env.example .env            # then fill the required keys (step 2)

# 2. database
# [manual] Supabase SQL editor: run schema.sql, then every migration in order

# 3. run
docker compose up -d --build

# 4. bootstrap the master key (step 4), then verify
curl -s http://127.0.0.1:3000/api/health
```

Steps 3 and 4 assume the compose file in this repository. DeezLoad is behind the
`deezload` Compose profile and needs `python/deezload/.env` plus a Telegram
session before it starts (step 5). The rest of this document explains each
step, the non-Docker path, and the optional services.

## 1. Prerequisites

Docker path:

```bash
# [operator]
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker --version
docker compose version   # recent v2, for create_host_path in docker-compose.yml
```

Non-Docker path:

```bash
# [operator]
apt update && apt install -y \
  nodejs ffmpeg deno \
  python3.11 python3.11-venv curl git
node --version   # v20 minimum, v22 recommended
```

Chromium is needed by the endpoints that render pages through `withPage`:
`screenshot`, `combine`, `brat`, `quote`, `miq`, `achievement`, `smeme`,
`caption`, `iqc`, and `qc`. The Docker image bundles it. Running on Node,
pick one.

```bash
# Option A, system Chromium (what the Dockerfile does) [operator]
apt install -y chromium fonts-liberation fonts-noto-color-emoji \
  libnss3 libxss1 libasound2
```

Then set `CHROME_BIN=/usr/bin/chromium` in `.env`.

```bash
# Option B, Playwright downloads its own build [safe]
npx playwright-core install --with-deps chromium
```

With Option B leave `CHROME_BIN` unset. Every other endpoint works without a
browser.

## 2. Configure `.env`

```bash
# [safe]
cp .env.example .env
openssl rand -hex 32   # API_KEY_ENC_KEY
```

Fill these before the first start.

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | Yes | 32 characters minimum |
| `API_KEY_ENC_KEY` | Yes | 64 hex characters, output of the command above |
| `SUPABASE_URL` | Yes | Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Service role, never the anon key |
| `PUBLIC_BASE_URL` | Production | Origin used in every link we hand back. The server refuses to start with `NODE_ENV=production` and this unset. |
| `MASTER_API_KEY_BOOTSTRAP` | First start only | `rex_<base64url>`, see step 4 |
| `DEEZLOAD_INTERNAL_URL` | Spotify | `http://deezload:8001/download` under compose, `http://127.0.0.1:8001/download` on PM2. Set it explicitly: an empty value is not treated as "use the default". |
| `DEEZLOAD_INTERNAL_SECRET` | Spotify | Must be identical to the value in `python/deezload/.env` |
| `COBALT_API_URL` | Downloaders | `http://cobalt:9000/` under compose. Defaults to the public instance. |

Deploying without `PUBLIC_BASE_URL` is a hard failure on purpose: download
links are signed, and a wrong origin produces links that point at the wrong
host.

## 3. Database

```text
[manual] In the Supabase SQL editor:
1. run supabase/schema.sql
2. run every file in supabase/migrations/ in filename order
```

Then expose the custom schema, in the Supabase dashboard under Settings, API,
Exposed schemas: add `rexapi` to the list next to `public`.

The server connects with the service role and keeps its tables in `rexapi`
(`src/plugins/supabase.ts`). Without the exposed-schema step, PostgREST
answers `PGRST106` and every database call fails. Every table is
RLS-enabled with no policies, so only the service role can read it — the
`rexapi` schema is exposed, not opened to `anon`/`authenticated`.

## 4. Bootstrap the master key

```bash
# [safe] generate
node -e "console.log('rex_' + require('crypto').randomBytes(32).toString('base64url'))"
```

Put it in `.env` as `MASTER_API_KEY_BOOTSTRAP=rex_...` and start the server once.
Wait for the log line `provisioned master API key`, then remove the key from
`.env` and restart. Leaving it in place keeps a plaintext master key on disk
for no benefit.

## 5. Optional: Spotify (DeezLoad)

`/api/downloader/spotify` calls a Python FastAPI service that downloads FLAC
through a Telegram userbot. The service is `python/deezload`, and in Compose
it sits behind the `deezload` profile so the rest of the stack runs without it.

```bash
# [operator] the host virtualenv is used to generate the Telegram session,
# even when the service itself will run in the container
cd python/deezload
python3.11 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
deactivate
```

Create `python/deezload/.env`:

```env
TG_API_ID=
TG_API_HASH=
DEEZLOAD_INTERNAL_SECRET=
DEEZLOAD_DOWNLOAD_DIR=/downloads
```

- `TG_API_ID` and `TG_API_HASH` come from https://my.telegram.org, API
  Development Tools, create an application (`[manual]`).
- `DEEZLOAD_INTERNAL_SECRET` must match the API's `.env`. The service rejects
  every call with `401 unauthorized` when the two differ or either is empty.
- `DEEZLOAD_DOWNLOAD_DIR` is the path inside the container under compose. On
  PM2 use an absolute host path, and the same value in the API's `.env`.

Generate the Telegram session once:

```bash
# [manual] interactive: phone number, OTP, 2FA if set
cd python/deezload
source venv/bin/activate
uvicorn deezload_service:app --host 127.0.0.1 --port 8001
```

`sesi_scraper.session` appears when the login succeeds. Stop the process once
it exists. That file is a live Telegram login: never commit it, never share
it (it is gitignored, and `.dockerignore` keeps it out of the image).

Start Compose with the profile when the two files exist:

```bash
# [operator]
docker compose --profile deezload up -d --build
```

## 6. Optional: YouTube (yt-dlp)

`/api/downloader/youtube` shells out to `yt-dlp`. It works without this setup
until YouTube rate-limits or flags the server IP, then you need cookies, a PO
Token provider, and possibly a proxy. Skip this section if you do not serve
YouTube downloads.

### 6.1 Install yt-dlp

```bash
# [operator]
curl -sS https://bootstrap.pypa.io/get-pip.py | python3.11
python3.11 -m pip install yt-dlp
python3.11 -m pip install bgutil-ytdlp-pot-provider

# verify
yt-dlp --version
which yt-dlp              # /usr/local/bin/yt-dlp
head -1 "$(which yt-dlp)" # #!/usr/bin/python3.11
```

The Docker image installs the standalone binary and skips this step.

### 6.2 PO Token provider (bgutil)

YouTube requires a PO Token to avoid bot detection. Under compose it is the
`bgutil` service. Standalone:

```bash
# [operator]
docker run -d --name bgutil-provider --restart unless-stopped \
  -p 4416:4416 \
  brainicism/bgutil-ytdlp-pot-provider
```

```bash
# [safe] verify
curl -X POST http://127.0.0.1:4416/get_pot \
  -H "Content-Type: application/json" \
  -d '{"videoId": "dQw4w9WgXcQ", "clientName": "WEB"}'
# expect JSON with a populated poToken
```

### 6.3 yt-dlp config

```bash
# [operator]
mkdir -p ~/.config/yt-dlp
cat > ~/.config/yt-dlp/config << 'EOF'
--extractor-args "youtube:po_token=web+fetch_pot"
--extractor-args "youtube:getpot_bgutil_url=http://127.0.0.1:4416"
--js-runtimes node
--remote-components ejs:github
EOF
```

What each flag does:

- `po_token=web+fetch_pot` asks yt-dlp to fetch a PO Token from bgutil.
- `getpot_bgutil_url` points at the provider on port 4416.
- `--js-runtimes node` enables Node as a JS runtime; the default is Deno only.
- `--remote-components ejs:github` downloads the JS challenge solver from
  GitHub, cached after the first run.

Some distributions name the binary `nodejs`:

```bash
# [operator] only if `yt-dlp -v` reports no node runtime
ln -sf /usr/bin/nodejs /usr/local/bin/node
```

Under compose, the `Dockerfile` writes this config for the `node` user and
points the provider at `http://bgutil:4416`. Nothing to do here.

### 6.4 Cookies

Server IPs are usually flagged, so cookies are the normal case, not the
exception.

```text
[manual]
1. Install the "Get cookies.txt LOCALLY" extension in Chrome or Firefox.
2. Log in to youtube.com with an account that is used regularly.
3. Export cookies for youtube.com.
4. Put the file at ./cookies.txt on the server (compose mounts it).
```

Then set `YTDLP_COOKIES_PATH=./cookies.txt` in `.env`. Refresh every 2 to 4
weeks; an actively used account lasts longer than a fresh one.

### 6.5 Proxy (optional)

If the server IP is already flagged, add an HTTP proxy:

```env
YTDLP_PROXY_URL=http://username:password@ip:port
```

### 6.6 End-to-end test

```bash
# [safe]
yt-dlp --cookies ./cookies.txt "ytsearch1:despacito" --list-formats
```

A working setup lists real formats such as `140 m4a audio only` or `137 mp4
1920x1080`. Only `sb0/sb1/sb2 mhtml storyboard` means cookies or bgutil are
not working; see troubleshooting below.

## 7. Run with Docker (recommended)

`docker-compose.yml` starts `api`, `bgutil`, and `cobalt` on one network.
`deezload` joins them only with the `deezload` profile. Service names are the
hostnames the API uses, which is why `COBALT_API_URL` and
`DEEZLOAD_INTERNAL_URL` point at `cobalt` and `deezload` instead of localhost.

Files the compose file expects (all gitignored):

```text
.env                                  API config
cookies.txt                           required by the bind; touch it if unused
downloads/                            shared by api and deezload
python/deezload/.env                  only with the deezload profile
python/deezload/sesi_scraper.session  only with the deezload profile
```

```bash
# [operator]
touch cookies.txt           # empty is fine until you have YouTube cookies
mkdir -p downloads
chown 1000:1000 downloads   # api runs as uid 1000 and deletes expired tracks here
docker compose up -d --build
docker compose ps
```

Compose sets `NODE_ENV=production` for the api service regardless of what
`.env` says. Running the production image in development mode leaves CORS
open and the in-process caches off.

The API binds `127.0.0.1:3000` only. Put nginx or Caddy in front of it
(`[manual]`), and point that proxy at `http://127.0.0.1:3000`.

If `cookies.txt` is missing, compose fails with a bind error instead of
silently creating an empty directory, which is what the `create_host_path:
false` entry is for.

Rollback: `docker compose down`. Images and the database survive.

## 8. Run with Node + PM2

The repository ships `deploy/ecosystem.config.cjs`, which runs `dist/server.js`
and the DeezLoad service side by side. Use this path when you do not want
Docker for the API.

```bash
# [operator]
npm ci
npm run build          # also copies maker assets and data/ into dist/
pm2 start deploy/ecosystem.config.cjs
pm2 save
pm2 logs --lines 50
```

- `deploy/ecosystem.config.cjs` runs DeezLoad from `python/deezload/venv`,
  so complete step 5 first.
- DeezLoad binds `127.0.0.1:8001` in this mode. Nothing to expose.
- Chromium for the maker endpoints comes from step 1, Option A or B.

Rollback: `pm2 delete all`, then `git checkout <previous-tag>` and rebuild.

## 9. Verify the deployment

```bash
# [safe] process is up
curl -s http://127.0.0.1:3000/api/health

# [safe] local endpoint, no external service involved
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:3000/api/tools/qr?query=hello"
# expect 200

# [safe] Spotify path, only with the deezload profile and step 5 done
curl -s "http://127.0.0.1:3000/api/downloader/deezload?query=hindia%20everything%20u%20are" \
  -H "X-API-Key: rex_..."
```

Expected end state: `/api/health` and `/api/tools/qr` return `200`, the
Spotify response reports `"format":"flac"` with a `data.url` string that
starts with `PUBLIC_BASE_URL`, and multi-media downloaders list that string in
`data.media[].url`.

## 10. Rollback

| Change | Undo |
|---|---|
| Compose stack | `docker compose down` |
| PM2 stack | `pm2 delete all` |
| App version | check out the previous tag, then rebuild and restart |
| Database | migrations have no down scripts; restore the Supabase backup taken before step 3 |
| Master key bootstrap | already removed from `.env` at the end of step 4 |

## Troubleshooting

### Spotify returns `401 unauthorized`

**Symptom**: `{"ok":false,"error":{"message":"unauthorized"}}` or a `400`
mentioning DeezLoad.

**Cause**: `DEEZLOAD_INTERNAL_SECRET` is empty or differs between the API
`.env` and `python/deezload/.env`.

**Fix**: set the same non-empty value in both files, then restart both
services.

### Spotify returns `File expired or not found`

**Symptom**: the JSON call succeeds, the returned `url` 404s.

**Cause**: the API resolves `/file/:id` inside its own `DEEZLOAD_DOWNLOAD_DIR`,
so API and DeezLoad must see the same directory. Under Docker that means the
shared `./downloads` volume, with `DEEZLOAD_DOWNLOAD_DIR=/downloads` on both.

**Fix**: compare the two values, and make sure `./downloads` is writable by
uid 1000 (the `api` container user).

### `ECONNREFUSED 127.0.0.1:8001`

**Symptom**: the API logs a connection refused to DeezLoad.

**Cause**: the API runs in a container and DeezLoad does not. Inside the
container, `127.0.0.1` is the container itself.

**Fix**: run both under compose (step 7), or run both on the host (step 8).
Do not point the container at `127.0.0.1`.

### `env file .../python/deezload/.env not found`

**Symptom**: `docker compose up` refuses to start.

**Cause**: the `deezload` profile is enabled, and compose reads that file
before starting the `deezload` service.

**Fix**: create it from the template in step 5, or drop `--profile deezload`.

### Only storyboard formats (`sb0`, `sb1`, `sb2`), no audio or video

Check in this order, cheapest first.

1. bgutil answers (section 6.2).
2. `~/.config/yt-dlp/config` has all four lines (section 6.3).
3. yt-dlp sees Node:
   ```bash
   yt-dlp -v "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --simulate 2>&1 | grep "JS runtimes"
   # expect: [debug] JS runtimes: deno-x.x.x, node-xx.xx.x
   ```
4. Cookies are still valid:
   ```bash
   yt-dlp --cookies ./cookies.txt \
     "https://www.youtube.com/feed/subscriptions" --simulate 2>&1 | grep -i "account\|login"
   # expect: Found YouTube account cookies
   ```
5. The IP is not flagged:
   ```bash
   yt-dlp --cookies ./cookies.txt "ytsearch1:test" --list-formats 2>&1 | grep -i "captcha\|bot\|sign in"
   ```
   A captcha or bot error means `YTDLP_PROXY_URL` is needed.

### `Signature solving failed`

Download the remote components once.

```bash
# [safe]
yt-dlp --remote-components ejs:github --cookies ./cookies.txt \
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --list-formats
```

### YouTube forces SABR streaming

Do not pass `player_client=web`; let `~/.config/yt-dlp/config` decide.

## Reference: external services

| Service | Used for |
|---|---|
| Supabase | Database, auth |
| Groq | Whisper STT, translation, imagegen prompts, AI chat |
| Gemini | OCR |
| Hugging Face | Skin filter, to-anime, to-figure |
| proof.bg | Background removal and replacement |
| Cloudflare Workers AI | Image generation |
| MaxMind GeoLite2 | IP geolocation, offline `.mmdb` |
| Cobalt | Media downloading, `COBALT_API_URL` |
| Apify | TikTok stalk, TikTok download metadata and IP-block fallback (`APIFY_API_TOKEN`) |
| yt-dlp + bgutil | YouTube downloads and PO Tokens |
| Playwright/Chromium | Screenshots, image rendering |
| ffmpeg | Audio and video processing |
| Deno | JS runtime fallback for yt-dlp |
| DeezLoad | Spotify FLAC downloads |

## Reference: remaining configuration

`.env.example` is the source of truth. These keys are not required to boot but
each gate one feature:

| Variable | Used for |
|---|---|
| `YTDLP_COOKIES_PATH`, `YTDLP_PROXY_URL` | YouTube downloads |
| `APIFY_API_TOKEN` | TikTok stalk, TikTok download metadata and media fallback (paid per video) |
| `GEMINI_API_KEYS` | OCR |
| `GROQ_API_KEYS` | STT, translate, imagegen |
| `HF_TOKENS` | Skin filter, to-anime, to-figure |
| `REMOVEBG_API_KEY` | Background removal |
| `CF_WORKER_URL`, `CF_WORKER_API_KEY` | Image generation |
| `GEOIP_CITY_DB`, `GEOIP_ASN_DB` | IP lookup |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Password reset mail over SMTP |
| `MAIL_PROVIDER` (`smtp`/`cloudmail`), `CLOUDMAIL_BASE_URL`, `CLOUDMAIL_EMAIL`, `CLOUDMAIL_PASSWORD`, `CLOUDMAIL_FROM`, `CLOUDMAIL_ACCOUNT_ID` | Password reset mail over [Cloud Mail](https://github.com/maillab/cloud-mail); auto-selected when `CLOUDMAIL_BASE_URL` is set |
