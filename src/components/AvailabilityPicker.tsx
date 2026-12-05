import { useEffect, useId, useState } from "react";
import { type Answer, type Availability, MAX_STARS, type Option, type Schedule, slotsOn, type TimeSlot } from "../lib/api";
import { dayClashes, offeredOnly } from "../lib/best";
import { Caution } from "./ManageControls";
import { daysBetween, findSlot, formatDay, isWeekend, monthsBetween, slotHours, slotName, today } from "../lib/dates";

const NEXT: Record<Answer | "none", Answer | undefined> = { none: "yes", yes: "maybe", maybe: "no", no: undefined };
const SYMBOL: Record<Answer, string> = { yes: "✓", maybe: "?", no: "✗" };
const MEANING: Record<Answer, string> = { yes: "can make it", maybe: "maybe", no: "can't make it" };
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Whether any two short labels look the same. */
const clash = (short: string[]) => new Set(short.map((s) => s.toLowerCase())).size < short.length;

/**
 * Short labels for the calendar's buttons: a name of up to 5 letters as it is ("Day", "Night"),
 * a longer one cut to 3 letters ("Mor", "Aft"). Names those can't tell apart use their initials
 * ("Late morning" → "LM"), and if even that fails, every time is numbered.
 */
export function abbreviations(slots: TimeSlot[]): Record<string, string> {
  if (slots.length === 1) return { [slots[0].id]: "" };
  const cut = (label: string, length: number) => label.slice(0, length).replace(/[\s-]+$/, "");
  const tiedWith = (short: string[]) =>
    short.map((v, i) => short.some((o, j) => i !== j && o.toLowerCase() === v.toLowerCase()));
  const short = slots.map((s) => (s.label.length <= 5 ? s.label : cut(s.label, 3)));
  const initials = (label: string) =>
    label
      .split(/[\s-]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase())
      .join("")
      .slice(0, 3);
  const tied = tiedWith(short);
  const better = short.map((v, i) => (tied[i] ? initials(slots[i].label) : v));
  const final = clash(better) ? slots.map((_, i) => String(i + 1)) : better;
  return Object.fromEntries(slots.map((s, i) => [s.id, final[i]]));
}

/**
 * A time's name for screen readers and voice control, beside its short label. Voice control
 * users say what they see, so a short label that isn't the start of the name ("LM", "2") is
 * part of the name too.
 */
export const spokenName = (slot: TimeSlot, short: string) =>
  slot.label.toLowerCase().startsWith(short.toLowerCase()) ? slot.label : `${short}, ${slot.label}`;

/** A month's days in calendar rows, Sunday to Saturday. */
const rows = (month: { blanks: number; days: string[] }) => {
  const out: string[][] = [];
  month.days.forEach((day, i) => (out[Math.floor((month.blanks + i) / 7)] ??= []).push(day));
  return out;
};

/** The answers left after removing some days. */
const without = (value: Availability, days: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([day]) => !days.includes(day)));

/** Which days the quick-fill controls change. */
const SCOPES = [
  { key: "all", name: "Every day", word: "every day", match: (_day: string) => true },
  { key: "weekdays", name: "Weekdays", word: "weekdays", match: (day: string) => !isWeekend(day) },
  { key: "weekends", name: "Weekends", word: "weekends", match: isWeekend },
] as const;
type Scope = (typeof SCOPES)[number]["key"];

/** Sets one day's answers, dropping the day when it has none left. */
const withDay = (value: Availability, day: string, answers: Record<string, Answer>): Availability => {
  const next = { ...value };
  if (Object.keys(answers).length) next[day] = answers;
  else delete next[day];
  return next;
};

/**
 * Month calendars with a button for each time the schedule offers on each day. Each press moves
 * an answer along: yes → maybe → no → blank. Pressing a date moves every time on that day along
 * together. Above them, quick-fill controls change many days at once: every day, or only weekdays
 * or weekends.
 */
export function AvailabilityPicker({
  schedule,
  value,
  onChange,
  disabled,
  saves = 0,
  stars = [],
  onStarsChange,
  all = [],
}: {
  schedule: Schedule;
  value: Availability;
  onChange: (value: Availability) => void;
  /** The options starred as favourites, all answered yes or maybe. */
  stars?: Option[];
  /** Left out, there's no star mode. */
  onStarsChange?: (stars: Option[]) => void;
  /** Every launch window you can see, to warn about days that overlap a time picked for one you're in. */
  all?: Schedule[];
  disabled?: boolean;
  /** How many times the answers have been saved: each save ends what Undo can put back. */
  saves?: number;
}) {
  // Read out after each press, as a focused button's new label often isn't.
  const [announcement, setAnnouncement] = useState("");
  const days = daysBetween(schedule.start, schedule.end);
  // Answers taken away by a week's clear toggle, by the row's first day, so it can put them back.
  const [cleared, setCleared] = useState<Record<string, Availability>>({});
  // The answers a template was applied over, so it can be undone until anything else changes.
  const [undo, setUndo] = useState<{ what: string; value: Availability } | null>(null);
  const [template, setTemplate] = useState<Record<string, Answer>>({});
  const [scopeChoice, setScope] = useState<Scope>("all");
  // While on, pressing a time stars it, or takes its star away, instead of changing its answer.
  const [starring, setStarring] = useState(false);
  const starMode = starring && !!onStarsChange && !disabled;
  const isStarred = (day: string, slot: string) => stars.some((s) => s.day === day && s.slot === slot);
  const optionName = (o: Option) => `${formatDay(o.day)}, ${findSlot(schedule, o.slot).label}`;
  const toggleStar = (day: string, slot: TimeSlot) => {
    if (!onStarsChange) return;
    if (isStarred(day, slot.id)) {
      onStarsChange(stars.filter((s) => !(s.day === day && s.slot === slot.id)));
      setAnnouncement(`${formatDay(day)}, ${slot.label}: star taken away. ${stars.length - 1} of ${MAX_STARS} starred.`);
      return;
    }
    if (stars.length >= MAX_STARS) {
      setAnnouncement(`You've starred ${MAX_STARS} already. Take a star away first.`);
      return;
    }
    // A favourite has to be a time you can make: starring a blank or no makes it yes.
    const answer = value[day]?.[slot.id];
    if (answer !== "yes" && answer !== "maybe") change(withDay(value, day, { ...value[day], [slot.id]: "yes" }));
    onStarsChange([...stars, { day, slot: slot.id }]);
    setAnnouncement(
      `${formatDay(day)}, ${slot.label}: starred${answer === "yes" || answer === "maybe" ? "" : " and marked yes"}. ${
        stars.length + 1
      } of ${MAX_STARS} starred.`,
    );
  };
  // Undo would bring back answers from before a save, so a save forgets them.
  useEffect(() => {
    setUndo(null);
    setCleared({});
  }, [saves]);
  const now = today();
  const short = abbreviations(schedule.slots);
  const uid = useId();
  const spoken = (slot: TimeSlot) => spokenName(slot, short[slot.id]);

  const offeredDays = days.filter((day) => slotsOn(schedule, day).length);
  // Weekdays and Weekends only when the window offers some of each.
  const scopes = SCOPES.filter((s) => offeredDays.some(s.match));
  const splitScopes = scopes.length === 3;
  // Without the Days switch (an edit can take it away), every day: a choice that can't be seen or
  // changed mustn't stay in force.
  const scope = (splitScopes && SCOPES.find((s) => s.key === scopeChoice)) || SCOPES[0];
  const inScope = offeredDays.filter(scope.match);

  /** Any change but applying a template, which can't be undone after it. */
  const change = (next: Availability) => {
    onChange(next);
    setUndo(null);
  };

  const cycle = (day: string, slot: TimeSlot) => {
    const answer = NEXT[value[day]?.[slot.id] ?? "none"];
    const slots = { ...value[day] };
    if (answer) slots[slot.id] = answer;
    else delete slots[slot.id];
    change(withDay(value, day, slots));
    setAnnouncement(`${formatDay(day)}, ${slot.label}: ${answer ? MEANING[answer] : "no answer"}`);
  };

  /** The answer every time on a day has, "mixed", or "none" when none has one. */
  const dayAnswer = (day: string): Answer | "none" | "mixed" => {
    const answers = slotsOn(schedule, day).map((s) => value[day]?.[s.id] ?? "none");
    return answers.every((a) => a === answers[0]) ? answers[0] : "mixed";
  };
  /** Moves every time on a day along together. A day with mixed answers starts again at yes. */
  const cycleDay = (day: string) => {
    const current = dayAnswer(day);
    const answer = current === "mixed" ? "yes" : NEXT[current];
    const answers = answer ? Object.fromEntries(slotsOn(schedule, day).map((s) => [s.id, answer])) : {};
    change(withDay(value, day, answers));
    setAnnouncement(`${formatDay(day)}, every time: ${answer ? MEANING[answer] : "no answer"}`);
  };

  /** Every offered time in the chosen days, in one slot or all of them. */
  const cells = (only?: TimeSlot) =>
    inScope.flatMap((day) =>
      slotsOn(schedule, day)
        .filter((s) => !only || s.id === only.id)
        .map((s) => ({ day, slot: s.id })),
    );
  /** Whether every offered time (in one slot, or all) has this answer, none does, or some do. */
  const state = (answer: Answer, only?: TimeSlot) => {
    const all = cells(only);
    const matching = all.filter((c) => value[c.day]?.[c.slot] === answer).length;
    return matching && matching === all.length ? "on" : matching ? "some" : "off";
  };
  /**
   * A toggle: gives every offered time in the chosen days (in one slot, or all) the same answer,
   * or, when they all have it already, takes it away again.
   */
  const toggleAll = (answer: Answer, only?: TimeSlot) => {
    const undoing = state(answer, only) === "on";
    let next: Availability = value;
    for (const { day, slot } of cells(only)) {
      const answers = { ...next[day] };
      if (undoing) delete answers[slot];
      else answers[slot] = answer;
      next = withDay(next, day, answers);
    }
    change(next);
    const what = only ? `Every ${only.label.toLowerCase()}` : "Everything";
    setAnnouncement(`${what}, ${scope.word}: ${undoing ? "no answer" : MEANING[answer]}`);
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

  /** Gives every chosen day the template's answers, times left blank in it included. */
  const applyTemplate = () => {
    let next: Availability = value;
    for (const day of inScope) {
      const answers = Object.fromEntries(
        slotsOn(schedule, day).flatMap((s) => (template[s.id] ? [[s.id, template[s.id]]] : [])),
      );
      next = withDay(next, day, answers);
    }
    onChange(next);
    setUndo({ what: scope.word, value });
    setAnnouncement(`Template applied to ${scope.word}. Press Undo to put your answers back.`);
  };

  const clear = (which: string[], what: string) => {
    if (!which.some((day) => value[day])) {
      setAnnouncement(`Nothing to clear in ${what}`);
      return;
    }
    if (!confirm(`Clear your answers for ${what}? Nothing is saved until you press save.`)) return;
    change(without(value, which));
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
            change({ ...value, ...offeredOnly(schedule, saved) });
            setCleared(({ [key]: _, ...rest }) => rest);
            setAnnouncement(`Answers for ${name} put back`);
          } else {
            setCleared((c) => ({ ...c, [key]: Object.fromEntries(inside.filter((d) => value[d]).map((d) => [d, value[d]])) }));
            change(without(value, inside));
            setAnnouncement(`${name} cleared. Press again to undo.`);
          }
        }}
      >
        {canUndo ? "Undo" : "Clear"}
      </button>
    );
  };

  // Only times still offered: an edit can remove one the template has an answer for.
  const templateSet = schedule.slots.some((s) => template[s.id]);

  return (
    <div>
      <p className="muted">
        Press a time to change it: ✓ yes → ? maybe → ✗ can't → blank. Press a date to change every time on that day.
        Blank counts as not available. Small numbers show how many others said yes or maybe.
      </p>
      <p className="row muted">
        {schedule.slots.map((slot) => (
          <span key={slot.id}>
            {short[slot.id] && short[slot.id] !== slot.label && <>{short[slot.id]} = </>}
            <strong>{slot.label}</strong> {slotHours(slot)}
          </span>
        ))}
      </p>
      {!disabled && (
        <div className="quick-fill" role="group" aria-label="Fill in many days at once">
          {splitScopes && (
            <div className="qf-row">
              <span className="qf-label" id={`${uid}-days`}>
                Days
              </span>
              <div className="segmented" role="group" aria-labelledby={`${uid}-days`}>
                {scopes.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={s === scope}
                    onClick={() => {
                      setScope(s.key);
                      setAnnouncement(`The buttons below now change ${s.word}`);
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="qf-row">
            <span className="qf-label">All times</span>
            <div className="qf-controls">
              <button {...toggleProps("yes")} aria-label={`All yes, ${scope.word}`}>
                {mark("yes")}All yes
              </button>
              <button {...toggleProps("no")} aria-label={`All no, ${scope.word}`}>
                {mark("no")}All no
              </button>
              <button
                type="button"
                className="toggle clear"
                disabled={!inScope.some((day) => value[day])}
                onClick={() => clear(inScope, scope.word)}
              >
                Clear {splitScopes ? scope.word : "all"}
              </button>
            </div>
          </div>
          {schedule.slots.length > 1 && (
            <div className="qf-row">
              <span className="qf-label" id={`${uid}-each`}>
                Yes every
              </span>
              <div className="qf-controls" role="group" aria-labelledby={`${uid}-each`}>
                {schedule.slots.map((slot) => {
                  // A time none of these days offers has nothing to change.
                  const none = !cells(slot).length;
                  return (
                    <button
                      key={slot.id}
                      {...toggleProps("yes", slot)}
                      disabled={none}
                      title={none ? `Not offered on ${scope.word}` : slotName(slot)}
                      aria-label={`Yes every ${slot.label}, ${scope.word}${none ? ": not offered" : ""}`}
                    >
                      {mark("yes", slot)}
                      {slot.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="qf-row">
            <span className="qf-label" id={`${uid}-template`}>
              Template
            </span>
            <div className="qf-controls">
              <span className="template" role="group" aria-labelledby={`${uid}-template`}>
                {schedule.slots.map((slot) => {
                  const answer = template[slot.id];
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      className={`slot ${answer ?? ""}`}
                      title={slotName(slot)}
                      aria-label={`Template, ${slot.label}: ${answer ? MEANING[answer] : "no answer"}`}
                      onClick={() => {
                        const next = NEXT[answer ?? "none"];
                        setTemplate(({ [slot.id]: _, ...rest }) => (next ? { ...rest, [slot.id]: next } : rest));
                        setAnnouncement(`Template, ${slot.label}: ${next ? MEANING[next] : "no answer"}`);
                      }}
                    >
                      <span>
                        {slot.label} {answer && SYMBOL[answer]}
                      </span>
                    </button>
                  );
                })}
              </span>
              <button type="button" className="toggle" aria-disabled={!templateSet} onClick={() => templateSet && applyTemplate()}>
                Apply to {scope.word}
              </button>
              {undo && (
                <button
                  type="button"
                  className="toggle undo"
                  onClick={() => {
                    // Only times still offered: the launch window may have been edited since.
                    onChange(offeredOnly(schedule, undo.value));
                    setUndo(null);
                    setAnnouncement(`Template undone for ${undo.what}`);
                  }}
                >
                  Undo
                </button>
              )}
            </div>
            <p className="qf-hint muted">
              Set the times you can usually make, then apply them to {scope.word}. Times left blank are cleared.
            </p>
          </div>
        </div>
      )}
      {onStarsChange && !disabled && (
        <div className="stars-bar">
          <button
            type="button"
            className={`toggle star-mode ${starring ? "on" : "off"}`}
            aria-pressed={starring}
            onClick={() => {
              setStarring(!starring);
              setAnnouncement(starring ? "Pressing a time changes its answer again" : "Pressing a time now stars it");
            }}
          >
            <span aria-hidden="true">★ </span>
            {starring ? "Done starring" : "Star favourites"} ({stars.length} of {MAX_STARS})
          </button>
          <span className="muted">
            {starring
              ? `Press up to ${MAX_STARS} times you'd like best. Starring a time marks it yes.`
              : `Optional: star up to ${MAX_STARS} times you'd like best, to help the organizer choose.`}
          </span>
          {stars.length > 0 && (
            <ul className="star-list">
              {stars.map((o) => (
                <li key={`${o.day}/${o.slot}`}>
                  <span aria-hidden="true">★</span> {optionName(o)}
                  <button
                    type="button"
                    className="link"
                    aria-label={`Take the star from ${optionName(o)}`}
                    onClick={() => {
                      onStarsChange(stars.filter((s) => s !== o));
                      setAnnouncement(`Star taken from ${optionName(o)}`);
                    }}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className={`months${starMode ? " starring" : ""}`}>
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
                  const together = dayAnswer(day);
                  const overlaps = offered.length ? dayClashes(schedule, day, all) : [];
                  return (
                    <div
                      key={day}
                      className={`day${inside ? "" : " outside"}${left ? " left-out" : ""}${day === now ? " today" : ""}${
                        // Shows which days the quick-fill buttons change, when that isn't all of them.
                        !disabled && scope.key !== "all" && offered.length && scope.match(day) ? " in-scope" : ""
                      }`}
                      // Placed by row and column, so each row's week toggle can sit at its end.
                      style={{ gridColumn: ((month.blanks + i) % 7) + 1, gridRow: Math.floor((month.blanks + i) / 7) + 2 }}
                      title={left ? "Not offered" : undefined}
                    >
                      {offered.length && !disabled ? (
                        <button
                          type="button"
                          className="day-cycle"
                          title="Change every time on this day"
                          aria-label={`${formatDay(day)}, every time: ${
                            together === "mixed" ? "mixed" : together === "none" ? "no answer" : MEANING[together]
                          }`}
                          onClick={() => cycleDay(day)}
                        >
                          {Number(day.slice(8))}
                        </button>
                      ) : (
                        <span>
                          {Number(day.slice(8))}
                          {left && <span className="sr-only"> (not offered)</span>}
                        </span>
                      )}
                      {overlaps.length > 0 && (
                        <Caution text={`${formatDay(day)} overlaps the time picked for ${overlaps.join(" and ")}`} />
                      )}
                      {offered.length > 0 &&
                        // Every time keeps its row, so a time a day doesn't offer leaves a gap.
                        schedule.slots.map((slot) => {
                          if (!offered.includes(slot)) return <span key={slot.id} className="slot-gap" aria-hidden="true" />;
                          const answer = value[day]?.[slot.id];
                          const starred = isStarred(day, slot.id);
                          const { yes = 0, maybe = 0 } = schedule.others[day]?.[slot.id] ?? {};
                          const mine = `${answer ? MEANING[answer] : "no answer"}${starred ? ", starred" : ""}`;
                          const others = yes || maybe ? `. Others: ${yes} yes, ${maybe} maybe` : "";
                          return (
                            <button
                              key={slot.id}
                              type="button"
                              aria-disabled={disabled}
                              className={`slot ${answer ?? ""}${starred ? " starred" : ""}`}
                              title={starMode ? `${starred ? "Unstar" : "Star"} ${slotName(slot)}` : slotName(slot)}
                              aria-label={`${formatDay(day)}, ${spoken(slot)}: ${mine}${others}`}
                              aria-pressed={starMode ? starred : undefined}
                              onClick={() => !disabled && (starMode ? toggleStar(day, slot) : cycle(day, slot))}
                            >
                              {starred && (
                                <span className="slot-star" aria-hidden="true">
                                  ★
                                </span>
                              )}
                              <span className="slot-name">{short[slot.id]}</span>
                              {answer && <span className="slot-mark">{SYMBOL[answer]}</span>}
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
