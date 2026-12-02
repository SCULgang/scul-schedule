import { describe, expect, it } from "vitest";
import type { Answer, Schedule } from "../src/lib/api";
import { bestTimes, previousAnswers } from "../src/lib/best";
import { googleCalendarLink, toIcs } from "../src/lib/calendar";
import { daysBetween, monthsBetween, slotHours } from "../src/lib/dates";

const DAY = "2026-12-05";
const base: Schedule = {
  id: "a",
  title: "Ride; then food, maybe",
  note: null,
  start: DAY,
  end: "2026-12-06",
  status: "open",
  chosen: null,
  createdAt: "",
  invited: true,
  invitees: [],
  mine: {},
  others: {},
  responses: [],
};
const nights = (...answers: (Answer | undefined)[]) =>
  answers.map((night, id) => ({ id, name: `P${id}`, availability: { [DAY]: night ? { night } : {} } }));

describe("bestTimes", () => {
  it("needs more than half of the respondents: exactly half isn't enough", () => {
    expect(bestTimes({ ...base, responses: nights("yes", "no") })).toEqual([]);
    expect(bestTimes({ ...base, responses: nights("yes", "yes", undefined, "no") })).toEqual([]);
    expect(bestTimes({ ...base, responses: nights("yes", "maybe", "no") })).toEqual([
      { day: DAY, slot: "night", yes: ["P0"], maybe: ["P1"], unavailable: ["P2"] },
    ]);
  });

  it("lists nothing when nobody has responded, and ignores invitees who haven't", () => {
    expect(bestTimes(base)).toEqual([]);
    const invitees = [1, 2, 3, 4].map((id) => ({ id, name: "x", responded: false }));
    const schedule = { ...base, invitees, responses: nights("yes") };
    expect(bestTimes(schedule)).toHaveLength(1);
  });

  it("doesn't add up different slots of one day", () => {
    const responses = [
      { id: 1, name: "A", availability: { [DAY]: { morning: "yes" as const } } },
      { id: 2, name: "B", availability: { [DAY]: { night: "yes" as const } } },
    ];
    expect(bestTimes({ ...base, responses })).toEqual([]);
  });

  it("puts the most available first, then the most definite", () => {
    const responses = [1, 2, 3].map((id) => ({
      id,
      name: `P${id}`,
      availability: {
        [DAY]: { morning: id < 3 ? "yes" : "no", day: "maybe", night: id < 3 ? "yes" : "maybe" },
      } as Schedule["mine"],
    }));
    expect(bestTimes({ ...base, responses }).map((c) => c.slot)).toEqual(["night", "day", "morning"]);
  });
});

it("starts from your newest other answers that fall inside the dates", () => {
  const older = { ...base, id: "b", title: "Older", mine: { [DAY]: { day: "no" as const } } };
  const outside = { ...base, id: "c", mine: { "2026-11-01": { day: "yes" as const } } };
  expect(previousAnswers(base, [base, outside, older])).toEqual({ from: "Older", availability: older.mine });
  expect(previousAnswers(base, [base, outside])).toBeNull();
});

describe("dates", () => {
  it("handles daylight saving, month ends and year ends", () => {
    expect(daysBetween("2026-10-31", "2026-11-02")).toEqual(["2026-10-31", "2026-11-01", "2026-11-02"]);
    const months = monthsBetween("2026-12-20", "2027-01-03");
    expect(months.map((m) => [m.title, m.blanks, m.days.length])).toEqual([
      ["December 2026", 2, 31],
      ["January 2027", 5, 31],
    ]);
  });

  it("shows the slot hours", () => {
    expect((["morning", "day", "night"] as const).map(slotHours)).toEqual([
      "7 AM–12 PM",
      "12 PM–5 PM",
      "5 PM–10 PM",
    ]);
  });
});

it("exports the whole slot in SCUL's time zone", () => {
  const picked = { ...base, note: "é".repeat(60), chosen: { day: DAY, slot: "night" as const } };
  const ics = toIcs(picked);
  expect(ics).toContain("DTSTART;TZID=America/New_York:20261205T170000\r\n");
  expect(ics).toContain("DTEND;TZID=America/New_York:20261205T220000\r\n");
  expect(ics).toContain("SUMMARY:Ride\\; then food\\, maybe\r\n");
  for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  expect(new URL(googleCalendarLink(picked)).searchParams.get("dates")).toBe("20261205T170000/20261205T220000");
});
