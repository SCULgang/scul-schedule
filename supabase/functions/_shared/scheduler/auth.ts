// Who is signing in, according to scul.org.
import { errors, importSPKI, jwtVerify } from "jose";

/** A refusal whose message is safe to show the pilot. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface RosterPilot {
  id: number;
  name: string;
  isAdmin: boolean;
  /** Their scul.org group's name, or null if scul.org doesn't name it. */
  group: string | null;
  lastMissionDate: string | null;
}

export interface Assertion {
  pilotId: number;
  jti: string;
  expires: Date;
}

const MAX_LIFETIME_SECONDS = 120;

/** Checks an assertion from scul.org's /graphql/sso. */
export async function verifyAssertion(assertion: string, publicKeyPem: string): Promise<Assertion> {
  // Outside the try: a bad key is our misconfiguration, not a bad assertion.
  const key = await importSPKI(publicKeyPem.replace(/\\n/g, "\n"), "ES256");
  const invalid = () => new ApiError(401, "scul.org's sign-in wasn't valid or has expired. Please try again.");
  try {
    const { payload } = await jwtVerify(assertion, key, {
      algorithms: ["ES256"],
      issuer: "https://scul.org",
      audience: "schedule",
      requiredClaims: ["sub", "jti", "iat", "exp"],
      maxTokenAge: MAX_LIFETIME_SECONDS,
      clockTolerance: 5,
    });
    const { sub = "", jti = "", iat = 0, exp = 0 } = payload;
    if (exp - iat > MAX_LIFETIME_SECONDS || !/^[1-9]\d{0,8}$/.test(sub) || !/^[\w-]{8,64}$/.test(jti)) {
      throw invalid();
    }
    return { pilotId: Number(sub), jti, expires: new Date(exp * 1000) };
  } catch (e) {
    if (e instanceof errors.JOSEError) throw invalid();
    throw e;
  }
}

const ROSTER_QUERY = `query SchedulerRoster {
  pilots { id gangName groupId lastMissionDate }
  sculGroups { id groupName }
}`;

interface RosterReply {
  data?: {
    pilots: { id: number; gangName: string | null; groupId: number; lastMissionDate: string | null }[];
    sculGroups: { id: number; groupName: string }[];
  };
  errors?: unknown[];
}

/**
 * scul.org's pilots with their groups, and its Administrator group as admins. Both queries are
 * public.
 */
export async function fetchRoster(url: string, fetcher: typeof fetch = fetch): Promise<RosterPilot[]> {
  const res = await fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: ROSTER_QUERY }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Roster request failed (${res.status})`);
  const { data, errors: problems } = (await res.json()) as RosterReply;
  if (problems?.length || !data) throw new Error(`Roster query failed: ${JSON.stringify(problems)}`);
  const groups = new Map(data.sculGroups.map((g) => [g.id, g.groupName]));
  // Without this, a renamed group would quietly leave the scheduler with no admins.
  if (![...groups.values()].includes("Administrator")) throw new Error("scul.org has no Administrator group");
  return data.pilots
    .filter((p) => p.gangName && p.gangName !== "none")
    .map((p) => ({
      id: p.id,
      name: p.gangName as string,
      isAdmin: groups.get(p.groupId) === "Administrator",
      group: groups.get(p.groupId) ?? null,
      lastMissionDate: p.lastMissionDate,
    }));
}
