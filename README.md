# SCUL Launch Window

Finds a time for SCUL rides, meetings and other events, at
[schedule.scul.org](https://schedule.scul.org). Each one is a **launch window**: a range of days
and the times offered on them, which pilots say they can or can't make.

Only scul.org's **Administrator**, **Operator**, **Pilot** and **Cadet** groups can use it; other
groups, like Public and Xray, can't sign in. A box beside the launch windows (above them on
phones) has your name, Logout, and links to scul.org, your profile there, Mission Control, the
BBS and HAL. Times are shown in 24-hour form.

- **Pilots** (any of those groups, Cadets included) sign in with scul.org, see the open launch
  windows they can fill out, and mark each time offered yes, maybe or no. Pressing a date moves
  every time on that day along together. Each time keeps its row on every day, so on a day that
  offers only some times, the others leave a gap. A quick-fill panel above the calendar works on
  **every day**, or only **weekdays** or **weekends** (which it highlights):
  - toggles fill in yes or no for everything, or yes for every one of a time (every morning,
    say), and pressing one again takes those answers away. Clear empties those days, after asking.
  - a **template**: answers for each time that apply to all those days at once, with an Undo.

  Dates in the window are outlined; days outside it are faint. Pilots can also leave an optional
  **comment** for the launch window's creator and admins, saved and edited along with their
  answers. A comment on its own, without answers, doesn't count as answering.

  Pilots can also **star** up to three times they'd like best: pressing **Star favourites** makes
  pressing a time star it, or take its star away, instead of changing its answer. Starring a
  blank or no makes it yes, and changing a starred time to no or blank takes its star. Stars are
  saved with the answers, and only managers see them.

  A ⚠ beside a date warns that a time it offers overlaps the time picked for another launch
  window they're taking part in; hovering or focusing it names that launch window and its time.

  A tab on the side of each calendar row clears that week, and pressing it again puts the
  answers back.
  A launch window they haven't answered yet starts filled in from their answers to the newest
  other launch window with answers for the same days and times. Times are matched by their hours,
  not by their place in the list: a time takes the answer to the same hours or, failing that, to
  the shortest earlier time it fits inside (yes to 07:00–12:00 is yes to 08:00–10:00, but not the
  other way round). Times without hours match by name. That's only a starting
  point: it isn't saved, and nobody sees it, until they press save. The launch window is marked
  "Not saved yet" (as is any with changes that aren't saved), and the browser asks before leaving
  the page.
- Launch windows start collapsed, with a badge saying whether they still need answers, have been
  answered, have unsaved changes, or changed since you last saved. Once a picked time has ended
  (in SCUL's time zone), the launch window moves to the collapsed **Past launch windows**
  section, along with ones marked done or cancelled.
- **Share links:** every launch window has a **Copy share link** button in its header. The link
  (`/?window=<id>`) opens that launch window, after signing in with scul.org if need be. Pilots
  who can't see it, because they weren't picked to fill it out, are told so.
- **Creators**, anyone in the Administrator, Operator or Pilot group (not Cadets), create
  launch windows and choose:
  - its name, and when the window opens and closes.
  - who can fill it out: **any pilot** (the default), or only the pilots they pick, listed by when
    they last flew. Pilots who aren't picked don't see it.
  - the times offered each day: start from a quick-start preset, **all day** (the default) or
    morning/day/night, then rename, add (up to 8) or remove times, each with optional hours. A
    time that ends earlier in the day than it starts, like 22:00–04:00, can be marked
    **overnight**: it ends the next day.
  - days to leave out, or days that offer only some of the times. Weekdays and Weekends toggles
    leave out or put back all of either at once.
- **Managers**, a launch window's creator and every admin (scul.org's **Administrator** group),
  can edit any of that while it's open, see who answered what, pick an option, and cancel or
  **delete** it. Deleting works in any status and removes everyone's answers for good, after a
  confirmation. Admins see every launch window; ones they can't fill out are marked "You're not
  taking part". When an edit changes the name, note, dates or times, pilots who had already
  answered are told it changed since they saved, and answers to times no longer offered are
  removed.

Managers see every option (a day and time) that **more than half of the pilots who responded**
can make, and who those pilots are, then pick one, after a confirmation. Among options as many
can make, the most starred come first, and each shows who starred it. An option, or a picked
time, that overlaps the time picked for another launch window gets a ⚠, which names that launch
window when hovered or focused, and picking it says so too. All of this is in a
**Manage** section that starts collapsed. Options are grouped by day, best day first,
each collapsed to one line until opened. Below them, managers see pilots' comments, newest first. Comments follow the same
rules as answers: only invited pilots' count. They can also pick an option that isn't on
that list. Times without hours go into calendars as all-day events; overnight times end the next
morning.

Yes and maybe both count as available, and are listed separately. Blank counts as unavailable.
Other pilots see how many people can make a time, but only managers see who.

## How it works

| Part | Where |
|---|---|
| Website (React), on GitHub Pages | `src/` |
| API, with all the rules; doesn't know where it's hosted | `supabase/functions/_shared/scheduler/` |
| Supabase hosting for the API | `supabase/functions/api/index.ts` |
| Tables | `schema.sql`, plus `mysql.sql` for MySQL, next to the API |

The website only knows the API's address. It has no Supabase client or key, and the tables are
closed to Supabase's public roles.

### Signing in

1. The site sends the pilot to `scul.org/graphql/sso?app=schedule&state=…`.
2. scul.org has them log in if needed, then sends them to `schedule.scul.org/auth/callback` (a
   copy of the site's page) with a signed, 60-second assertion and the same `state`.
3. The site checks `state`. If it's wrong, the site only asks the API to use the assertion up.
4. Otherwise, the API checks the signature, uses the assertion up (refusing reused ones),
   refreshes pilots and admins from scul.org, and returns a 12-hour session token. The database
   only stores the token's hash.

`scul.org/graphql/whoami` isn't signed, so anyone could fake its answer to the API. The site only
uses it to end a session when a different pilot, or nobody, is logged in to scul.org. Changes to
pilots and admins on scul.org reach Launch Window the next time anyone signs in here.

### Logging out

Logging out ends the session here, then sends the pilot to
`scul.org/graphql/logout?app=schedule`. That logs them out of scul.org on every
device and sends them back. Launch Window sessions on their other devices end the next time the site
loads there, when it checks `whoami`.

## Development

```bash
npm ci
npm run dev:api   # the real API, on a temporary in-memory Postgres
npm run dev       # http://localhost:5173, in a second terminal
```

`npm run dev:api -- --demo` starts with some launch windows already answered, with stars, and one
picked time the others overlap. To run a second copy beside the first, set `DEV_API_PORT` and
`DEV_SITE` for the API, and `VITE_API_URL` and `--port` for `vite`.

Use "Sign in locally" with a pilot id: 1 is an Administrator, 2 an Operator, 3, 4 and 7 are in
the Pilot group, 5 and 6 are Cadets, who can't create launch windows, and 8 is in the Public group,
who can't sign in. This isn't in the built site.

`npm test` covers Postgres. To cover MySQL 5.7 too, as CI does:

```bash
docker run --rm -d -p 3307:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mysql:5.7
TEST_MYSQL_URL=mysql://root@127.0.0.1:3307/mysql npm test
```

## Setup

1. **scul.org:** `/graphql/whoami`, `/graphql/sso` and `/graphql/logout` need to be live, with
   `SSO_PRIVATE_KEY` set. The `schedule` app needs no registration. scul.org makes its own key
   pair and keeps the private half. You only need the public half here, as `sso.pub`:

   ```bash
   openssl pkey -in sso.key -pubout -out sso.pub   # on scul.org's server
   ```

   Never put the private key in this repository or Supabase.
2. **Database:** use a Supabase project. For now Launch Window runs in Fuzz's personal project
   (`mtrokykyfwxpgxivxfvb`), which other apps of Fuzz's share, so only Fuzz can change its
   secrets, function or tables. Sharing is safe: every table here starts with `scheduler_`, and
   the function is called `api`. Run **all** of
   `supabase/functions/_shared/scheduler/schema.sql` in its SQL editor. The last part adds newer
   columns to existing tables and closes the tables to the public, so don't skip it. Run it
   again whenever it changes, before deploying the API.
3. **API:** with the [Supabase CLI](https://supabase.com/docs/guides/cli):

   ```bash
   npx supabase login
   npx supabase secrets set --project-ref <ref> SSO_PUBLIC_KEY="$(tr '\n' ' ' < sso.pub)"
   npx supabase functions deploy api --project-ref <ref>
   ```

   The key goes in on one line, because on Windows a secret is cut off at its first line break.
   The function can read the key on one line.

   Supabase sets `SUPABASE_DB_URL` itself. Optional secrets: `ALLOWED_ORIGIN` (default
   `https://schedule.scul.org`), `SCUL_GRAPHQL_URL` (default `https://scul.org/graphql`) and
   `READ_ONLY`.
4. **GitHub:** in the repository's settings:
   - **Pages → Source:** GitHub Actions.
   - **Pages → Custom domain:** `schedule.scul.org`. The site must be at the root of its domain.
   - **Secrets and variables → Actions → Variables:** set `VITE_API_URL` to
     `https://<ref>.supabase.co/functions/v1/api`. In Fuzz's project, that's
     `https://mtrokykyfwxpgxivxfvb.supabase.co/functions/v1/api`.
5. **DNS:** add a `CNAME` record from `schedule` to `sculgang.github.io`. Once GitHub has
   issued the certificate, turn on **Enforce HTTPS**.
6. Run the **CI** workflow on `main`. It publishes the site if the tests pass.

After changing the API, deploy the function again. CI only publishes the website.

## Moving to sculdb

The rules and queries run unchanged on Postgres and MySQL 5.7, and CI tests both, along with
copying the data across. To keep it that way:

- Only `supabase/functions/api/index.ts` may depend on Supabase.
- Queries can't use `RETURNING`, `ON CONFLICT`, CTEs, window functions or JSON columns. Don't
  rely on foreign keys or `CHECK` constraints either.
- Pilot ids are scul.org's own, so they don't change in the move.

**Before the move**

1. Create the tables: `schema.sql` down to `POSTGRES ONLY`, then `mysql.sql`.
2. Serve `handleRequest` from scul.org's server, with its own plain `Kysely` instance. It needs
   the unread request, and sends its own CORS headers.
3. Use the same `SSO_PUBLIC_KEY`.
4. Deploy it, but don't let anyone use it yet: the copy needs empty tables, and signing in adds
   pilots. Rehearse the copy on a scratch database first.

The steps specific to scul.org's server are kept privately.

**The move**

1. Stop changes on Supabase: `npx supabase secrets set --project-ref <ref> READ_ONLY=true`.
   Check that saving now fails, then wait 10 minutes for older function instances to stop.
2. Back up both databases, then copy the data:

   ```bash
   SOURCE_URL='postgres://…' TARGET_URL='mysql://…' npm run copy-data
   ```

   This reads Supabase at a single point in time. It stops if any target table has rows, and
   saves either everything or nothing. Sessions aren't copied, so pilots sign in again.
3. Set the `VITE_API_URL` repository variable to the new address, run the **CI** workflow, and
   check some launch windows.
4. Leave Supabase read-only as a fallback, then delete it once you're happy. Going back means
   restoring the old address and turning off `READ_ONLY`. Anything saved to sculdb in the
   meantime won't be in Supabase.

The website's code doesn't change.
