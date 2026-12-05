import { type Answer, type Availability, type Schedule, slotsOn, type TimeSlot } from "./api";
import { addDays, daysBetween } from "./dates";

export interface Candidate {
  day: string;
  slot: string;
  yes: string[];
  maybe: string[];
  /** Respondents who said no or left it blank. */
  unavailable: string[];
  /** Respondents who starred it as one of the options they'd like best. */
  starred: string[];
}

/** Who can make one time, out of everyone who has responded. */
export function tally(responses: NonNullable<Schedule["responses"]>, day: string, slot: string): Candidate {
  const named = (match: (answer: string | undefined) => boolean) =>
    responses.filter((r) => match(r.availability[day]?.[slot])).map((r) => r.name);
  return {
    day,
    slot,
    yes: named((a) => a === "yes"),
    maybe: named((a) => a === "maybe"),
    unavailable: named((a) => a !== "yes" && a !== "maybe"),
    // An API from before stars sends none.
    starred: responses.filter((r) => r.stars?.some((s) => s.day === day && s.slot === slot)).map((r) => r.name),
  };
}

/**
 * The offered times more than half of the respondents can make (yes or maybe), best first. It's
 * worked out per slot: being free at different times of the same day doesn't get people together.
 * Pilots who haven't responded don't count either way. Between options as many can make, the
 * most starred come first, then the most definite.
 */
export function bestTimes(schedule: Pick<Schedule, "start" | "end" | "slots" | "days" | "responses">): Candidate[] {
  const responses = schedule.responses ?? [];
  const available = (c: Candidate) => c.yes.length + c.maybe.length;
  return daysBetween(schedule.start, schedule.end)
    .flatMap((day) => slotsOn(schedule, day).map((slot) => tally(responses, day, slot.id)))
    .filter((c) => available(c) * 2 > responses.length)
    .sort(
      (a, b) => available(b) - available(a) || b.starred.length - a.starred.length || b.yes.length - a.yes.length,
    );
}

/** Only the answers to times the schedule offers. */
export function offeredOnly(schedule: Pick<Schedule, "start" | "end" | "slots" | "days">, availability: Availability) {
  const kept: Availability = {};
  for (const [day, answers] of Object.entries(availability)) {
    if (day < schedule.start || day > schedule.end) continue;
    const ids = slotsOn(schedule, day).map((s) => s.id);
    const offered = Object.entries(answers).filter(([slot]) => ids.includes(slot));
    if (offered.length) kept[day] = Object.fromEntries(offered);
  }
  return kept;
}

const minutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + (m || 0);
};
/** A time's minutes from the start of its day, an overnight time's end running into the next. */
const span = (slot: TimeSlot) =>
  slot.start && slot.end
    ? { start: minutes(slot.start), end: minutes(slot.end) + (slot.overnight ? 24 * 60 : 0) }
    : null;

/** An option's minutes since 1970, start and end. A time without hours takes the whole day. */
function interval(schedule: Pick<Schedule, "slots">, day: string, slotId: string) {
  const midnight = Date.parse(`${day}T00:00:00Z`) / 60_000;
  const slot = schedule.slots.find((s) => s.id === slotId);
  const hours = slot && span(slot);
  return hours ? { start: midnight + hours.start, end: midnight + hours.end } : { start: midnight, end: midnight + DAY_MINUTES };
}

/**
 * Other launch windows whose picked time overlaps this option, by title. Times are compared by
 * their hours; one without hours takes up its whole day.
 */
export function clashes(
  schedule: Pick<Schedule, "id" | "slots">,
  option: { day: string; slot: string },
  all: Pick<Schedule, "id" | "title" | "status" | "chosen" | "slots">[],
): string[] {
  const mine = interval(schedule, option.day, option.slot);
  return all
    .filter((other) => {
      if (other.id === schedule.id || other.status !== "scheduled" || !other.chosen) return false;
      const theirs = interval(other, other.chosen.day, other.chosen.slot);
      return mine.start < theirs.end && theirs.start < mine.end;
    })
    .map((other) => other.title);
}

/**
 * Launch windows you're taking part in whose picked time overlaps any time this one offers on a
 * day, each with the time picked: "“Holiday party” (Night, 17:00–22:00)".
 */
export function dayClashes(
  schedule: Pick<Schedule, "id" | "slots" | "days">,
  day: string,
  all: Pick<Schedule, "id" | "title" | "status" | "chosen" | "slots" | "invited">[],
): string[] {
  const offered = slotsOn(schedule, day);
  return all
    .filter(
      (other) =>
        other.invited && offered.some((slot) => clashes(schedule, { day, slot: slot.id }, [other]).length),
    )
    .map((other) => {
      const slot = other.slots.find((s) => s.id === other.chosen!.slot);
      const hours = slot?.start && slot.end ? `, ${slot.start}–${slot.end}${slot.overnight ? " overnight" : ""}` : "";
      return `“${other.title}” (${slot?.label ?? "picked time"}${hours}${other.chosen!.day === day ? "" : `, ${other.chosen!.day}`})`;
    });
}

const PREFERENCE: Record<Answer, number> = { yes: 0, maybe: 1, no: 2 };

const DAY_MINUTES = 24 * 60;

/**
 * How well an earlier answer fits one of this schedule's times, lower being better, or null when
 * it doesn't. A time with hours takes the answer from one with the same hours, or else from the
 * shortest that wholly contains it: yes to 07:00–12:00 is yes to 08:00–10:00, but not the other
 * way round. A time without hours only matches one with the same name. Ids can't be trusted: a
 * time keeps its id when its hours are edited, and presets reuse theirs.
 *
 * `shift` moves the earlier time back a day: an overnight time answered the day before reaches
 * into this day, so yes to 22:00–04:00 on Dec 5 is yes to 01:00–03:00 on Dec 6.
 */
function fit(to: TimeSlot, from: TimeSlot, shift = 0): number | null {
  const a = span(to);
  const b = span(from);
  if (!a || !b) {
    return !shift && !a && !b && to.label.trim().toLowerCase() === from.label.trim().toLowerCase() ? 0 : null;
  }
  const start = b.start - shift;
  const end = b.end - shift;
  return start <= a.start && a.end <= end ? end - start - (a.end - a.start) : null;
}

/** Answers given to another schedule, moved onto this schedule's times that they best fit. */
export function carriedOver(schedule: Pick<Schedule, "slots">, other: Pick<Schedule, "slots" | "mine">): Availability {
  // Each day's answers, plus overnight answers from the day before, which reach into it.
  const sources = new Map<string, { from: TimeSlot; answer: Answer; shift: number }[]>();
  for (const [day, answers] of Object.entries(other.mine)) {
    for (const [id, answer] of Object.entries(answers)) {
      const from = other.slots.find((s) => s.id === id);
      if (!from) continue;
      push(sources, day, { from, answer, shift: 0 });
      if (from.overnight) push(sources, addDays(day, 1), { from, answer, shift: DAY_MINUTES });
    }
  }
  const moved: Availability = {};
  for (const [day, answers] of sources) {
    for (const to of schedule.slots) {
      let best: { fit: number; answer: Answer } | null = null;
      for (const { from, answer, shift } of answers) {
        const f = fit(to, from, shift);
        if (f == null) continue;
        // The closest fit wins; between equally close ones, the more hopeful answer.
        if (!best || f < best.fit || (f === best.fit && PREFERENCE[answer] < PREFERENCE[best.answer])) {
          best = { fit: f, answer };
        }
      }
      if (best) (moved[day] ??= {})[to.id] = best.answer;
    }
  }
  return moved;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Your answers from the newest other schedule that has any for the same or wider times (by hours, not
 * position) on days this one offers, to start from. Null when there are none.
 */
export function previousAnswers(schedule: Schedule, all: Schedule[]) {
  for (const other of all) {
    if (other.id === schedule.id) continue;
    const inRange = offeredOnly(schedule, carriedOver(schedule, other));
    if (Object.keys(inRange).length) return { from: other.title, availability: inRange };
  }
  return null;
}
