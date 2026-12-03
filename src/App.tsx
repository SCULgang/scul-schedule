import { useCallback, useEffect, useRef, useState } from "react";
import { ScheduleCard } from "./components/ScheduleCard";
import { ScheduleForm } from "./components/ScheduleForm";
import { Notice } from "./components/ui";
import { API_URL, type Dashboard, type Operations, RequestError, request } from "./lib/api";
import { hasPassed } from "./lib/dates";
import { clearToken, finishSignIn, loadToken, logOutOfScul, SCUL, startSignIn, whoami } from "./lib/auth";
import { forgetShared, sharedWindow } from "./lib/share";

/** Runs an operation, then reloads the dashboard. */
export type Call = <Op extends keyof Operations>(
  op: Op,
  args: Operations[Op]["args"],
) => Promise<Operations[Op]["result"]>;

export function App({ assertion, problem }: { assertion: string | null; problem: string | null }) {
  const [token, setToken] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(problem);

  const forget = useCallback(() => {
    clearToken();
    setToken(null);
    setDashboard(null);
  }, []);

  const start = useCallback(
    async (newAssertion: string | null) => {
      setLoading(true);
      try {
        // A new sign-in never falls back to an older session, which could be another pilot's.
        if (newAssertion) clearToken();
        const t = newAssertion ? await finishSignIn(newAssertion) : loadToken();
        if (!t) return;
        // Logged out of scul.org, or someone else logged in: this session isn't theirs.
        const scul = import.meta.env.DEV ? undefined : await whoami();
        const next = scul === null ? null : await request("dashboard", {}, t);
        if (!next || (scul && scul.id !== next.me.id)) {
          await request("signOut", {}, t).catch(() => {});
          forget();
          return;
        }
        setToken(t);
        setDashboard(next);
      } catch (e) {
        if (e instanceof RequestError && e.status === 401) forget();
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [forget],
  );

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start(assertion);
  }, [assertion, start]);

  const call: Call = async (op, args) => {
    if (!token) throw new Error("Please sign in.");
    try {
      const result = await request(op, args, token);
      setDashboard(await request("dashboard", {}, token));
      return result;
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) {
        forget();
        setError("Your sign-in expired. Please sign in again.");
      }
      throw e;
    }
  };

  const logOut = async () => {
    if (token) await request("signOut", {}, token).catch(() => {});
    forget();
    // Local sign-ins have no scul.org login to end.
    if (!import.meta.env.DEV) logOutOfScul();
  };

  return (
    <>
      <header>
        <a href={SCUL}>
          <img src="/scul-logo.svg" alt="SCUL home" width={180} height={61} />
        </a>
        <h1>Launch Window</h1>
      </header>
      <div className="layout">
        <aside className="side">
          {dashboard && (
            <div className="me">
              <h2>{dashboard.me.name}</h2>
              {dashboard.me.isAdmin && <span className="muted">Admin</span>}
              <button
                type="button"
                className="link"
                title="Logs you out of scul.org on every device"
                onClick={logOut}
              >
                Logout
              </button>
            </div>
          )}
          <nav aria-label="SCUL">
            <ul>
              <li>
                <a href={SCUL}>SCUL.org</a>
              </li>
              {dashboard && (
                <li>
                  <a href={`${SCUL}/pilots/${dashboard.me.id}`}>My profile</a>
                </li>
              )}
              <li>
                <a href={`${SCUL}/missioncontrol`}>Mission Control</a>
              </li>
              <li>
                <a href={`${SCUL}/bbs/`}>BBS</a>
              </li>
              <li>
                <a href={`${SCUL}/HAL/`}>HAL</a>
              </li>
            </ul>
          </nav>
        </aside>
        <main>
          {error && <Notice error>{error}</Notice>}
          {loading ? (
            <p role="status">Loading…</p>
          ) : dashboard ? (
            <Schedules key={dashboard.me.id} dashboard={dashboard} call={call} />
          ) : (
            <SignIn
              devSignIn={(a) => {
                setError(null);
                void start(a);
              }}
            />
          )}
        </main>
      </div>
    </>
  );
}

function SignIn({ devSignIn }: { devSignIn: (assertion: string) => void }) {
  const [pilot, setPilot] = useState("1");
  return (
    <section>
      <p>
        {sharedWindow()
          ? "Sign in to open the launch window that was shared with you."
          : "Sign in to see the launch windows you're invited to and say when you're free."}
      </p>
      <button type="button" className="primary" onClick={startSignIn}>
        Sign in with scul.org
      </button>
      {/* Left out of the built site. Only npm run dev:api answers /assertion. */}
      {import.meta.env.DEV && (
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await fetch(new URL(`/assertion?pilot=${pilot}`, API_URL));
            devSignIn(await res.text());
          }}
        >
          <label>
            Development pilot id
            <input value={pilot} onChange={(e) => setPilot(e.target.value)} />
          </label>
          <button type="submit">Sign in locally</button>
        </form>
      )}
    </section>
  );
}

function Schedules({ dashboard, call }: { dashboard: Dashboard; call: Call }) {
  const [creating, setCreating] = useState(false);
  // A shared link's launch window, opened once, now that the pilot is signed in.
  // Whether it's missing is settled against the first dashboard, so deleting it later doesn't say so.
  const [{ focus, missing }] = useState(() => {
    const id = sharedWindow();
    return { focus: id, missing: !!id && !dashboard.schedules.some((s) => s.id === id) };
  });
  useEffect(forgetShared, []);
  // A deleted launch window's card goes away, so say so where focus can land.
  const [deleted, setDeleted] = useState<{ title: string | undefined } | null>(null);
  const deletedRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => deletedRef.current?.focus(), [deleted]);
  const tracked: Call = async (op, args) => {
    const id = op === "delete" ? (args as { id: string }).id : null;
    const title = dashboard.schedules.find((s) => s.id === id)?.title;
    const result = await call(op, args);
    if (op === "delete") setDeleted({ title });
    return result;
  };
  const open = dashboard.schedules.filter((s) => s.status === "open");
  // Picked times that have ended join done and cancelled ones, out of the way.
  const now = new Date();
  const scheduled = dashboard.schedules.filter((s) => s.status === "scheduled" && !hasPassed(s, now));
  const past = dashboard.schedules.filter(
    (s) => s.status === "done" || s.status === "cancelled" || (s.status === "scheduled" && hasPassed(s, now)),
  );
  const cards = (list: Dashboard["schedules"]) =>
    list.map((s) => <ScheduleCard key={s.id} schedule={s} dashboard={dashboard} call={tracked} focused={s.id === focus} />);
  return (
    <>
      {deleted && (
        <p ref={deletedRef} role="status" tabIndex={-1} className="notice">
          {deleted.title ? `Deleted “${deleted.title}”.` : "Launch window deleted."}
        </p>
      )}
      {missing && (
        <Notice>
          The launch window in that link wasn't found. It may have been deleted, or you may not be one of the pilots
          picked to fill it out.
        </Notice>
      )}
      {dashboard.me.canCreate &&
        dashboard.roster &&
        (creating ? (
          <ScheduleForm roster={dashboard.roster} call={call} onDone={() => setCreating(false)} />
        ) : (
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            New launch window
          </button>
        ))}
      <section>
        <h2>Open launch windows</h2>
        {open.length ? cards(open) : <p className="muted">Nothing needs your availability right now.</p>}
      </section>
      {scheduled.length > 0 && (
        <section>
          <h2>Date picked</h2>
          {cards(scheduled)}
        </section>
      )}
      {past.length > 0 && (
        <details className="past" open={past.some((s) => s.id === focus) || undefined}>
          <summary>
            <h2>Past launch windows ({past.length})</h2>
          </summary>
          {cards(past)}
        </details>
      )}
    </>
  );
}
