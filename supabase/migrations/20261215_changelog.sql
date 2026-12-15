-- Changelog entries surfaced in the dashboard bell and the "what's new" modal.
-- Written by /api/changelog (master only), read publicly.
create table if not exists rexapi.changelog (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  body        text,
  date        text,
  published   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists changelog_created_at_idx
  on rexapi.changelog (created_at desc);

create index if not exists changelog_published_idx
  on rexapi.changelog (published, created_at desc);

alter table rexapi.changelog enable row level security;

-- Public read of published rows only; writes go through the service key
-- (which bypasses RLS), so no write policies are needed.
drop policy if exists changelog_public_read on rexapi.changelog;
create policy changelog_public_read on rexapi.changelog
  for select using (published = true);
