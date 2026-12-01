-- Short proxy links (/p/<id> → signed proxy token).
--
-- Previously these lived in an in-process Map, so every restart or deploy
-- dropped every link shared in the last DOWNLOAD_PROXY_TTL_SEC (1 hour by
-- default), and a second instance could not resolve links the first created.
-- Persisting the mapping makes /p/ survive restarts and work across instances.
create table if not exists rexapi.short_proxy_links (
  id         text primary key,
  token      text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- Service role only — no public policies, same convention as the rest of the
-- schema. A leaked token row would let anyone stream through our proxy.
alter table rexapi.short_proxy_links enable row level security;

-- Sweep helper: find expired rows without scanning the whole table.
create index if not exists short_proxy_links_expires_idx
  on rexapi.short_proxy_links (expires_at);
