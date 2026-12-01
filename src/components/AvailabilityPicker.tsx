import { useState } from "react";
import { type Answer, type Availability, type Schedule, SLOTS, type Slot } from "../lib/api";
import { daysBetween, formatDay, monthsBetween, SLOT_LABEL, slotHours, today } from "../lib/dates";

const NEXT: Record<Answer | "none", Answer | undefined> = { none: "yes", yes: "maybe", maybe: "no", no: undefined };
const SYMBOL: Record<Answer, string> = { yes: "✓", maybe: "?", no: "✗" };
const MEANING: Record<Answer, string> = { yes: "can make it", maybe: "maybe", no: "can't make it" };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Month calendars with morning, day and night buttons on every day in the schedule. Each press
 * moves an answer along: yes → maybe → no → blank.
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
  const now = today();

  const cycle = (day: string, slot: Slot) => {
    const answer = NEXT[value[day]?.[slot] ?? "none"];
    const slots = { ...value[day] };
    if (answer) slots[slot] = answer;
    else delete slots[slot];
    const next = { ...value, [day]: slots };
    if (!Object.keys(slots).length) delete next[day];
    onChange(next);
    setAnnouncement(`${formatDay(day)}, ${SLOT_LABEL[slot]}: ${answer ? MEANING[answer] : "no answer"}`);
  };

  /** Gives every day the same answer, in one slot or all of them. */
  const fill = (answer: Answer, slots: readonly Slot[]) => {
    const answers = Object.fromEntries(slots.map((slot) => [slot, answer]));
    onChange(Object.fromEntries(days.map((day) => [day, { ...value[day], ...answers }])));
    const which = slots.length === 1 ? `Every ${SLOT_LABEL[slots[0]].toLowerCase()}` : "Everything";
    setAnnouncement(`${which}: ${MEANING[answer]}`);
  };

  return (
    <div>
      <p className="muted">
        Press a time to change it: ✓ yes → ? maybe → ✗ can't → blank. Blank counts as not available. Small numbers
        show how many others said yes or maybe.
      </p>
      <p className="row muted">
        {SLOTS.map((slot) => (
          <span key={slot}>
            <strong>{SLOT_LABEL[slot]}</strong> {slotHours(slot)}
          </span>
        ))}
      </p>
      {!disabled && (
        <div className="row">
          {SLOTS.map((slot) => (
            <button key={slot} type="button" className="link" onClick={() => fill("yes", [slot])}>
              ✓ every {SLOT_LABEL[slot].toLowerCase()}
            </button>
          ))}
          <button type="button" className="link" onClick={() => fill("yes", SLOTS)}>
            All yes
          </button>
          <button type="button" className="link" onClick={() => fill("no", SLOTS)}>
            All no
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              onChange({});
              setAnnouncement("Everything cleared");
            }}
          >
            Clear
          </button>
        </div>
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
                return (
                  <div
                    key={day}
                    className={`day${inside ? "" : " outside"}${day === now ? " today" : ""}`}
                    style={i === 0 ? { gridColumnStart: month.blanks + 1 } : undefined}
                  >
                    <span>{Number(day.slice(8))}</span>
                    {inside &&
                      SLOTS.map((slot) => {
                        const answer = value[day]?.[slot];
                        const { yes = 0, maybe = 0 } = schedule.others[day]?.[slot] ?? {};
                        const mine = answer ? MEANING[answer] : "no answer";
                        const others = yes || maybe ? `. Others: ${yes} yes, ${maybe} maybe` : "";
                        return (
                          <button
                            key={slot}
                            type="button"
                            aria-disabled={disabled}
                            className={`slot ${answer ?? ""}`}
                            title={`${SLOT_LABEL[slot]}, ${slotHours(slot)}`}
                            aria-label={`${formatDay(day)}, ${SLOT_LABEL[slot]}: ${mine}${others}`}
                            onClick={() => !disabled && cycle(day, slot)}
                          >
                            <span>
                              {SLOT_LABEL[slot][0]} {answer && SYMBOL[answer]}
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
