import { useState } from "react";
import { type Answer, type Availability, type Schedule, slotsOn, type TimeSlot } from "../lib/api";
import { offeredOnly } from "../lib/best";
import { daysBetween, formatDay, monthsBetween, slotHours, slotName, today } from "../lib/dates";

const NEXT: Record<Answer | "none", Answer | undefined> = { none: "yes", yes: "maybe", maybe: "no", no: undefined };
const SYMBOL: Record<Answer, string> = { yes: "✓", maybe: "?", no: "✗" };
const MEANING: Record<Answer, string> = { yes: "can make it", maybe: "maybe", no: "can't make it" };
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Whether any two short labels look the same. */
const clash = (short: string[]) => new Set(short.map((s) => s.toLowerCase())).size < short.length;

/**
 * Short labels for small buttons: the shortest start of each name, up to 3 letters, that tells it
 * apart from the others ("Mo", "Mi", "N"). Names those can't tell apart use their initials
 * ("Morning ride" → "MR"), and if even that fails, every time is numbered.
 */
export function abbreviations(slots: TimeSlot[]): Record<string, string> {
  if (slots.length === 1) return { [slots[0].id]: "" };
  const prefix = (label: string) => {
    let length = 1;
    while (
      length < Math.min(label.length, 3) &&
      slots.some((o) => o.label !== label && o.label.slice(0, length).toLowerCase() === label.slice(0, length).toLowerCase())
    ) {
      length++;
    }
    return label.slice(0, length);
  };
  const initials = (label: string) =>
    label
      .split(/[\s-]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase())
      .join("")
      .slice(0, 3);
  const short = slots.map((s) => prefix(s.label));
  const tied = short.map((v, i) => short.some((o, j) => i !== j && o.toLowerCase() === v.toLowerCase()));
  const better = short.map((v, i) => (tied[i] ? initials(slots[i].label) : v));
  const final = clash(better) ? slots.map((_, i) => String(i + 1)) : better;
  return Object.fromEntries(slots.map((s, i) => [s.id, final[i]]));
}

/** A month's days in calendar rows, Sunday to Saturday. */
const rows = (month: { blanks: number; days: string[] }) => {
  const out: string[][] = [];
  month.days.forEach((day, i) => (out[Math.floor((month.blanks + i) / 7)] ??= []).push(day));
  return out;
};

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
  // Answers taken away by a week's clear toggle, by the row's first day, so it can put them back.
  const [cleared, setCleared] = useState<Record<string, Availability>>({});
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

  /** Every offered time, in one slot or all of them. */
  const cells = (only?: TimeSlot) =>
    days.flatMap((day) =>
      slotsOn(schedule, day)
        .filter((s) => !only || s.id === only.id)
        .map((s) => ({ day, slot: s.id })),
    );
  /** Whether every offered time (in one slot, or all) has this answer, none does, or some do. */
  const state = (answer: Answer, only?: TimeSlot) => {
    const matching = cells(only).filter((c) => value[c.day]?.[c.slot] === answer).length;
    return matching && matching === cells(only).length ? "on" : matching ? "some" : "off";
  };
  /**
   * A toggle: gives every offered time (in one slot, or all) the same answer, or, when they all
   * have it already, takes it away again.
   */
  const toggleAll = (answer: Answer, only?: TimeSlot) => {
    const undo = state(answer, only) === "on";
    const next: Availability = { ...value };
    for (const { day, slot } of cells(only)) {
      const answers = { ...next[day] };
      if (undo) delete answers[slot];
      else answers[slot] = answer;
      if (Object.keys(answers).length) next[day] = answers;
      else delete next[day];
    }
    onChange(next);
    const what = only ? `Every ${only.label.toLowerCase()}` : "Everything";
    setAnnouncement(`${what}: ${undo ? "no answer" : MEANING[answer]}`);
  };
  const toggleProps = (answer: Answer, only?: TimeSlot) => {
    const on = state(answer, only);
    return {
      type: "button" as const,
      className: `toggle ${on}`,
      "aria-pressed": on === "on" ? true : on === "off" ? false : ("mixed" as const),
      onClick: () => toggleAll(answer, only),
    };
  };
  const mark = (answer: Answer, only?: TimeSlot) => {
    const on = state(answer, only);
    return <span aria-hidden="true">{on === "on" ? "✓ " : on === "some" ? "– " : ""}</span>;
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

  /**
   * A toggle on the side of each calendar row: clears that row's answers, then puts them back if
   * pressed again before any of them are answered anew.
   */
  const weekToggle = (row: string[]) => {
    const inside = row.filter((d) => d >= schedule.start && d <= schedule.end && slotsOn(schedule, d).length);
    if (!inside.length) return null;
    const key = inside[0];
    const name = `${formatDay(inside[0])} – ${formatDay(inside[inside.length - 1])}`;
    const answered = inside.some((d) => value[d]);
    const saved = cleared[key];
    const canUndo = !answered && !!saved && Object.keys(saved).length > 0;
    return (
      <button
        type="button"
        className={`week-toggle${canUndo ? " undo" : ""}`}
        disabled={!answered && !canUndo}
        title={canUndo ? `Put back your answers for ${name}` : `Clear your answers for ${name}`}
        aria-label={canUndo ? `Undo clearing ${name}` : `Clear ${name}`}
        onClick={() => {
          if (canUndo) {
            // Only times still offered: the launch window may have been edited since.
            onChange({ ...value, ...offeredOnly(schedule, saved) });
            setCleared(({ [key]: _, ...rest }) => rest);
            setAnnouncement(`Answers for ${name} put back`);
          } else {
            setCleared((c) => ({ ...c, [key]: Object.fromEntries(inside.filter((d) => value[d]).map((d) => [d, value[d]])) }));
            onChange(without(value, inside));
            setAnnouncement(`${name} cleared. Press again to undo.`);
          }
        }}
      >
        {canUndo ? "Undo" : "Clear"}
      </button>
    );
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
          <div className="row bulk">
            {schedule.slots.length > 1 &&
              schedule.slots.map((slot) => (
                <button key={slot.id} {...toggleProps("yes", slot)}>
                  {mark("yes", slot)}Yes every {slot.label.toLowerCase()}
                </button>
              ))}
            <button {...toggleProps("yes")}>{mark("yes")}All yes</button>
            <button {...toggleProps("no")}>{mark("no")}All no</button>
            <button
              type="button"
              className="toggle clear"
              disabled={!days.some((day) => value[day])}
              onClick={() => clear(days, "every day")}
            >
              Clear all
            </button>
          </div>
        </>
      )}
      <div className="months">
        {monthsBetween(schedule.start, schedule.end).map((month) => (
          <div key={month.key} className="month">
            <h4>{month.title}</h4>
            <div className={`grid${disabled ? "" : " with-weeks"}`}>
              {WEEKDAYS.map((name, i) => (
                // Placing Sunday's heading and the 1st by column lines up the rest.
                <div key={name} className="weekday" style={{ gridColumn: i + 1 }}>
                  {name}
                </div>
              ))}
              {/* Each row's days, then its week toggle, so focus moves through them in the order they're seen. */}
              {rows(month).flatMap((row, r) => [
                ...row.map((day) => {
                  const i = month.days.indexOf(day);
                  const inside = day >= schedule.start && day <= schedule.end;
                  const offered = inside ? slotsOn(schedule, day) : [];
                  const left = inside && !offered.length;
                  return (
                    <div
                      key={day}
                      className={`day${inside ? "" : " outside"}${left ? " left-out" : ""}${day === now ? " today" : ""}`}
                      // Placed by row and column, so each row's week toggle can sit at its end.
                      style={{ gridColumn: ((month.blanks + i) % 7) + 1, gridRow: Math.floor((month.blanks + i) / 7) + 2 }}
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
                }),
                !disabled && (
                  <div key={`week-${row[0]}`} className="week-side" style={{ gridColumn: 8, gridRow: r + 2 }}>
                    {weekToggle(row)}
                  </div>
                ),
              ])}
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
