import { useId, useState } from "react";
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
import { addDays, daysBetween, formatDay, monthsBetween, slotHours, today } from "../lib/dates";
import { abbreviations, spokenName, WEEKDAYS } from "./AvailabilityPicker";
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
              .join(", ")}) for times the launch window will no longer offer. Save anyway?`,
          )
        ) {
          return;
        }
        const ok = await run(() => (schedule ? call("update", { id: schedule.id, ...settings }) : call("create", settings)));
        if (ok) onDone();
      }}
    >
      {schedule ? <h4>Edit launch window</h4> : <h2>New launch window</h2>}
      <label>
        Launch window name
        <input
          required
          maxLength={MAX_TITLE}
          placeholder="e.g. Winter night ride, or Pilots' meeting"
          value={title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label>
        Note for pilots (optional)
        <textarea maxLength={MAX_NOTE} value={note} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <div className="row">
        <label>
          Window opens
          <input type="date" required value={start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label>
          Window closes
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
          <p className="muted">Choose when the window opens and closes first.</p>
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
          {busy ? "Saving…" : schedule ? "Save changes" : "Create launch window"}
        </button>
        <button type="button" onClick={onDone}>
          {schedule ? "Cancel" : "Close"}
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
    </form>
  );
}

const PRESETS = [
  { name: "All day", detail: "One time, no hours", slots: WHOLE_DAY },
  { name: "Morning · Day · Night", detail: THREE_PARTS.map(slotHours).join(" · "), slots: THREE_PARTS },
];

/** Whether a time's end is earlier in the day than its start, as an overnight time's is. */
const crossesMidnight = (slot: TimeSlot) => !!slot.start && !!slot.end && slot.end < slot.start;
/** A time that ends before it starts but isn't marked overnight, so can't be saved as it is. */
const overnightMissing = (slot: TimeSlot) => crossesMidnight(slot) && !slot.overnight;
const overnightProblem = (slot: TimeSlot) =>
  `${slot.label || "This time"} ends at ${slot.end}, before it starts at ${slot.start}. If it runs past midnight ` +
  `into the next day, tick “Runs overnight”. Otherwise, change the hours.`;
const ONLY_TIME = "A launch window needs at least one time";

/** The times offered on each day: a preset to start from, then every time can be edited. */
function SlotEditor({ slots, onChange }: { slots: TimeSlot[]; onChange: (slots: TimeSlot[]) => void }) {
  // Ties hints to their fields when more than one form is open.
  const uid = useId();
  const change = (id: string, edit: Partial<TimeSlot>) =>
    onChange(
      slots.map((s) => {
        if (s.id !== id) return s;
        const { overnight, ...next } = { ...s, ...edit };
        // Only a time that ends earlier in the day than it starts can be overnight.
        return overnight && crossesMidnight(next) ? { ...next, overnight } : next;
      }),
    );
  const current = PRESETS.find((p) => JSON.stringify(p.slots) === JSON.stringify(slots));
  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    if (preset === current) return;
    if (!current && !confirm(`Replace your ${slots.length === 1 ? "time" : `${slots.length} times`} with "${preset.name}"?`)) {
      return;
    }
    onChange(preset.slots);
  };
  return (
    <fieldset className="times">
      <legend>Times offered each day</legend>
      <p className="step">Quick start</p>
      <div className="presets">
        {PRESETS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            className="preset"
            aria-pressed={preset === current}
            onClick={() => applyPreset(preset)}
          >
            <strong>{preset.name}</strong>
            <span>{preset.detail}</span>
          </button>
        ))}
      </div>

      <p className="step">
        Your times <span className={`badge ${current ? "filled" : "changed"}`}>{current ? current.name : "Custom"}</span>
      </p>
      <p className="muted">
        Edit anything below: rename a time, give it hours, or add up to {MAX_SLOTS}. Times without hours go in calendars
        as all-day events.
      </p>
      <div className="slot-table">
        <div className="slot-head" aria-hidden="true">
          <span>Name</span>
          <span>From (optional)</span>
          <span>To</span>
        </div>
        <ol className="slots">
          {slots.map((slot, i) => (
            <li key={slot.id}>
              <label className="slot-name">
                <span className="field-label">Name</span>
                <input
                  required
                  maxLength={MAX_SLOT_LABEL}
                  placeholder={`Time ${i + 1}`}
                  value={slot.label}
                  onChange={(e) => change(slot.id, { label: e.target.value })}
                />
              </label>
              <label>
                <span className="field-label">From (optional)</span>
                <input
                  type="time"
                  value={slot.start ?? ""}
                  required={!!slot.end}
                  onChange={(e) => change(slot.id, { start: e.target.value || null })}
                />
              </label>
              <label>
                <span className="field-label">To</span>
                <input
                  type="time"
                  value={slot.end ?? ""}
                  required={!!slot.start}
                  // Not min: the browser's "must be later" wouldn't mention overnight times.
                  ref={(input) => input?.setCustomValidity(overnightMissing(slot) ? overnightProblem(slot) : "")}
                  aria-describedby={crossesMidnight(slot) ? `${uid}-overnight-${slot.id}` : undefined}
                  onChange={(e) => change(slot.id, { end: e.target.value || null })}
                />
              </label>
              {/* aria-disabled, not disabled, so keyboard users can still reach it and hear why. */}
              <button
                type="button"
                className="remove"
                aria-disabled={slots.length === 1}
                title={slots.length === 1 ? ONLY_TIME : `Remove ${slot.label || "this time"}`}
                aria-label={`Remove ${slot.label || `time ${i + 1}`}${slots.length === 1 ? `. ${ONLY_TIME}` : ""}`}
                onClick={() => slots.length > 1 && onChange(slots.filter((s) => s.id !== slot.id))}
              >
                ✕
              </button>
              {crossesMidnight(slot) && (
                <div className={`overnight${slot.overnight ? "" : " warn"}`}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!slot.overnight}
                      aria-describedby={`${uid}-overnight-${slot.id}`}
                      onChange={(e) => change(slot.id, { overnight: e.target.checked || undefined })}
                    />
                    Runs overnight, past midnight
                  </label>
                  <p id={`${uid}-overnight-${slot.id}`} className="hint">
                    {slot.overnight ? (
                      <>
                        On each day offered, this time starts at {slot.start} and ends at {slot.end} the next day.
                        Pilots see it as “{slotHours(slot)}”, and calendar events end the next day.
                      </>
                    ) : (
                      <>
                        <span aria-hidden="true">⚠ </span>
                        {overnightProblem(slot)}
                      </>
                    )}
                  </p>
                </div>
              )}
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="add"
          disabled={slots.length >= MAX_SLOTS}
          onClick={() => onChange([...slots, { id: newSlotId(slots), label: "", start: null, end: null }])}
        >
          + Add a time
        </button>
      </div>
    </fieldset>
  );
}

const DAY_GROUPS = [
  { name: "Weekdays", match: (weekday: number) => weekday > 0 && weekday < 6 },
  { name: "Weekends", match: (weekday: number) => weekday === 0 || weekday === 6 },
];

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
  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
  const groups = DAY_GROUPS.map((group) => {
    const inGroup = daysBetween(start, end).filter((day) => group.match(weekday(day)));
    const none = inGroup.every((day) => !offered(day).length);
    const all = inGroup.every((day) => offered(day).length === ids.length);
    return { ...group, inGroup, state: all ? "on" : none ? "off" : "some" } as const;
  }).filter((g) => g.inGroup.length);
  // A group with nothing offered comes back with every time; otherwise the whole group is left out.
  const toggle = (group: (typeof groups)[number]) => {
    const next = { ...days };
    for (const day of group.inGroup) next[day] = group.state === "off" ? ids : [];
    onChange(tidy(next, slots, start, end));
  };

  return (
    <>
      <div className="row day-toggles">
        {groups.map((group) => (
          <button
            key={group.name}
            type="button"
            className={`toggle ${group.state}`}
            aria-pressed={group.state === "on" ? true : group.state === "off" ? false : "mixed"}
            onClick={() => toggle(group)}
          >
            <span aria-hidden="true">{group.state === "on" ? "✓" : group.state === "off" ? "✕" : "–"}</span>{" "}
            {group.name}
          </button>
        ))}
      </div>
      <p className="muted">
        Press a day to leave it out or put it back.
        {slots.length > 1 && " Press a time on a day to offer or remove just that time."}
      </p>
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
                            aria-label={`${formatDay(day)}, ${spokenName(slot, short[slot.id])}: ${isOn ? "offered" : "not offered"}`}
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
