import { useState } from "react";
import type { Call } from "../App";
import { type Dashboard, MAX_NOTE, MAX_TITLE, MAX_WINDOW_DAYS } from "../lib/api";
import { addDays, today } from "../lib/dates";
import { PilotPicker } from "./PilotPicker";
import { Notice, useAction } from "./ui";

export function NewSchedule({ roster, call }: { roster: NonNullable<Dashboard["roster"]>; call: Call }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [start, setStart] = useState(() => addDays(today(), 1));
  const [end, setEnd] = useState(() => addDays(today(), 21));
  const [pilots, setPilots] = useState<number[]>([]);
  const { busy, error, run } = useAction();

  if (!open) {
    return (
      <button type="button" className="primary" onClick={() => setOpen(true)}>
        New schedule
      </button>
    );
  }
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await run(() => call("create", { title, note, start, end, pilots })))) return;
        setOpen(false);
        setTitle("");
        setNote("");
        setPilots([]);
      }}
    >
      <h2>New schedule</h2>
      <label>
        What's it for?
        <input required maxLength={MAX_TITLE} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Note for pilots (optional)
        <textarea maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="row">
        <label>
          First day
          <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label>
          Last day
          <input
            type="date"
            required
            min={start}
            max={start && addDays(start, MAX_WINDOW_DAYS - 1)}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      <PilotPicker roster={roster} value={pilots} onChange={setPilots} />
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !pilots.length}>
          {busy ? "Creating…" : "Create schedule"}
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
    </form>
  );
}
