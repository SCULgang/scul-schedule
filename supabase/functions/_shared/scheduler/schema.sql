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
  -- 0 once scul.org no longer lists the pilot, or they leave the groups that can use the
  -- scheduler: they can't sign in or be newly invited.
  on_roster         smallint     not null,
  -- Their scul.org group (Administrator, Operator, Pilot, Cadet, ...), which decides whether
  -- they can create schedules.
  group_name        varchar(64)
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
  created_at   varchar(24)  not null,
  -- all (anyone on the roster can fill it out) or selected (scheduler_invitee). Null: selected.
  audience     varchar(10),
  -- The time slots offered each day, as JSON text. Null: morning, day and night.
  slots        text,
  -- Days that offer fewer slots, or none, as JSON text. Null: none.
  day_slots    text,
  -- When its settings last changed after it was created.
  edited_at    varchar(24)
);

-- Who may fill a schedule out, when its audience is selected.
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
  -- a time slot id from the schedule
  slot        varchar(10) not null,
  -- yes, maybe or no
  answer      varchar(5)  not null,
  -- 1: one of the pilot's (at most 3) starred options, which they'd like best. Null or 0: not.
  starred     smallint,
  primary key (schedule_id, pilot_id, day, slot)
);

-- When each pilot last saved their answers, so they can be told about later edits, and their
-- comment. A pilot with a comment but no answers has a row here and none in scheduler_answer.
create table if not exists scheduler_response (
  schedule_id varchar(36) not null,
  pilot_id    int         not null,
  saved_at    varchar(24) not null,
  -- Their comment for the schedule's creator and admins. Null: none.
  comment     text,
  primary key (schedule_id, pilot_id)
);

-- ───────────────────────────── POSTGRES ONLY ─────────────────────────────
-- Columns added since Supabase's tables were first made. (MySQL gets them from the create
-- statements above.)
alter table scheduler_pilot    add column if not exists group_name varchar(64);
alter table scheduler_schedule add column if not exists audience   varchar(10);
alter table scheduler_schedule add column if not exists slots      text;
alter table scheduler_schedule add column if not exists day_slots  text;
alter table scheduler_schedule add column if not exists edited_at  varchar(24);
alter table scheduler_response add column if not exists comment    text;
alter table scheduler_answer   add column if not exists starred    smallint;

-- Supabase gives its public API roles access to new tables. Nothing uses that API: the Edge
-- Function connects as the tables' owner. So take it all away.

alter table scheduler_pilot          enable row level security;
alter table scheduler_session        enable row level security;
alter table scheduler_used_assertion enable row level security;
alter table scheduler_schedule       enable row level security;
alter table scheduler_invitee        enable row level security;
alter table scheduler_answer         enable row level security;
alter table scheduler_response       enable row level security;
revoke all on scheduler_pilot, scheduler_session, scheduler_used_assertion,
  scheduler_schedule, scheduler_invitee, scheduler_answer, scheduler_response
from public, anon, authenticated;
