-- The scheduler's tables. Everything down to the POSTGRES ONLY line runs unchanged on Supabase
-- (Postgres) and on MySQL 5.7, so the data can be copied across as it is:
--   * ids are UUIDs made by the app, or scul.org's own pilot ids, so nothing is renumbered
--   * days are 'YYYY-MM-DD' and instants are UTC ISO strings, so no driver shifts time zones
--   * booleans are 0/1
--   * the rules are in core.ts. MySQL 5.7 ignores CHECK constraints, and nothing here
--     relies on them or on foreign keys.
--
-- Supabase: paste this WHOLE file into the SQL Editor and run it. The end of it is what keeps
-- the tables private. Safe to re-run.
-- MySQL: run the part above POSTGRES ONLY, then mysql.sql.

-- A copy of scul.org's pilots, refreshed at every sign-in. Ids are scul.org's.
create table if not exists scheduler_pilot (
  id                int          not null primary key,
  name              varchar(255) not null,
  is_admin          smallint     not null,
  last_mission_date varchar(10),
  -- 0 once scul.org no longer lists the pilot: they can't sign in or be newly invited.
  on_roster         smallint     not null
);

-- Only a SHA-256 of each session token is stored.
create table if not exists scheduler_session (
  token_hash varchar(64) not null primary key,
  pilot_id   int         not null,
  expires_at varchar(24) not null
);

-- scul.org assertions already used, until they expire: each one signs in once.
create table if not exists scheduler_used_assertion (
  jti        varchar(64) not null primary key,
  expires_at varchar(24) not null
);

create table if not exists scheduler_schedule (
  id           varchar(36)  not null primary key,
  title        varchar(120) not null,
  note         text,
  window_start varchar(10)  not null,
  window_end   varchar(10)  not null,
  -- open, scheduled, done or cancelled
  status       varchar(10)  not null,
  chosen_day   varchar(10),
  chosen_slot  varchar(10),
  created_by   int          not null,
  created_at   varchar(24)  not null
);

-- Who may fill a schedule out.
create table if not exists scheduler_invitee (
  schedule_id varchar(36) not null,
  pilot_id    int         not null,
  primary key (schedule_id, pilot_id)
);

-- One row per answer. Kept when a pilot is uninvited (re-inviting restores their answers), but
-- only counted while they are invited.
create table if not exists scheduler_answer (
  schedule_id varchar(36) not null,
  pilot_id    int         not null,
  day         varchar(10) not null,
  -- morning, day or night
  slot        varchar(10) not null,
  -- yes, maybe or no
  answer      varchar(5)  not null,
  primary key (schedule_id, pilot_id, day, slot)
);

-- ───────────────────────────── POSTGRES ONLY ─────────────────────────────
-- Supabase gives its public API roles access to new tables. Nothing uses that API: the Edge
-- Function connects as the tables' owner. So take it all away.

alter table scheduler_pilot          enable row level security;
alter table scheduler_session        enable row level security;
alter table scheduler_used_assertion enable row level security;
alter table scheduler_schedule       enable row level security;
alter table scheduler_invitee        enable row level security;
alter table scheduler_answer         enable row level security;
revoke all on scheduler_pilot, scheduler_session, scheduler_used_assertion,
  scheduler_schedule, scheduler_invitee, scheduler_answer
from public, anon, authenticated;
