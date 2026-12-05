import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copyData } from "../scripts/copy-data.ts";
import { fetchRoster, type RosterPilot } from "../supabase/functions/_shared/scheduler/auth.ts";
import {
  type Availability,
  type Dashboard,
  type Operations,
  type ScheduleSettings,
  THREE_PARTS,
  WHOLE_DAY,
} from "../supabase/functions/_shared/scheduler/contract.ts";
import { type ApiOptions, handleRequest } from "../supabase/functions/_shared/scheduler/handler.ts";
import { mysql57, mysqlUrl, postgres, type TestDatabase } from "./databases.ts";

const { publicKey, privateKey } = await generateKeyPair("ES256");
const ssoPublicKey = await exportSPKI(publicKey);

const ADMIN = 1;
const ANN = 2;
const BOB = 3;
/** A Cadet, so they can't create schedules either. */
const UNINVITED = 4;
const pilot = (id: number, name: string, group = "Pilot"): RosterPilot => ({
  id,
  name,
  isAdmin: group === "Administrator",
  group,
  lastMissionDate: "2026-11-21",
});
const ROSTER = [
  pilot(ADMIN, "Boss", "Administrator"),
  pilot(ANN, "Änn 🚲"),
  pilot(BOB, "Bob", "Operator"),
  pilot(UNINVITED, "Zed", "Cadet"),
  // Groups that can't use the scheduler.
  pilot(5, "Pub", "Public"),
  pilot(6, "Xavier", "Xray"),
  { ...pilot(7, "Nobody"), group: null },
];
const MEMBERS = 4;

interface Claims {
  sub?: string;
  aud?: string;
  iss?: string;
  jti?: string;
  iat?: number;
  exp?: number;
}

function assertion(claims: Claims = {}, key: CryptoKey = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const { sub = String(ANN), aud = "schedule", iss = "https://scul.org", jti = crypto.randomUUID() } = claims;
  return new SignJWT({ name: "ignored" })
    .setProtectedHeader({ alg: "ES256" })
    .setSubject(sub)
    .setAudience(aud)
    .setIssuer(iss)
    .setJti(jti)
    .setIssuedAt(claims.iat ?? now)
    .setExpirationTime(claims.exp ?? now + 60)
    .sign(key);
}

/** A client for the API running on one database. */
function client(database: TestDatabase) {
  const options: ApiOptions = {
    db: database.db,
    allowedOrigin: "https://schedule.scul.org",
    ssoPublicKey,
    roster: async () => ROSTER,
  };
  const post = (body: unknown, token?: string) =>
    handleRequest(
      new Request("http://api/", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: JSON.stringify(body),
      }),
      options,
    );
  return {
    options,
    post,
    async call<Op extends keyof Operations>(
      token: string,
      op: Op,
      args: Operations[Op]["args"],
    ): Promise<Operations[Op]["result"]> {
      const res = await post({ op, ...args }, token);
      const body = await res.json();
      if (!res.ok) throw new Error(`${res.status} ${body.error}`);
      return body;
    },
    async signIn(id: number): Promise<string> {
      const res = await post({ op: "signIn", assertion: await assertion({ sub: String(id) }) });
      expect(res.status).toBe(200);
      return (await res.json()).token;
    },
  };
}

const AVAILABILITY: Availability = {
  "2026-12-05": { morning: "yes", night: "maybe" },
  "2026-12-06": { day: "no" },
};
const NEW: ScheduleSettings = {
  title: " Holiday ride ",
  note: "",
  start: "2026-12-01",
  end: "2026-12-31",
  audience: "selected",
  pilots: [],
  slots: THREE_PARTS,
  days: {},
};

const databases: [string, () => Promise<TestDatabase>][] = [["Postgres", () => postgres()]];
if (mysqlUrl) databases.push(["MySQL 5.7", mysql57]);

it.skipIf(mysqlUrl)("MySQL tests are SKIPPED: set TEST_MYSQL_URL to run them", () => {
  expect(process.env.CI, "CI must run the MySQL tests").toBeUndefined();
});

describe.each(databases)("API on %s", (_name, open) => {
  let database: TestDatabase;
  let api: ReturnType<typeof client>;
  let admin: string;
  let ann: string;
  let bob: string;
  let outsider: string;

  beforeAll(async () => {
    database = await open();
    api = client(database);
    admin = await api.signIn(ADMIN);
    ann = await api.signIn(ANN);
    bob = await api.signIn(BOB);
    outsider = await api.signIn(UNINVITED);
  }, 60_000);
  afterAll(() => database?.close());

  const create = async (pilots = [ANN, BOB]) => (await api.call(admin, "create", { ...NEW, pilots })).id;
  const see = async (token: string, id: string) =>
    (await api.call(token, "dashboard", {})).schedules.find((s) => s.id === id);

  describe("sign-in", () => {
    it("takes who you are and whether you're an admin from scul.org only", async () => {
      expect((await api.call(admin, "dashboard", {})).me).toEqual({
        id: ADMIN,
        name: "Boss",
        isAdmin: true,
        canCreate: true,
      });
      expect((await api.call(ann, "dashboard", {})).me).toEqual({
        id: ANN,
        name: "Änn 🚲",
        isAdmin: false,
        canCreate: true,
      });
      expect((await api.call(outsider, "dashboard", {})).me).toMatchObject({ isAdmin: false, canCreate: false });
    });

    it("refuses an assertion that was already used", async () => {
      const jwt = await assertion();
      expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(200);
      expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(401);
    });

    it("uses an assertion up before fetching the roster, even if the sign-in then fails", async () => {
      const jwt = await assertion();
      const roster = vi.spyOn(api.options, "roster").mockRejectedValue(new Error("scul.org is down"));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(500);
      expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(401);
      expect(roster).toHaveBeenCalledTimes(1);
      log.mockRestore();
      roster.mockRestore();
    });

    it("discards a genuine assertion without signing in or fetching the roster", async () => {
      const jwt = await assertion();
      const other = await generateKeyPair("ES256");
      const roster = vi.spyOn(api.options, "roster");
      expect((await api.post({ op: "discard", assertion: await assertion({}, other.privateKey) })).status).toBe(401);
      const res = await api.post({ op: "discard", assertion: jwt });
      expect([res.status, await res.json()]).toEqual([200, null]);
      expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(401);
      expect(roster).not.toHaveBeenCalled();
      roster.mockRestore();
    });

    it("refuses assertions that are forged, expired, long-lived or for another app", async () => {
      const now = Math.floor(Date.now() / 1000);
      const other = await generateKeyPair("ES256");
      const roster = vi.spyOn(api.options, "roster");
      for (const jwt of [
        await assertion({}, other.privateKey),
        await assertion({ aud: "bbs" }),
        await assertion({ iss: "https://evil.example" }),
        await assertion({ iat: now - 100, exp: now - 30 }),
        await assertion({ exp: now + 3600 }),
        await assertion({ sub: "1 or 1=1" }),
        "not-a-jwt",
      ]) {
        expect((await api.post({ op: "signIn", assertion: jwt })).status).toBe(401);
      }
      expect(roster).not.toHaveBeenCalled();
      roster.mockRestore();
    });

    it("refuses pilots who aren't on the roster, and an empty roster removes nobody", async () => {
      expect((await api.post({ op: "signIn", assertion: await assertion({ sub: "999" }) })).status).toBe(403);
      const roster = vi.spyOn(api.options, "roster").mockResolvedValue([]);
      expect((await api.post({ op: "signIn", assertion: await assertion() })).status).toBe(403);
      roster.mockRestore();
      expect((await api.call(bob, "dashboard", {})).me.id).toBe(BOB);
    });

    it("applies admin changes and departures at the next sign-in by anyone", async () => {
      const roster = vi
        .spyOn(api.options, "roster")
        .mockResolvedValue([pilot(ADMIN, "Boss", "Cadet"), pilot(ANN, "Ann", "Administrator"), pilot(BOB, "Bob")]);
      await api.signIn(BOB);
      await expect(api.call(admin, "create", { ...NEW, pilots: [ANN] })).rejects.toThrow("403");
      expect((await api.call(ann, "dashboard", {})).me).toEqual({ id: ANN, name: "Ann", isAdmin: true, canCreate: true });
      await expect(api.call(outsider, "dashboard", {})).rejects.toThrow("401");
      roster.mockRestore();
      await api.signIn(BOB);
      expect((await api.call(outsider, "dashboard", {})).me.name).toBe("Zed");
    });

    it("only lets in scul.org's Administrator, Operator, Pilot and Cadet groups", async () => {
      for (const sub of ["5", "6", "7"]) {
        const res = await api.post({ op: "signIn", assertion: await assertion({ sub }) });
        expect([res.status, (await res.json()).error], sub).toEqual([
          403,
          "Launch Window is for SCUL's Administrator, Operator, Pilot and Cadet groups.",
        ]);
      }
      const names = (await api.call(admin, "dashboard", {})).roster?.map((p) => p.name);
      expect(names).toEqual(["Änn 🚲", "Bob", "Boss", "Zed"]);

      // Moving to Public ends access at the next sign-in by anyone.
      const token = await api.signIn(UNINVITED);
      const roster = vi
        .spyOn(api.options, "roster")
        .mockResolvedValue(ROSTER.map((p) => (p.id === UNINVITED ? { ...p, group: "Public" } : p)));
      await api.signIn(BOB);
      await expect(api.call(token, "dashboard", {})).rejects.toThrow("401");
      roster.mockRestore();
      await api.signIn(BOB);
      expect((await api.call(token, "dashboard", {})).me.name).toBe("Zed");
    });

    it("needs a live session, and signing out ends it", async () => {
      expect((await api.post({ op: "dashboard" })).status).toBe(401);
      await expect(api.call("0".repeat(64), "dashboard", {})).rejects.toThrow("401");
      const token = await api.signIn(BOB);
      await api.call(token, "signOut", {});
      await expect(api.call(token, "dashboard", {})).rejects.toThrow("401");

      const expired = await api.signIn(BOB);
      const past = new Date(Date.now() - 1000).toISOString();
      const hash = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(expired))).toString("hex");
      await database.exec(`update scheduler_session set expires_at = '${past}' where token_hash = '${hash}'`);
      await expect(api.call(expired, "dashboard", {})).rejects.toThrow("401");
    });
  });

  it("lets only its creator and admins manage a schedule", async () => {
    const id = await create();
    const attempts: [keyof Operations, object][] = [
      ["update", { id, ...NEW, pilots: [ANN] }],
      ["pick", { id, day: "2026-12-05", slot: "day" }],
      ["reopen", { id }],
      ["finish", { id, status: "cancelled" }],
      ["delete", { id }],
    ];
    for (const [op, args] of attempts) {
      expect((await api.post({ op, ...args }, ann)).status, op).toBe(403);
    }
    expect(await see(ann, id)).toMatchObject({ canManage: false, responses: null });
    expect(await see(admin, id)).toMatchObject({ status: "open", canManage: true });

    // A pilot's own schedule is theirs to manage, and any admin's too.
    const { id: mine } = await api.call(bob, "create", { ...NEW, pilots: [ANN, BOB] });
    expect(await see(bob, mine)).toMatchObject({ canManage: true, createdBy: { id: BOB, name: "Bob" } });
    expect(await see(ann, mine)).toMatchObject({ canManage: false });
    await api.call(bob, "pick", { id: mine, day: "2026-12-05", slot: "day" });
    await api.call(admin, "reopen", { id: mine });
    expect((await api.post({ op: "reopen", id: mine }, ann)).status).toBe(403);
  });

  it("lets the Pilot, Operator and Administrator groups create schedules, but not Cadets", async () => {
    for (const token of [admin, ann, bob]) {
      expect((await api.call(token, "create", { ...NEW, pilots: [ANN] })).id).toMatch(/^[\da-f-]{36}$/);
      expect((await api.call(token, "dashboard", {})).roster).toHaveLength(MEMBERS);
    }
    expect((await api.post({ op: "create", ...NEW, pilots: [ANN] }, outsider)).status).toBe(403);
    expect((await api.call(outsider, "dashboard", {})).roster).toBeNull();
    expect((await api.call(admin, "dashboard", {})).roster?.find((p) => p.id === BOB)?.group).toBe("Operator");
  });

  it("shows each pilot only the open schedules they're invited to", async () => {
    const first = await create([ANN]);
    const second = await create([ANN, BOB]);
    expect(await see(ann, first)).toMatchObject({ invited: true, title: "Holiday ride", note: null });
    expect(await see(ann, second)).toBeDefined();
    expect(await see(bob, first)).toBeUndefined();
    expect(await see(outsider, first)).toBeUndefined();
    // Admins see all of them, but can't answer unless they're invited.
    expect(await see(admin, first)).toMatchObject({ invited: false, canManage: true });
    await expect(api.call(admin, "submit", { id: first, availability: AVAILABILITY })).rejects.toThrow("403");
    await expect(api.call(outsider, "submit", { id: first, availability: AVAILABILITY })).rejects.toThrow("403");
  });

  it("saves answers, and shows names to admins but only counts to pilots", async () => {
    const id = await create();
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    expect((await see(ann, id))?.mine).toEqual(AVAILABILITY);
    expect((await see(ann, id))?.others).toEqual({});

    const forBob = (await see(bob, id)) as Dashboard["schedules"][number];
    expect(forBob.others).toEqual({
      "2026-12-05": { morning: { yes: 1, maybe: 0 }, night: { yes: 0, maybe: 1 } },
    });
    expect(forBob.responses).toBeNull();
    expect(forBob.invitees?.find((p) => p.id === ANN)).toMatchObject({ responded: true });
    expect(forBob.invitees?.find((p) => p.id === BOB)).toMatchObject({ responded: false });
    expect(forBob.respondents).toEqual([{ id: ANN, name: "Änn 🚲" }]);

    expect((await see(admin, id))?.responses).toEqual([{ id: ANN, name: "Änn 🚲", availability: AVAILABILITY, stars: [] }]);

    await api.call(ann, "submit", { id, availability: { "2026-12-07": { night: "yes" } } });
    expect((await see(ann, id))?.mine).toEqual({ "2026-12-07": { night: "yes" } });
    await api.call(ann, "submit", { id, availability: {} });
    expect((await see(admin, id))?.responses).toEqual([]);
  });

  it("saves comments, shows them only to managers, and keeps them when left out", async () => {
    const id = await create();
    await api.call(ann, "submit", { id, availability: AVAILABILITY, comment: "  Only after 6pm on weekdays.  " });
    expect((await see(ann, id))?.myComment).toBe("Only after 6pm on weekdays.");
    expect((await see(bob, id))?.comments).toBeNull();
    const [saved] = (await see(admin, id))?.comments ?? [];
    expect(saved).toMatchObject({ id: ANN, name: "Änn 🚲", comment: "Only after 6pm on weekdays." });

    // A page that doesn't send a comment leaves it as it is.
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    expect((await see(ann, id))?.myComment).toBe("Only after 6pm on weekdays.");

    // A comment can be saved without answers, without counting as answering.
    await api.call(bob, "submit", { id, availability: {}, comment: "Away until the 10th." });
    expect((await see(bob, id))?.myComment).toBe("Away until the 10th.");
    expect((await see(bob, id))?.savedAt).not.toBeNull();
    expect((await see(admin, id))?.respondents).toEqual([{ id: ANN, name: "Änn 🚲" }]);
    expect((await see(admin, id))?.comments?.map((c) => c.id)).toEqual([ANN, BOB]);

    // Clearing both withdraws the response.
    await api.call(bob, "submit", { id, availability: {}, comment: "" });
    expect((await see(bob, id))).toMatchObject({ myComment: "", savedAt: null });
    expect((await see(admin, id))?.comments?.map((c) => c.id)).toEqual([ANN]);

    // Uninvited pilots' comments stop counting, like their answers. An edit doesn't tell a pilot
    // with only a comment to check their answers: they have none.
    await api.call(bob, "submit", { id, availability: {}, comment: "Away until the 10th." });
    await api.call(admin, "update", { id, ...NEW, note: "Changed", pilots: [BOB] });
    expect((await see(admin, id))?.comments?.map((c) => c.id)).toEqual([BOB]);
    expect(await see(bob, id)).toMatchObject({ changedSinceSaved: false, myComment: "Away until the 10th." });

    await expect(api.call(bob, "submit", { id, availability: {}, comment: "x".repeat(1001) })).rejects.toThrow("400");
    await expect(api.call(bob, "submit", { id, availability: {}, comment: 5 as unknown as string })).rejects.toThrow("400");
  });

  it("saves up to three stars on yes or maybe answers, shown only to managers", async () => {
    const id = await create();
    const morning = { day: "2026-12-05", slot: "morning" };
    const night = { day: "2026-12-05", slot: "night" };
    await api.call(ann, "submit", { id, availability: AVAILABILITY, stars: [night, morning, night] });
    expect((await see(ann, id))?.myStars).toEqual([morning, night]);
    expect((await see(admin, id))?.responses?.[0].stars).toHaveLength(2);
    expect((await see(bob, id))?.responses).toBeNull();

    // A page that doesn't send stars keeps the ones still answered yes or maybe.
    await api.call(ann, "submit", { id, availability: { "2026-12-05": { morning: "no", night: "maybe" } } });
    expect((await see(ann, id))?.myStars).toEqual([night]);
    await api.call(ann, "submit", { id, availability: AVAILABILITY, stars: [] });
    expect((await see(ann, id))?.myStars).toEqual([]);

    const many = { "2026-12-05": { morning: "yes", day: "yes", night: "yes" }, "2026-12-06": { morning: "yes" } } as const;
    const four = [morning, night, { day: "2026-12-05", slot: "day" }, { day: "2026-12-06", slot: "morning" }];
    await expect(api.call(ann, "submit", { id, availability: many, stars: four })).rejects.toThrow("400");
    // Only on times answered yes or maybe.
    const noOnly = { "2026-12-05": { morning: "no" } } as const;
    await expect(api.call(ann, "submit", { id, availability: noOnly, stars: [morning] })).rejects.toThrow("400");
    await expect(api.call(ann, "submit", { id, availability: many, stars: "x" as never })).rejects.toThrow("400");
  });

  it("refuses bad answers and bad schedules", async () => {
    const id = await create();
    for (const availability of [
      { "2027-01-01": { day: "yes" } },
      { "2026-12-32": { day: "yes" } },
      { "2026-12-05": { noon: "yes" } },
      { "2026-12-05": { all: "yes" } },
      { "2026-12-05": { day: "perhaps" } },
      { "2026-12-05": null },
      [],
      null,
    ]) {
      expect((await api.post({ op: "submit", id, availability }, ann)).status).toBe(400);
    }
    for (const change of [
      { title: " " },
      { title: "x".repeat(121) },
      { note: "x".repeat(2001) },
      { start: "2026-02-30" },
      { end: "2026-11-30" },
      { end: "2027-03-04" },
      { pilots: [] },
      { pilots: [999] },
      { pilots: ["1"] },
      { audience: "everyone" },
      { slots: [] },
      { slots: Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, label: `T${i}`, start: null, end: null })) },
      { slots: [{ id: "a b", label: "x", start: null, end: null }] },
      { slots: [{ id: "A", label: "x", start: null, end: null }] },
      { slots: [{ id: "a", label: " ", start: null, end: null }] },
      { slots: [{ id: "a", label: "x", start: "09:00", end: null }] },
      { slots: [{ id: "a", label: "x", start: "09:00", end: "08:00" }] },
      { slots: [{ id: "a", label: "x", start: "9am", end: "10am" }] },
      // Overnight only for a time with hours that ends earlier in the day than it starts.
      { slots: [{ id: "a", label: "x", start: "22:00", end: "23:00", overnight: true }] },
      { slots: [{ id: "a", label: "x", start: "22:00", end: "22:00", overnight: true }] },
      { slots: [{ id: "a", label: "x", start: null, end: null, overnight: true }] },
      { slots: [{ id: "a", label: "x", start: "22:00", end: "04:00", overnight: "yes" }] },
      { slots: [...WHOLE_DAY, ...WHOLE_DAY] },
      { slots: [WHOLE_DAY[0], { ...WHOLE_DAY[0], id: "b", label: "ALL DAY" }] },
      { days: { "2026-12-05": ["noon"] } },
      { days: { "2026-12-05": "morning" } },
      { start: "2026-12-05", end: "2026-12-05", days: { "2026-12-05": [] } },
    ]) {
      const res = await api.post({ op: "create", ...NEW, pilots: [ANN], ...change }, admin);
      expect(res.status, JSON.stringify(change)).toBe(400);
    }
    expect((await api.post({ op: "toString" }, admin)).status).toBe(400);
  });

  it("stores overnight times, and only marks those that are", async () => {
    const slots = [
      { id: "late", label: "Late", start: "22:00", end: "04:00", overnight: true },
      { id: "eve", label: "Evening", start: "18:00", end: "21:00", overnight: false },
    ];
    // overnight: false isn't in the type, but an older or careless client could send it.
    const { id } = await api.call(admin, "create", { ...NEW, pilots: [ANN], slots: slots as never });
    expect((await see(ann, id))?.slots).toEqual([
      { id: "late", label: "Late", start: "22:00", end: "04:00", overnight: true },
      { id: "eve", label: "Evening", start: "18:00", end: "21:00" },
    ]);
    await api.call(admin, "pick", { id, day: "2026-12-05", slot: "late" });
  });

  it("stores Unicode in titles and notes", async () => {
    const { id } = await api.call(admin, "create", { ...NEW, title: "Førjulstur 🎄", note: "宇宙", pilots: [ANN] });
    expect(await see(ann, id)).toMatchObject({ title: "Førjulstur 🎄", note: "宇宙" });
  });

  it("keeps an uninvited pilot's answers, uncounted, until they're invited again", async () => {
    const id = await create();
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    await api.call(admin, "update", { id, ...NEW, pilots: [BOB] });
    expect(await see(ann, id)).toBeUndefined();
    expect((await see(admin, id))?.responses).toEqual([]);
    expect((await see(bob, id))?.others).toEqual({});
    await api.call(admin, "update", { id, ...NEW, pilots: [ANN, BOB] });
    expect((await see(admin, id))?.responses).toHaveLength(1);
  });

  it("lets any pilot fill out a schedule for everyone", async () => {
    const { id } = await api.call(ann, "create", { ...NEW, audience: "all", pilots: [999] });
    for (const token of [admin, ann, bob, outsider]) {
      expect(await see(token, id), String(token)).toMatchObject({ audience: "all", invited: true, invitees: null });
    }
    await api.call(outsider, "submit", { id, availability: AVAILABILITY });
    await api.call(bob, "submit", { id, availability: { "2026-12-05": { morning: "maybe" } } });
    expect((await see(ann, id))?.respondents.map((p) => p.id)).toEqual([BOB, UNINVITED]);
    expect((await see(ann, id))?.others["2026-12-05"].morning).toEqual({ yes: 1, maybe: 1 });
    expect((await see(ann, id))?.responses).toHaveLength(2);
    expect((await see(bob, id))?.responses).toBeNull();

    // Someone who loses access stops counting.
    const roster = vi
      .spyOn(api.options, "roster")
      .mockResolvedValue(ROSTER.map((p) => (p.id === UNINVITED ? { ...p, group: "Xray" } : p)));
    await api.signIn(ADMIN);
    expect((await see(ann, id))?.respondents.map((p) => p.id)).toEqual([BOB]);
    roster.mockRestore();
    await api.signIn(ADMIN);
    expect((await see(ann, id))?.respondents.map((p) => p.id)).toEqual([BOB, UNINVITED]);
  });

  it("shows creators their schedules even when they don't fill them out", async () => {
    const { id } = await api.call(bob, "create", { ...NEW, pilots: [ANN] });
    expect(await see(bob, id)).toMatchObject({ invited: false, canManage: true });
    await expect(api.call(bob, "submit", { id, availability: AVAILABILITY })).rejects.toThrow("403");
  });

  it("offers only the times and days its creator chose", async () => {
    const slots = [
      { id: "all", label: "All day", start: null, end: null },
      { id: "eve", label: "Evening", start: "18:30", end: "21:00" },
    ];
    const days = {
      "2026-12-24": [],
      "2026-12-25": [],
      "2026-12-26": ["eve"],
      "2026-12-27": ["all", "eve"],
      "2027-02-01": [],
    };
    const { id } = await api.call(admin, "create", { ...NEW, pilots: [ANN], slots, days });
    expect(await see(ann, id)).toMatchObject({
      slots,
      days: { "2026-12-24": [], "2026-12-25": [], "2026-12-26": ["eve"] },
    });
    for (const availability of [{ "2026-12-25": { all: "yes" } }, { "2026-12-26": { all: "yes" } }]) {
      expect((await api.post({ op: "submit", id, availability }, ann)).status).toBe(400);
    }
    const fine: Availability = { "2026-12-26": { eve: "yes" }, "2026-12-27": { all: "no", eve: "maybe" } };
    await api.call(ann, "submit", { id, availability: fine });
    expect((await see(ann, id))?.mine).toEqual(fine);
    // Not a day it leaves out, or a time that day doesn't offer.
    await expect(api.call(admin, "pick", { id, day: "2026-12-25", slot: "all" })).rejects.toThrow("400");
    await expect(api.call(admin, "pick", { id, day: "2026-12-26", slot: "all" })).rejects.toThrow("400");
    await api.call(admin, "pick", { id, day: "2026-12-26", slot: "eve" });
    expect((await see(ann, id))?.chosen).toEqual({ day: "2026-12-26", slot: "eve" });
  });

  it("lets managers edit an open schedule, and tells pilots who answered before", async () => {
    const id = await create([ANN, BOB]);
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    const before = await see(ann, id);
    expect(before).toMatchObject({ editedAt: null, changedSinceSaved: false });
    expect(before?.savedAt).toBeTruthy();

    // Changing only who's invited isn't news to those who answered.
    await api.call(admin, "update", { id, ...NEW, pilots: [ANN, BOB, UNINVITED] });
    expect(await see(ann, id)).toMatchObject({ editedAt: null, changedSinceSaved: false });
    expect(await see(outsider, id)).toMatchObject({ invited: true });

    // Dropping the night slot and Dec 6 removes those answers.
    await api.call(admin, "update", {
      id,
      ...NEW,
      title: "Holiday ride, again",
      slots: THREE_PARTS.slice(0, 2),
      days: { "2026-12-06": [] },
      pilots: [ANN, BOB],
    });
    const after = await see(ann, id);
    expect(after).toMatchObject({ title: "Holiday ride, again", changedSinceSaved: true });
    expect(after?.mine).toEqual({ "2026-12-05": { morning: "yes" } });
    // Bob hadn't answered, so there's nothing for him to check.
    expect(await see(bob, id)).toMatchObject({ changedSinceSaved: false });

    await api.call(ann, "submit", { id, availability: after?.mine ?? {} });
    expect(await see(ann, id)).toMatchObject({ changedSinceSaved: false });

    // Opening it to everyone keeps the answers.
    await api.call(admin, "update", { id, ...NEW, title: "Holiday ride, again", slots: THREE_PARTS.slice(0, 2), days: { "2026-12-06": [] }, audience: "all" });
    expect(await see(outsider, id)).toMatchObject({ invited: true, invitees: null });
    expect((await see(admin, id))?.responses).toHaveLength(1);
  });

  it("goes open → scheduled → open → scheduled → done, and closes answers once a date is picked", async () => {
    const id = await create();
    // Nobody has answered: no one in particular has to be available.
    await api.call(admin, "pick", { id, day: "2026-12-05", slot: "night" });
    expect(await see(ann, id)).toMatchObject({
      status: "scheduled",
      chosen: { day: "2026-12-05", slot: "night" },
    });
    await expect(api.call(ann, "submit", { id, availability: AVAILABILITY })).rejects.toThrow("409");
    await expect(api.call(admin, "update", { id, ...NEW, pilots: [ANN] })).rejects.toThrow("409");
    await expect(api.call(admin, "pick", { id, day: "2027-01-01", slot: "day" })).rejects.toThrow("400");
    await expect(api.call(admin, "pick", { id, day: "2026-12-05", slot: "all" })).rejects.toThrow("400");

    await api.call(admin, "reopen", { id });
    expect(await see(ann, id)).toMatchObject({ status: "open", chosen: null });
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    await expect(api.call(admin, "finish", { id, status: "done" })).rejects.toThrow("409");

    await api.call(admin, "pick", { id, day: "2026-12-06", slot: "day" });
    await api.call(admin, "finish", { id, status: "done" });
    expect(await see(ann, id)).toMatchObject({ status: "done", chosen: { day: "2026-12-06", slot: "day" } });
    await expect(api.call(admin, "reopen", { id })).rejects.toThrow("409");
  });

  it("lets its creator or an admin delete a schedule in any status, with everything in it", async () => {
    const rows = async (id: string) => {
      const count = async (table: "scheduler_answer" | "scheduler_response" | "scheduler_invitee") =>
        (await database.db.selectFrom(table).select("pilot_id").where("schedule_id", "=", id).execute()).length;
      return [await count("scheduler_answer"), await count("scheduler_response"), await count("scheduler_invitee")];
    };

    // The creator deletes an open one that has answers.
    const { id: mine } = await api.call(bob, "create", { ...NEW, pilots: [ANN, BOB] });
    await api.call(ann, "submit", { id: mine, availability: AVAILABILITY });
    expect((await rows(mine)).every((n) => n > 0)).toBe(true);
    expect((await api.post({ op: "delete", id: mine }, ann)).status).toBe(403);
    await api.call(bob, "delete", { id: mine });
    expect(await see(bob, mine)).toBeUndefined();
    expect(await rows(mine)).toEqual([0, 0, 0]);
    await expect(api.call(bob, "delete", { id: mine })).rejects.toThrow("404");

    // An admin deletes someone else's, after it's done.
    const { id: done } = await api.call(bob, "create", { ...NEW, pilots: [ANN] });
    await api.call(bob, "pick", { id: done, day: "2026-12-05", slot: "day" });
    await api.call(bob, "finish", { id: done, status: "done" });
    await api.call(admin, "delete", { id: done });
    expect(await see(bob, done)).toBeUndefined();

    // And a cancelled one.
    const cancelled = await create();
    await api.call(admin, "finish", { id: cancelled, status: "cancelled" });
    await api.call(admin, "delete", { id: cancelled });
    expect(await see(admin, cancelled)).toBeUndefined();
  });

  it("only refuses changes while read-only", async () => {
    const id = await create();
    api.options.readOnly = true;
    try {
      expect(await see(ann, id)).toBeDefined();
      await expect(api.call(ann, "submit", { id, availability: AVAILABILITY })).rejects.toThrow("503");
      await expect(api.call(admin, "finish", { id, status: "cancelled" })).rejects.toThrow("503");
      await expect(api.call(admin, "delete", { id })).rejects.toThrow("503");
    } finally {
      api.options.readOnly = false;
    }
  });
});

it("gives Supabase's public API roles no access to any table", async () => {
  const database = await postgres();
  try {
    for (const role of ["anon", "authenticated"]) {
      for (const table of ["pilot", "session", "used_assertion", "schedule", "invitee", "answer", "response"]) {
        await database.exec(`set role ${role}`);
        await expect(database.exec(`select * from scheduler_${table}`)).rejects.toThrow("permission denied");
        await database.exec("reset role");
      }
    }
  } finally {
    await database.close();
  }
});

describe.skipIf(!mysqlUrl)("moving from Postgres to MySQL 5.7", () => {
  it("copies everything, and the API then answers the same", async () => {
    const source = await postgres();
    const target = await mysql57();
    try {
      const before = client(source);
      const admin = await before.signIn(ADMIN);
      const ann = await before.signIn(ANN);
      const { id } = await before.call(admin, "create", { ...NEW, title: "Møve 🚀", pilots: [ANN, BOB] });
      await before.call(ann, "submit", { id, availability: AVAILABILITY });
      await before.call(admin, "pick", { id, day: "2026-12-05", slot: "morning" });

      expect(await copyData(source.db, target.db)).toEqual({
        scheduler_pilot: 4,
        scheduler_schedule: 1,
        scheduler_invitee: 2,
        scheduler_answer: 3,
        scheduler_response: 1,
      });

      const after = client(target);
      // Sign-ins aren't copied.
      await expect(after.call(admin, "dashboard", {})).rejects.toThrow("401");
      for (const pilotId of [ADMIN, ANN, BOB]) {
        expect(await after.call(await after.signIn(pilotId), "dashboard", {})).toEqual(
          await before.call(await before.signIn(pilotId), "dashboard", {}),
        );
      }
      // Never on top of existing data.
      await expect(copyData(source.db, target.db)).rejects.toThrow("isn't empty");
    } finally {
      await source.close();
      await target.close();
    }
  }, 60_000);
});

describe("fetchRoster", () => {
  const reply = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;
  const pilots = [
    { id: 1, gangName: "Boss", groupId: 10, lastMissionDate: null },
    { id: 2, gangName: "Ann", groupId: 20, lastMissionDate: "2026-11-21" },
    { id: 3, gangName: "none", groupId: 20, lastMissionDate: null },
    { id: 4, gangName: "Cy", groupId: 99, lastMissionDate: null },
  ];

  it("makes scul.org's Administrator group the admins, and keeps everyone's group", async () => {
    const sculGroups = [
      { id: 10, groupName: "Administrator" },
      { id: 20, groupName: "Operator" },
    ];
    expect(await fetchRoster("http://scul", reply({ data: { pilots, sculGroups } }))).toEqual([
      { id: 1, name: "Boss", isAdmin: true, group: "Administrator", lastMissionDate: null },
      { id: 2, name: "Ann", isAdmin: false, group: "Operator", lastMissionDate: "2026-11-21" },
      { id: 4, name: "Cy", isAdmin: false, group: null, lastMissionDate: null },
    ]);
  });

  it("fails rather than leave the scheduler with no admins", async () => {
    await expect(fetchRoster("http://scul", reply({ data: { pilots, sculGroups: [] } }))).rejects.toThrow();
    await expect(fetchRoster("http://scul", reply({ errors: [{ message: "x" }] }))).rejects.toThrow();
  });
});
