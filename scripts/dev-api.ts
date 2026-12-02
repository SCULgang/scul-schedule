// The real API for local development, on an in-memory Postgres with made-up pilots. No
// Supabase, Docker or scul.org login needed. It stands in for scul.org with its own signing key:
// GET /assertion?pilot=<id> returns an assertion, which the site's development-only sign-in uses.
import { createServer } from "node:http";
import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import type { RosterPilot } from "../supabase/functions/_shared/scheduler/auth.ts";
import { type ApiOptions, handleRequest } from "../supabase/functions/_shared/scheduler/handler.ts";
import { postgres } from "../tests/databases.ts";

const PORT = 8787;
const SITE = "http://localhost:5173";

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

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  let response: Response;
  if (req.method === "GET" && url.pathname === "/assertion") {
    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256" })
      .setSubject(url.searchParams.get("pilot") ?? "")
      .setAudience("schedule")
      .setIssuer("https://scul.org")
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime("60s")
      .sign(privateKey);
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
