// Days are "YYYY-MM-DD" strings. All sums are in UTC, so daylight saving can't shift a day.
import type { TimeSlot } from "./api";

export const TIME_ZONE = "America/New_York";

const utc = (day: string) => new Date(`${day}T00:00:00Z`);

/** Today where SCUL is, wherever the browser is. */
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TIME_ZONE });

export const addDays = (day: string, n: number) =>
  new Date(utc(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export function daysBetween(start: string, end: string) {
  const days: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** "Sat, Dec 5" (with the year when it isn't this year). */
export const formatDay = (day: string) =>
  utc(day).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: day.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric",
    timeZone: "UTC",
  });

/** An instant in the browser's time zone: "Dec 3, 17:25". */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

/** 24-hour: "7:00" → "07:00", "17:30" → "17:30" */
export function formatTime(time: string) {
  const [h, m] = time.split(":").map(Number);
  return `${String(h).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
}

/** "07:00–12:00", "22:00–04:00 overnight", or "" for a slot with no particular time. */
export const slotHours = (slot: TimeSlot) =>
  slot.start && slot.end
    ? `${formatTime(slot.start)}–${formatTime(slot.end)}${slot.overnight ? " overnight" : ""}`
    : "";

/** "Morning (07:00–12:00)" or "All day". */
export const slotName = (slot: TimeSlot) => (slotHours(slot) ? `${slot.label} (${slotHours(slot)})` : slot.label);

/** The schedule's slot with this id. Old answers can name one it no longer has. */
export const findSlot = (schedule: { slots: TimeSlot[] }, id: string): TimeSlot =>
  schedule.slots.find((s) => s.id === id) ?? { id, label: id, start: null, end: null };

/** Whether a schedule's picked time has ended, in SCUL's time zone. A time without hours ends at midnight. */
export function hasPassed(schedule: { chosen: { day: string; slot: string } | null; slots: TimeSlot[] }, now = new Date()) {
  if (!schedule.chosen) return false;
  const day = now.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
  const time = now.toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const slot = findSlot(schedule, schedule.chosen.slot);
  // An overnight time ends the next day.
  const endDay = slot.overnight ? addDays(schedule.chosen.day, 1) : schedule.chosen.day;
  const end = slot.end ?? "24:00";
  return endDay < day || (endDay === day && end <= time);
}

/** Whether a day is a Saturday or Sunday. */
export const isWeekend = (day: string) => utc(day).getUTCDay() % 6 === 0;

/** The Sunday-to-Saturday week a day is in, by its Sunday. */
export const weekOf = (day: string) => addDays(day, -utc(day).getUTCDay());

/** The months a range touches, each padded to start on a Sunday. */
export function monthsBetween(start: string, end: string) {
  const months: { key: string; title: string; blanks: number; days: string[] }[] = [];
  for (let first = `${start.slice(0, 7)}-01`; first <= end; ) {
    const date = utc(first);
    const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
    months.push({
      key: first,
      title: date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
      blanks: date.getUTCDay(),
      days: daysBetween(first, addDays(next, -1)),
    });
    first = next;
  }
  return months;
}
