import { describe, expect, it } from "vitest";
import { abbreviations, spokenName } from "../src/components/AvailabilityPicker";
import { byLastFlown } from "../src/components/PilotPicker";
import { type Answer, type Availability, type Schedule, THREE_PARTS, WHOLE_DAY } from "../src/lib/api";
import { bestTimes, carriedOver, clashes, dayClashes, offeredOnly, previousAnswers } from "../src/lib/best";
import { googleCalendarLink, toIcs } from "../src/lib/calendar";
import { daysBetween, hasPassed, monthsBetween, slotHours, weekOf } from "../src/lib/dates";

const DAY = "2026-12-05";
const base: Schedule = {
  id: "a",
  title: "Ride; then food, maybe",
  note: null,
  start: DAY,
  end: "2026-12-06",
  status: "open",
  chosen: null,
  slots: THREE_PARTS,
  days: {},
  audience: "selected",
  createdAt: "",
  createdBy: { id: 1, name: "Boss" },
  editedAt: null,
  invited: true,
  canManage: true,
  savedAt: null,
  changedSinceSaved: false,
  invitees: [],
  respondents: [],
  mine: {},
  myStars: [],
  myComment: "",
  others: {},
  responses: [],
  comments: [],
};
const nights = (...answers: (Answer | undefined)[]) =>
  answers.map((night, id) => ({
    id,
    name: `P${id}`,
    availability: { [DAY]: night ? { night } : {} } as Availability,
    stars: [],
  }));

describe("bestTimes", () => {
  it("needs more than half of the respondents: exactly half isn't enough", () => {
    expect(bestTimes({ ...base, responses: nights("yes", "no") })).toEqual([]);
    expect(bestTimes({ ...base, responses: nights("yes", "yes", undefined, "no") })).toEqual([]);
    expect(bestTimes({ ...base, responses: nights("yes", "maybe", "no") })).toEqual([
      { day: DAY, slot: "night", yes: ["P0"], maybe: ["P1"], unavailable: ["P2"], starred: [] },
    ]);
  });

  it("lists nothing when nobody has responded, and ignores invitees who haven't", () => {
    expect(bestTimes(base)).toEqual([]);
    const invitees = [1, 2, 3, 4].map((id) => ({ id, name: "x", responded: false }));
    const schedule = { ...base, invitees, responses: nights("yes") };
    expect(bestTimes(schedule)).toHaveLength(1);
  });

  it("doesn't add up different slots of one day", () => {
    const responses: NonNullable<Schedule["responses"]> = [
      { id: 1, name: "A", availability: { [DAY]: { morning: "yes" as const } }, stars: [] },
      { id: 2, name: "B", availability: { [DAY]: { night: "yes" as const } }, stars: [] },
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
      stars: [],
    }));
    expect(bestTimes({ ...base, responses }).map((c) => c.slot)).toEqual(["night", "day", "morning"]);
  });

  it("puts the most starred first among options as many can make", () => {
    const responses = [1, 2].map((id) => ({
      id,
      name: `P${id}`,
      availability: { [DAY]: { morning: "yes", night: "yes" } } as Schedule["mine"],
      stars: id === 2 ? [{ day: DAY, slot: "night" }] : [],
    }));
    const best = bestTimes({ ...base, responses });
    expect(best.map((c) => c.slot)).toEqual(["night", "morning"]);
    expect(best[0].starred).toEqual(["P2"]);
  });

  it("only suggests times the schedule offers", () => {
    const responses = nights("yes", "yes");
    expect(bestTimes({ ...base, responses, days: { [DAY]: ["morning", "day"] } })).toEqual([]);
    expect(bestTimes({ ...base, responses, days: { [DAY]: [] } })).toEqual([]);
    expect(bestTimes({ ...base, responses, days: { [DAY]: ["night"] } })).toHaveLength(1);
  });
});

it("starts from your newest other answers that fall inside the dates", () => {
  const older = { ...base, id: "b", title: "Older", mine: { [DAY]: { day: "no" as const } } };
  const outside = { ...base, id: "c", mine: { "2026-11-01": { day: "yes" as const } } };
  expect(previousAnswers(base, [base, outside, older])).toEqual({ from: "Older", availability: older.mine });
  expect(previousAnswers(base, [base, outside])).toBeNull();
  // Not for times this schedule doesn't offer.
  expect(previousAnswers({ ...base, slots: WHOLE_DAY }, [base, older])).toBeNull();
});

it("carries answers over by a time's hours, not its id or position", () => {
  const older = { ...base, id: "b", title: "Older", mine: { [DAY]: { morning: "yes" as const, night: "no" as const } } };
  // The same ids as THREE_PARTS, with hours none of the answered times contain: nothing carries over.
  const moved = [
    { id: "morning", label: "Morning", start: "06:00", end: "08:00" },
    { id: "day", label: "Day", start: "13:00", end: "15:00" },
    { id: "night", label: "Night", start: "21:00", end: "23:00" },
  ];
  expect(previousAnswers({ ...base, slots: moved }, [base, older])).toBeNull();
  // Other ids, in another order, with the same hours: each answer follows its hours.
  const reordered = [
    { id: "t1", label: "Evening ride", start: "17:00", end: "22:00" },
    { id: "t2", label: "Early", start: "07:00", end: "12:00" },
  ];
  expect(previousAnswers({ ...base, slots: reordered }, [base, older])?.availability).toEqual({
    [DAY]: { t1: "no", t2: "yes" },
  });
  // A time without hours matches by name.
  const allDay = { ...base, id: "d", slots: WHOLE_DAY, mine: { [DAY]: { all: "maybe" as const } } };
  const renamed = [{ id: "x", label: "all day", start: null, end: null }];
  expect(previousAnswers({ ...base, slots: renamed }, [allDay])?.availability).toEqual({ [DAY]: { x: "maybe" } });
});

it("carries an answer over to a shorter time inside an answered one, but not to a longer one", () => {
  const older = { ...base, id: "b", title: "Older", mine: { [DAY]: { morning: "yes" as const, night: "no" as const } } };
  const inside = [
    { id: "a", label: "Coffee", start: "08:00", end: "10:00" },
    { id: "b", label: "Dinner", start: "18:00", end: "20:00" },
    // Runs past Morning's end, and starts before Night.
    { id: "c", label: "Brunch", start: "11:00", end: "13:00" },
    { id: "d", label: "Long", start: "06:00", end: "13:00" },
  ];
  expect(carriedOver({ slots: inside }, older)).toEqual({ [DAY]: { a: "yes", b: "no" } });
  // Overnight: 23:00–02:00 sits inside 22:00–04:00 overnight, not inside 22:00–23:59.
  const late = { ...base, slots: [
    { id: "n", label: "Night shift", start: "22:00", end: "04:00", overnight: true as const },
    { id: "e", label: "Evening", start: "22:00", end: "23:59" },
  ], mine: { [DAY]: { n: "maybe" as const } } };
  expect(carriedOver({ slots: [{ id: "x", label: "Late", start: "23:00", end: "02:00", overnight: true }] }, late)).toEqual({
    [DAY]: { x: "maybe" },
  });
});

it("carries an overnight answer into the early hours of the next day", () => {
  const night = {
    slots: [{ id: "n", label: "Night shift", start: "22:00", end: "04:00", overnight: true as const }],
    mine: { [DAY]: { n: "yes" as const } },
  };
  const dawn = { id: "d", label: "Dawn", start: "01:00", end: "03:00" };
  const late = { id: "l", label: "Late", start: "23:00", end: "23:30" };
  // Dawn fits into the night's tail on the 6th; Late fits the night itself on the 5th.
  expect(carriedOver({ slots: [dawn, late] }, night)).toEqual({ [DAY]: { l: "yes" }, "2026-12-06": { d: "yes" } });
  // Past the night's end it doesn't.
  expect(carriedOver({ slots: [{ ...dawn, end: "05:00" }] }, night)).toEqual({});
  // A closer same-day time beats the night before, whatever the answers.
  const both = { slots: [...night.slots, { id: "e", label: "Early", start: "00:00", end: "04:00" }], mine: { [DAY]: { n: "no" as const }, "2026-12-06": { e: "maybe" as const } } };
  expect(carriedOver({ slots: [dawn] }, both)).toEqual({ "2026-12-06": { d: "maybe" } });
});

it("prefers the same hours, then the closest wider time, then the more hopeful answer", () => {
  const slots = [
    { id: "wide", label: "Daytime", start: "06:00", end: "18:00" },
    { id: "am", label: "Morning", start: "07:00", end: "12:00" },
    { id: "am2", label: "Early ride", start: "07:00", end: "12:00" },
  ];
  const to = (start: string, end: string) => ({ slots: [{ id: "x", label: "X", start, end }] });
  const mine = (answers: Record<string, "yes" | "maybe" | "no">) => ({ slots, mine: { [DAY]: answers } });
  // Exact hours beat a wider time.
  expect(carriedOver(to("07:00", "12:00"), mine({ wide: "yes", am: "no" }))).toEqual({ [DAY]: { x: "no" } });
  // The closest wider time beats a wider one.
  expect(carriedOver(to("08:00", "10:00"), mine({ wide: "no", am: "maybe" }))).toEqual({ [DAY]: { x: "maybe" } });
  // Two times with the same hours: the more hopeful answer, whatever their order.
  expect(carriedOver(to("08:00", "10:00"), mine({ am: "no", am2: "yes" }))).toEqual({ [DAY]: { x: "yes" } });
  expect(carriedOver(to("08:00", "10:00"), mine({ am2: "yes", am: "no" }))).toEqual({ [DAY]: { x: "yes" } });
});

it("drops answers to times that aren't offered", () => {
  const schedule = { ...base, days: { [DAY]: ["night"], "2026-12-06": [] } };
  const answers: Availability = {
    [DAY]: { morning: "yes", night: "no" },
    "2026-12-06": { day: "yes" },
    "2026-12-07": { day: "yes" },
  };
  expect(offeredOnly(schedule, answers)).toEqual({ [DAY]: { night: "no" } });
});

it("tells time slots apart on small buttons", () => {
  expect(abbreviations(WHOLE_DAY)).toEqual({ all: "" });
  // Names of up to 5 letters as they are, longer ones cut to 3.
  expect(abbreviations(THREE_PARTS)).toEqual({ morning: "Mor", day: "Day", night: "Night" });
  const slots = (...labels: string[]) => labels.map((label, i) => ({ id: `t${i}`, label, start: null, end: null }));
  // Initials when 3 letters can't tell them apart, numbers when initials can't either.
  expect(abbreviations(slots("Morning ride", "Morning meeting", "Night"))).toEqual({ t0: "MR", t1: "MM", t2: "Night" });
  expect(abbreviations(slots("Late morning", "Late night", "Lunch"))).toEqual({ t0: "LM", t1: "LN", t2: "Lunch" });
  expect(abbreviations(slots("Midday", "Mid-evening"))).toEqual({ t0: "M", t1: "ME" });
  expect(abbreviations(slots("Morning run", "Morning ride"))).toEqual({ t0: "1", t1: "2" });
  const distinct = ["Morning", "Midday", "Night"].map((label, i) => ({ id: `t${i}`, label, start: null, end: null }));
  expect(abbreviations(distinct)).toEqual({ t0: "Mor", t1: "Mid", t2: "Night" });
  const eight = ["Early morning", "Morning", "Late morning", "Lunch", "Afternoon", "Evening", "Night", "Overnight"];
  expect(Object.values(abbreviations(slots(...eight)))).toEqual(["Ear", "Mor", "Lat", "Lunch", "Aft", "Eve", "Night", "Ove"]);
  // A cut that would end on a space or hyphen drops it.
  expect(abbreviations(slots("Up early", "Nap"))).toEqual({ t0: "Up", t1: "Nap" });
});

it("names a time by what's shown when its short label isn't the start of its name", () => {
  const slot = (label: string) => ({ id: "x", label, start: null, end: null });
  expect(spokenName(slot("Morning"), "Mor")).toBe("Morning");
  expect(spokenName(slot("Late morning"), "LM")).toBe("LM, Late morning");
  expect(spokenName(slot("Morning run"), "2")).toBe("2, Morning run");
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
    expect(THREE_PARTS.map(slotHours)).toEqual(["07:00–12:00", "12:00–17:00", "17:00–22:00"]);
    expect(slotHours({ id: "x", label: "x", start: "18:30", end: "23:45" })).toBe("18:30–23:45");
    expect(slotHours(WHOLE_DAY[0])).toBe("");
  });

  it("finds the Sunday a week starts on", () => {
    expect(["2026-12-05", "2026-12-06", "2026-12-07"].map(weekOf)).toEqual(["2026-11-29", "2026-12-06", "2026-12-06"]);
  });
});

it("exports the whole slot in SCUL's time zone", () => {
  const picked = { ...base, note: "é".repeat(60), chosen: { day: DAY, slot: "night" } };
  const ics = toIcs(picked);
  expect(ics).toContain("DTSTART;TZID=America/New_York:20261205T170000\r\n");
  expect(ics).toContain("DTEND;TZID=America/New_York:20261205T220000\r\n");
  expect(ics).toContain("SUMMARY:Ride\\; then food\\, maybe\r\n");
  expect(toIcs({ ...picked, title: "C:\\temp" })).toContain("SUMMARY:C:\\\\temp\r\n");
  for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  expect(new URL(googleCalendarLink(picked)).searchParams.get("dates")).toBe("20261205T170000/20261205T220000");
});

it("ends an overnight time the next day: in exports, its hours and when it's past", () => {
  const late = { id: "late", label: "Late", start: "22:00", end: "04:00", overnight: true as const };
  const picked = { ...base, slots: [late], chosen: { day: DAY, slot: "late" } };
  expect(slotHours(late)).toBe("22:00–04:00 overnight");
  const ics = toIcs(picked);
  expect(ics).toContain("DTSTART;TZID=America/New_York:20261205T220000\r\n");
  expect(ics).toContain("DTEND;TZID=America/New_York:20261206T040000\r\n");
  expect(new URL(googleCalendarLink(picked)).searchParams.get("dates")).toBe("20261205T220000/20261206T040000");
  // 3:59 AM and 4:00 AM in New York the next morning.
  expect(hasPassed(picked, new Date("2026-12-06T08:59:00Z"))).toBe(false);
  expect(hasPassed(picked, new Date("2026-12-06T09:00:00Z"))).toBe(true);
});

it("exports a time slot without hours as an all-day event", () => {
  const picked = { ...base, slots: WHOLE_DAY, chosen: { day: DAY, slot: "all" } };
  const ics = toIcs(picked);
  expect(ics).toContain("DTSTART;VALUE=DATE:20261205\r\n");
  expect(ics).toContain("DTEND;VALUE=DATE:20261206\r\n");
  const link = new URL(googleCalendarLink(picked)).searchParams;
  expect([link.get("dates"), link.get("ctz")]).toEqual(["20261205/20261206", null]);
});

it("counts a picked time as past once it has ended in SCUL's time zone", () => {
  const night = { ...base, chosen: { day: DAY, slot: "night" } };
  const allDay = { ...base, slots: WHOLE_DAY, chosen: { day: DAY, slot: "all" } };
  // 9:59 PM and 10:00 PM in New York on the day (UTC-5 in December).
  expect(hasPassed(night, new Date("2026-12-06T02:59:00Z"))).toBe(false);
  expect(hasPassed(night, new Date("2026-12-06T03:00:00Z"))).toBe(true);
  // All day lasts until midnight there, though it's already the next day in UTC.
  expect(hasPassed(allDay, new Date("2026-12-06T04:59:00Z"))).toBe(false);
  expect(hasPassed(allDay, new Date("2026-12-06T05:00:00Z"))).toBe(true);
  expect(hasPassed(base, new Date("2030-01-01T00:00:00Z"))).toBe(false);
});

it("lists pilots by when they last flew, newest first, then those who never have", () => {
  const pilots = [
    { id: 1, name: "Never", lastMissionDate: null },
    { id: 2, name: "Old", lastMissionDate: "2025-03-01" },
    { id: 3, name: "Bee", lastMissionDate: "2026-11-21" },
    { id: 4, name: "Ann", lastMissionDate: "2026-11-21" },
  ];
  expect(pilots.sort(byLastFlown).map((p) => p.name)).toEqual(["Ann", "Bee", "Old", "Never"]);
});

describe("clashes", () => {
  const picked = (id: string, title: string, day: string, slot: string, status: Schedule["status"] = "scheduled") => ({
    ...base,
    id,
    title,
    status,
    chosen: { day, slot },
  });

  it("finds other launch windows picked for overlapping hours", () => {
    const others = [
      picked("b", "Night ride", DAY, "night"),
      picked("c", "Brunch", DAY, "morning"),
      picked("d", "Cancelled", DAY, "night", "cancelled"),
      picked("e", "Next day", "2026-12-06", "night"),
    ];
    expect(clashes(base, { day: DAY, slot: "night" }, others)).toEqual(["Night ride"]);
    // 12:00–17:00 only touches morning and night, so it doesn't overlap them.
    expect(clashes(base, { day: DAY, slot: "day" }, others)).toEqual([]);
    // Not itself.
    expect(clashes(base, { day: DAY, slot: "night" }, [picked("a", "Same", DAY, "night")])).toEqual([]);
  });

  it("warns pilots about days that overlap a launch window they're taking part in", () => {
    const party = picked("b", "Party", DAY, "night");
    expect(dayClashes(base, DAY, [party])).toEqual(["“Party” (Night, 17:00–22:00)"]);
    expect(dayClashes(base, DAY, [{ ...party, invited: false }])).toEqual([]);
    expect(dayClashes(base, "2026-12-06", [party])).toEqual([]);
    // Only times this day offers count.
    expect(dayClashes({ ...base, days: { [DAY]: ["morning"] } }, DAY, [party])).toEqual([]);
  });

  it("takes a whole day for a time without hours, and the next morning for an overnight one", () => {
    const allDay = { ...base, slots: WHOLE_DAY };
    expect(clashes(allDay, { day: DAY, slot: "all" }, [picked("b", "Brunch", DAY, "morning")])).toEqual(["Brunch"]);
    const late = { ...base, id: "z", slots: [{ id: "late", label: "Late", start: "22:00", end: "04:00", overnight: true as const }] };
    const lateRide = { ...picked("b", "Late ride", DAY, "late"), slots: late.slots };
    expect(clashes({ ...base, slots: WHOLE_DAY }, { day: "2026-12-06", slot: "all" }, [lateRide])).toEqual(["Late ride"]);
  });
});
