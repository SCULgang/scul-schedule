// What the website and the API agree on. The website knows nothing else about the backend, so
// any server that answers these requests can replace Supabase.
//
// Every request is POST <VITE_API_URL> with a JSON body { op, ...args } and, except for signIn
// and discard, an "Authorization: Bearer <session token>" header. Replies are the result as
// JSON, or { error: string } with a 4xx/5xx status. 401 means: sign in again.

/**
 * One of the times a schedule offers on each day, like "All day" or "Morning, 07:00–12:00".
 * Ids are made by the website and only need to be unique within a schedule.
 */
export interface TimeSlot {
  id: string;
  label: string;
  /** Local (America/New_York) "HH:MM", or null for no particular time. Both or neither. */
  start: string | null;
  end: string | null;
  /** Ends the next day, so end is earlier than start, as in 22:00–04:00. Left out when not. */
  overnight?: true;
}

/** What a new schedule offers unless its creator says otherwise. */
export const WHOLE_DAY: TimeSlot[] = [{ id: "all", label: "All day", start: null, end: null }];
/** Morning, day and night. Schedules made before times could be chosen all use these. */
export const THREE_PARTS: TimeSlot[] = [
  { id: "morning", label: "Morning", start: "07:00", end: "12:00" },
  { id: "day", label: "Day", start: "12:00", end: "17:00" },
  { id: "night", label: "Night", start: "17:00", end: "22:00" },
];

export const ANSWERS = ["yes", "maybe", "no"] as const;
export type Answer = (typeof ANSWERS)[number];
/** Answers by day ("YYYY-MM-DD"), then time slot id. */
export type Availability = Record<string, Record<string, Answer>>;
/**
 * Days that don't offer every time slot: the ids they do offer, in the schedule's order. An empty
 * list leaves the day out altogether. Days not listed offer every slot.
 */
export type DayOverrides = Record<string, string[]>;

/** One option: a day ("YYYY-MM-DD") and a time slot id. */
export interface Option {
  day: string;
  slot: string;
}
/**
 * How many options a pilot can star as the ones they'd like best, to help the organizer choose
 * between many that work. Only times they said yes or maybe to can be starred.
 */
export const MAX_STARS = 3;

/** scul.org groups that can use the scheduler. Other groups, like Public and Xray, can't sign in. */
export const MEMBER_GROUPS = ["Administrator", "Operator", "Pilot", "Cadet"] as const;
/** Of those, the groups that can create schedules. Cadets can only fill them out. */
export const CREATOR_GROUPS = ["Administrator", "Operator", "Pilot"] as const;

export const MAX_WINDOW_DAYS = 93;
export const MAX_TITLE = 120;
export const MAX_NOTE = 2000;
/** A pilot's comment on a schedule, for its creator and admins. */
export const MAX_COMMENT = 1000;
export const MAX_SLOTS = 8;
export const MAX_SLOT_LABEL = 40;

/** Everything a schedule's creator chooses, when creating or editing it. */
export interface ScheduleSettings {
  title: string;
  note: string;
  start: string;
  end: string;
  /** "all": anyone in MEMBER_GROUPS can fill it out. "selected": only `pilots`. */
  audience: "all" | "selected";
  /** Ignored when the audience is "all". */
  pilots: number[];
  slots: TimeSlot[];
  days: DayOverrides;
}

export interface Schedule {
  id: string;
  title: string;
  note: string | null;
  start: string;
  end: string;
  status: "open" | "scheduled" | "done" | "cancelled";
  chosen: { day: string; slot: string } | null;
  slots: TimeSlot[];
  days: DayOverrides;
  audience: "all" | "selected";
  createdAt: string;
  createdBy: { id: number; name: string };
  /** When its settings last changed after it was created, if they have. */
  editedAt: string | null;
  /** Whether you can fill it out. Admins and creators also see schedules they can't. */
  invited: boolean;
  /** Whether you can edit, pick a date for and close it: its creator and admins. */
  canManage: boolean;
  /** Your last save, or null. */
  savedAt: string | null;
  /** The schedule was edited after you last saved your answers. */
  changedSinceSaved: boolean;
  /** Who can fill it out, for the "selected" audience; null for "all". */
  invitees: { id: number; name: string; responded: boolean }[] | null;
  /** Pilots whose answers count, by name. */
  respondents: { id: number; name: string }[];
  mine: Availability;
  /** The options you starred, at most MAX_STARS, all ones you said yes or maybe to. */
  myStars: Option[];
  /** Your comment for the schedule's creator and admins, saved with your answers. "" for none. */
  myComment: string;
  /** How many other pilots whose answers count said yes or maybe. */
  others: Record<string, Record<string, { yes: number; maybe: number }>>;
  /** Everyone's answers by name: for managers only, null for everyone else. */
  responses: { id: number; name: string; availability: Availability; stars: Option[] }[] | null;
  /**
   * Pilots' comments, by name, counted by the same rules as their answers: for managers only,
   * null for everyone else.
   */
  comments: { id: number; name: string; comment: string; savedAt: string }[] | null;
}

export interface Dashboard {
  me: { id: number; name: string; isAdmin: boolean; canCreate: boolean };
  /** Newest first. */
  schedules: Schedule[];
  /** Pilots who can be invited: for those who create or manage schedules, null for everyone else. */
  roster: { id: number; name: string; group: string | null; lastMissionDate: string | null }[] | null;
}

export interface Operations {
  /** Swaps an assertion from scul.org's /graphql/sso for a session. */
  signIn: { args: { assertion: string }; result: { token: string } };
  /** Uses up an assertion without signing in, for one that arrived with the wrong state. */
  discard: { args: { assertion: string }; result: null };
  signOut: { args: object; result: null };
  dashboard: { args: object; result: Dashboard };
  /**
   * Replaces your answers, stars and comment. Sending no answers and no comment withdraws your
   * response. Leaving the comment out keeps the one saved; leaving the stars out keeps those still
   * answered yes or maybe.
   */
  submit: { args: { id: string; availability: Availability; comment?: string; stars?: Option[] }; result: null };
  /** Members of CREATOR_GROUPS only. */
  create: { args: ScheduleSettings; result: { id: string } };
  // Its creator and admins only:
  /** Changes an open schedule's settings. Answers to times it no longer offers are removed. */
  update: { args: { id: string } & ScheduleSettings; result: null };
  /** Picks the date, or moves it. Nobody in particular has to be available. */
  pick: { args: { id: string; day: string; slot: string }; result: null };
  /** Undoes the picked date, so pilots can change their answers again. */
  reopen: { args: { id: string }; result: null };
  finish: { args: { id: string; status: "done" | "cancelled" }; result: null };
  /** Deletes a schedule in any status, with its invitees and everyone's answers. */
  delete: { args: { id: string }; result: null };
}

/** The time slots a schedule offers on one day. */
export function slotsOn(schedule: { slots: TimeSlot[]; days: DayOverrides }, day: string): TimeSlot[] {
  const only = schedule.days[day];
  return only ? schedule.slots.filter((s) => only.includes(s.id)) : schedule.slots;
}
