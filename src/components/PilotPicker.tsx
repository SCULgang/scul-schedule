import { useState } from "react";
import { CREATOR_GROUPS, type Dashboard } from "../lib/api";
import { addDays, formatDay, today } from "../lib/dates";

type Pilot = { id: number; name: string; group?: string | null; lastMissionDate?: string | null };

/** scul.org's groups on the roster: the ones that can create schedules first, then the rest. */
function groupsIn(roster: Pilot[]) {
  const names = [...new Set(roster.map((p) => p.group).filter((g): g is string => !!g))];
  const rank = (g: string) => {
    const i = (CREATOR_GROUPS as readonly string[]).indexOf(g);
    return i < 0 ? CREATOR_GROUPS.length : i;
  };
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Most recently flown first, then those who never have; ties by name. */
export const byLastFlown = (a: Pilot, b: Pilot) =>
  (b.lastMissionDate ?? "").localeCompare(a.lastMissionDate ?? "") || a.name.localeCompare(b.name) || a.id - b.id;
const byName = (a: Pilot, b: Pilot) => a.name.localeCompare(b.name) || a.id - b.id;

/**
 * Picks pilots, one by one or a scul.org group at a time, listed by when they last flew. Shows
 * those who flew in the last two years, until you search or show everyone.
 */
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
  const [sort, setSort] = useState<"flown" | "name">("flown");
  const gone = invited.filter((p) => !roster.some((r) => r.id === p.id));
  const all: Pilot[] = [...roster, ...gone];
  const recent = addDays(today(), -730);
  const query = search.trim().toLowerCase();
  const shown = all
    .filter((p) =>
      query
        ? p.name.toLowerCase().includes(query)
        : everyone || value.includes(p.id) || (p.lastMissionDate ?? "") >= recent,
    )
    .sort(sort === "flown" ? byLastFlown : byName);
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const add = (ids: number[]) => onChange([...new Set([...value, ...ids])]);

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
        <label className="inline">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as "flown" | "name")}>
            <option value="flown">Last flown</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button type="button" className="link" onClick={() => add(shown.map((p) => p.id))}>
          Pick all {shown.length} shown
        </button>
        {groupsIn(roster).map((group) => {
          const members = roster.filter((p) => p.group === group);
          return (
            <button key={group} type="button" className="link" onClick={() => add(members.map((p) => p.id))}>
              Add every {group} ({members.length})
            </button>
          );
        })}
        <button type="button" className="link" onClick={() => onChange([])}>
          Clear
        </button>
      </div>
      <div className="pilots">
        {shown.map((p) => (
          <label key={p.id} className="check">
            <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
            <span>
              {p.name}
              <small className="muted">
                {gone.includes(p)
                  ? "no longer on the roster"
                  : [p.group, p.lastMissionDate ? `flew ${formatDay(p.lastMissionDate)}` : "never flown"]
                      .filter(Boolean)
                      .join(" · ")}
              </small>
            </span>
          </label>
        ))}
        {!shown.length && <p className="muted">No pilots found.</p>}
      </div>
    </fieldset>
  );
}
