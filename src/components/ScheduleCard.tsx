import { useState } from "react";
import type { Call } from "../App";
import type { Dashboard, Schedule } from "../lib/api";
import { previousAnswers } from "../lib/best";
import { downloadIcs, googleCalendarLink } from "../lib/calendar";
import { formatDay, SLOT_LABEL, slotHours } from "../lib/dates";
import { AdminControls } from "./AdminControls";
import { AvailabilityPicker } from "./AvailabilityPicker";
import { Notice, useAction } from "./ui";

export function ScheduleCard({
  schedule,
  dashboard,
  call,
}: {
  schedule: Schedule;
  dashboard: Dashboard;
  call: Call;
}) {
  const { chosen, invitees } = schedule;
  const responded = invitees.filter((p) => p.responded);
  const waiting = invitees.filter((p) => !p.responded);
  const active = schedule.status === "open" || schedule.status === "scheduled";
  return (
    <details className="card" open={active}>
      <summary>
        <h3>{schedule.title}</h3>
        <span className="muted">
          {schedule.status === "cancelled"
            ? "Cancelled"
            : chosen
              ? `${formatDay(chosen.day)}, ${SLOT_LABEL[chosen.slot].toLowerCase()}`
              : `${formatDay(schedule.start)} – ${formatDay(schedule.end)}`}
        </span>
      </summary>
      {schedule.note && <p className="note">{schedule.note}</p>}

      {schedule.status === "scheduled" && chosen && (
        <div className="picked">
          <strong>
            {formatDay(chosen.day)} · {SLOT_LABEL[chosen.slot]} ({slotHours(chosen.slot)})
          </strong>
          <div className="row">
            <a href={googleCalendarLink(schedule)} target="_blank" rel="noreferrer">
              Add to Google Calendar<span className="sr-only"> (opens in a new tab)</span>
            </a>
            <button type="button" className="link" onClick={() => downloadIcs(schedule)}>
              Download .ics
            </button>
          </div>
        </div>
      )}

      <p>
        <strong>
          {responded.length} of {invitees.length} responded.
        </strong>{" "}
        {responded.length > 0 && <>Responded: {responded.map((p) => p.name).join(", ")}. </>}
        {active && waiting.length > 0 && (
          <span className="muted">Waiting on: {waiting.map((p) => p.name).join(", ")}.</span>
        )}
      </p>

      {schedule.status === "open" && schedule.invited && (
        <MyAvailability schedule={schedule} all={dashboard.schedules} call={call} />
      )}
      {dashboard.roster && active && <AdminControls schedule={schedule} roster={dashboard.roster} call={call} />}
    </details>
  );
}

function MyAvailability({ schedule, all, call }: { schedule: Schedule; all: Schedule[]; call: Call }) {
  const answered = Object.keys(schedule.mine).length > 0;
  const [prefill, setPrefill] = useState(() => (answered ? null : previousAnswers(schedule, all)));
  const [value, setValue] = useState(prefill?.availability ?? schedule.mine);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const empty = !Object.keys(value).length;

  return (
    <section>
      <h4>When can you make it?</h4>
      {prefill && (
        <Notice>
          Filled in from your answers to “{prefill.from}”. Check them, then save. Nothing is saved until you do.
        </Notice>
      )}
      <AvailabilityPicker
        schedule={schedule}
        value={value}
        disabled={busy}
        onChange={(next) => {
          setValue(next);
          setSaved(false);
        }}
      />
      <div className="row">
        <button
          type="button"
          className="primary"
          // Not `disabled`, which would drop keyboard focus while saving.
          aria-disabled={busy || (!answered && empty)}
          onClick={async () => {
            if (busy || (!answered && empty)) return;
            if (!(await run(() => call("submit", { id: schedule.id, availability: value })))) return;
            setPrefill(null);
            setSaved(true);
          }}
        >
          {busy ? "Saving…" : answered ? "Update my availability" : "Save my availability"}
        </button>
        <span role="status" className="muted">
          {saved && (empty ? "Your response was removed." : "Saved. You can change it until a date is picked.")}
        </span>
      </div>
      {error && <Notice error>{error}</Notice>}
    </section>
  );
}
