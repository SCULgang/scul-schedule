// The real API for local development, on an in-memory Postgres with made-up pilots. No
// Supabase, Docker or scul.org login needed. It stands in for scul.org with its own signing key:
// GET /assertion?pilot=<id> returns an assertion, which the site's development-only sign-in uses.
// With --demo (npm run dev:api -- --demo) it starts with some launch windows already answered.
import { createServer } from "node:http";
import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import type { RosterPilot } from "../supabase/functions/_shared/scheduler/auth.ts";
import type { Availability, Operations, Option } from "../supabase/functions/_shared/scheduler/contract.ts";
import { THREE_PARTS, WHOLE_DAY } from "../supabase/functions/_shared/scheduler/contract.ts";
import { type ApiOptions, handleRequest } from "../supabase/functions/_shared/scheduler/handler.ts";
import { postgres } from "../tests/databases.ts";

// Both can be changed, to run a second copy beside the first.
const PORT = Number(process.env.DEV_API_PORT ?? 8787);
const SITE = process.env.DEV_SITE ?? "http://localhost:5173";

const groups = ["Administrator", "Operator", "Pilot", "Pilot", "Cadet", "Cadet", "Pilot", "Public"];
const names = ["Admin", "Comet", "Nova", "Quasar", "Pulsar", "Nebula", "Eclipse", "Visitor"];
const roster: RosterPilot[] = names.map((name, i) => ({
  id: i + 1,
  name,
  isAdmin: i === 0,
  group: groups[i],
  lastMissionDate: i < 5 ? "2026-11-21" : "2019-06-01",
}));

const { publicKey, privateKey } = await generateKeyPair("ES256");
const { db } = await postgres();
const options: ApiOptions = {
  db,
  allowedOrigin: SITE,
  ssoPublicKey: await exportSPKI(publicKey),
  roster: async () => roster,
};

const assertionFor = (pilot: number) =>
  new SignJWT({})
    .setProtectedHeader({ alg: "ES256" })
    .setSubject(String(pilot))
    .setAudience("schedule")
    .setIssuer("https://scul.org")
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(privateKey);

/** Some launch windows, answered by most pilots, with stars and one picked time to clash with. */
async function seedDemo() {
  const call = async <Op extends keyof Operations>(op: Op, args: Operations[Op]["args"], token?: string) => {
    const response = await handleRequest(
      new Request("http://localhost/", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: JSON.stringify({ ...args, op }),
      }),
      options,
    );
    const body = await response.json();
    if (!response.ok) throw new Error(`${op}: ${body.error}`);
    return body as Operations[Op]["result"];
  };
  const tokens = new Map<number, string>();
  for (const id of [1, 2, 3, 4, 5, 6, 7]) {
    tokens.set(id, (await call("signIn", { assertion: await assertionFor(id) })).token);
  }
  const as = (id: number) => tokens.get(id)!;
  const settings = { note: "", audience: "all" as const, pilots: [], days: {} };
  const days = (start: string, end: string) => {
    const out: string[] = [];
    for (let d = start; d <= end; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10)) out.push(d);
    return out;
  };

  // Picked first, so options in the ride below can overlap it.
  const { id: party } = await call(
    "create",
    { ...settings, title: "Holiday party", start: "2026-12-10", end: "2026-12-14", slots: THREE_PARTS },
    as(2),
  );
  await call("pick", { id: party, day: "2026-12-12", slot: "night" }, as(2));

  const { id: ride } = await call(
    "create",
    {
      ...settings,
      title: "Winter night ride",
      note: "Lots of these work for most people. Star your favourites!",
      start: "2026-12-07",
      end: "2026-12-20",
      slots: THREE_PARTS,
    },
    as(1),
  );
  // Most pilots can make most evenings and weekends, so plenty of options work for everyone.
  const favourites: Record<number, Option[]> = {
    1: [{ day: "2026-12-12", slot: "night" }, { day: "2026-12-19", slot: "night" }, { day: "2026-12-13", slot: "day" }],
    2: [{ day: "2026-12-19", slot: "night" }, { day: "2026-12-12", slot: "night" }],
    3: [{ day: "2026-12-19", slot: "night" }, { day: "2026-12-18", slot: "night" }, { day: "2026-12-13", slot: "day" }],
    4: [{ day: "2026-12-12", slot: "night" }],
    5: [{ day: "2026-12-19", slot: "night" }, { day: "2026-12-20", slot: "day" }],
    6: [],
    7: [{ day: "2026-12-13", slot: "day" }, { day: "2026-12-12", slot: "night" }, { day: "2026-12-19", slot: "night" }],
  };
  for (const pilot of [1, 2, 3, 4, 5, 6, 7]) {
    const availability: Availability = {};
    days("2026-12-07", "2026-12-20").forEach((day, i) => {
      const weekend = [0, 6].includes(new Date(day).getUTCDay());
      const busy = (i + pilot) % 5 === 0;
      availability[day] = {
        morning: weekend && pilot % 2 ? "yes" : "no",
        day: weekend ? (busy ? "maybe" : "yes") : "no",
        night: busy ? "no" : (i + pilot) % 3 === 0 ? "maybe" : "yes",
      };
    });
    for (const { day, slot } of favourites[pilot]) availability[day][slot] = "yes";
    const comment = pilot === 3 ? "Weekends are best for me, but any evening works." : "";
    await call("submit", { id: ride, availability, stars: favourites[pilot], comment }, as(pilot));
  }

  const { id: planning } = await call(
    "create",
    { ...settings, title: "New Year's planning call", start: "2026-12-27", end: "2027-01-03", slots: WHOLE_DAY },
    as(3),
  );
  for (const pilot of [2, 4]) {
    const availability: Availability = Object.fromEntries(
      days("2026-12-27", "2027-01-03").map((day, i) => [day, { all: (i + pilot) % 3 ? "yes" : "maybe" }]),
    );
    await call("submit", { id: planning, availability, stars: [{ day: "2026-12-30", slot: "all" }] }, as(pilot));
  }
  for (const token of tokens.values()) await call("signOut", {}, token);
  console.log("Demo launch windows added.");
}

if (process.argv.includes("--demo")) await seedDemo();

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  let response: Response;
  if (req.method === "GET" && url.pathname === "/assertion") {
    const jwt = await assertionFor(Number(url.searchParams.get("pilot")));
    response = new Response(jwt, { headers: { "Access-Control-Allow-Origin": SITE } });
  } else {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(url, {
      method: req.method,
      headers: { Authorization: req.headers.authorization ?? "" },
      body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
    });
    response = await handleRequest(request, options);
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
}).listen(PORT, "127.0.0.1", () => {
  console.log(`API on http://127.0.0.1:${PORT} for ${SITE}. Pilots:`);
  console.log(roster.map((p) => `  ${p.id} ${p.name} (${p.group})`).join("\n"));
});
