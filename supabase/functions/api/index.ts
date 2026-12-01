// Hosts the scheduler API on Supabase. This is the only code that knows about Supabase; the API
// itself is in ../_shared/scheduler. Setup and secrets: README → Setup.
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { fetchRoster } from "../_shared/scheduler/auth.ts";
import type { SchedulerDB } from "../_shared/scheduler/core.ts";
import { handleRequest } from "../_shared/scheduler/handler.ts";

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// SUPABASE_DB_URL is set by Supabase. It connects as the tables' owner.
const pool = new pg.Pool({ connectionString: env("SUPABASE_DB_URL"), max: 2, idleTimeoutMillis: 10_000 });
// Without a listener, a dropped idle connection would crash the function.
pool.on("error", (e: Error) => console.error("idle database connection failed:", e.message));

const options = {
  db: new Kysely<SchedulerDB>({ dialect: new PostgresDialect({ pool }) }),
  allowedOrigin: Deno.env.get("ALLOWED_ORIGIN") ?? "https://schedule.scul.org",
  ssoPublicKey: env("SSO_PUBLIC_KEY"),
  roster: () => fetchRoster(Deno.env.get("SCUL_GRAPHQL_URL") ?? "https://scul.org/graphql"),
  readOnly: Deno.env.get("READ_ONLY") === "true",
};

Deno.serve((req: Request) => handleRequest(req, options));
