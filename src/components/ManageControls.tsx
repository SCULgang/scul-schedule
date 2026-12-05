import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Call } from "../App";
import { type Dashboard, type Schedule, slotsOn } from "../lib/api";
import { bestTimes, type Candidate, clashes, tally } from "../lib/best";
import { findSlot, formatDay, slotName, when } from "../lib/dates";
import { ScheduleForm } from "./ScheduleForm";
import { Notice, useAction } from "./ui";

/** For the schedule's creator and admins: pick an option, edit it, or close it. */
export function ManageControls({
  schedule,
  roster,
  all,
  call,
}: {
  schedule: Schedule;
  roster: Dashboard["roster"];
  /** Every launch window you can see, to warn about options that overlap their picked times. */
  all: Schedule[];
  call: Call;
}) {
  const { id, chosen } = schedule;
  const responses = schedule.responses ?? [];
  const [dayChoice, setDay] = useState(schedule.start);
  // An edit can move the dates, or change what a day offers.
  const day = dayChoice >= schedule.start && dayChoice <= schedule.end ? dayChoice : schedule.start;
  const offered = slotsOn(schedule, day);
  const [slotChoice, setSlot] = useState("");
  // An edit can remove the chosen time.
  const slot = offered.some((s) => s.id === slotChoice) ? slotChoice : offered[offered.length - 1]?.id;
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();

  const pick = (c: { day: string; slot: string }) => {
    const option = `${formatDay(c.day)} · ${slotName(findSlot(schedule, c.slot))}`;
    const overlaps = clashes(schedule, c, all);
    const warning = overlaps.length ? `

It overlaps the time picked for ${overlaps.map((t) => `“${t}”`).join(", ")}.` : "";
    if (confirm(`Pick ${option}? Pilots won't be able to change their answers after this.${warning}`)) {
      void run(() => call("pick", { id, day: c.day, slot: c.slot }));
    }
  };
  const isChosen = (c: Candidate) => chosen?.day === c.day && chosen.slot === c.slot;
  const best = bestTimes(schedule);

  return (
    // Collapsed at first, so the card leads with the pilot's own view.
    <details className="admin">
      <summary>
        <h4>Manage</h4>
      </summary>
      <div className="admin-body">
        <h4>Options most respondents can make</h4>
        <p className="muted">
          Options that more than half of the pilots who responded ({responses.length} so far) marked yes or maybe. Not
          everyone has to be free. Between options as many can make, the ones most starred as favourites come first.
          Picking an option stops answers changing.
        </p>
        {best.length ? (
          // Grouped by day, best day first, each collapsed to one line until opened.
          <div className="result-days">
            {byDay(best).map(({ day, options }) => {
              const top = options[0];
              const picked = options.some(isChosen);
              const available = top.yes.length + top.maybe.length;
              const stars = options.reduce((n, c) => n + c.starred.length, 0);
              const overlapping = options.some((c) => clashes(schedule, c, all).length);
              return (
                <ResultDay key={day} picked={picked}>
                  <summary>
                    <strong>{formatDay(day)}</strong>
                    <span className="muted">
                      {options.length} option{options.length === 1 ? "" : "s"} · best: {findSlot(schedule, top.slot).label},{" "}
                      {available} of {responses.length}
                    </span>
                    {stars > 0 && (
                      <span className="star-count" title={`Starred ${stars} time${stars === 1 ? "" : "s"}`}>
                        <span aria-hidden="true">★</span> {stars}
                        <span className="sr-only"> star{stars === 1 ? "" : "s"}</span>
                      </span>
                    )}
                    {overlapping && (
                      <Caution titles={[...new Set(options.flatMap((c) => clashes(schedule, c, all)))]} />
                    )}
                    {picked && <span className="badge filled">Picked</span>}
                  </summary>
                  <ul className="candidates">
                    {options.map((c) => (
                      <li key={c.slot} className={isChosen(c) ? "chosen" : ""}>
                        <Who schedule={schedule} candidate={c} total={responses.length} all={all} showDay={false} />
                        <button type="button" disabled={busy || isChosen(c)} onClick={() => pick(c)}>
                          {isChosen(c) ? "Picked" : "Pick this option"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </ResultDay>
              );
            })}
          </div>
        ) : (
          <p>{responses.length ? "No option works for more than half of them yet." : "Nobody has responded yet."}</p>
        )}

        <Comments comments={schedule.comments ?? []} />

        <details>
          <summary>Pick a different option</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (slot) pick({ day, slot });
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
                <select value={slot} onChange={(e) => setSlot(e.target.value)}>
                  {offered.map((s) => (
                    <option key={s.id} value={s.id}>
                      {slotName(s)}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy || !slot}>
                Pick this option
              </button>
            </div>
            {slot ? (
              <Who schedule={schedule} candidate={tally(responses, day, slot)} total={responses.length} all={all} />
            ) : (
              <p className="muted">This launch window leaves that day out.</p>
            )}
          </form>
        </details>

        {schedule.status === "open" &&
          roster &&
          (editing ? (
            <ScheduleForm schedule={schedule} roster={roster} call={call} onDone={() => setEditing(false)} />
          ) : (
            <div>
              <button type="button" onClick={() => setEditing(true)}>
                Edit launch window
              </button>
            </div>
          ))}

        <div className="row">
          {schedule.status === "scheduled" && (
            <>
              <button type="button" disabled={busy} onClick={() => run(() => call("finish", { id, status: "done" }))}>
                Mark done
              </button>
              <button type="button" disabled={busy} onClick={() => run(() => call("reopen", { id }))}>
                Undo pick and reopen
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
            Cancel launch window
          </button>
          <DeleteButton schedule={schedule} call={call} action={{ busy, run }} />
        </div>
        {error && <Notice error>{error}</Notice>}
      </div>
    </details>
  );
}

/**
 * For the schedule's creator and admins: deletes it for good, whatever its status. Pass the other
 * controls' action to share their busy flag and error, so a delete can't race a pick or cancel.
 */
export function DeleteButton({
  schedule,
  call,
  action,
}: {
  schedule: Schedule;
  call: Call;
  action?: Pick<ReturnType<typeof useAction>, "busy" | "run">;
}) {
  const own = useAction();
  const { busy, run } = action ?? own;
  const error = action ? null : own.error;
  // Says "Deleting…" only for a delete, not while another shared action runs.
  const [deleting, setDeleting] = useState(false);
  const answers = schedule.responses?.length ?? schedule.respondents.length;
  return (
    <>
      <button
        type="button"
        className="danger"
        disabled={busy}
        onClick={() => {
          const lost = answers ? ` and the answers from ${answers} pilot${answers === 1 ? "" : "s"}` : "";
          if (confirm(`Delete “${schedule.title}”${lost} for everyone? This can't be undone.`)) {
            setDeleting(true);
            void run(() => call("delete", { id: schedule.id })).finally(() => setDeleting(false));
          }
        }}
      >
        {deleting ? "Deleting…" : "Delete launch window"}
      </button>
      {error && <Notice error>{error}</Notice>}
    </>
  );
}

/** What pilots wrote for the creator and admins, newest first. */
function Comments({ comments }: { comments: NonNullable<Schedule["comments"]> }) {
  const newest = [...comments].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return (
    <div className="comments">
      <h4>Comments from pilots ({comments.length})</h4>
      {newest.length ? (
        <ul>
          {newest.map((c) => (
            <li key={c.id}>
              <div className="comment-head">
                <strong>{c.name}</strong> <span className="muted">{when(c.savedAt)}</span>
              </div>
              <p className="note">{c.comment}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No comments yet. Pilots can add one when they save their availability.</p>
      )}
    </div>
  );
}

/**
 * One day's options, collapsed until opened. It opens when one of them is picked, but otherwise
 * stays as the manager left it: picking another day doesn't close it.
 */
function ResultDay({ picked, children }: { picked: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (picked && ref.current) ref.current.open = true;
  }, [picked]);
  return (
    <details ref={ref} className={`result-day${picked ? " chosen" : ""}`}>
      {children}
    </details>
  );
}

/** Options grouped by day, keeping their order: each day comes where its best option did. */
function byDay(options: Candidate[]) {
  const days = new Map<string, Candidate[]>();
  for (const c of options) days.set(c.day, [...(days.get(c.day) ?? []), c]);
  return [...days].map(([day, options]) => ({ day, options }));
}

/** A time, how many can make it, and who. */
function Who({
  schedule,
  candidate: c,
  total,
  all,
  showDay = true,
}: {
  schedule: Schedule;
  candidate: Candidate;
  total: number;
  all: Schedule[];
  /** Off inside a day's group, which already names it. */
  showDay?: boolean;
}) {
  const available = c.yes.length + c.maybe.length;
  const overlaps = clashes(schedule, c, all);
  return (
    <div>
      <strong>
        {showDay && <>{formatDay(c.day)} · </>}
        {slotName(findSlot(schedule, c.slot))}
      </strong>{" "}
      {total > 0 && (
        <span>
          {available} of {total} ({Math.round((available / total) * 100)}%)
        </span>
      )}
      {overlaps.length > 0 && <Caution titles={overlaps} />}
      {c.starred.length > 0 && (
        <div className="star-text">
          <span aria-hidden="true">★</span> Starred by: {c.starred.join(", ")}
        </div>
      )}
      {c.yes.length > 0 && <div className="yes-text">✓ Yes: {c.yes.join(", ")}</div>}
      {c.maybe.length > 0 && <div className="maybe-text">? Maybe: {c.maybe.join(", ")}</div>}
      {c.unavailable.length > 0 && <div className="muted">Not available: {c.unavailable.join(", ")}</div>}
    </div>
  );
}

/**
 * A warning that an option overlaps the time picked for other launch windows, named when hovered
 * or focused, and read out by screen readers.
 */
export function Caution({ titles, text: given }: { titles?: string[]; text?: string }) {
  const text = given ?? `Overlaps the time picked for ${(titles ?? []).map((t) => `“${t}”`).join(", ")}`;
  return (
    // Focusable, so keyboard users can see the tooltip too.
    <span className="caution" tabIndex={0} title={text} aria-label={text} role="img">
      ⚠
    </span>
  );
}
