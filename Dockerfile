# Multi-stage build:
#  1) builder    — install everything (incl. devDeps), compile TS to dist/
#  2) runtime    — slim runtime with Chromium, yt-dlp, ffmpeg, prod deps + dist/ + public/

# ───────────────────────── builder ─────────────────────────
FROM node:22-bookworm AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
COPY data ./data
RUN npm run build

RUN npm prune --omit=dev

# ───────────────────────── runtime ─────────────────────────
FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium \
      ffmpeg \
      ca-certificates \
      fonts-liberation \
      fonts-noto-color-emoji \
      libnss3 \
      libxss1 \
      libasound2 \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp standalone binary (no Python needed). On ARM VPS use yt-dlp_linux_aarch64.
ADD --chmod=755 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux /usr/local/bin/yt-dlp

ENV CHROME_BIN=/usr/bin/chromium
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV NODE_ENV=production

WORKDIR /app

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY src/modules/makers/brat/assets ./dist/modules/makers/brat/assets
COPY src/modules/makers/smeme/assets ./dist/modules/makers/smeme/assets
COPY src/modules/makers/achievement/assets ./dist/modules/makers/achievement/assets
COPY src/modules/makers/miq/assets ./dist/modules/makers/miq/assets
# FakeFF reads its font + template images from disk and throws Internal when
# the font is missing, so without this the endpoint fails every request.
COPY src/modules/makers/fakeff/assets ./dist/modules/makers/fakeff/assets
# Game question banks: the loaders read /app/data/games/<name>.json.
COPY data ./data
COPY public ./public
COPY supabase ./supabase

# bgutil PO-token plugin for yt-dlp. Pin <versi> to the SAME release as the
# bgutil provider image in docker-compose.yml.
ADD --chown=node:node https://github.com/Brainicism/bgutil-ytdlp-pot-provider/releases/latest/download/bgutil-ytdlp-pot-provider.zip /home/node/yt-dlp-plugins/bgutil-ytdlp-pot-provider.zip

# yt-dlp config: point the plugin at the bgutil container, use node as JS runtime.
RUN mkdir -p /home/node/.config/yt-dlp \
 && printf '%s\n' \
      '--extractor-args "youtubepot-bgutilhttp:base_url=http://bgutil:4416"' \
      '--js-runtimes node' \
      > /home/node/.config/yt-dlp/config \
 && chown -R node:node /home/node/.config

RUN mkdir -p /app/.ytdlp-temp /app/downloads && chown node:node /app/.ytdlp-temp /app/downloads
USER node

EXPOSE 3000

CMD ["node", "dist/server.js"]
