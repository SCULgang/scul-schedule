// Signing in with scul.org:
//   1. go to scul.org/graphql/sso, which has the pilot log in if they aren't already
//   2. it sends them back to /auth/callback, a copy of this page (see vite.config.ts), with a
//      signed, one-use, 60-second assertion
//   3. the API checks that and swaps it for a session token
// /graphql/whoami says who is logged in to scul.org in this browser. It isn't proof of anything,
// so it's only used to drop a session that no longer matches. It never grants access.
// Logging out ends this session, then goes to scul.org/logout, which ends scul.org's on every
// device and sends the pilot back here.
import { request } from "./api";

const SCUL = "https://scul.org";
const TOKEN = "schedule-token";
const STATE = "schedule-sso-state";

export const loadToken = () => localStorage.getItem(TOKEN);
export const saveToken = (token: string) => localStorage.setItem(TOKEN, token);
export const clearToken = () => localStorage.removeItem(TOKEN);

export function startSignIn() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const state = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  sessionStorage.setItem(STATE, state);
  location.assign(`${SCUL}/graphql/sso?${new URLSearchParams({ app: "schedule", state })}`);
}

/**
 * The assertion in the address, if scul.org just sent the pilot back; also takes it out of the
 * address. Throws when this tab didn't start the sign-in: the link could be someone else's,
 * meant to get this pilot answering as them. The API is still asked to use that assertion up,
 * so it can't be used later.
 */
export function takeAssertion(): string | null {
  const params = new URLSearchParams(location.search);
  const assertion = params.get("assertion");
  if (!assertion) return null;
  history.replaceState(null, "", "/");
  const expected = sessionStorage.getItem(STATE);
  sessionStorage.removeItem(STATE);
  if (!expected || params.get("state") !== expected) {
    request("discard", { assertion }).catch(() => {});
    throw new Error("That sign-in didn't start in this tab. Please sign in again.");
  }
  return assertion;
}

export async function finishSignIn(assertion: string) {
  const { token } = await request("signIn", { assertion });
  saveToken(token);
  return token;
}

/** Logs out of scul.org too. End the session here first. */
export function logOutOfScul() {
  // Never a development address: scul.org only comes back to https://<app>.scul.org.
  const returnTo = "https://schedule.scul.org/";
  location.assign(`${SCUL}/logout?${new URLSearchParams({ returnTo })}`);
}

/** scul.org's logged-in pilot, null when logged out, or undefined when scul.org can't say. */
export async function whoami(): Promise<{ id: number; name: string } | null | undefined> {
  try {
    const res = await fetch(`${SCUL}/graphql/whoami`, { credentials: "include" });
    if (res.status === 401) return null;
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
}
