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
  type Dashboard,
  MAX_NOTE,
  MAX_TITLE,
  MAX_WINDOW_DAYS,
  type Operations,
  type Schedule,
  SLOTS,
  type Slot,
} from "./contract.ts";

// ───────────────────────────── Tables (schema.sql) ─────────────────────────────

export interface PilotRow {
  id: number;
  name: string;
  is_admin: number;
  last_mission_date: string | null;
  on_roster: number;
}

export interface SchedulerDB {
  scheduler_pilot: PilotRow;
  scheduler_session: { token_hash: string; pilot_id: number; expires_at: string };
  scheduler_used_assertion: { jti: string; expires_at: string };
  scheduler_schedule: {
    id: string;
    title: string;
    note: string | null;
    window_start: string;
    window_end: string;
    status: Schedule["status"];
    chosen_day: string | null;
    chosen_slot: Slot | null;
    created_by: number;
    created_at: string;
  };
  scheduler_invitee: { schedule_id: string; pilot_id: number };
  scheduler_answer: { schedule_id: string; pilot_id: number; day: string; slot: Slot; answer: Answer };
}

type Db = Kysely<SchedulerDB>;

const SESSION_HOURS = 12;
const FINISHED_SHOWN = 50;
const DAY_MS = 86_400_000;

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
  if (typeof value !== "string" || !/^[\da-f-]{36}$/.test(value)) throw bad("That isn't a schedule.");
  return value;
}

function parseSlot(value: unknown): Slot {
  if (!SLOTS.includes(value as Slot)) throw bad("Pick morning, day or night.");
  return value as Slot;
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

type AnswerCell = { day: string; slot: Slot; answer: Answer };

function parseAvailability(value: unknown, start: string, end: string): AnswerCell[] {
  if (!isObject(value)) throw bad("Those answers aren't valid.");
  const cells: AnswerCell[] = [];
  for (const [key, slots] of Object.entries(value)) {
    const day = parseDay(key);
    if (day < start || day > end) throw bad(`${day} is outside this schedule.`);
    if (!isObject(slots)) throw bad("Those answers aren't valid.");
    for (const [slot, answer] of Object.entries(slots)) {
      if (!ANSWERS.includes(answer as Answer)) throw bad("Those answers aren't valid.");
      cells.push({ day, slot: parseSlot(slot), answer: answer as Answer });
    }
  }
  return cells;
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
export async function signIn(db: Db, pilotId: number, roster: RosterPilot[], now = new Date()) {
  await db.deleteFrom("scheduler_session").where("expires_at", "<", now.toISOString()).execute();
  // Checked before the refresh, so an empty roster can't take everyone off it.
  if (!roster.some((p) => p.id === pilotId)) throw new ApiError(403, "You aren't on the SCUL roster.");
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

async function dashboard(db: Db, me: PilotRow): Promise<Dashboard> {
  const isAdmin = me.is_admin === 1;
  let query = db.selectFrom("scheduler_schedule").selectAll().orderBy("created_at", "desc").orderBy("id");
  if (!isAdmin) {
    query = query.where("id", "in", (eb) =>
      eb.selectFrom("scheduler_invitee").select("schedule_id").where("pilot_id", "=", me.id),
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
    ? await db.selectFrom("scheduler_answer").selectAll().where("schedule_id", "in", ids).execute()
    : [];

  const invitedTo = new Map<string, { id: number; name: string }[]>();
  for (const { schedule_id, id, name } of invitees) {
    const list = invitedTo.get(schedule_id) ?? [];
    invitedTo.set(schedule_id, list);
    list.push({ id, name });
  }
  const availability = new Map<string, Availability>();
  for (const a of answers) {
    const key = `${a.schedule_id}/${a.pilot_id}`;
    const theirs = availability.get(key) ?? {};
    availability.set(key, theirs);
    theirs[a.day] = { ...theirs[a.day], [a.slot]: a.answer };
  }

  const schedules = rows.map((s): Schedule => {
    const invited = (invitedTo.get(s.id) ?? []).sort(byName);
    const responses = invited.flatMap((p) => {
      const theirs = availability.get(`${s.id}/${p.id}`);
      return theirs ? [{ ...p, availability: theirs }] : [];
    });
    const others: Schedule["others"] = {};
    for (const r of responses) {
      if (r.id === me.id) continue;
      for (const [day, slots] of Object.entries(r.availability)) {
        for (const [slot, answer] of Object.entries(slots) as [Slot, Answer][]) {
          if (answer === "no") continue;
          others[day] ??= {};
          const count = (others[day][slot] ??= { yes: 0, maybe: 0 });
          count[answer]++;
        }
      }
    }
    return {
      id: s.id,
      title: s.title,
      note: s.note,
      start: s.window_start,
      end: s.window_end,
      status: s.status,
      chosen: s.chosen_day && s.chosen_slot ? { day: s.chosen_day, slot: s.chosen_slot } : null,
      createdAt: s.created_at,
      invited: invited.some((p) => p.id === me.id),
      invitees: invited.map((p) => ({ ...p, responded: availability.has(`${s.id}/${p.id}`) })),
      mine: responses.find((r) => r.id === me.id)?.availability ?? {},
      others,
      responses: isAdmin ? responses : null,
    };
  });

  const roster = isAdmin
    ? (await db.selectFrom("scheduler_pilot").selectAll().where("on_roster", "=", 1).execute())
        .map((p) => ({ id: p.id, name: p.name, lastMissionDate: p.last_mission_date }))
        .sort(byName)
    : null;
  return { me: { id: me.id, name: me.name, isAdmin }, schedules, roster };
}

// ───────────────────────────── Changing schedules ─────────────────────────────

type Trx = Transaction<SchedulerDB>;

/**
 * Locks a schedule for the rest of the transaction, so an answer can't slip in while a date is
 * being picked. Take this before any other read: on MySQL the first plain read fixes what the
 * transaction sees.
 */
async function lockSchedule(trx: Trx, id: string, ...statuses: Schedule["status"][]) {
  const schedule = await trx
    .selectFrom("scheduler_schedule")
    .selectAll()
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (!schedule) throw new ApiError(404, "That schedule doesn't exist.");
  if (!statuses.includes(schedule.status)) {
    throw new ApiError(409, `That can't be done: this schedule is ${schedule.status}.`);
  }
  return schedule;
}

async function replaceInvitees(trx: Trx, id: string, pilots: number[]) {
  const current = await trx.selectFrom("scheduler_invitee").select("pilot_id").where("schedule_id", "=", id).execute();
  // Pilots who have left the roster can stay invited, but can't be added.
  const allowed = new Set(current.map((i) => i.pilot_id));
  const known = await trx
    .selectFrom("scheduler_pilot")
    .select("id")
    .where("on_roster", "=", 1)
    .where("id", "in", pilots)
    .execute();
  for (const p of known) allowed.add(p.id);
  if (pilots.some((p) => !allowed.has(p))) throw bad("One of those pilots isn't on the roster.");

  await trx.deleteFrom("scheduler_invitee").where("schedule_id", "=", id).execute();
  await trx
    .insertInto("scheduler_invitee")
    .values(pilots.map((pilot_id) => ({ schedule_id: id, pilot_id })))
    .execute();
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
    const invited = await trx
      .selectFrom("scheduler_invitee")
      .select("pilot_id")
      .where("schedule_id", "=", id)
      .where("pilot_id", "=", me.id)
      .executeTakeFirst();
    if (!schedule || !invited) throw new ApiError(403, "You aren't invited to that schedule.");
    if (schedule.status !== "open") throw new ApiError(409, "This schedule is closed, so answers can't change.");

    const cells = parseAvailability(args.availability, schedule.window_start, schedule.window_end);
    await trx
      .deleteFrom("scheduler_answer")
      .where("schedule_id", "=", id)
      .where("pilot_id", "=", me.id)
      .execute();
    if (cells.length) {
      await trx
        .insertInto("scheduler_answer")
        .values(cells.map((cell) => ({ schedule_id: id, pilot_id: me.id, ...cell })))
        .execute();
    }
  });
  return null;
}

async function create(db: Db, me: PilotRow, args: Record<string, unknown>) {
  const title = parseText(args.title, MAX_TITLE, "title");
  if (!title) throw bad("Give the schedule a title.");
  const note = parseText(args.note, MAX_NOTE, "note");
  const start = parseDay(args.start);
  const end = parseDay(args.end);
  const length = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (length < 1) throw bad("The last day is before the first.");
  if (length > MAX_WINDOW_DAYS) throw bad(`A schedule can cover at most ${MAX_WINDOW_DAYS} days.`);
  const pilots = parsePilots(args.pilots);

  const id = crypto.randomUUID();
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("scheduler_schedule")
      .values({
        id,
        title,
        note: note || null,
        window_start: start,
        window_end: end,
        status: "open",
        chosen_day: null,
        chosen_slot: null,
        created_by: me.id,
        created_at: new Date().toISOString(),
      })
      .execute();
    await replaceInvitees(trx, id, pilots);
  });
  return { id };
}

async function setInvitees(db: Db, _me: PilotRow, args: Record<string, unknown>) {
  const id = parseId(args.id);
  const pilots = parsePilots(args.pilots);
  await db.transaction().execute(async (trx) => {
    await lockSchedule(trx, id, "open");
    await replaceInvitees(trx, id, pilots);
  });
  return null;
}

/** Changes a schedule's status, and its chosen date when given. */
const changeStatus = (
  db: Db,
  id: string,
  from: Schedule["status"][],
  status: Schedule["status"],
  chosen?: { day: string; slot: Slot } | null,
) =>
  db.transaction().execute(async (trx) => {
    const schedule = await lockSchedule(trx, id, ...from);
    if (chosen && (chosen.day < schedule.window_start || chosen.day > schedule.window_end)) {
      throw bad(`${chosen.day} is outside this schedule.`);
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

type Handler = (db: Db, me: PilotRow, args: Record<string, unknown>) => Promise<unknown>;

/** Every operation that needs a session, except signOut. */
const operations: Record<
  Exclude<keyof Operations, "signIn" | "discard" | "signOut">,
  { admin: boolean; writes: boolean; run: Handler }
> = {
  dashboard: { admin: false, writes: false, run: dashboard },
  submit: { admin: false, writes: true, run: submit },
  create: { admin: true, writes: true, run: create },
  setInvitees: { admin: true, writes: true, run: setInvitees },
  pick: {
    admin: true,
    writes: true,
    run: (db, _me, args) =>
      changeStatus(db, parseId(args.id), ["open", "scheduled"], "scheduled", {
        day: parseDay(args.day),
        slot: parseSlot(args.slot),
      }),
  },
  reopen: {
    admin: true,
    writes: true,
    run: (db, _me, args) => changeStatus(db, parseId(args.id), ["scheduled"], "open", null),
  },
  finish: {
    admin: true,
    writes: true,
    run: (db, _me, args) => {
      if (args.status === "done") return changeStatus(db, parseId(args.id), ["scheduled"], "done");
      if (args.status === "cancelled") {
        return changeStatus(db, parseId(args.id), ["open", "scheduled"], "cancelled");
      }
      throw bad("A schedule can only be finished as done or cancelled.");
    },
  },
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
  if (operation.admin && me.is_admin !== 1) throw new ApiError(403, "Admins only.");
  if (operation.writes && readOnly) {
    throw new ApiError(503, "The scheduler is being moved, so nothing can change for a few minutes.");
  }
  return operation.run(db, me, args);
}
