import { useState } from "react";
import { type Answer, type Availability, type Schedule, slotsOn, type TimeSlot } from "../lib/api";
import { addDays, daysBetween, formatDay, monthsBetween, slotHours, slotName, today, weekOf } from "../lib/dates";

const NEXT: Record<Answer | "none", Answer | undefined> = { none: "yes", yes: "maybe", maybe: "no", no: undefined };
const SYMBOL: Record<Answer, string> = { yes: "✓", maybe: "?", no: "✗" };
const MEANING: Record<Answer, string> = { yes: "can make it", maybe: "maybe", no: "can't make it" };
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The shortest start of each label, up to 3 letters, that tells it apart from the others, for
 * small buttons. Numbers when 3 letters aren't enough.
 */
export function abbreviations(slots: TimeSlot[]): Record<string, string> {
  if (slots.length === 1) return { [slots[0].id]: "" };
  const short: Record<string, string> = {};
  for (const slot of slots) {
    const label = slot.label;
    let length = 1;
    while (
      length < Math.min(label.length, 3) &&
      slots.some((o) => o !== slot && o.label.slice(0, length).toLowerCase() === label.slice(0, length).toLowerCase())
    ) {
      length++;
    }
    short[slot.id] = label.slice(0, length);
  }
  const values = Object.values(short).map((s) => s.toLowerCase());
  if (new Set(values).size < values.length) return Object.fromEntries(slots.map((s, i) => [s.id, String(i + 1)]));
  return short;
}

/** The answers left after removing some days. */
const without = (value: Availability, days: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([day]) => !days.includes(day)));

/**
 * Month calendars with a button for each time the schedule offers on each day. Each press moves
 * an answer along: yes → maybe → no → blank.
 */
export function AvailabilityPicker({
  schedule,
  value,
  onChange,
  disabled,
}: {
  schedule: Schedule;
  value: Availability;
  onChange: (value: Availability) => void;
  disabled?: boolean;
}) {
  // Read out after each press, as a focused button's new label often isn't.
  const [announcement, setAnnouncement] = useState("");
  const days = daysBetween(schedule.start, schedule.end);
  const weeks = [...new Set(days.map(weekOf))];
  const [weekChoice, setWeek] = useState(weeks[0]);
  // An edit can move the dates out from under the chosen week.
  const week = weeks.includes(weekChoice) ? weekChoice : weeks[0];
  const now = today();
  const short = abbreviations(schedule.slots);

  const cycle = (day: string, slot: TimeSlot) => {
    const answer = NEXT[value[day]?.[slot.id] ?? "none"];
    const slots = { ...value[day] };
    if (answer) slots[slot.id] = answer;
    else delete slots[slot.id];
    const next = { ...value, [day]: slots };
    if (!Object.keys(slots).length) delete next[day];
    onChange(next);
    setAnnouncement(`${formatDay(day)}, ${slot.label}: ${answer ? MEANING[answer] : "no answer"}`);
  };

  /** Gives every offered time the same answer, in one slot or all of them. */
  const fill = (answer: Answer, only?: TimeSlot) => {
    const next: Availability = {};
    for (const day of days) {
      const offered = slotsOn(schedule, day).filter((s) => !only || s.id === only.id);
      const answers = { ...value[day], ...Object.fromEntries(offered.map((s) => [s.id, answer])) };
      if (Object.keys(answers).length) next[day] = answers;
    }
    onChange(next);
    setAnnouncement(`${only ? `Every ${only.label.toLowerCase()}` : "Everything"}: ${MEANING[answer]}`);
  };

  const clear = (which: string[], what: string) => {
    if (!which.some((day) => value[day])) {
      setAnnouncement(`Nothing to clear in ${what}`);
      return;
    }
    if (!confirm(`Clear your answers for ${what}? Nothing is saved until you press save.`)) return;
    onChange(without(value, which));
    setAnnouncement(`${what[0].toUpperCase()}${what.slice(1)} cleared`);
  };
  const weekDays = (sunday: string) => days.filter((d) => d >= sunday && d <= addDays(sunday, 6));
  const weekName = (sunday: string) => {
    const inside = weekDays(sunday);
    return `${formatDay(inside[0])} – ${formatDay(inside[inside.length - 1])}`;
  };

  return (
    <div>
      <p className="muted">
        Press a time to change it: ✓ yes → ? maybe → ✗ can't → blank. Blank counts as not available. Small numbers
        show how many others said yes or maybe.
      </p>
      <p className="row muted">
        {schedule.slots.map((slot) => (
          <span key={slot.id}>
            {short[slot.id] && <>{short[slot.id]} = </>}
            <strong>{slot.label}</strong> {slotHours(slot)}
          </span>
        ))}
      </p>
      {!disabled && (
        <>
          <div className="row">
            {schedule.slots.length > 1 &&
              schedule.slots.map((slot) => (
                <button key={slot.id} type="button" className="link" onClick={() => fill("yes", slot)}>
                  ✓ every {slot.label.toLowerCase()}
                </button>
              ))}
            <button type="button" className="link" onClick={() => fill("yes")}>
              All yes
            </button>
            <button type="button" className="link" onClick={() => fill("no")}>
              All no
            </button>
            <button type="button" className="link" onClick={() => clear(days, "every day")}>
              Clear all
            </button>
          </div>
          {weeks.length > 1 && (
            <div className="row">
              <label className="inline">
                Week
                <select value={week} onChange={(e) => setWeek(e.target.value)}>
                  {weeks.map((w) => (
                    <option key={w} value={w}>
                      {weekName(w)}
                      {weekDays(w).some((d) => value[d]) ? "" : " (no answers)"}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => clear(weekDays(week), `the week of ${weekName(week)}`)}>
                Clear this week
              </button>
            </div>
          )}
        </>
      )}
      <div className="months">
        {monthsBetween(schedule.start, schedule.end).map((month) => (
          <div key={month.key} className="month">
            <h4>{month.title}</h4>
            <div className="grid">
              {WEEKDAYS.map((name, i) => (
                // Placing Sunday's heading and the 1st by column lines up the rest.
                <div key={name} className="weekday" style={{ gridColumn: i + 1 }}>
                  {name}
                </div>
              ))}
              {month.days.map((day, i) => {
                const inside = day >= schedule.start && day <= schedule.end;
                const offered = inside ? slotsOn(schedule, day) : [];
                const left = inside && !offered.length;
                return (
                  <div
                    key={day}
                    className={`day${inside ? "" : " outside"}${left ? " left-out" : ""}${day === now ? " today" : ""}`}
                    style={i === 0 ? { gridColumnStart: month.blanks + 1 } : undefined}
                    title={left ? "Not offered" : undefined}
                  >
                    <span>
                      {Number(day.slice(8))}
                      {left && <span className="sr-only"> (not offered)</span>}
                    </span>
                    {offered.map((slot) => {
                      const answer = value[day]?.[slot.id];
                      const { yes = 0, maybe = 0 } = schedule.others[day]?.[slot.id] ?? {};
                      const mine = answer ? MEANING[answer] : "no answer";
                      const others = yes || maybe ? `. Others: ${yes} yes, ${maybe} maybe` : "";
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          aria-disabled={disabled}
                          className={`slot ${answer ?? ""}`}
                          title={slotName(slot)}
                          aria-label={`${formatDay(day)}, ${slot.label}: ${mine}${others}`}
                          onClick={() => !disabled && cycle(day, slot)}
                        >
                          <span>
                            {short[slot.id]} {answer && SYMBOL[answer]}
                          </span>
                          {yes + maybe > 0 && <small>{yes + maybe}</small>}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
