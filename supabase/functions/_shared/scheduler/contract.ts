// What the website and the API agree on. The website knows nothing else about the backend, so
// any server that answers these requests can replace Supabase.
//
// Every request is POST <VITE_API_URL> with a JSON body { op, ...args } and, except for signIn
// and discard, an "Authorization: Bearer <session token>" header. Replies are the result as
// JSON, or { error: string } with a 4xx/5xx status. 401 means: sign in again.

export const SLOTS = ["morning", "day", "night"] as const;
export type Slot = (typeof SLOTS)[number];
/** Local (America/New_York) hours each slot covers. */
export const SLOT_HOURS: Record<Slot, readonly [start: number, end: number]> = {
  morning: [7, 12],
  day: [12, 17],
  night: [17, 22],
};

export const ANSWERS = ["yes", "maybe", "no"] as const;
export type Answer = (typeof ANSWERS)[number];
/** Answers by day ("YYYY-MM-DD"), then slot. */
export type Availability = Record<string, Partial<Record<Slot, Answer>>>;

export const MAX_WINDOW_DAYS = 93;
export const MAX_TITLE = 120;
export const MAX_NOTE = 2000;

export interface Schedule {
  id: string;
  title: string;
  note: string | null;
  start: string;
  end: string;
  status: "open" | "scheduled" | "done" | "cancelled";
  chosen: { day: string; slot: Slot } | null;
  createdAt: string;
  /** Whether you can fill it out (admins also see schedules they aren't invited to). */
  invited: boolean;
  invitees: { id: number; name: string; responded: boolean }[];
  mine: Availability;
  /** How many other invited pilots answered yes or maybe. */
  others: Record<string, Partial<Record<Slot, { yes: number; maybe: number }>>>;
  /** Everyone's answers by name: admins only, null for everyone else. */
  responses: { id: number; name: string; availability: Availability }[] | null;
}

export interface Dashboard {
  me: { id: number; name: string; isAdmin: boolean };
  /** Newest first. */
  schedules: Schedule[];
  /** Pilots who can be invited: admins only, null for everyone else. */
  roster: { id: number; name: string; lastMissionDate: string | null }[] | null;
}

export interface Operations {
  /** Swaps an assertion from scul.org's /graphql/sso for a session. */
  signIn: { args: { assertion: string }; result: { token: string } };
  /** Uses up an assertion without signing in, for one that arrived with the wrong state. */
  discard: { args: { assertion: string }; result: null };
  signOut: { args: object; result: null };
  dashboard: { args: object; result: Dashboard };
  /** Replaces your answers. Sending none withdraws your response. */
  submit: { args: { id: string; availability: Availability }; result: null };
  // Admins only:
  create: {
    args: { title: string; note: string; start: string; end: string; pilots: number[] };
    result: { id: string };
  };
  setInvitees: { args: { id: string; pilots: number[] }; result: null };
  /** Picks the date, or moves it. Nobody in particular has to be available. */
  pick: { args: { id: string; day: string; slot: Slot }; result: null };
  /** Undoes the picked date, so pilots can change their answers again. */
  reopen: { args: { id: string }; result: null };
  finish: { args: { id: string; status: "done" | "cancelled" }; result: null };
}
