// The API as a standard web Request → Response function, which any server can host.
import type { Kysely } from "kysely";
import { ApiError, type RosterPilot, verifyAssertion } from "./auth.ts";
import { consumeAssertion, runOperation, type SchedulerDB, signIn, signOut } from "./core.ts";

export interface ApiOptions {
  db: Kysely<SchedulerDB>;
  /** The site that may call the API from a browser. */
  allowedOrigin: string;
  /** The public half of scul.org's SSO_PRIVATE_KEY (SPKI PEM). */
  ssoPublicKey: string;
  /** scul.org's pilots, wherever they're read from. */
  roster: () => Promise<RosterPilot[]>;
  /** Refuse changes while the data is copied to another database. */
  readOnly?: boolean;
}

const MAX_BODY = 100_000;

export async function handleRequest(req: Request, options: ApiOptions): Promise<Response> {
  const headers = {
    "Access-Control-Allow-Origin": options.allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Max-Age": "3600",
    "Cache-Control": "no-store",
  };
  const reply = (status: number, body: unknown) => Response.json(body, { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "POST only." });

  try {
    const text = await req.text();
    if (text.length > MAX_BODY) throw new ApiError(413, "That request is too big.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError(400, "That request isn't JSON.");
    }
    const { op, ...args } = (body ?? {}) as Record<string, unknown>;
    if (typeof op !== "string") throw new ApiError(400, "Unknown operation.");

    if (op === "signIn" || op === "discard") {
      if (typeof args.assertion !== "string") throw new ApiError(400, "No sign-in from scul.org was sent.");
      // Verified and used up first, so only a new, genuine assertion makes us fetch the roster.
      const assertion = await verifyAssertion(args.assertion, options.ssoPublicKey);
      await consumeAssertion(options.db, assertion);
      if (op === "discard") return reply(200, null);
      return reply(200, await signIn(options.db, assertion.pilotId, await options.roster()));
    }
    const token = /^Bearer ([\da-f]{64})$/.exec(req.headers.get("Authorization") ?? "")?.[1];
    if (!token) throw new ApiError(401, "Please sign in.");
    if (op === "signOut") return reply(200, await signOut(options.db, token));
    return reply(200, await runOperation(options.db, op, token, args, options.readOnly));
  } catch (e) {
    if (e instanceof ApiError) return reply(e.status, { error: e.message });
    console.error("scheduler request failed:", e);
    return reply(500, { error: "Something went wrong. Please try again in a minute." });
  }
}
