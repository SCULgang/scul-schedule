import { useState } from "react";
import type { Call } from "../App";
import {
  type Dashboard,
  type DayOverrides,
  MAX_NOTE,
  MAX_SLOT_LABEL,
  MAX_SLOTS,
  MAX_TITLE,
  MAX_WINDOW_DAYS,
  type Schedule,
  type ScheduleSettings,
  slotsOn,
  THREE_PARTS,
  type TimeSlot,
  WHOLE_DAY,
} from "../lib/api";
import { offeredOnly } from "../lib/best";
import { addDays, daysBetween, formatDay, monthsBetween, today } from "../lib/dates";
import { abbreviations, WEEKDAYS } from "./AvailabilityPicker";
import { PilotPicker } from "./PilotPicker";
import { Notice, useAction } from "./ui";

const newSlotId = (taken: TimeSlot[]) => {
  for (;;) {
    const id = `t${Math.random().toString(36).slice(2, 8)}`;
    if (!taken.some((s) => s.id === id)) return id;
  }
};

/** Keeps only days in the window that offer fewer than every slot, as the API stores them. */
function tidy(days: DayOverrides, slots: TimeSlot[], start: string, end: string): DayOverrides {
  const ids = slots.map((s) => s.id);
  const kept: DayOverrides = {};
  for (const [day, offered] of Object.entries(days)) {
    const still = ids.filter((id) => offered.includes(id));
    // A day that offered some times, none of which are left, goes back to offering every time.
    // Only a day that was left out on purpose stays left out.
    if (offered.length && !still.length) continue;
    if (day >= start && day <= end && still.length < ids.length) kept[day] = still;
  }
  return kept;
}

const initial = (schedule?: Schedule): ScheduleSettings =>
  schedule
    ? {
        title: schedule.title,
        note: schedule.note ?? "",
        start: schedule.start,
        end: schedule.end,
        audience: schedule.audience,
        pilots: schedule.invitees?.map((p) => p.id) ?? [],
        slots: schedule.slots,
        days: schedule.days,
      }
    : {
        title: "",
        note: "",
        start: addDays(today(), 1),
        end: addDays(today(), 21),
        audience: "all",
        pilots: [],
        slots: WHOLE_DAY,
        days: {},
      };

/** Creates a schedule, or edits an open one when given it. */
export function ScheduleForm({
  schedule,
  roster,
  call,
  onDone,
}: {
  schedule?: Schedule;
  roster: NonNullable<Dashboard["roster"]>;
  call: Call;
  onDone: () => void;
}) {
  const [form, setForm] = useState(() => initial(schedule));
  const { busy, error, run } = useAction();
  const set = (change: Partial<ScheduleSettings>) => setForm((f) => ({ ...f, ...change }));
  const { title, note, start, end, audience, pilots, slots } = form;
  const days = tidy(form.days, slots, start, end);
  const settings = { ...form, days };
  const validDates = !!start && !!end && start <= end;
  const windowDays = validDates ? daysBetween(start, end) : [];
  const offeredDays = windowDays.filter((d) => slotsOn(settings, d).length).length;

  // What an edit would do to answers already given.
  const losing = (schedule?.responses ?? []).filter(
    (r) =>
      JSON.stringify(offeredOnly(settings, r.availability)) !==
      JSON.stringify(offeredOnly(schedule ?? settings, r.availability)),
  );
  const answered = schedule?.respondents.length ?? 0;

  return (
    <form
      className={schedule ? "edit" : "card"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          losing.length &&
          !confirm(
            `This removes answers from ${losing.length} pilot${losing.length === 1 ? "" : "s"} (${losing
              .map((r) => r.name)
              .join(", ")}) for times the schedule will no longer offer. Save anyway?`,
          )
        ) {
          return;
        }
        const ok = await run(() => (schedule ? call("update", { id: schedule.id, ...settings }) : call("create", settings)));
        if (ok) onDone();
      }}
    >
      {schedule ? <h4>Edit scheduler</h4> : <h2>New scheduler</h2>}
      <label>
        What's it for?
        <input required maxLength={MAX_TITLE} value={title} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label>
        Note for pilots (optional)
        <textarea maxLength={MAX_NOTE} value={note} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <div className="row">
        <label>
          First day
          <input type="date" required value={start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label>
          Last day
          <input
            type="date"
            required
            min={start}
            max={start && addDays(start, MAX_WINDOW_DAYS - 1)}
            value={end}
            onChange={(e) => set({ end: e.target.value })}
          />
        </label>
      </div>

      <fieldset>
        <legend>Who can fill it out?</legend>
        <label className="check">
          <input type="radio" name="audience" checked={audience === "all"} onChange={() => set({ audience: "all" })} />
          Any pilot
        </label>
        <label className="check">
          <input
            type="radio"
            name="audience"
            checked={audience === "selected"}
            onChange={() => set({ audience: "selected" })}
          />
          Only pilots I pick
        </label>
        {audience === "selected" && (
          <>
            <PilotPicker
              roster={roster}
              invited={schedule?.invitees ?? []}
              value={pilots}
              onChange={(p) => set({ pilots: p })}
            />
            <p className="muted">
              Pilots you don't pick won't see it. Removing a pilot stops counting their answers; adding them back
              restores their answers to times still offered.
            </p>
          </>
        )}
      </fieldset>

      <SlotEditor slots={slots} onChange={(s) => set({ slots: s })} />

      <fieldset>
        <legend>
          Days offered ({offeredDays} of {windowDays.length})
        </legend>
        {validDates ? (
          <DayEditor start={start} end={end} slots={slots} days={days} onChange={(d) => set({ days: d })} />
        ) : (
          <p className="muted">Choose the first and last day first.</p>
        )}
      </fieldset>

      {schedule && answered > 0 && (
        <p className="muted">
          {answered} pilot{answered === 1 ? " has" : "s have"} already answered. If you change the title, note, dates or
          times, they'll see that it changed since they saved.
        </p>
      )}
      <div className="row">
        <button
          type="submit"
          className="primary"
          disabled={busy || !offeredDays || (audience === "selected" && !pilots.length)}
        >
          {busy ? "Saving…" : schedule ? "Save changes" : "Create scheduler"}
        </button>
        <button type="button" onClick={onDone}>
          {schedule ? "Cancel" : "Close"}
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
    </form>
  );
}

/** The times offered on each day: one or more, each with a name and optional hours. */
function SlotEditor({ slots, onChange }: { slots: TimeSlot[]; onChange: (slots: TimeSlot[]) => void }) {
  const change = (id: string, edit: Partial<TimeSlot>) => onChange(slots.map((s) => (s.id === id ? { ...s, ...edit } : s)));
  const same = (preset: TimeSlot[]) => JSON.stringify(preset) === JSON.stringify(slots);
  return (
    <fieldset>
      <legend>Times offered each day</legend>
      <div className="row">
        <button type="button" aria-pressed={same(WHOLE_DAY)} onClick={() => onChange(WHOLE_DAY)}>
          The whole day
        </button>
        <button type="button" aria-pressed={same(THREE_PARTS)} onClick={() => onChange(THREE_PARTS)}>
          Morning, day and night
        </button>
      </div>
      <ol className="slots">
        {slots.map((slot) => (
          <li key={slot.id} className="row">
            <label>
              Name
              <input
                required
                maxLength={MAX_SLOT_LABEL}
                value={slot.label}
                onChange={(e) => change(slot.id, { label: e.target.value })}
              />
            </label>
            <label>
              From (optional)
              <input
                type="time"
                value={slot.start ?? ""}
                required={!!slot.end}
                onChange={(e) => change(slot.id, { start: e.target.value || null })}
              />
            </label>
            <label>
              To
              <input
                type="time"
                value={slot.end ?? ""}
                required={!!slot.start}
                min={slot.start ?? undefined}
                onChange={(e) => change(slot.id, { end: e.target.value || null })}
              />
            </label>
            {slots.length > 1 && (
              <button type="button" className="link" onClick={() => onChange(slots.filter((s) => s.id !== slot.id))}>
                Remove<span className="sr-only"> {slot.label}</span>
              </button>
            )}
          </li>
        ))}
      </ol>
      {slots.length < MAX_SLOTS && (
        <button
          type="button"
          className="link"
          onClick={() => onChange([...slots, { id: newSlotId(slots), label: "", start: null, end: null }])}
        >
          Add a time
        </button>
      )}
      <p className="muted">Times without hours, like the whole day, go in calendars as all-day events.</p>
    </fieldset>
  );
}

/** A calendar for leaving out whole days, or some times on particular days. */
function DayEditor({
  start,
  end,
  slots,
  days,
  onChange,
}: {
  start: string;
  end: string;
  slots: TimeSlot[];
  days: DayOverrides;
  onChange: (days: DayOverrides) => void;
}) {
  const ids = slots.map((s) => s.id);
  const short = abbreviations(slots);
  const offered = (day: string) => days[day] ?? ids;
  const update = (day: string, only: string[]) => onChange(tidy({ ...days, [day]: only }, slots, start, end));
  const leaveOut = (match: (weekday: number) => boolean) => {
    const next = { ...days };
    for (const day of daysBetween(start, end)) if (match(new Date(`${day}T00:00:00Z`).getUTCDay())) next[day] = [];
    onChange(tidy(next, slots, start, end));
  };

  return (
    <>
      <p className="muted">
        Press a day to leave it out or put it back.
        {slots.length > 1 && " Press a time on a day to offer or remove just that time."}
      </p>
      <div className="row">
        <button type="button" className="link" onClick={() => leaveOut((d) => d === 0 || d === 6)}>
          Leave out weekends
        </button>
        <button type="button" className="link" onClick={() => leaveOut((d) => d > 0 && d < 6)}>
          Leave out weekdays
        </button>
      </div>
      <div className="months">
        {monthsBetween(start, end).map((month) => (
          <div key={month.key} className="month">
            <h4>{month.title}</h4>
            <div className="grid">
              {WEEKDAYS.map((name, i) => (
                <div key={name} className="weekday" style={{ gridColumn: i + 1 }}>
                  {name}
                </div>
              ))}
              {month.days.map((day, i) => {
                const inside = day >= start && day <= end;
                const on = inside ? offered(day) : [];
                return (
                  <div
                    key={day}
                    className={`day${inside ? "" : " outside"}${inside && !on.length ? " left-out" : ""}`}
                    style={i === 0 ? { gridColumnStart: month.blanks + 1 } : undefined}
                  >
                    {inside ? (
                      <button
                        type="button"
                        className="day-toggle"
                        aria-pressed={on.length > 0}
                        aria-label={`${formatDay(day)}: ${on.length ? "offered" : "left out"}`}
                        onClick={() => update(day, on.length ? [] : ids)}
                      >
                        {Number(day.slice(8))}
                      </button>
                    ) : (
                      <span>{Number(day.slice(8))}</span>
                    )}
                    {inside &&
                      slots.length > 1 &&
                      slots.map((slot) => {
                        const isOn = on.includes(slot.id);
                        return (
                          <button
                            key={slot.id}
                            type="button"
                            className={`slot${isOn ? " yes" : ""}`}
                            aria-pressed={isOn}
                            title={slot.label}
                            aria-label={`${formatDay(day)}, ${slot.label}: ${isOn ? "offered" : "not offered"}`}
                            onClick={() => update(day, isOn ? on.filter((id) => id !== slot.id) : [...on, slot.id])}
                          >
                            {short[slot.id]}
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
    </>
  );
}
