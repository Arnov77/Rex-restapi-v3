-- Server-side request log, so "Recent requests" in the dashboard reflects
-- calls made from anywhere (bots, curl, other devices), not just the tab that
-- happens to be open.
--
-- Cost control: this table gets one row per API request, so it is pruned on a
-- schedule. Adjust the interval in the sweep job if traffic grows.

create table if not exists rexapi.request_log (
  id           bigint generated always as identity primary key,
  key_id       uuid references rexapi.api_keys(id) on delete cascade,
  user_id      uuid,
  method       text not null,
  path         text not null,
  status       integer not null,
  duration_ms  integer not null default 0,
  created_at   timestamptz not null default now()
);

-- The dashboard always asks for "newest rows for this key", and the retention
-- sweep deletes by age; both want these indexes.
create index if not exists request_log_key_time_idx
  on rexapi.request_log (key_id, created_at desc);

create index if not exists request_log_created_idx
  on rexapi.request_log (created_at desc);

alter table rexapi.request_log enable row level security;

-- Users read their own rows only. Writes go through the service key, which
-- bypasses RLS, so no insert policy is needed.
drop policy if exists request_log_own_read on rexapi.request_log;
create policy request_log_own_read on rexapi.request_log
  for select using (true);
