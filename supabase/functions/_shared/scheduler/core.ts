// The scheduler's rules. Nothing here knows which database or server it runs on: it takes a
// Kysely instance, and its queries must work on Postgres and MySQL 5.7 alike. That rules out
// RETURNING, ON CONFLICT, CTEs, window functions and JSON columns; tests/api.test.ts runs
// everything on both.
import type { Kysely, Transaction } from "kysely";
import { ApiError, type Assertion, type RosterPilot } from "./auth.ts";
import {
  ANSWERS,
  type Answer,
  type Availability,
  CREATOR_GROUPS,
  type Dashboard,
  type DayOverrides,
  MAX_COMMENT,
  MAX_NOTE,
  MAX_SLOT_LABEL,
  MAX_SLOTS,
  MAX_STARS,
  MAX_TITLE,
  MAX_WINDOW_DAYS,
  MEMBER_GROUPS,
  type Operations,
  type Option,
  type Schedule,
  type ScheduleSettings,
  slotsOn,
  THREE_PARTS,
  type TimeSlot,
} from "./contract.ts";

// ───────────────────────────── Tables (schema.sql) ─────────────────────────────

export interface PilotRow {
  id: number;
  name: string;
  is_admin: number;
  last_mission_date: string | null;
  on_roster: number;
  group_name: string | null;
}

export interface ScheduleRow {
  id: string;
  title: string;
  note: string | null;
  window_start: string;
  window_end: string;
  status: Schedule["status"];
  chosen_day: string | null;
  chosen_slot: string | null;
  created_by: number;
  created_at: string;
  audience: Schedule["audience"] | null;
  /** JSON TimeSlot[], or null for THREE_PARTS. */
  slots: string | null;
  /** JSON DayOverrides, or null for none. */
  day_slots: string | null;
  edited_at: string | null;
}

export interface SchedulerDB {
  scheduler_pilot: PilotRow;
  scheduler_session: { token_hash: string; pilot_id: number; expires_at: string };
  scheduler_used_assertion: { jti: string; expires_at: string };
  scheduler_schedule: ScheduleRow;
  scheduler_invitee: { schedule_id: string; pilot_id: number };
  scheduler_answer: {
    schedule_id: string;
    pilot_id: number;
    day: string;
    slot: string;
    answer: Answer;
    /** 1 for a starred option; null or 0 for the rest. */
    starred: number | null;
  };
  scheduler_response: { schedule_id: string; pilot_id: number; saved_at: string; comment: string | null };
}

type Db = Kysely<SchedulerDB>;

const SESSION_HOURS = 12;
const FINISHED_SHOWN = 50;
const DAY_MS = 86_400_000;

/** "A, B and C" */
const listed = (names: readonly string[]) => `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

const isAdmin = (pilot: PilotRow) => pilot.is_admin === 1;
const canCreate = (pilot: PilotRow) =>
  isAdmin(pilot) || (CREATOR_GROUPS as readonly (string | null)[]).includes(pilot.group_name);
const canManage = (pilot: PilotRow, schedule: ScheduleRow) => isAdmin(pilot) || schedule.created_by === pilot.id;

/** A schedule's settings as stored, with the defaults for schedules made before they existed. */
function stored(row: ScheduleRow) {
  return {
    audience: row.audience ?? "selected",
    slots: row.slots ? (JSON.parse(row.slots) as TimeSlot[]) : THREE_PARTS,
    days: row.day_slots ? (JSON.parse(row.day_slots) as DayOverrides) : {},
  };
}

// ───────────────────────────── Checking input ─────────────────────────────

const bad = (message: string) => new ApiError(400, message);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseDay(value: unknown): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(`${value}T00:00:00Z`);
    // The round trip refuses days like Feb 30.
    if (!Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value)) return value;
  }
  throw bad("That isn't a date.");
}

function parseId(value: unknown): string {
  if (typeof value !== "string" || !/^[\da-f-]{36}$/.test(value)) throw bad("That isn't a launch window.");
  return value;
}

function parsePilots(value: unknown): number[] {
  const valid = Array.isArray(value) && value.length <= 5000 && value.every((id) => Number.isSafeInteger(id));
  if (!valid) throw bad("That isn't a list of pilots.");
  if (!value.length) throw bad("Pick at least one pilot.");
  return [...new Set(value as number[])];
}

function parseText(value: unknown, max: number, what: string): string {
  if (typeof value !== "string") throw bad(`The ${what} is missing.`);
  const text = value.trim();
  if (text.length > max) throw bad(`The ${what} can be at most ${max} characters.`);
  return text;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseSlots(value: unknown): TimeSlot[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_SLOTS) {
    throw bad(`Offer between 1 and ${MAX_SLOTS} times a day.`);
  }
  const slots = value.map((slot): TimeSlot => {
    if (!isObject(slot) || typeof slot.id !== "string" || !/^[a-z\d]{1,10}$/.test(slot.id)) {
      throw bad("Those times aren't valid.");
    }
    const label = parseText(slot.label, MAX_SLOT_LABEL, "time's name");
    if (!label) throw bad("Give every time a name.");
    const { start = null, end = null, overnight = false } = slot;
    if (typeof overnight !== "boolean") throw bad("Those times aren't valid.");
    if (start === null && end === null) {
      if (overnight) throw bad(`Give “${label}” hours to make it overnight.`);
      return { id: slot.id, label, start, end };
    }
    if (typeof start !== "string" || typeof end !== "string" || !TIME.test(start) || !TIME.test(end)) {
      throw bad(`Give “${label}” both a start and an end time, or neither.`);
    }
    if (overnight) {
      if (end >= start) throw bad(`“${label}” is overnight, so it has to end earlier in the day than it starts.`);
      return { id: slot.id, label, start, end, overnight: true };
    }
    if (end <= start) throw bad(`“${label}” ends before it starts. Make it overnight if it ends the next day.`);
    return { id: slot.id, label, start, end };
  });
  if (new Set(slots.map((s) => s.id)).size < slots.length) throw bad("Those times aren't valid.");
  if (new Set(slots.map((s) => s.label.toLowerCase())).size < slots.length) throw bad("Give every time a different name.");
  return slots;
}

/** Keeps only days inside the window that offer fewer than every slot, in the slots' order. */
function parseDays(value: unknown, start: string, end: string, slots: TimeSlot[]): DayOverrides {
  if (!isObject(value) || Object.keys(value).length > 1000) throw bad("Those days aren't valid.");
  const ids = slots.map((s) => s.id);
  const days: DayOverrides = {};
  for (const [key, offered] of Object.entries(value)) {
    const day = parseDay(key);
    if (!Array.isArray(offered) || offered.some((id) => !ids.includes(id))) throw bad("Those days aren't valid.");
    if (day < start || day > end || ids.every((id) => offered.includes(id))) continue;
    days[day] = ids.filter((id) => offered.includes(id));
  }
  // In date order, so the stored text only changes when the days do.
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
}

function parseSettings(args: Record<string, unknown>): ScheduleSettings {
  const title = parseText(args.title, MAX_TITLE, "title");
  if (!title) throw bad("Give the launch window a name.");
  const note = parseText(args.note, MAX_NOTE, "note");
  const start = parseDay(args.start);
  const end = parseDay(args.end);
  const length = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (length < 1) throw bad("The last day is before the first.");
  if (length > MAX_WINDOW_DAYS) throw bad(`A launch window can cover at most ${MAX_WINDOW_DAYS} days.`);
  if (args.audience !== "all" && args.audience !== "selected") throw bad("Choose who can fill it out.");
  const pilots = args.audience === "selected" ? parsePilots(args.pilots) : [];
  const slots = parseSlots(args.slots);
  const days = parseDays(args.days, start, end, slots);
  const offered = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1 - Object.values(days).filter((d) => !d.length).length;
  if (!offered) throw bad("Leave at least one day open.");
  return { title, note, start, end, audience: args.audience, pilots, slots, days };
}

type AnswerCell = { day: string; slot: string; answer: Answer };

function parseAvailability(value: unknown, schedule: ScheduleRow): AnswerCell[] {
  if (!isObject(value)) throw bad("Those answers aren't valid.");
  const settings = stored(schedule);
  const cells: AnswerCell[] = [];
  for (const [key, slots] of Object.entries(value)) {
    const day = parseDay(key);
    if (day < schedule.window_start || day > schedule.window_end) throw bad(`${day} is outside this launch window.`);
    if (!isObject(slots)) throw bad("Those answers aren't valid.");
    const offered = slotsOn(settings, day).map((s) => s.id);
    for (const [slot, answer] of Object.entries(slots)) {
      if (!ANSWERS.includes(answer as Answer)) throw bad("Those answers aren't valid.");
      if (!offered.includes(slot)) throw bad(`${day} doesn't offer that time. Reload to see the launch window's changes.`);
      cells.push({ day, slot, answer: answer as Answer });
    }
  }
  return cells;
}

/**
 * The options starred, as "day/slot" keys. Each must be one of `cells` answered yes or maybe;
 * repeats count once.
 */
function parseStars(value: unknown, cells: AnswerCell[]): Set<string> {
  if (!Array.isArray(value)) throw bad("Those stars aren't valid.");
  const available = new Set(cells.filter((c) => c.answer !== "no").map((c) => `${c.day}/${c.slot}`));
  const stars = new Set<string>();
  for (const star of value) {
    if (!isObject(star) || typeof star.day !== "string" || typeof star.slot !== "string") {
      throw bad("Those stars aren't valid.");
    }
    const key = `${star.day}/${star.slot}`;
    if (!available.has(key)) throw bad("Only times you said yes or maybe to can be starred.");
    stars.add(key);
  }
  if (stars.size > MAX_STARS) throw bad(`Star at most ${MAX_STARS} options.`);
  return stars;
}

// ───────────────────────────── Sessions ─────────────────────────────

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A unique key was already taken: 23505 on Postgres, ER_DUP_ENTRY on MySQL. */
const isDuplicate = (e: unknown) => ["23505", "ER_DUP_ENTRY"].includes((e as { code?: string })?.code ?? "");

/** Makes scheduler_pilot match scul.org's roster, writing only what changed. */
async function refreshPilots(db: Db, roster: RosterPilot[]) {
  const before = new Map((await db.selectFrom("scheduler_pilot").selectAll().execute()).map((p) => [p.id, p]));
  const added: PilotRow[] = [];
  const changed: PilotRow[] = [];
  for (const p of roster) {
    const row: PilotRow = {
      id: p.id,
      name: p.name,
      is_admin: p.isAdmin ? 1 : 0,
      last_mission_date: p.lastMissionDate,
      on_roster: 1,
      group_name: p.group,
    };
    const old = before.get(p.id);
    before.delete(p.id);
    if (!old) added.push(row);
    else if ((Object.keys(row) as (keyof PilotRow)[]).some((k) => old[k] !== row[k])) changed.push(row);
  }
  // Whoever is left has gone from scul.org.
  for (const old of before.values()) if (old.on_roster) changed.push({ ...old, is_admin: 0, on_roster: 0 });

  // Always in id order, so two refreshes at once can't deadlock.
  changed.sort((a, b) => a.id - b.id);
  added.sort((a, b) => a.id - b.id);
  await db.transaction().execute(async (trx) => {
    for (const { id, ...values } of changed) {
      await trx.updateTable("scheduler_pilot").set(values).where("id", "=", id).execute();
    }
    for (let i = 0; i < added.length; i += 500) {
      await trx.insertInto("scheduler_pilot").values(added.slice(i, i + 500)).execute();
    }
  });
}

/** Uses up a verified assertion, or refuses it if it already was. */
export async function consumeAssertion(db: Db, assertion: Assertion, now = new Date()) {
  // Kept an hour past expiry, to be safe against clock differences.
  const stale = new Date(now.getTime() - 3_600_000).toISOString();
  await db.deleteFrom("scheduler_used_assertion").where("expires_at", "<", stale).execute();
  try {
    await db
      .insertInto("scheduler_used_assertion")
      .values({ jti: assertion.jti, expires_at: assertion.expires.toISOString() })
      .execute();
  } catch (e) {
    if (isDuplicate(e)) throw new ApiError(401, "That sign-in was already used. Please sign in again.");
    throw e;
  }
}

/** Starts a session for the pilot in an assertion that consumeAssertion has just accepted. */
export async function signIn(db: Db, pilotId: number, scul: RosterPilot[], now = new Date()) {
  await db.deleteFrom("scheduler_session").where("expires_at", "<", now.toISOString()).execute();
  // Other groups, like Public and Xray, are left off the scheduler's roster altogether: they
  // can't sign in or be invited, and anyone moved into one loses access at the next refresh.
  const roster = scul.filter((p) => (MEMBER_GROUPS as readonly (string | null)[]).includes(p.group));
  // Checked before the refresh, so an empty roster can't take everyone off it.
  if (!roster.some((p) => p.id === pilotId)) {
    throw new ApiError(403, `Launch Window is for SCUL's ${listed(MEMBER_GROUPS)} groups.`);
  }
  try {
    await refreshPilots(db, roster);
  } catch (e) {
    // Another sign-in added the same new pilot first. Compare again.
    if (!isDuplicate(e)) throw e;
    await refreshPilots(db, roster);
  }

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  await db
    .insertInto("scheduler_session")
    .values({
      token_hash: await sha256(token),
      pilot_id: pilotId,
      expires_at: new Date(now.getTime() + SESSION_HOURS * 3_600_000).toISOString(),
    })
    .execute();
  return { token };
}

async function requirePilot(db: Db, token: string): Promise<PilotRow> {
  const pilot = await db
    .selectFrom("scheduler_session as s")
    .innerJoin("scheduler_pilot as p", "p.id", "s.pilot_id")
    .selectAll("p")
    .where("s.token_hash", "=", await sha256(token))
    .where("s.expires_at", ">", new Date().toISOString())
    .where("p.on_roster", "=", 1)
    .executeTakeFirst();
  if (!pilot) throw new ApiError(401, "Please sign in again.");
  return pilot;
}

// ───────────────────────────── Reading ─────────────────────────────

const byName = (a: { name: string; id: number }, b: { name: string; id: number }) =>
  a.name.localeCompare(b.name) || a.id - b.id;

/** Adds a value to a list in a map, making the list if needed. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key) ?? [];
  map.set(key, list);
  list.push(value);
}

async function dashboard(db: Db, me: PilotRow): Promise<Dashboard> {
  let query = db
    .selectFrom("scheduler_schedule as s")
    .leftJoin("scheduler_pilot as c", "c.id", "s.created_by")
    .selectAll("s")
    .select("c.name as creator_name")
    .orderBy("s.created_at", "desc")
    .orderBy("s.id");
  // Admins see everything. Everyone else sees what they can fill out, and what they made.
  if (!isAdmin(me)) {
    query = query.where((eb) =>
      eb.or([
        eb("s.audience", "=", "all"),
        eb("s.created_by", "=", me.id),
        eb("s.id", "in", eb.selectFrom("scheduler_invitee").select("schedule_id").where("pilot_id", "=", me.id)),
      ]),
    );
  }
  let finished = 0;
  const rows = (await query.execute()).filter(
    (s) => s.status === "open" || s.status === "scheduled" || ++finished <= FINISHED_SHOWN,
  );

  const ids = rows.map((s) => s.id);
  const invitees = ids.length
    ? await db
        .selectFrom("scheduler_invitee as i")
        .innerJoin("scheduler_pilot as p", "p.id", "i.pilot_id")
        .select(["i.schedule_id", "p.id", "p.name"])
        .where("i.schedule_id", "in", ids)
        .execute()
    : [];
  const answers = ids.length
    ? await db
        .selectFrom("scheduler_answer as a")
        .innerJoin("scheduler_pilot as p", "p.id", "a.pilot_id")
        .select(["a.schedule_id", "a.pilot_id", "a.day", "a.slot", "a.answer", "a.starred", "p.name", "p.on_roster"])
        .where("a.schedule_id", "in", ids)
        .execute()
    : [];
  // Everyone's saves, for comments; your own also say when you last saved.
  const saves = ids.length
    ? await db
        .selectFrom("scheduler_response as r")
        .innerJoin("scheduler_pilot as p", "p.id", "r.pilot_id")
        .select(["r.schedule_id", "r.pilot_id", "r.saved_at", "r.comment", "p.name", "p.on_roster"])
        .where("r.schedule_id", "in", ids)
        .execute()
    : [];

  type PilotAnswers = { id: number; name: string; availability: Availability; stars: Option[] };
  const invitedTo = new Map<string, { id: number; name: string }[]>();
  for (const { schedule_id, id, name } of invitees) push(invitedTo, schedule_id, { id, name });
  /** Everyone who answered each schedule, invited or not. */
  const answered = new Map<string, Map<number, PilotAnswers>>();
  const openToAll = new Set(rows.filter((s) => s.audience === "all").map((s) => s.id));
  for (const a of answers) {
    // Pilots who have lost access only count where they're still invited.
    if (!a.on_roster && openToAll.has(a.schedule_id)) continue;
    const pilots = answered.get(a.schedule_id) ?? new Map();
    answered.set(a.schedule_id, pilots);
    const theirs: PilotAnswers = pilots.get(a.pilot_id) ?? { id: a.pilot_id, name: a.name, availability: {}, stars: [] };
    pilots.set(a.pilot_id, theirs);
    theirs.availability[a.day] = { ...theirs.availability[a.day], [a.slot]: a.answer };
    if (a.starred === 1) theirs.stars.push({ day: a.day, slot: a.slot });
  }
  const mySaves = new Map(saves.filter((r) => r.pilot_id === me.id).map((r) => [r.schedule_id, r]));
  const commented = new Map<string, { id: number; name: string; comment: string; savedAt: string; onRoster: boolean }[]>();
  for (const r of saves) {
    if (r.comment) {
      push(commented, r.schedule_id, { id: r.pilot_id, name: r.name, comment: r.comment, savedAt: r.saved_at, onRoster: !!r.on_roster });
    }
  }

  const schedules = rows.map((s): Schedule => {
    const { audience, slots, days } = stored(s);
    const invited = audience === "selected" ? (invitedTo.get(s.id) ?? []).sort(byName) : null;
    const all = answered.get(s.id) ?? new Map<number, PilotAnswers>();
    // Only invited pilots' answers count. Uninvited pilots keep theirs, in case they're invited again.
    const responses = (invited ? invited.flatMap((p) => all.get(p.id) ?? []) : [...all.values()]).sort(byName);
    const others: Schedule["others"] = {};
    for (const r of responses) {
      if (r.id === me.id) continue;
      for (const [day, answersOn] of Object.entries(r.availability)) {
        for (const [slot, answer] of Object.entries(answersOn)) {
          if (answer === "no") continue;
          others[day] ??= {};
          const count = (others[day][slot] ??= { yes: 0, maybe: 0 });
          count[answer]++;
        }
      }
    }
    const myResponse = responses.find((r) => r.id === me.id);
    const mine = myResponse?.availability ?? {};
    const saved = mySaves.get(s.id)?.saved_at ?? null;
    // Comments count by the same rules as answers: only invited pilots', and for a schedule open
    // to all, only pilots still on the roster.
    const comments = (commented.get(s.id) ?? [])
      .filter((c) => (invited ? invited.some((p) => p.id === c.id) : c.onRoster))
      .map(({ onRoster: _, ...c }) => c)
      .sort(byName);
    const manager = canManage(me, s);
    return {
      id: s.id,
      title: s.title,
      note: s.note,
      start: s.window_start,
      end: s.window_end,
      status: s.status,
      chosen: s.chosen_day && s.chosen_slot ? { day: s.chosen_day, slot: s.chosen_slot } : null,
      slots,
      days,
      audience,
      createdAt: s.created_at,
      createdBy: { id: s.created_by, name: s.creator_name ?? "Someone who has left" },
      editedAt: s.edited_at,
      invited: invited ? invited.some((p) => p.id === me.id) : true,
      canManage: manager,
      savedAt: saved,
      // Only for pilots with answers to check: a comment alone isn't affected by edits. Answers
      // saved before saves were recorded have no time, so any edit counts as later.
      changedSinceSaved: !!s.edited_at && Object.keys(mine).length > 0 && (!saved || saved < s.edited_at),
      invitees: invited && invited.map((p) => ({ ...p, responded: all.has(p.id) })),
      respondents: responses.map(({ id, name }) => ({ id, name })),
      mine,
      myStars: (myResponse?.stars ?? []).sort((a, b) => a.day.localeCompare(b.day) || a.slot.localeCompare(b.slot)),
      myComment: mySaves.get(s.id)?.comment ?? "",
      others,
      responses: manager ? responses : null,
      comments: manager ? comments : null,
    };
  });

  const managesOpen = rows.some((s) => s.status === "open" && canManage(me, s));
  const roster =
    canCreate(me) || managesOpen
      ? (await db.selectFrom("scheduler_pilot").selectAll().where("on_roster", "=", 1).execute())
          .map((p) => ({ id: p.id, name: p.name, group: p.group_name, lastMissionDate: p.last_mission_date }))
          .sort(byName)
      : null;
  return { me: { id: me.id, name: me.name, isAdmin: isAdmin(me), canCreate: canCreate(me) }, schedules, roster };
}

// ───────────────────────────── Changing schedules ─────────────────────────────

type Trx = Transaction<SchedulerDB>;

/**
 * Locks a schedule you manage for the rest of the transaction, so an answer can't slip in while a
 * date is being picked. Take this before any other read: on MySQL the first plain read fixes what
 * the transaction sees.
 */
async function lockSchedule(trx: Trx, me: PilotRow, id: string, ...statuses: Schedule["status"][]) {
  const schedule = await trx
    .selectFrom("scheduler_schedule")
    .selectAll()
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (!schedule) throw new ApiError(404, "That launch window doesn't exist.");
  if (!canManage(me, schedule)) throw new ApiError(403, "Only the launch window's creator or an admin can do that.");
  if (!statuses.includes(schedule.status)) {
    throw new ApiError(409, `That can't be done: this launch window is ${schedule.status}.`);
  }
  return schedule;
}

async function replaceInvitees(trx: Trx, id: string, pilots: number[]) {
  const current = await trx.selectFrom("scheduler_invitee").select("pilot_id").where("schedule_id", "=", id).execute();
  // Pilots who have left the roster can stay invited, but can't be added.
  const allowed = new Set(current.map((i) => i.pilot_id));
  const known = pilots.length
    ? await trx.selectFrom("scheduler_pilot").select("id").where("on_roster", "=", 1).where("id", "in", pilots).execute()
    : [];
  for (const p of known) allowed.add(p.id);
  if (pilots.some((p) => !allowed.has(p))) throw bad("One of those pilots isn't on the roster.");

  await trx.deleteFrom("scheduler_invitee").where("schedule_id", "=", id).execute();
  if (pilots.length) {
    await trx
      .insertInto("scheduler_invitee")
      .values(pilots.map((pilot_id) => ({ schedule_id: id, pilot_id })))
      .execute();
  }
}

async function submit(db: Db, me: PilotRow, args: Record<string, unknown>) {
  const id = parseId(args.id);
  await db.transaction().execute(async (trx) => {
    // Invitation first when refusing: others can't learn about schedules they aren't invited to.
    const schedule = await trx
      .selectFrom("scheduler_schedule")
      .selectAll()
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    const invited =
      schedule?.audience === "all" ||
      (await trx
        .selectFrom("scheduler_invitee")
        .select("pilot_id")
        .where("schedule_id", "=", id)
        .where("pilot_id", "=", me.id)
        .executeTakeFirst());
    if (!schedule || !invited) throw new ApiError(403, "You aren't invited to that launch window.");
    if (schedule.status !== "open") throw new ApiError(409, "This launch window is closed, so answers can't change.");

    const cells = parseAvailability(args.availability, schedule);
    const mine = { schedule_id: id, pilot_id: me.id };
    const before = await trx
      .selectFrom("scheduler_response")
      .select("comment")
      .where("schedule_id", "=", id)
      .where("pilot_id", "=", me.id)
      .executeTakeFirst();
    // Left out, as by a page loaded before stars existed: keep the ones saved, while they're
    // still answered yes or maybe.
    const stars =
      args.stars === undefined
        ? new Set(
            (
              await trx
                .selectFrom("scheduler_answer")
                .select(["day", "slot"])
                .where("schedule_id", "=", id)
                .where("pilot_id", "=", me.id)
                .where("starred", "=", 1)
                .execute()
            )
              .map((a) => `${a.day}/${a.slot}`)
              .filter((key) => cells.some((c) => c.answer !== "no" && `${c.day}/${c.slot}` === key)),
          )
        : parseStars(args.stars, cells);
    // Left out, as by a page loaded before comments existed: keep the one saved.
    const comment = args.comment === undefined ? (before?.comment ?? "") : parseText(args.comment, MAX_COMMENT, "comment");
    await trx.deleteFrom("scheduler_answer").where("schedule_id", "=", id).where("pilot_id", "=", me.id).execute();
    await trx.deleteFrom("scheduler_response").where("schedule_id", "=", id).where("pilot_id", "=", me.id).execute();
    if (cells.length) {
      await trx
        .insertInto("scheduler_answer")
        .values(cells.map((cell) => ({ ...mine, ...cell, starred: stars.has(`${cell.day}/${cell.slot}`) ? 1 : null })))
        .execute();
    }
    if (cells.length || comment) {
      await trx
        .insertInto("scheduler_response")
        .values({ ...mine, saved_at: new Date().toISOString(), comment: comment || null })
        .execute();
    }
  });
  return null;
}

/** The columns a schedule's settings are stored in. */
const settingsColumns = (s: ScheduleSettings) => ({
  title: s.title,
  note: s.note || null,
  window_start: s.start,
  window_end: s.end,
  audience: s.audience,
  slots: JSON.stringify(s.slots),
  day_slots: Object.keys(s.days).length ? JSON.stringify(s.days) : null,
});

async function create(db: Db, me: PilotRow, args: Record<string, unknown>) {
  if (!canCreate(me)) {
    throw new ApiError(403, `Only scul.org's ${listed(CREATOR_GROUPS)} groups can create launch windows.`);
  }
  const settings = parseSettings(args);
  const id = crypto.randomUUID();
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("scheduler_schedule")
      .values({
        id,
        ...settingsColumns(settings),
        status: "open",
        chosen_day: null,
        chosen_slot: null,
        created_by: me.id,
        created_at: new Date().toISOString(),
        edited_at: null,
      })
      .execute();
    await replaceInvitees(trx, id, settings.pilots);
  });
  return { id };
}

async function update(db: Db, me: PilotRow, args: Record<string, unknown>) {
  const id = parseId(args.id);
  const settings = parseSettings(args);
  await db.transaction().execute(async (trx) => {
    const old = await lockSchedule(trx, me, id, "open");
    const columns = settingsColumns(settings);
    // Pilots are told about changes to what they see and answer, not to who else is invited.
    const was = settingsColumns({ ...stored(old), title: old.title, note: old.note ?? "", start: old.window_start, end: old.window_end, pilots: [] });
    const changed = (["title", "note", "window_start", "window_end", "slots", "day_slots"] as const).some(
      (k) => was[k] !== columns[k],
    );
    await trx
      .updateTable("scheduler_schedule")
      .set({ ...columns, ...(changed ? { edited_at: new Date().toISOString() } : {}) })
      .where("id", "=", id)
      .execute();
    await replaceInvitees(trx, id, settings.pilots);

    // Answers to times it no longer offers would count for nothing, or for a different time.
    const ids = settings.slots.map((s) => s.id);
    await trx
      .deleteFrom("scheduler_answer")
      .where("schedule_id", "=", id)
      .where((eb) =>
        eb.or([
          eb("day", "<", settings.start),
          eb("day", ">", settings.end),
          eb("slot", "not in", ids),
          ...Object.entries(settings.days).map(([day, offered]) =>
            offered.length ? eb.and([eb("day", "=", day), eb("slot", "not in", offered)]) : eb("day", "=", day),
          ),
        ]),
      )
      .execute();
  });
  return null;
}

/** Changes a schedule's status, and its chosen date when given. */
const changeStatus = (
  db: Db,
  me: PilotRow,
  id: string,
  from: Schedule["status"][],
  status: Schedule["status"],
  chosen?: { day: string; slot: string } | null,
) =>
  db.transaction().execute(async (trx) => {
    const schedule = await lockSchedule(trx, me, id, ...from);
    if (chosen && (chosen.day < schedule.window_start || chosen.day > schedule.window_end)) {
      throw bad(`${chosen.day} is outside this launch window.`);
    }
    if (chosen && !slotsOn(stored(schedule), chosen.day).some((s) => s.id === chosen.slot)) {
      throw bad("This launch window doesn't offer that time on that day.");
    }
    await trx
      .updateTable("scheduler_schedule")
      .set({
        status,
        ...(chosen === undefined ? {} : { chosen_day: chosen?.day ?? null, chosen_slot: chosen?.slot ?? null }),
      })
      .where("id", "=", id)
      .execute();
    return null;
  });

/** Deletes a schedule and everything that belongs to it, whatever its status. */
async function remove(db: Db, me: PilotRow, args: Record<string, unknown>) {
  const id = parseId(args.id);
  await db.transaction().execute(async (trx) => {
    await lockSchedule(trx, me, id, "open", "scheduled", "done", "cancelled");
    await trx.deleteFrom("scheduler_answer").where("schedule_id", "=", id).execute();
    await trx.deleteFrom("scheduler_response").where("schedule_id", "=", id).execute();
    await trx.deleteFrom("scheduler_invitee").where("schedule_id", "=", id).execute();
    await trx.deleteFrom("scheduler_schedule").where("id", "=", id).execute();
  });
  return null;
}

type Handler = (db: Db, me: PilotRow, args: Record<string, unknown>) => Promise<unknown>;

/** Every operation that needs a session, except signOut. Each checks who may run it. */
const operations: Record<
  Exclude<keyof Operations, "signIn" | "discard" | "signOut">,
  { writes: boolean; run: Handler }
> = {
  dashboard: { writes: false, run: dashboard },
  submit: { writes: true, run: submit },
  create: { writes: true, run: create },
  update: { writes: true, run: update },
  pick: {
    writes: true,
    run: (db, me, args) => {
      if (typeof args.slot !== "string") throw bad("Pick a time.");
      return changeStatus(db, me, parseId(args.id), ["open", "scheduled"], "scheduled", {
        day: parseDay(args.day),
        slot: args.slot,
      });
    },
  },
  reopen: {
    writes: true,
    run: (db, me, args) => changeStatus(db, me, parseId(args.id), ["scheduled"], "open", null),
  },
  finish: {
    writes: true,
    run: (db, me, args) => {
      if (args.status === "done") return changeStatus(db, me, parseId(args.id), ["scheduled"], "done");
      if (args.status === "cancelled") {
        return changeStatus(db, me, parseId(args.id), ["open", "scheduled"], "cancelled");
      }
      throw bad("A launch window can only be finished as done or cancelled.");
    },
  },
  delete: { writes: true, run: remove },
};

export async function signOut(db: Db, token: string) {
  await db.deleteFrom("scheduler_session").where("token_hash", "=", await sha256(token)).execute();
  return null;
}

/** Runs one signed-in operation. `readOnly` refuses changes while data moves between databases. */
export async function runOperation(
  db: Db,
  op: string,
  token: string,
  args: Record<string, unknown>,
  readOnly = false,
): Promise<unknown> {
  if (!Object.hasOwn(operations, op)) throw bad("Unknown operation.");
  const operation = operations[op as keyof typeof operations];
  const me = await requirePilot(db, token);
  if (operation.writes && readOnly) {
    throw new ApiError(503, "Launch Window is being moved, so nothing can change for a few minutes.");
  }
  return operation.run(db, me, args);
}
