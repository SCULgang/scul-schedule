import { useState } from "react";
import type { Dashboard } from "../lib/api";
import { addDays, today } from "../lib/dates";

type Pilot = { id: number; name: string; lastMissionDate?: string | null };

/** Picks pilots. Shows those who flew in the last two years, until you search or show everyone. */
export function PilotPicker({
  roster,
  invited = [],
  value,
  onChange,
}: {
  roster: NonNullable<Dashboard["roster"]>;
  /** Already invited, so listed even if they've left the roster. */
  invited?: Pilot[];
  value: number[];
  onChange: (value: number[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [everyone, setEveryone] = useState(false);
  const all: Pilot[] = [...roster, ...invited.filter((p) => !roster.some((r) => r.id === p.id))];
  const recent = addDays(today(), -730);
  const query = search.trim().toLowerCase();
  const shown = all.filter((p) =>
    query
      ? p.name.toLowerCase().includes(query)
      : everyone || value.includes(p.id) || (p.lastMissionDate ?? "") >= recent,
  );
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);

  return (
    <fieldset>
      <legend>Pilots who can fill it out ({value.length} picked)</legend>
      <div className="row">
        <label>
          Find a pilot
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
          Include pilots who haven't flown in two years
        </label>
      </div>
      <div className="row">
        <button
          type="button"
          className="link"
          onClick={() => onChange([...new Set([...value, ...shown.map((p) => p.id)])])}
        >
          Pick all {shown.length} shown
        </button>
        <button type="button" className="link" onClick={() => onChange([])}>
          Clear
        </button>
      </div>
      <div className="pilots">
        {shown.map((p) => (
          <label key={p.id} className="check">
            <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
            {p.name}
          </label>
        ))}
        {!shown.length && <p className="muted">No pilots found.</p>}
      </div>
    </fieldset>
  );
}
