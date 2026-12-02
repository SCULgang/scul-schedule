// Days are "YYYY-MM-DD" strings. All sums are in UTC, so daylight saving can't shift a day.
import { SLOT_HOURS, type Slot } from "./api";

export const TIME_ZONE = "America/New_York";

export const SLOT_LABEL: Record<Slot, string> = { morning: "Morning", day: "Day", night: "Night" };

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

const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

/** "7 AM–12 PM" */
export const slotHours = (slot: Slot) => SLOT_HOURS[slot].map(hour).join("–");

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
