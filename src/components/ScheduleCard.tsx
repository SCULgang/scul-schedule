import { useEffect, useRef, useState } from "react";
import type { Availability, Option } from "../lib/api";
import type { Call } from "../App";
import { type Dashboard, MAX_COMMENT, type Schedule } from "../lib/api";
import { clashes, offeredOnly, previousAnswers } from "../lib/best";
import { downloadIcs, googleCalendarLink } from "../lib/calendar";
import { findSlot, formatDay, slotName, when } from "../lib/dates";
import { shareLink } from "../lib/share";
import { AvailabilityPicker } from "./AvailabilityPicker";
import { Caution, DeleteButton, ManageControls } from "./ManageControls";
import { Notice, useAction } from "./ui";

/** Whether two sets of answers are the same, whatever order they're in. */
const sameAnswers = (a: Availability, b: Availability) => {
  const flat = (v: Availability) =>
    Object.entries(v)
      .flatMap(([day, answers]) => Object.entries(answers).map(([slot, answer]) => `${day}/${slot}=${answer}`))
      .sort()
      .join();
  return flat(a) === flat(b);
};

/** Whether two lists of stars are the same, whatever order they're in. */
const sameStars = (a: Option[], b: Option[]) => {
  const flat = (v: Option[]) => v.map((o) => `${o.day}/${o.slot}`).sort().join();
  return flat(a) === flat(b);
};

/** Where you stand with a schedule, for its badge and colour. */
function standing(schedule: Schedule, unsaved: boolean) {
  if (!schedule.invited) return { key: "not-taking-part", label: "You're not taking part" };
  if (schedule.status !== "open") return null;
  if (unsaved) return { key: "unsaved", label: "Not saved yet" };
  if (schedule.changedSinceSaved) return { key: "changed", label: "Changed since you saved" };
  if (Object.keys(schedule.mine).length) return { key: "filled", label: "✓ You've answered" };
  return { key: "todo", label: "Needs your answers" };
}

export function ScheduleCard({
  schedule,
  dashboard,
  call,
  focused = false,
}: {
  schedule: Schedule;
  dashboard: Dashboard;
  call: Call;
  /** Opened by a share link: starts open, and scrolls into view. */
  focused?: boolean;
}) {
  const { chosen, invitees, respondents } = schedule;
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focused) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    // Keyboard and screen reader users start here too, not at the top of the page.
    ref.current?.querySelector("summary")?.focus({ preventScroll: true });
  }, [focused]);
  const waiting = invitees?.filter((p) => !p.responded) ?? [];
  const active = schedule.status === "open" || schedule.status === "scheduled";
  // Answers changed here, or filled in from another launch window, but not saved.
  const [unsaved, setUnsaved] = useState(false);
  const badge = standing(schedule, unsaved);
  return (
    // The share button sits beside the summary, not in it: a summary is a button, and one
    // inside it is lost to screen readers.
    <div className="card-shell">
      <ShareButton id={schedule.id} title={schedule.title} />
      {/* Starts closed, unless a share link opened it: the badges say which need you. */}
      <details
        ref={ref}
        open={focused || undefined}
        className={`card${badge ? ` ${badge.key}` : ""}${focused ? " focused" : ""}`}
      >
        <summary>
          <h3>{schedule.title}</h3>
          <span className="muted">
            {schedule.status === "cancelled"
              ? "Cancelled"
              : chosen
                ? `${formatDay(chosen.day)}, ${findSlot(schedule, chosen.slot).label.toLowerCase()}`
                : `${formatDay(schedule.start)} – ${formatDay(schedule.end)}`}
          </span>
          {badge && <span className={`badge ${badge.key}`}>{badge.label}</span>}
        </summary>
        <p className="muted">
          Created by {schedule.createdBy.id === dashboard.me.id ? "you" : schedule.createdBy.name}
          {schedule.editedAt && <>, last changed {when(schedule.editedAt)}</>}.{" "}
          {schedule.audience === "all" ? "Any pilot can fill it out." : `${invitees?.length ?? 0} pilot${invitees?.length === 1 ? "" : "s"} can fill it out.`}
        </p>
        {schedule.note && <p className="note">{schedule.note}</p>}

        {schedule.status === "scheduled" && chosen && (
          <div className="picked">
            <strong>
              {formatDay(chosen.day)} · {slotName(findSlot(schedule, chosen.slot))}
            </strong>
            {clashes(schedule, chosen, dashboard.schedules).length > 0 && (
              <> <Caution titles={clashes(schedule, chosen, dashboard.schedules)} /></>
            )}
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
            {invitees ? `${respondents.length} of ${invitees.length} responded.` : `${respondents.length} responded.`}
          </strong>{" "}
          {respondents.length > 0 && <>Responded: {respondents.map((p) => p.name).join(", ")}. </>}
          {active && waiting.length > 0 && (
            <span className="muted">Waiting on: {waiting.map((p) => p.name).join(", ")}.</span>
          )}
        </p>

        {schedule.status === "open" && schedule.invited && (
          <MyAvailability schedule={schedule} all={dashboard.schedules} call={call} onUnsaved={setUnsaved} />
        )}
        {!schedule.invited && schedule.canManage && (
          <p className="muted">You manage this launch window but aren't one of the pilots filling it out.</p>
        )}
        {schedule.canManage && active && <ManageControls schedule={schedule} roster={dashboard.roster} all={dashboard.schedules} call={call} />}
        {schedule.canManage && !active && (
          <div className="row">
            <DeleteButton schedule={schedule} call={call} />
          </div>
        )}
      </details>
    </div>
  );
}

function MyAvailability({
  schedule,
  all,
  call,
  onUnsaved,
}: {
  schedule: Schedule;
  all: Schedule[];
  call: Call;
  onUnsaved: (unsaved: boolean) => void;
}) {
  const answered = Object.keys(schedule.mine).length > 0;
  const [prefill, setPrefill] = useState(() => (answered ? null : previousAnswers(schedule, all)));
  const [edited, setValue] = useState(prefill?.availability ?? schedule.mine);
  // The schedule may have been edited since: drop answers to times it no longer offers.
  const value = offeredOnly(schedule, edited);
  // An API from before stars sends none. Never filled in from another launch window.
  const savedStars = schedule.myStars ?? [];
  const [starChoice, setStars] = useState(savedStars);
  // Only stars on times still answered yes or maybe: changing one to no or blank takes its star.
  const stars = starChoice.filter((o) => {
    const answer = value[o.day]?.[o.slot];
    return answer === "yes" || answer === "maybe";
  });
  const [saved, setSaved] = useState(false);
  const [saves, setSaves] = useState(0);
  // An API from before comments sends none: treat that as no comment, so the site can go live
  // before the API does.
  const savedComment = schedule.myComment ?? "";
  // Never filled in from another launch window: a comment is about this one.
  const [comment, setComment] = useState(savedComment);
  const { busy, error, run } = useAction();
  const empty = !Object.keys(value).length && !comment.trim();
  const canSave = answered || !empty || !!schedule.savedAt;
  // The server trims comments, so spaces at either end aren't a change.
  const unsaved =
    !sameAnswers(value, schedule.mine) || !sameStars(stars, savedStars) || comment.trim() !== savedComment;
  const saveLabel = answered || schedule.savedAt ? "Update my availability" : "Save my availability";

  useEffect(() => {
    onUnsaved(unsaved);
    if (!unsaved) return;
    // Asks before leaving the page with answers that aren't saved.
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [unsaved, onUnsaved]);

  return (
    <section>
      <h4>When can you make it?</h4>
      {schedule.changedSinceSaved && schedule.editedAt && (
        <Notice>
          This launch window was changed on {when(schedule.editedAt)}
          {!schedule.savedAt
            ? ", after you answered"
            : when(schedule.savedAt) === when(schedule.editedAt)
              ? ", just after you last saved"
              : `, after you last saved on ${when(schedule.savedAt)}`}
          . Check your answers, then save again.
        </Notice>
      )}
      {prefill && (
        <Notice warning>
          <strong>Not saved yet.</strong> These are filled in from your answers to “{prefill.from}”, so you don't
          have to start over. Check them, then press “{saveLabel}”. Nobody sees them until you do.
        </Notice>
      )}
      <AvailabilityPicker
        schedule={schedule}
        value={value}
        disabled={busy}
        saves={saves}
        onChange={(next) => {
          setValue(next);
          setSaved(false);
        }}
        stars={stars}
        all={all}
        onStarsChange={(next) => {
          setStars(next);
          setSaved(false);
        }}
      />
      <label className="comment">
        Comment for the organizers (optional)
        <textarea
          maxLength={MAX_COMMENT}
          placeholder="e.g. I can only stay until 21:00, or I'm bringing two guests."
          value={comment}
          // Read-only, not disabled, while saving: it keeps focus, and nothing typed is lost when
          // the save finishes.
          readOnly={busy}
          aria-describedby={`${schedule.id}-comment-hint`}
          onChange={(e) => {
            setComment(e.target.value);
            setSaved(false);
          }}
        />
        <span id={`${schedule.id}-comment-hint`} className="muted">
          Only the launch window's creator and admins see it. It's saved with your availability.
        </span>
      </label>
      <div className="row">
        <button
          type="button"
          className="primary"
          // Not `disabled`, which would drop keyboard focus while saving.
          aria-disabled={busy || !canSave}
          onClick={async () => {
            if (busy || !canSave) return;
            const sent = { id: schedule.id, availability: value, comment: comment.trim(), stars };
            if (!(await run(() => call("submit", sent)))) return;
            // Shows the comment as saved, trimmed, unless it was changed meanwhile.
            setComment((now) => (now === comment ? sent.comment : now));
            setPrefill(null);
            setSaved(true);
            setSaves((n) => n + 1);
          }}
        >
          {busy ? "Saving…" : saveLabel}
        </button>
        <span role="status" className="muted">
          {unsaved
            ? "Not saved yet."
            : saved && (empty ? "Your response was removed." : "Saved. You can change it until a date is picked.")}
        </span>
      </div>
      {error && <Notice error>{error}</Notice>}
    </section>
  );
}

/**
 * Copies a link that opens this launch window, after signing in if need be. It's placed over the
 * card's top corner, so it's there even when the card is closed.
 */
function ShareButton({ id, title }: { id: string; title: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const link = shareLink(id);
  useEffect(() => {
    if (copied !== "yes") return;
    const t = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      // Missing outside https and localhost, so it can't simply be called.
      if (!navigator.clipboard) throw new Error("No clipboard");
      await navigator.clipboard.writeText(link);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div className="share">
      <button type="button" className={copied === "yes" ? "copied" : ""} onClick={() => void copy()}>
        <span aria-hidden="true">{copied === "yes" ? "✓" : "🔗"}</span>
        <span className="share-text"> {copied === "yes" ? "Link copied" : "Copy share link"}</span>
        {/* It comes before the card's title, so say which card it's for. */}
        <span className="sr-only"> for {title}</span>
      </button>
      {/* Without clipboard access, show the link to copy by hand, until it loses focus. */}
      {copied === "failed" && (
        <input
          readOnly
          aria-label="Share link: copy it by hand"
          value={link}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setCopied(null)}
          autoFocus
        />
      )}
      <span role="status" className="sr-only">
        {copied === "yes" ? "Share link copied" : ""}
      </span>
    </div>
  );
}
