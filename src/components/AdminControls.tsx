import { useState } from "react";
import type { Call } from "../App";
import { type Dashboard, type Schedule, SLOTS, type Slot } from "../lib/api";
import { bestTimes, type Candidate, tally } from "../lib/best";
import { formatDay, SLOT_LABEL, slotHours } from "../lib/dates";
import { PilotPicker } from "./PilotPicker";
import { Notice, useAction } from "./ui";

export function AdminControls({
  schedule,
  roster,
  call,
}: {
  schedule: Schedule;
  roster: NonNullable<Dashboard["roster"]>;
  call: Call;
}) {
  const { id, chosen } = schedule;
  const responses = schedule.responses ?? [];
  const [day, setDay] = useState(schedule.start);
  const [slot, setSlot] = useState<Slot>("night");
  const { busy, error, run } = useAction();

  const pick = (c: { day: string; slot: Slot }) => run(() => call("pick", { id, day: c.day, slot: c.slot }));
  const isChosen = (c: Candidate) => chosen?.day === c.day && chosen.slot === c.slot;
  const best = bestTimes(schedule);

  return (
    <section className="admin">
      <h4>Admin: times most respondents can make</h4>
      <p className="muted">
        Times that more than half of the pilots who responded ({responses.length} so far) marked yes or maybe. Not
        everyone has to be free. Picking a date stops answers changing.
      </p>
      {best.length ? (
        <ul className="candidates">
          {best.map((c) => (
            <li key={`${c.day}-${c.slot}`} className={isChosen(c) ? "chosen" : ""}>
              <Who candidate={c} total={responses.length} />
              <button type="button" disabled={busy || isChosen(c)} onClick={() => pick(c)}>
                {isChosen(c) ? "Picked" : "Pick this date"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>{responses.length ? "No time works for more than half of them yet." : "Nobody has responded yet."}</p>
      )}

      <details>
        <summary>Pick a different time</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void pick({ day, slot });
          }}
        >
          <div className="row">
            <label>
              Date
              <input
                type="date"
                required
                min={schedule.start}
                max={schedule.end}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            </label>
            <label>
              Time
              <select value={slot} onChange={(e) => setSlot(e.target.value as Slot)}>
                {SLOTS.map((s) => (
                  <option key={s} value={s}>
                    {SLOT_LABEL[s]} ({slotHours(s)})
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy}>
              Pick this date
            </button>
          </div>
          {day && <Who candidate={tally(responses, day, slot)} total={responses.length} />}
        </form>
      </details>

      {schedule.status === "open" && <Invitees schedule={schedule} roster={roster} call={call} />}

      <div className="row">
        {schedule.status === "scheduled" && (
          <>
            <button type="button" disabled={busy} onClick={() => run(() => call("finish", { id, status: "done" }))}>
              Mark done
            </button>
            <button type="button" disabled={busy} onClick={() => run(() => call("reopen", { id }))}>
              Undo date and reopen
            </button>
          </>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (confirm(`Cancel “${schedule.title}”? This can't be undone.`)) {
              void run(() => call("finish", { id, status: "cancelled" }));
            }
          }}
        >
          Cancel schedule
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
    </section>
  );
}

/** A time, how many can make it, and who. */
function Who({ candidate: c, total }: { candidate: Candidate; total: number }) {
  const available = c.yes.length + c.maybe.length;
  return (
    <div>
      <strong>
        {formatDay(c.day)} · {SLOT_LABEL[c.slot]}
      </strong>{" "}
      {total > 0 && (
        <span>
          {available} of {total} ({Math.round((available / total) * 100)}%)
        </span>
      )}
      {c.yes.length > 0 && <div className="yes-text">✓ Yes: {c.yes.join(", ")}</div>}
      {c.maybe.length > 0 && <div className="maybe-text">? Maybe: {c.maybe.join(", ")}</div>}
      {c.unavailable.length > 0 && <div className="muted">Not available: {c.unavailable.join(", ")}</div>}
    </div>
  );
}

function Invitees({
  schedule,
  roster,
  call,
}: {
  schedule: Schedule;
  roster: NonNullable<Dashboard["roster"]>;
  call: Call;
}) {
  const [pilots, setPilots] = useState(() => schedule.invitees.map((p) => p.id));
  const { busy, error, run } = useAction();
  return (
    <details>
      <summary>Change who can fill it out</summary>
      <PilotPicker roster={roster} invited={schedule.invitees} value={pilots} onChange={setPilots} />
      <p className="muted">
        Removing a pilot hides this schedule from them and stops counting their answers. Adding them back restores
        their answers.
      </p>
      <button
        type="button"
        disabled={busy || !pilots.length}
        onClick={() => run(() => call("setInvitees", { id: schedule.id, pilots }))}
      >
        Save pilots
      </button>
      {error && <Notice error>{error}</Notice>}
    </details>
  );
}
