import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copyData } from "../scripts/copy-data.ts";
import { fetchRoster, type RosterPilot } from "../supabase/functions/_shared/scheduler/auth.ts";
import type { Availability, Dashboard, Operations } from "../supabase/functions/_shared/scheduler/contract.ts";
import { type ApiOptions, handleRequest } from "../supabase/functions/_shared/scheduler/handler.ts";
import { mysql57, mysqlUrl, postgres, type TestDatabase } from "./databases.ts";

const { publicKey, privateKey } = await generateKeyPair("ES256");
const ssoPublicKey = await exportSPKI(publicKey);

const ADMIN = 1;
const ANN = 2;
const BOB = 3;
const UNINVITED = 4;
const pilot = (id: number, name: string, isAdmin = false): RosterPilot => ({
  id,
  name,
  isAdmin,
  lastMissionDate: "2026-11-21",
});
const ROSTER = [pilot(ADMIN, "Boss", true), pilot(ANN, "Änn 🚲"), pilot(BOB, "Bob"), pilot(UNINVITED, "Zed")];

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
const NEW = { title: " Holiday ride ", note: "", start: "2026-12-01", end: "2026-12-31" };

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
      expect((await api.call(admin, "dashboard", {})).me).toEqual({ id: ADMIN, name: "Boss", isAdmin: true });
      expect((await api.call(ann, "dashboard", {})).me).toEqual({ id: ANN, name: "Änn 🚲", isAdmin: false });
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
        .mockResolvedValue([pilot(ADMIN, "Boss"), pilot(ANN, "Ann", true), pilot(BOB, "Bob")]);
      await api.signIn(BOB);
      await expect(api.call(admin, "create", { ...NEW, pilots: [ANN] })).rejects.toThrow("403");
      expect((await api.call(ann, "dashboard", {})).me).toEqual({ id: ANN, name: "Ann", isAdmin: true });
      await expect(api.call(outsider, "dashboard", {})).rejects.toThrow("401");
      roster.mockRestore();
      await api.signIn(BOB);
      expect((await api.call(outsider, "dashboard", {})).me.name).toBe("Zed");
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

  it("lets only admins manage schedules", async () => {
    const id = await create();
    const attempts: [keyof Operations, object][] = [
      ["create", { ...NEW, pilots: [ANN] }],
      ["setInvitees", { id, pilots: [ANN] }],
      ["pick", { id, day: "2026-12-05", slot: "day" }],
      ["reopen", { id }],
      ["finish", { id, status: "cancelled" }],
    ];
    for (const [op, args] of attempts) {
      expect((await api.post({ op, ...args }, ann)).status, op).toBe(403);
    }
    expect((await see(admin, id))?.status).toBe("open");
  });

  it("shows each pilot only the open schedules they're invited to", async () => {
    const first = await create([ANN]);
    const second = await create([ANN, BOB]);
    expect(await see(ann, first)).toMatchObject({ invited: true, title: "Holiday ride", note: null });
    expect(await see(ann, second)).toBeDefined();
    expect(await see(bob, first)).toBeUndefined();
    expect((await api.call(outsider, "dashboard", {})).schedules).toEqual([]);
    // Admins see all of them, but can't answer unless they're invited.
    expect(await see(admin, first)).toMatchObject({ invited: false });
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
    expect(forBob.invitees.find((p) => p.id === ANN)).toMatchObject({ responded: true });
    expect(forBob.invitees.find((p) => p.id === BOB)).toMatchObject({ responded: false });
    expect((await api.call(bob, "dashboard", {})).roster).toBeNull();

    expect((await see(admin, id))?.responses).toEqual([{ id: ANN, name: "Änn 🚲", availability: AVAILABILITY }]);

    await api.call(ann, "submit", { id, availability: { "2026-12-07": { night: "yes" } } });
    expect((await see(ann, id))?.mine).toEqual({ "2026-12-07": { night: "yes" } });
    await api.call(ann, "submit", { id, availability: {} });
    expect((await see(admin, id))?.responses).toEqual([]);
  });

  it("refuses bad answers and bad schedules", async () => {
    const id = await create();
    for (const availability of [
      { "2027-01-01": { day: "yes" } },
      { "2026-12-32": { day: "yes" } },
      { "2026-12-05": { noon: "yes" } },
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
    ]) {
      const res = await api.post({ op: "create", ...NEW, pilots: [ANN], ...change }, admin);
      expect(res.status, JSON.stringify(change)).toBe(400);
    }
    expect((await api.post({ op: "toString" }, admin)).status).toBe(400);
  });

  it("stores Unicode in titles and notes", async () => {
    const { id } = await api.call(admin, "create", { ...NEW, title: "Førjulstur 🎄", note: "宇宙", pilots: [ANN] });
    expect(await see(ann, id)).toMatchObject({ title: "Førjulstur 🎄", note: "宇宙" });
  });

  it("keeps an uninvited pilot's answers, uncounted, until they're invited again", async () => {
    const id = await create();
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    await api.call(admin, "setInvitees", { id, pilots: [BOB] });
    expect(await see(ann, id)).toBeUndefined();
    expect((await see(admin, id))?.responses).toEqual([]);
    expect((await see(bob, id))?.others).toEqual({});
    await api.call(admin, "setInvitees", { id, pilots: [ANN, BOB] });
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
    await expect(api.call(admin, "setInvitees", { id, pilots: [ANN] })).rejects.toThrow("409");
    await expect(api.call(admin, "pick", { id, day: "2027-01-01", slot: "day" })).rejects.toThrow("400");

    await api.call(admin, "reopen", { id });
    expect(await see(ann, id)).toMatchObject({ status: "open", chosen: null });
    await api.call(ann, "submit", { id, availability: AVAILABILITY });
    await expect(api.call(admin, "finish", { id, status: "done" })).rejects.toThrow("409");

    await api.call(admin, "pick", { id, day: "2026-12-06", slot: "day" });
    await api.call(admin, "finish", { id, status: "done" });
    expect(await see(ann, id)).toMatchObject({ status: "done", chosen: { day: "2026-12-06", slot: "day" } });
    await expect(api.call(admin, "reopen", { id })).rejects.toThrow("409");
  });

  it("only refuses changes while read-only", async () => {
    const id = await create();
    api.options.readOnly = true;
    try {
      expect(await see(ann, id)).toBeDefined();
      await expect(api.call(ann, "submit", { id, availability: AVAILABILITY })).rejects.toThrow("503");
      await expect(api.call(admin, "finish", { id, status: "cancelled" })).rejects.toThrow("503");
    } finally {
      api.options.readOnly = false;
    }
  });
});

it("gives Supabase's public API roles no access to any table", async () => {
  const database = await postgres();
  try {
    for (const role of ["anon", "authenticated"]) {
      for (const table of ["pilot", "session", "used_assertion", "schedule", "invitee", "answer"]) {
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
  ];

  it("makes scul.org's Administrator group the admins", async () => {
    const sculGroups = [
      { id: 10, groupName: "Administrator" },
      { id: 20, groupName: "Operator" },
    ];
    expect(await fetchRoster("http://scul", reply({ data: { pilots, sculGroups } }))).toEqual([
      { id: 1, name: "Boss", isAdmin: true, lastMissionDate: null },
      { id: 2, name: "Ann", isAdmin: false, lastMissionDate: "2026-11-21" },
    ]);
  });

  it("fails rather than leave the scheduler with no admins", async () => {
    await expect(fetchRoster("http://scul", reply({ data: { pilots, sculGroups: [] } }))).rejects.toThrow();
    await expect(fetchRoster("http://scul", reply({ errors: [{ message: "x" }] }))).rejects.toThrow();
  });
});
