# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Pleiades is an internal company operating system deployed as a **single Cloudflare Worker**. One Hono API (`src/`) serves `/api/*` and also serves the built React SPA (`apps/web/dist`) as static assets with SPA fallback. Persistence is Cloudflare D1 (SQLite) via Drizzle ORM, plus R2, Vectorize, and Workers AI bindings.

The script, the database and every bucket are named `pleiades*`. It was
previously called GAnovaOS ("officeOS") and ran against `office-db` and the
`office-*` buckets; that rename and the storage cutover are both complete, so
an `office-*` name appearing anywhere now is a leftover, not a live resource.
`test/config.test.ts` enforces this — every D1 and R2 resource name must start
with the script name.

## Commands

```bash
npm run dev        # root: `wrangler dev` + `turbo run dev` (Vite) concurrently
npm run build      # turbo build across workspaces
npm run lint       # turbo lint (ESLint, web workspace only)
npm run format     # prettier over **/*.{ts,tsx,md} — see the tabs caveat below
npm run deploy     # builds the SPA, then wrangler deploy (manual; main also auto-deploys)
npm run db:backup  # Time Travel bookmark + full export into backups/ — before any remote migration

cd apps/web && npm run dev     # Vite only (port 5173, proxies /api -> 127.0.0.1:8788)
cd apps/web && npm run build   # tsc -b && vite build -> apps/web/dist
```

```bash
npm test          # vitest — see test/ (43 files, 934 tests)
npm run test:watch
```

The suite is in four layers, and the two snapshot files are the load-bearing part:

- `test/__snapshots__/routes.txt` — every registered route (`test/manifest.test.ts`).
  A router that stops being mounted still compiles, still deploys, and just 404s;
  nothing else notices.
- `test/__snapshots__/responses.txt` — every GET route fetched as a superadmin and
  reduced to status + response *shape*, never values (`test/smoke.test.ts`). It is
  deterministic across runs by construction, so a byte-identical diff before and
  after a refactor is proof that refactor changed no response anywhere in the API,
  including the routes nobody wrote a test for. **Regenerate it deliberately, in the
  same commit as the behaviour change, never to make a red build green.**
- `test/modules.test.ts` — one create→read→update→delete per module. This is what the
  response manifest cannot do: it proves the Drizzle column mapping matches the
  production DDL, since a wrong column in an INSERT is invisible to a read-only sweep.
- `test/appointments-rbac.test.ts` + `test/appointment-mail.test.ts` — the
  appointment model. Read the first before touching `collectGrantSources` in
  `rbac.ts` and the second before touching `canUseMailbox`. The load-bearing case in
  both is the **handover**: if reassigning `appointments.employee_id` ever stops
  moving access, grants and mail with it, appointment-level grants are pure overhead
  over per-user ones. `test/seed.sql` carries two logins with an `employee_id`
  (`u_dual`, `u_hold`) for these; every other fixture login has none, which is what
  keeps the pre-existing expectations in `rbac.test.ts` describing exactly the access
  they described before appointments became a grant source.
- `test/appointments-bruteforce.test.ts` — the same model over a randomly generated
  org (people holding zero to four posts, vacant and ended posts, grants drawn from
  the live catalogue), checking the server's answer against a union computed
  independently in the test, for every person, after every handover, toggle and
  vacating. The resolver's inputs multiply — two tables, an active flag, a nullable
  holder, the implication chain, the committee rule — and hand-written cases only
  cover the combinations somebody thought of. The seed is fixed and printed in every
  failure message: a flaky authorization test is worse than none, because the
  reasonable response to one is to stop believing it.
`resetDatabase()` replays the production DDL and then the fixture; `reseed()` loads
only the fixture, for a suite that needs a clean slate between cases rather than
once. The dump uses bare `CREATE TABLE`, so `resetDatabase` cannot run twice — and
`seed.sql` truncates everything the *routes* write as a side effect (`user_ownership`,
`audit_logs`, `universal_tasks`) as well as what it inserts, or a `DELETE FROM
users_logins` fails a foreign key the second time round.

- `test/config.test.ts`, `test/bindings.test.ts`, `test/schema-drift.test.ts` — contracts
  on `wrangler.jsonc` and `Env`. Miniflare gives tests an ephemeral local D1, so a wrong
  `database_name` or `bucket_name` cannot fail an ordinary test; it fails in production,
  once. `config.test.ts` asserts `services[0].service === name`, that `WORKER_ORIGIN`
  matches the script's own hostname, and that every D1/R2 resource name starts with the
  script name — so the config verifies its own naming.

The suite used to record two pre-existing defects; both are gone (October 2026). The
`/api/tech/tasks` routes read a `tasks` table production never had, and were deleted
with the declaration — department tasks are `universal_tasks`. `GET
/api/admin/users/my-team` was shadowed by `/users/:id` from the day it was written and
had no caller; it was deleted. `schema-drift.test.ts` now allows no gap at all.

- `test/hardening.test.ts` — the October 2026 security pass (SECURITY.md), one block per
  finding, written as the attack it stops. It fails with those fixes reverted.

`npm run lint` passes (0 errors). It still reports ~290 **warnings**, which are tracked
debt, not noise — see the commented rules in `apps/web/eslint.config.js` for why each is
a warning and what clearing it requires. The short version: `no-explicit-any` needs the
UI to take real domain types (available type-only from `packages/database` via Drizzle's
`$inferSelect`), and the `react-hooks/*` warnings flag the app-wide "fetch in an effect"
pattern rather than actual defects. Don't silence them; burn them down.

Gates: `npm test`, `npx tsc --noEmit -p tsconfig.json`, `cd apps/web && npx tsc -b`,
`npm run build`, `npm run lint`.

### Database / migrations

Run D1 commands **from the repo root** — the D1 binding lives only in the root `wrangler.jsonc`, and `migrations_dir` points at `packages/database/migrations`:

```bash
npx wrangler d1 migrations apply pleiades-db --local     # or --remote
npx wrangler d1 execute pleiades-db --local --command="..."
```

Note: `packages/database`'s own `migrate` script refuses to run and points at the
root-level command above. It has named a stale database twice now — first
`ganova-db`, which never existed, then `office-db` after the cutover — which is
the argument for it not naming one at all.

#### Copying the database

This is how `office-db` became `pleiades-db` on 28 Aug 2026. That cutover is
done — `scripts/cutover-storage.sh` is the reviewed, re-runnable form of it, and
`scripts/verify-live.sh` checks the result. Keep the section: D1 has no rename,
so the next time a database moves it moves this way, and every trap below is one
this migration actually hit.

Moving a database means export, create, import — and a plain
`wrangler d1 export | wrangler d1 execute` **does not work**. Two things break it:

1. A combined schema+data dump fails with `no such table: main.<table>`. Export
   `--no-data` and `--no-schema` separately and import the schema first.
2. The data half then fails with `FOREIGN KEY constraint failed`, because
   `wrangler d1 export` emits INSERTs in `sqlite_master` order rather than
   dependency order. The dump's own `PRAGMA defer_foreign_keys=TRUE` does not
   save it: that pragma is per-transaction, and D1 runs an imported file
   server-side in batches, so it never reaches the statements that need it.

This reads exactly like data corruption and is not — it is statement order.
`scripts/d1-order-dump.py` topologically sorts the INSERTs by foreign key and
is the supported path:

```bash
npx wrangler d1 export  "$SRC" --remote --no-data   --output=cutover/schema.sql
npx wrangler d1 export  "$SRC" --remote --no-schema --output=cutover/data.sql
python3 scripts/d1-order-dump.py cutover/schema.sql cutover/data.sql cutover/ordered.sql
npx wrangler d1 execute "$DST" --remote --file=cutover/schema.sql  --yes
npx wrangler d1 execute "$DST" --remote --file=cutover/ordered.sql --yes
```

`cutover/` is gitignored — those dumps are full production data, including
password hashes. Do not commit them; see SECURITY.md.

It also drops `sqlite_sequence`, which SQLite maintains itself; replaying the
dump's copy leaves two rows for the same table and makes the next AUTOINCREMENT
id unpredictable — here that would be `d1_migrations`, so the damage lands on
migration bookkeeping.

Verify a copy by row counts per table, a sorted diff of the two `--no-data`
exports, and a sha256 of the sorted INSERT lines from each `--no-schema` export
(excluding `sqlite_sequence`); the last is order-independent and proves every
row survived. Note D1 caps compound `SELECT`s at **5** `UNION ALL` terms — 6
fails with `too many terms in compound SELECT` — so a per-table count query has
to be chunked.

Do **not** rebuild a database by replaying `packages/database/migrations/`. The
files no longer describe production: `0000_plain_shard.sql` creates a `tasks`
table that `pleiades-db` records as applied and does not have. A second hazard,
`fix_universal_tasks_fk.sql`, has since been deleted — being unnumbered,
wrangler's `parseInt` sort yielded `NaN` and ran it last, after `0036`, where it
rebuilt `universal_tasks` around an `assignee_id` column production does not
have (assignment lives in `task_assignments`).

The newest is `0060_lead_group_fields.sql`: `lead_groups.fields` and
`contacts_leads.custom_fields`, both JSON — a group's own columns from an imported
spreadsheet (see Spreadsheet import below). Additive only. `0059` repaired `UK` → `GB`
country codes for the emailer.

Before that, `0058_outreach_agent.sql`: the Acquisition AI emailer's own tables
(settings + history, encrypted provider keys, usage ledger, targets + schedule, lead
evidence/pages/fit assessments, runs + jobs, campaigns + sends, suppressions), five
`contacts_leads` columns (target, fit, campaign, source type), `email_messages.extra_headers`,
two system templates (`outreach_reply`, `outreach_report`), and the features
`acquisition/emailer` + `acquisition/emailer_config` **granted to nobody**. Additive only.

Before that, `0057_lead_groups.sql`, milestone 1 of the Acquisition AI emailer
(`docs/acquisition-emailer-plan.md`). Additive only: the `lead_groups` table (folders;
`lgrp_website` and `lgrp_manual` are seeded system rows that intake and manual creation
file into by id), ~35 new `contacts_leads` columns (person, company, WhatsApp, Google
Maps, data-confidence and outreach state), a unique index on `lower(email)` (production
had no duplicates on 2026-10-18), `email_messages.sent_by_agent` / `agent_ref`, and
`acquisition/lead_groups` copied from `acquisition/contacts` in both grant tables. A
lead's `group_id` NULL is "Unsorted" — a state, not a row — so deleting a group
releases its leads rather than deleting them.

Before that, `0056_outreach_calls.sql`: `outreach_logs.calls_made`, the Calls counter in
Acquisition's Outreach Tracker (additive; earlier days read as 0).

Before that, `0055_rate_limits_and_dead_tables.sql`: the `rate_limits` table (see
Security boundaries) and three drops — `attendance`, once its copy into time logging
was verified exactly (15 entries, 223,386 s; the 6 rows not carried were never checked
out), and `compliance_events` / `notifications_log`, unused with zero rows. It was
rehearsed on a full copy of production with foreign keys on before it ran remotely.

Before that, `0054_task_recurrences.sql`: repeating tasks (see Repeating tasks
below). Purely additive — the `task_recurrences` table, `universal_tasks.recurrence_id`
and `occurrence_at`, and the partial unique index on the pair that makes creating an
occurrence idempotent. No table is rebuilt, so no foreign-key deferral was needed.

Before that, `0053_time_tracking.sql`: `work_days` + `time_entries` replace
`attendance` (see Time logging below), `employees.timezone` is added, the old rows
are copied (as `timezone = 'UTC'`, which is what they were), and `hr/attendance` is
granted to every holder of `hr/employees` in both grant tables. `attendance` was
kept one release so the copy could be checked, then dropped in 0055.

Before that, `0052_drop_scores_and_estimates.sql` drops `employees.efficiency_score`,
`universal_tasks.estimated_hours` and `acq_tasks.estimated_effort`. Evaluation is
manual and tasks are not valued in hours. Export those columns before applying it
remotely — dropped data does not come back.

Before that, `0051_base_currency.sql`, which adds `currencies.is_base`. See
Currencies below for why: `accounts.currency` was stored and never read, so every
amount in the app printed a hardcoded `$` on a database denominated entirely in PKR.
Reading the column fixes accounts; the base fixes everything with no currency column
at all. One row holds it, enforced by a partial unique index — two bases is a state
where which symbol you get depends on row order.

Before that, `0050_appointments_into_admin.sql`, which moves `hr/appointments` to
`admin/appointments`. Assigning a post *is* conferring access — since 0047 a handover
moves the post's grants, its mailbox and its committee seat in one edit — so behind an
HR grant, whoever ran the payroll could confer any access a post carried. It rewrites
both grant tables, because access has had two sources since 0047 and a migration
remembering only one would silently narrow whoever held this through a post.

Before that, two small ones that both fix defects only a deletion could surface:

- `0049_task_attachment_fk.sql` — `task_attachments.task_id` referenced
  `universal_tasks_old`, the temporary name of a past hand-run rebuild. SQLite
  rewrites a DEPENDENT table's foreign keys on `ALTER TABLE … RENAME`, so the rename
  repointed this one and dropping the temporary table left it pointing at nothing.
  Since SQLite resolves the target at write time, **every insert into
  `task_attachments` failed** with `no such table: main.universal_tasks_old` —
  attaching a file to a task had never worked in production, which is why the table
  had zero rows. Nothing in `migrations/` did it, so there was no file to read it out
  of; it was found by a test doing the one thing nothing else did, inserting a row.
- `0048_attribution_nullable.sql` — `crm_ticket_notes.author_id` and
  `performance_reviews.reviewer_id` were `NOT NULL` while every comparable "who did
  this" column is nullable. Both rows are somebody ELSE's record (a review is the
  *reviewee's*), so deleting a leaver meant either destroying them or refusing the
  deletion. Now the content survives and the name clears.

`0047_appointment_rbac.sql` moves authorization from
per-appointment logins to one login per person with grants on the appointments —
see Authorization below for the model. Three things in it are worth knowing before
the next one like it:

- It **moves** grants rather than copying them (`INSERT … SELECT` from
  `user_app_permissions` joined through `appointments.account_id`, then `DELETE`
  those rows). Copying would leave two sources for the same access, and the one
  nobody edits is the one that keeps working — so unticking a box on the
  appointment would appear to do nothing.
- `users_logins_employee_unique` is a **partial** index
  (`WHERE employee_id IS NOT NULL`): a login legitimately belongs to no employee,
  and NULLs are not distinct enough for a plain UNIQUE to allow more than one.
- `ALTER TABLE appointments DROP COLUMN account_id` — D1's SQLite supports it and
  nothing referenced the column, so no rebuild was needed. It was still verified
  the way this file requires: applied to a scratch database built from
  `test/schema.sql` with `PRAGMA foreign_keys = ON` inside a transaction.

`0037_currencies.sql` lifts the account currency list out
of the Finance page (where it was five options hardcoded in two separate forms,
and did not include PKR) into a `currencies` table. It is gated on
`finance/accounts` rather than a feature of its own — a currency exists only as
an attribute of an account — so it needed no `APP_FEATURES` entry and no grant
migration.

Migrations are **hand-written** SQL (docs/adr/0003). drizzle-kit is not installed: its
snapshot baseline had stopped at `0019` and described a schema that no longer
existed, so the snapshots, `drizzle.config.ts` and the dependency were removed in
October 2026. What records migration state is `pleiades-db`'s own `d1_migrations`
table. Before a remote migration: `npm run db:backup`, then rehearse the file on a
copy of production with `PRAGMA foreign_keys = ON` inside a transaction (see Syncing
the local database), then regenerate `test/schema.sql` from the rehearsed copy.

#### Backups and syncing the local database

`npm run db:backup` (`scripts/backup-db.sh`) records a Time Travel bookmark and writes
a full export to `backups/` — gitignored, `chmod 600`, real data including password
hashes. D1 keeps 30 days of history, so the bookmark alone undoes anything since:
`npx wrangler d1 time-travel restore pleiades-db --bookmark=<bookmark>`.

The local database (`.wrangler/state/`) is disposable and should mirror production.
To rebuild it from an export: delete `.wrangler/state/v3/d1`, run any
`wrangler d1 execute pleiades-db --local --command "SELECT 1"` to create a fresh file,
then load the export into that sqlite file with foreign keys off, **skipping
`sqlite_sequence` lines** (replaying them duplicates the sequence rows). Afterwards
`PRAGMA foreign_key_check` must be empty and `wrangler d1 migrations list --local`
must report nothing to apply. A stale local copy is how a feature test once failed on
tables production had had for months.

## Architecture

### Request flow

`src/index.ts` is the only Worker entrypoint. It mounts one Hono sub-router per domain under `/api/<module>`: `auth`, `core`, `hr`, `tasks`, `finance`, `legal`, `tech`, `acquisition`, `ops`, `admin`, `appointments`, `currencies`, `crm`, `portal`, `dashboard`, `permissions`, `assets`, `notifications`, `public/calendar`, `messages`, plus `agents/slack` and a bare `health`.

`appointments` is top level rather than under `/api/admin` for the same reason `email`
and `assets` are: a post is not one app's concern. HQ manages it, HR reads it for the
staff directory, the mailbox editor reads it for the post picker — four grants, one of
which is not an admin feature at all, so `requireAppAccess('admin')` would have locked
HR out of its own directory column. See `src/routes/appointments.ts`.

Four routers are **not** mounted at the top level — `src/routes/agent.ts`,
`assets-register.ts`, `statements.ts` and `reports.ts` are sub-routed inside
`finance.ts`, so they serve `/api/finance/agent`, `/api/finance/assets`,
`/api/finance/statements` and `/api/finance/reports`. Their features are gated
under `finance` (`agent`, `agent_config`, `assets`, and — for reports —
`journals` / `ledgers`), which is why looking for an `agent` app in
`APP_FEATURES` finds nothing. `test/__snapshots__/routes.txt` is the
authoritative list of what is actually reachable.

Each router applies its own middleware at the top of its file:

```ts
hrRouter.use('*', authMiddleware);
hrRouter.use('*', requireAppAccess('hr'));
```

Anything not matching `/api/*` falls through to the `ASSETS` binding and is
served as the SPA. That fallback lives in `app.notFound()` in `src/index.ts`: an
unmatched `/api` path returns JSON 404, anything else returns `index.html` so the
client router can resolve it. Without it every deep link and refresh away from
`/` returns 404 — which is exactly what happened until 25 Aug 2026.

### Auth (`src/middleware/auth.ts`)

`authMiddleware` resolves an identity from three sources, in order, and sets `c.get('user')` as a `UserPayload`:

1. `x-api-key` header → agent identity from the `api_keys` table (`type: 'agent'`, never superadmin).
2. `x-agent-actor` + `x-agent-secret` headers → the `users_logins` row named by the actor id, but only when the secret matches the `AGENT_INTERNAL_SECRET` Worker binding. Present-but-invalid always denies and never falls through to another source. This replaced `x-slack-id`, which named a Slack user and was trusted outright — see SECURITY.md #1. Slack identity is resolved server-side only *after* the request signature is verified (`src/agents/slack/lib/slack.ts`), and the resolved user id is what gets passed here.
3. `Authorization: Bearer <jwt>`, or `?token=` — the latter **only** on a GET to `/api/assets/download/*` or `/api/email/export`, the two paths opened as plain links that cannot set a header. There is no cookie path (docs/adr/0009). A new link-opened path must be added to that list deliberately.

**Session lifetime is a week of inactivity, not a week from login.** A token
lasts `SESSION_TTL_SECONDS` (8 days) and any request carrying one with under
`SESSION_REFRESH_BELOW_SECONDS` (7 days) left is answered with a freshly signed
one in the `X-Refresh-Token` header. The one-day gap between the two numbers is
what makes the guarantee exact and the cost negligible: anyone active in the
last 24 hours holds a token with at least 7 days on it, and a session is
re-signed at most once a day rather than once per request. `/api/portal` slides
on the same constants, in its own `clientAuth`.

The browser half is `apps/web/src/lib/session.ts`, which wraps `window.fetch`
once at startup — the app makes several hundred bare `fetch` calls across every
page, so asking each call site to look for the header was never going to hold.
It also clears the token on a 401 and fires `pleiades:session-expired`, which
`App.tsx` turns into a redirect to the right sign-in screen.

A longer session does **not** delay a revocation. The token carries a name and
nothing else that is believed: `authMiddleware` reads `users_logins` on every
request for `employee_id`, `is_superadmin` and `is_active`, and refuses a token
whose account is gone or deactivated. Grants are read per request on top of that.
The only thing a longer session lengthens is how long a stolen token is useful,
which is the trade that was made deliberately — see `test/session.test.ts`, and
`test/security.test.ts` under "the token is a name, not a set of claims", which
pins the three things that used to run on the token's copy instead:

- **`is_superadmin`** survived being revoked for the life of the token, and
  superadmin bypasses every check in the system.
- **`employeeId`** decides which appointments apply, so linking somebody to an
  employee — or relinking them — did not take effect until they signed in again.
- **`is_active`** was not checked here at all. A deactivated account got past this
  middleware and was stopped only by `rbac.ts` returning no grants, which the
  routes that do not consult grants never noticed: a deactivated person could
  still open their own mail, because ownership was checked against the id in the
  token rather than against a live account.

Read the employee link through `actorEmployeeId(c)` (`rbac.ts`) rather than
touching `UserPayload.employeeId` directly. It is the one place the rule "this
comes from the row, not the claim" is written down, and appointment mailboxes ask
the same question.

`/api/portal` is a **separate auth world**: it has its own `clientAuth` using JWTs with `type: 'client'` and does not use `authMiddleware`.

### Authorization (`src/middleware/rbac.ts`)

**Two sources, unioned.** One login per PERSON; access defined per APPOINTMENT:

```
users_logins.id          → user_app_permissions         (access tied to the person)
users_logins.employee_id → appointments (is_active = 1)
                         → appointment_app_permissions  (access tied to the post)
```

The effective set is the OR of both, per `(appName, feature)`, plus the committee
implication below. `collectGrantSources` in `rbac.ts` is the only place either is
read, and `describeGrants(env, userId)` returns the same thing broken down by
source (what backs `GET /api/admin/users/:id/effective-permissions`).

**Union, not "the highest appointment".** Somebody who is both CMO and PM of a
committee holds what both grant, at once, in one login. There is no ordering on
appointments to take a maximum over, and any ordering invented for the purpose
would mean holding a second post could silently *narrow* access.

Which table a grant belongs in is a real decision:

- `appointment_app_permissions` — access that goes with the JOB. **Normally the
  right place.** Replacing a project manager is then one edit to
  `appointments.employee_id`: the new holder gains the grants, the post's mailbox
  and its committee seat; the old holder loses all three. No permission matrix is
  opened for either person, and neither login is touched.
- `user_app_permissions` — access that belongs to the PERSON regardless of post,
  and the only option for a login with no employee record (a contractor, an
  agent's actor). Such a login holds no appointment grants by construction.

`appointments.is_active` is the switch on whether a post grants anything —
deliberately not `appointment_end_date`, which is a record rather than a rule.
Access that lapsed on a date nobody re-reads would lapse at a moment no test can
pin. A post with `employee_id IS NULL` is **vacant**: a useful state, not a broken
one. Its grants and its mailbox keep existing, reach nobody, and are conferred
whole on whoever is appointed next.

Logins used to be per *appointment* — `appointments.account_id` named a
users_logins row created for one posting — so one person holding two posts had two
accounts, two workspaces and two inboxes, and had to sign out of one to read the
other. Migration **0047** moved the grants onto the appointments, made
`users_logins.employee_id` UNIQUE across non-null values, and dropped that column.

Roles were tried (migration 0020) and removed again (0025): a role could only ever
be widened for everyone holding it. An appointment is **not** a role revived — a
role is held by many people at once, an appointment by one, so widening one cannot
widen anyone else's access. Do not reintroduce `roles`, `role_app_permissions` or
`users_logins.role_id`, and do not reintroduce `appointments.account_id`.

**Editing a post's grants is gated on `admin/permissions` edit; creating and
assigning the post is `admin/appointments` edit.** Neither opens the other.
`PUT /api/permissions/user/:id` was deleted once for being gated on
`hr/appointments` edit, which let anybody able to edit an appointment grant
themselves everything — and migration 0050 finished that job by moving the
appointment grant out of HR entirely, since assigning a post confers access.
`test/appointments-rbac.test.ts` fails if `POST /api/appointments` ever honours a
`permissions` key, or if either grant ever opens the other's routes.

- `requireAppAccess(module)` — gate a whole router (needs view on any feature of it).
- `requireFeatureAccess(app, feature, 'view'|'edit'|'delete')` / `checkFeaturePermission(...)` — per-feature. `delete` implies `edit` implies `view`.
- `listGrants(c, userId?)` — effective grants, with the implication chain flattened. Backs `/api/permissions/me` and `/api/permissions/user/:id`.
- Superadmin (`users_logins.is_superadmin`) bypasses everything. It is settable **only** by direct DB access, never through the API.

Two things worth knowing:

- **The JWT carries only a name.** Not just no permission claim: `employee_id`,
  `is_superadmin` and the account's very existence are all read from
  `users_logins` on every request by `authMiddleware`. Everything is resolved per
  request, so narrowing access, revoking superadmin, ending an appointment,
  handing one over or deactivating an account takes effect on the next request
  rather than at token expiry. Grants and the employee link are cached per request
  in `WeakMap`s keyed on the Hono context, so this costs a few queries per request
  rather than per check.
- **Committee membership implies the `crm` grants in `COMMITTEE_IMPLIED_GRANTS`.** A real rule, defined once in `rbac.ts`, not an incidental fallback. Membership is therefore *access*, which is why `src/routes/hr.ts` moves the committee seat on a handover and vacates it when a post is ended, moved to another committee, or deleted — a seat left behind is access left behind.
- An agent's `api_keys` row names the user it acts as and inherits that person's grants. Agents have no permissions of their own.

`APP_FEATURES` in `rbac.ts` is the **single source of truth** for which features exist per app, consumed by both the backend and the permissions UI. Adding a feature means editing that map.

A route gated on a feature that is *not* declared there is unreachable for
everyone except a superadmin, because `getPerm()` can never return true for it.
This has bitten twice — finance's `ledgers`/`journals`/`trial_balance` and
acquisition's `funnels` — so when you gate a new route, declare its feature in
the same change and add a migration granting it (see `0023` and `0024` for the
`INSERT ... SELECT` pattern that copies an existing grant, so no role's access
changes).

Every module router is gated per feature except `dashboard`, which is app-gated
on purpose: all of its handlers already filter on the calling user's own id.

**The `admin` app is called HQ in the product.** The RBAC key stays `admin` — it is
in every gate, every grant row and every audit entry, so renaming it would be a
migration plus a rewrite for no behavioural change. `APP_LABEL` in
`components/PermissionMatrix.tsx` and `components/EffectiveAccess.tsx` maps the one to
the other wherever a person reads an app name; keep those two in step.

HQ carries **two** appointment-related features, and the split is a security property:

- `admin/appointments` — create a post, assign a holder, end it, delete it.
- `admin/permissions` — decide what a post may *reach*.

Collapsing them would make `admin/appointments` an escalation to everything, by way
of creating a post, granting it the world and appointing yourself to it. So
`POST /api/appointments` deliberately ignores a `permissions` key on its body, and
`test/appointments-rbac.test.ts` fails if either grant ever opens the other's routes.

Manage access in HQ at `/admin` (`apps/web/src/pages/Admin.tsx`), which has two
editors matching the two tables:

- **Access** — `PUT /api/admin/users/:id/permissions`, one person's own grants.
  Above the matrix sits `components/EffectiveAccess.tsx`, a read-only panel
  showing the union and where each grant came from. It is not decoration: the
  matrix shows only the person's own grants, so a feature they reach through a
  post is *absent* from it, and without the panel that absence reads as "they do
  not have it" and invites granting it again, directly, to the person — which is
  exactly the per-person sprawl appointment grants exist to prevent.
- **Posts** — `components/AppointmentAccess.tsx`, which is the post, its holder and
  its permissions on one screen. It used to be two places (created in HR, permissions
  set in HQ) and that split was the bug: assigning a post IS conferring access, so the
  two halves of one decision sat behind two grants in two apps. Each half is still
  disabled independently, since somebody may hold `admin/appointments` and not
  `admin/permissions`.

Both use `components/PermissionMatrix.tsx`. `GET /api/appointments` lists posts and
admits **any one of** `admin/appointments`, `admin/permissions`, `admin/mailboxes` or
`hr/employees` view — each is a real reason to see who holds what, and requiring the
union would mean nobody could do their job without everybody else's access. HR keeps
only that read: the directory shows whose post is whose, and nothing in HR writes an
appointment any more.

Sign-in details are provisioned once per person at
`POST /api/hr/employees/:id/account` (`components/AccountForm.tsx`, reachable
from the employee record in HR), gated on `hr/employees` edit. It finds the
account through the EMPLOYEE, so "the account for this person" has one answer;
the old route matched on the email it was given and created a new login whenever
it did not recognise one, which is how two accounts for one person came about. It
refuses to write a superadmin's credentials and refuses an address that already
signs another account in — `hr/employees` edit is a far weaker permission than
taking over an account should need.

Removed — do not reintroduce: `attendance`, `compliance_events`, `notifications_log`
(dropped in 0055), the `tasks` declaration and `/api/tech/tasks`, `roles` / `role_app_permissions` (the roles
experiment, dropped in 0025), `user_app_access` (deprecated, empty),
`role_permissions` / `role_hierarchy` (declared in the schema but never
deployed, so every query against them failed in production), and
`appointments.account_id` (the login-per-appointment column, dropped in 0047).

### Deleting a post, or a person (`src/deletion/impact.ts`)

One file, two halves that must agree: `appointmentImpact`/`employeeImpact` describe,
`deleteAppointment`/`deleteEmployee` act, and both are built from the same queries.
**A warning that under-reports is worse than no warning**, because somebody confirms
a deletion believing it is smaller than it is.

```
GET    /api/appointments/:id/impact      what would go    (admin/appointments delete)
DELETE /api/appointments/:id             refuses, and says why
DELETE /api/appointments/:id?cascade=1   does it
GET    /api/core/employees/:id/impact                     (core/employees delete)
DELETE /api/core/employees/:id[?cascade=1]
```

Every dependency has one of four **fates**, and choosing among them is the design:

| fate | means | example |
|---|---|---|
| `delete` | the row describes nothing but the relationship | logged time, an appointment's grants |
| `release` | the row survives, pointed at nobody | a laptop goes back in the pool; a review keeps its content and loses the reviewer |
| `detach` | survives, switched off, and needs a new reader | a mailbox |
| `keep` | untouched, and listed anyway | `audit_logs`, and the finance transaction a deleted payslip named |

Three things are load-bearing:

- **A mailbox is never deleted.** Received mail is the only part of any of this that
  cannot be rebuilt, so deleting a post or a person detaches and deactivates its
  mailbox instead. `canUseMailbox` therefore has an *orphan* rule: a `personal` box
  with no owner or an `appointment` box with no post is readable by
  `admin/mailboxes` — the same reasoning and the same grant as the catch-all and as a
  vacant post. Without it, keeping the mail would be pointless because nobody could
  open it.
- **Deleting an employee is the only thing that deletes a login**, and it needs
  `admin/users` delete ON TOP OF `core/employees` delete. Otherwise the weaker grant
  quietly becomes the ability to delete accounts. Deleting a *post* never touches a
  login — that was the login-per-appointment bug.
- **Blockers are not warnings.** A superadmin's record, your own record, and a missing
  `admin/users` grant are reported as `blockers`, and the wizard renders no confirm
  button at all. A button that always 403s teaches people to ignore the message above
  it.

Files that are about to be destroyed (personal documents, task attachments, a
mailbox's mbox export) come back as `downloads` in the report, and
`components/DeleteWizard.tsx` offers them before the confirm — links carry `?token=`
because a plain `<a>` cannot set an Authorization header. The cascade is one
`db.batch()`, so it is all-or-nothing; R2 objects are removed only *after* those
writes commit, since the reverse leaves rows pointing at files that are gone.

**Migrations that rebuild a table referenced by a foreign key** must
`PRAGMA defer_foreign_keys = true` at the start and `= false` before the end.
D1 enforces foreign keys, and dropping a parent increments the deferred
constraint counter once per orphaned child row without the rename decrementing
it — so COMMIT fails while `PRAGMA foreign_key_check` reports nothing wrong.
See `0025_per_user_permissions.sql`. Verify such a migration against a scratch
SQLite database with `PRAGMA foreign_keys = ON` **inside a transaction**;
sqlite3's default is off, which gives a false pass.

### Route conventions

Every handler follows the same shape — deviating from it will look out of place:

```ts
router.post('/things', async (c) => {
  try {
    const db = getDb(c.env);
    const user = c.get('user');
    const body = await c.req.json();
    const id = generateId('thg');              // src/utils/id.ts — prefix_<32 hex>
    await db.insert(schema.things).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'things', id, body);   // src/utils/audit.ts
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
```

- Responses always go through `src/utils/response.ts` (`ok`/`created`/`notFound`/`badRequest`/`forbidden`/`serverError`), which produce `{ success, data }` or `{ success, error }`. The frontend unwraps `.data`.
- `serverError` never echoes an error: the client gets `Something went wrong (ref …)`, the log the full error under the same ref. To show a message on purpose, `throw new PublicError(message, status)`.
- **Never spread a body into a write that crosses an ownership boundary.** Within a module, `{ ...body }` into an insert by someone holding that module's edit grant is the convention. Where the row belongs to a person (notes, a profile) or carries a boundary (a task's department, who created it), use an allowlist — both were exploitable until October 2026.
- `logAudit` writes to `audit_logs` and deliberately swallows its own errors; call it after every mutation.
- On PATCH, strip `id`, `createdAt`, `updatedAt` from the body before `set(...)`.
- D1 has a bound-parameter limit — use `chunk` from `src/utils/batch.ts` for bulk writes.

### Database (`packages/database`)

`user_app_permissions` and `appointment_app_permissions` are the authorization
tables (see Authorization above). The second lives in `schema/hr.ts` beside
`appointments`, not in `schema/auth.ts`, because `auth.ts` is imported by `hr.ts`
and the reverse would be a cycle.

Drizzle schema split by domain under `src/schema/` (`auth`, `core`, `hr`, `finance`, `legal`, `tech`, `acquisition`, `crm`, `unified_tasks`, `notifications`, `pleiades`, `relations`), all re-exported from `schema/index.ts`. Consumers import `{ getDb, schema }` from `@pleiades/database` (path-mapped in the root `tsconfig.json`). `schema/pleiades.ts` holds the agent's own tables — approvals, conversations, journal, compliance config, knowledge and generated documents.

Column names are snake_case in SQL, camelCase in TS, and primary keys are often *not* named `id` in SQL (e.g. `universalTasks.id` maps to the `task_id` column) — always check the schema file rather than assuming.

`company_documents` is a **shared** document store scoped by a `department` column
(`hr`, `finance`, …) rather than one table per module. Each module's routes filter and
stamp that column server-side — the department is never taken from the request body, and
deletes are scoped to it so one module cannot remove another's files by id. The UI is one
component, `apps/web/src/components/DocumentsTab.tsx`, parameterised by endpoint. Adding
a docs tab to another module means: a `docs` entry in that app's `APP_FEATURES`, three
routes filtered to the department, a migration granting `<app>/docs`, and mounting
`<DocumentsTab endpoint="/<app>/documents" … />`. Files themselves live in R2 behind `/api/assets`.

R2 keys are governed by two lists in `src/routes/assets.ts` that must be kept in
step: `ALLOWED_UPLOAD_PREFIXES` (where a caller may write) and `READ_RULES`
(which grant each prefix requires to read). Adding an upload location means
adding to both — a prefix with no read rule is refused, so the files upload
successfully and then cannot be opened.

`READ_RULES` is resolved by the **first matching prefix**, not the longest, so a
rule that narrows another must be listed above it. `finance-docs/reports/journal/`
and `finance-docs/reports/ledger/` sit ahead of `finance-docs/` for exactly this
reason.

Upload prefixes must be passed explicitly (`pathPrefix` on a `file` field in
`EntityForm`). They were once derived from the *form's title*, so
"Upload Institutional Asset" wrote to `upload_institutional_asset/`; the bucket
still holds several such prefixes, listed as legacy entries in `READ_RULES`.
Do not add new ones.

`universal_tasks` is the cross-department task table (`department` field: HR | Finance | Legal | Ops | Acquisition | Tech) with `task_assignments` as the many-to-many join to employees. A row with `recurrence_id` set is one occurrence of a repeating series (`task_recurrences`) — see Repeating tasks. Task permissions are checked per-department via the `tasks` feature (`checkFeaturePermission(c, dept, 'tasks', ...)`), not by a router-level gate.

A person's **workspace** task set — assigned to them, or on a post they hold or a
committee they sit on — is computed in one place, `src/tasks/workspace.ts`, and read
by both the workspace calendar (`GET /api/dashboard/me`) and the workspace Kanban
(`GET /api/tasks?scope=workspace`). They used to compute it separately and the Kanban
only looked at assignments, so a committee task assigned to somebody else sat on every
member's calendar and on no board at all, with no way to delete it from the UI.
`test/workspace-tasks.test.ts` pins the two to the same set.

### Repeating tasks (`src/tasks/recurrence.ts`, `src/tasks/recurring.ts`)

Any task board's create form has a **Repeat** section: every hour, day, week (on the
start day) or month (on the start date), or Custom — every N hours/days/weeks/months,
on chosen weekdays, or on a chosen day of the month. A series is one
`task_recurrences` row; it never appears anywhere as itself.

- **Occurrences are ordinary tasks.** Each is created as a real `universal_tasks` row
  with the series' department, committee, post and real `task_assignments`, carrying
  `recurrence_id` + `occurrence_at`. Every board, the workspace, the calendar, the ICS
  feed, time logging and the permission checks therefore need no special case. Editing,
  completing or deleting one occurrence touches that occurrence only.
- **Created a short lead ahead** — one period, capped at a week — by the `*/5` cron
  (`runDueSeries`) and by the request that creates or edits a series. So tomorrow's daily
  task is on the board today, without a monthly one filling it a month early. The
  calendar projects further occurrences (`GET /tasks/recurrences/upcoming`), drawn dashed
  and inert. Hourly series are not projected.
- **Exactly once.** An occurrence's task id is derived from (series, instant) and the
  pair is unique in the database, so every insert is `ON CONFLICT DO NOTHING` and two
  overlapping writers cannot duplicate one. `next_run_at` advances by compare-and-set.
- **After an outage only the latest missed occurrence is created**, not every one — a
  quiet weekend must not leave forty-eight copies of an hourly task.
- **The 31st is clamped per month**, never carried: 28/29 Feb, 30 Apr, back to the 31st.
  Wall-clock times are in the series' own zone, so "Mondays at 09:00" survives DST;
  hourly is absolute.
- **Edit or stop affects the future only.** Upcoming occurrences nobody has started are
  removed and (on edit) re-created; past and started ones are left alone.
- **Assignees are notified once**, when the series is created — never per occurrence,
  which on Resend's 90-a-day allowance an hourly task would exhaust by lunch.
- Deleting a post deletes series addressed to it (and the impact report lists them);
  deleting a person clears them as a series' creator. Inactive assignees are skipped
  when an occurrence is created.

`test/recurrence.test.ts` pins the rule engine, including a seeded brute-force
comparison against a day-by-day enumerator; `test/recurring-tasks.test.ts` the API,
the cron, idempotency and the deletion cascades.

### Security boundaries

The October 2026 audit (SECURITY.md) left these rules; `test/hardening.test.ts` pins them.

- **Rate limits** are fixed windows in D1 (`src/utils/rate-limit.ts`, docs/adr/0008): one
  atomic upsert per guarded request, limits declared together in `LIMITS`, the cron
  sweeps expired rows. Guard a new endpoint with
  `const r = await limited(c, 'name', key); if (r) return r;` — per IP (`clientIp(c)`,
  from `cf-connecting-ip`, never a client header) for anonymous endpoints, per user id
  otherwise.
- **Login** answers an unknown account exactly as it answers a wrong password
  (`UNKNOWN_ACCOUNT_HASH` costs the same PBKDF2), and reveals deactivation only to the
  right password. Changing a password or the sign-in email needs the current password.
  Email and username are unique across *both* columns.
- **CORS** answers `WORKER_ORIGIN` only; nothing needs cross-origin browser access (the
  website's lead intake is server to server).
- **Headers**: every API response gets nosniff, `Referrer-Policy: no-referrer`, HSTS,
  `X-Frame-Options` and a sandboxing CSP — except the two link-opened file paths, which
  may be framed same-origin for previews. The SPA's own headers are in `_headers`.
- **Dependencies**: `npm audit` is 0. `undici` and `sharp` are pinned by `overrides` in
  the root `package.json`; drop an override once the dependency that pulls it in ships
  a fixed version.

### Generated documents (`src/statements`)

Everything the app renders to PDF. `layout.ts` is a small typographic kit over
**pdf-lib** — chosen because it is pure JavaScript, runs in the Worker with no
binding and no network call, and embeds the standard fonts. It provides section
headings, totals, notes and a table whose header repeats on every page it spans.

Two things in it are load-bearing and easy to undo by accident:

- **Every string drawn goes through `sanitise()`.** The standard fonts are
  WinAnsi-encoded and pdf-lib *throws* on a codepoint outside that set. A
  statement only ever drew account names, but a report draws free-text
  narrations typed by people, where a curly quote or an emoji is ordinary — and
  the exception would fail the report only for the date ranges containing the
  offending entry. Common punctuation is transliterated; anything else becomes
  `?`. Do not add a `drawText` call that bypasses it.
- **Wrapping is by word index, never by character offset** into the source
  string. Offsets do not survive whitespace collapsing, and the bug it produces
  is a duplicated tail (`Invoice: inv_77a2b1 77a2b1`) rather than an error.

On top of the kit sit two families, sharing `file.ts` for versioning, the R2
write and the `generated_documents` row:

- `render.ts` + `data.ts` — **statements** (profit and loss, assets and
  liabilities). These *summarise*: a handful of figures for a period.
- `reports-render.ts` + `reports.ts` — **reports** (the general journal, and the
  ledger accounts). These *transcribe*: every entry, both sides, the narration.

That difference drives the design of the reports. "The whole journal" is an
ordinary request rather than an edge case, so both date bounds are optional and
omitting them means the complete history. Totals are always struck over every
matching row while only the *listing* is bounded by `MAX_DETAIL_ROWS`, and the
document says how many rows it did not print — abbreviated, never silently
wrong and never a 500.

Note the two ledger filters mean different things, and the agent's tool
descriptions say so: the journal report's `ledgerId` filters on the book each
**entry** is stamped with, whereas the ledger report's `ledger` scope selects
the **accounts** belonging to that book.

Neither report adds a feature to `APP_FEATURES`, so neither needed a migration:
they reuse `finance/journals` and `finance/ledgers`, gated per route in
`routes/reports.ts` and matched by the R2 read rules above so that generating a
report and downloading it require the same grant.

`scripts/preview-report.ts` renders both from fixture data straight to files
with no Worker and no database — the layout is the half of this that no
assertion really checks.

### Agents (`src/agents`)

One directory per agent, no loose files. All three are Agents-SDK Durable Objects
exported from `src/index.ts` and bound in `wrangler.jsonc`.

- `slack/` — the Slack assistant, one instance per Slack conversation. Its tools cover
  tasks (including `scope: workspace` for "my tasks"), repeating tasks
  (`create_task` with `recurrence`, `get_/update_/stop_repeating_task`), notes,
  notifications and records. The prompt carries today's date in Asia/Karachi; the
  model never computes repeat dates — it reads back the server's `summary`.
- `outreach/` — the Acquisition AI emailer's chat (`OutreachAgent`), one instance per operator
  conversation, history in its own SQLite; tools call `/api/acquisition/emailer/*`. It drafts and
  explains and cannot approve, change settings or send. See the AI emailer section below.
- `accountant/` — the accountant. One instance per conversation;
  `compliance.ts` turns operator configuration into payroll components,
  `tools.ts` is the HR + accounting surface, `approvals.ts` is the
  human-in-the-loop gate, `access.ts` decides who may drive it.

  It is called `accountant/`, not `pleiades/`, because Pleiades is the platform.
  A directory — or a Durable Object class — named after the whole system, when
  the system runs two agents, says nothing about which one it is.

The first two run their turn loop on the Vercel AI SDK (`generateText`, tools defined
with `tool()` and zod schemas) over **Workers AI** via the `AI` binding —
`LLM_MODEL` in `wrangler.jsonc`, currently `@cf/openai/gpt-oss-120b`. Using the
binding rather than a third-party provider means no external quota can stop a
payroll run mid-way.

Each agent's calls are routed through **its own AI Gateway**
(`AI_GATEWAY_ACCOUNTANT`, `AI_GATEWAY_SLACK`), built in `src/utils/model.ts`. One
gateway per agent, because a single request log mixing payroll runs with
"what's on my calendar" is a log nobody reads. Both gateways have Authenticated
Gateway enabled, so `CF_AIG_TOKEN` goes out as `cf-aig-authorization` via
`extraHeaders` — `GatewayOptions` has no field for it, since on the REST path
the caller sets the header itself. With the token unset the agents log a warning
and call the binding directly rather than 401 on every turn.

Three rules hold for any agent added here:

1. **No direct database access.** Tools call the Worker's own API over the
   origin with `x-agent-actor`, so every call passes the same middleware chain a
   browser request does and an agent can never exceed the person it acts for.
   Never add a `query_d1`-style arbitrary-SQL tool — see SECURITY.md.
2. **Consequential actions are gated in code**, via `agent_approvals`, not by
   asking the model nicely in a prompt.
3. **Compliance figures come from `compliance_config`**, injected into the
   prompt each turn. No rate belongs in code or prompt text.

### Frontend (`apps/web`)

One page component per module in `src/pages/` mapped 1:1 to routes in `App.tsx`; pages are large and self-contained (fetching, state, and most UI live inline), with shared widgets extracted into `src/components/`.

`src/lib/auth.ts` owns `API`, `token()`, `currentUser()` and `authHeaders()` — these were previously copy-pasted into ~20 files. Import them; do not redefine them locally.

Three pieces of that shell are now shared rather than pasted per page, because
six pages carried byte-identical copies of each:

- `components/AppHeader.tsx` — the bar at the top of every module page. It reads
  `--module` for its accent (Finance used to spell it `success`, HR `primary`),
  and it resolves the signed-in person itself via `lib/useCurrentUser.ts`
  instead of taking a prop.
- `components/ModuleTabs.tsx` — the tab bar, underlined on desktop and a
  scrolling row of pills on a phone. It replaces `MobileTabMenu`, a dropdown
  that built its classes by interpolation (`text-${accentColor}`) and therefore
  rendered with no accent at all: Tailwind cannot emit a class that only exists
  at runtime.
- `components/AppointmentAccess.tsx`, `components/EffectiveAccess.tsx`,
  `components/AppointmentForm.tsx`, `components/AccountForm.tsx` — the appointment
  model's four screens. See Authorization for what each is for and why the
  effective-access panel is load-bearing rather than informational.
  `AppointmentProvisionForm.tsx` is gone: it created a login per posting and carried
  a permission matrix, which were the two things that had to stop.
- `components/UserAvatar.tsx` + `lib/avatar.ts` — the person's photo, with
  initials as the fallback. The photo never appeared anywhere before: `ga_user`
  is written from the login payload, and that payload carried no
  `profilePhoto` until now, so the `<img>` branch in each header was dead code.
  `/api/dashboard` names the same thing `avatarUrl`, which is what the
  workspace page reads.

#### Phones and the installed app

The app is installable (`public/manifest.json`, `public/sw.js`, icons generated
from the mark) and is expected to be used as one. Four things in `index.css`
carry that, all of them deliberately **unlayered** — Tailwind puts its own rules
in `@layer`, and an unlayered rule outruns every layered one, which is what lets
them beat a utility like `text-sm` on an input without a thicket of
`!important`:

- **Inputs are 16px below `md`.** Mobile Safari zooms the viewport when a
  focused field's text is under 16px and does not zoom back out, which is why
  tapping almost any field threw the layout sideways. This is the only fix that
  does not involve disabling pinch-zoom for everyone.
- **`min-h-screen`/`h-screen` resolve to `dvh`**, and every `max-h-[90vh]`
  dialog was rewritten to `dvh`. `vh` is the *largest* viewport, so a dialog
  sized in it hides its own footer under the address bar.
- **`.sheet`** docks a centred dialog to the bottom edge below `sm`. A centred
  card with `max-h-[90dvh]` is the wrong shape on a 390px screen.
- **Safe areas** are applied once on `.standalone body` rather than per header,
  because `.safe-x` *sets* padding and would silently erase an element's own
  `px-4`.

`.standalone` is stamped on `<html>` at boot for `display-mode: standalone`, and
is what distinguishes the installed app from the same URL in a tab.

The service worker never touches `/api/*` — not even stale-while-revalidate.
This is an operating system for live data; showing yesterday's payroll because
the network was slow is worse than showing nothing. Navigations are
network-first with a cached shell fallback so a deploy lands on the next load.

`src/lib/usePermissions.ts` is the single client-side permission source: it loads
`/api/permissions/me` once and exposes `can(app, feature, level)` and `canSeeApp(app)`.
Pages destructure it as `{ grants: userPermissions, loaded: permsLoaded }`. The client
never computes access itself — it renders what the server says the role grants.

Client auth state is localStorage: `ga_token` + `ga_user` for staff, `ga_client_token` for the client portal, `theme` for the dark-mode class toggled on `<html>` in `App.tsx`. Tailwind v4 via PostCSS; dark mode is class-based.

### Mail (`src/email`)

Pleiades sends and stores email. Outbound goes through **Resend** over HTTP
(`RESEND_API_KEY`); inbound arrives at the `email()` handler on the default export in
`src/index.ts`, via Cloudflare Email Routing — which is free on every plan and is a
different product from Email Sending, removed below. **Neither product stores anything** — Email
Routing forwards or hands the Worker a raw message and keeps no copy — so
`email_messages` plus R2 *are* the mail store, and the consequences of that
(spam filtering, durability, no IMAP) are Pleiades' problem now.

A mailbox is one row in `mailboxes`, discriminated by `kind`:

| `kind` | means | requires |
|---|---|---|
| `personal` | one staff member's own mail | `owner_user_id` |
| `appointment` | a POST's mail (`cto@`) — read by whoever holds it today | `appointment_id` |
| `app` | a department's mail | `app_name` |
| `alias` | delivers into another mailbox, **one hop only** | `forwards_to_mailbox_id` |
| `catchall` | anything unmatched (apex-only in Cloudflare) | — |
| `system` | `no-reply@`, machine identity, never listed in a UI | — |

`appointment` is what makes one workspace possible. `cto@` is neither one person's
private mail nor a department's — granting `tech/email` to reach it would hand it
to everybody who works in Tech — so it hangs off the appointment, and somebody who
is PM of one thing and director of another reads `ahmad@` and `cto@` side by side.
A handover is an edit to the APPOINTMENT's holder; the mailbox is not touched and
follows, with its stored correspondence. One address per post, enforced on create
and on `PATCH`.

There is no separate senders table: **a mailbox is a sending identity.** The
`From` line on an outbound message is a `mailboxes` row the caller was authorised
to send from, and is never read from a request body — the same discipline
`company_documents.department` follows.

**Access has one implementation, `canUseMailbox` in `src/email/mailboxes.ts`, and
the order of its branches is the security property:**

1. A `personal` mailbox is reached by the person it belongs to. Ownership *is*
   the permission — there is no `dashboard/email` feature, deliberately, because
   access to somebody else's private mail must not be grantable.
2. An `appointment` mailbox is reached by whoever holds that appointment right
   now, resolved through `actorEmployeeId` (the database, never the token). Also
   ownership rather than a grant, and it takes **no `mailbox_grants` rows at all**:
   because a grant list *replaces* the ordinary rule rather than adding to it, one
   that omitted the current holder would lock them out of their own official
   address — precisely the manual per-post access step this model deletes. A
   **vacant or ended** post's mailbox reaches `admin/mailboxes` and nobody else:
   mail keeps arriving and somebody must be able to see it, the same reasoning and
   the same grant as the catch-all.
3. **If any `mailbox_grants` row exists for an `app` mailbox, those rows are the
   whole answer and the app grant stops applying.** That is what lets `payroll@` be
   narrower than `hr/email`, and it widens as well as narrows. Not an OR with the
   app grant — `test/email-rbac.test.ts` fails if the two are ever combined.
4. Otherwise an `app` mailbox is reached through `<app>/email`, an ordinary
   feature on HQ.

`<app>/email` is declared for `hr`, `finance`, `legal`, `tech`, `acquisition`,
`ops` and `crm` (not `core` — shared reference data is not a department anyone
writes to). `view` reads, `edit` sends, `delete` archives and permits a bulk send
(more than `BULK_RECIPIENT_THRESHOLD` recipients in one action — a third level
rather than a fourth feature). `<app>/email_templates` is separate because
writing the message everybody receives is not the same act as sending one, and
migration `0039` grants it **view-only**, so authoring is deliberate.
`admin/mailboxes` creates, edits and assigns mailboxes and confers **no** ability to
read one; `admin/email_config` edits the `scope='system'` templates.

**The outbox is a row before it is an attempt.** `enqueue()` writes
`email_messages` + `email_delivery` (`status='queued'`), then the caller does
`ctx.waitUntil(drainOne(...))`; the `*/5 * * * *` cron is only the reaper for
retries, evicted sends and `scheduled_for`. `drainOne` claims with a conditional
`UPDATE ... WHERE status IN ('queued','failed')` and proceeds only on
`.meta.changes === 1`, which is what stops a `waitUntil` and a cron tick sending
the same row twice. **That claim is a lease**, not a flag: it stamps an expiry into
`next_attempt_at`, because `status='sending'` was otherwise a one-way door — a
Worker evicted between the claim and the result left the row there permanently,
invisible to the sweep, and the message was never sent and never reported. On a
`failed` row a null `next_attempt_at` means *given up*, and the sweep's three
eligibility cases are spelled out separately for that reason: as one loose OR it
read null as "due now" and retried terminal failures until they burned all five
attempts. `email_delivery.idempotency_key` is **UNIQUE in the
database** — a transactional send keys on `<event>:<entity>:<recipient>`, so
`PATCH /api/tasks/:id` rewriting every assignment row on every edit cannot
re-mail the team. `suppressed` is a distinct status from `failed`: retrying against a
bounce or a complaint is how a domain's reputation gets worse, which is also why
there is no suppression table here.

**AI-sent mail is marked in the row, by server code only.** `email_messages.sent_by_agent`
(`'outreach'` for the Acquisition AI emailer) is set from `enqueue()`'s `agent` field,
which no route fills from a request body — so a person can neither label their own mail
as AI nor pass the agent's off as theirs. It is distinct from `event_key` (a system
template) and `created_by` (whose authority it went under). `MailboxTab` shows it as a
✦ AI badge with a By people / By AI filter (`?origin=agent|human` on the list route), and
editing an AI draft keeps the mark and records `editedBy` in `agent_ref`. The Outreach
Tracker's AI counts (`GET /api/acquisition/outreach/agent`) are counted from these rows,
never stored on `outreach_logs`, because the tracker autosaves its whole form.

**`status='sent'` means Resend accepted the message, NOT that it arrived**, and the
states past it come from Resend's webhook at `POST /api/webhooks/resend`
(`src/routes/webhooks.ts` + `src/email/webhook.ts`): `delivered`, `bounced`,
`complained`, `delayed`. Without it a hard bounce read as "Sent" in the mailbox
forever and the only record was Resend's dashboard — so `sent_at` and
`delivered_at` are deliberately separate columns, the first being when we handed the
message over and the second when the receiving server took it.

**That route is one of only two unauthenticated POSTs that write** (the other is the
AI emailer's signed unsubscribe link), so the
Svix signature *is* the authorization and everything about it fails closed. An unset
`RESEND_WEBHOOK_SECRET` refuses every request rather than degrading to trust:
"accept anything when misconfigured" is never the graceful option for an
authorization check. The signature is verified over the raw bytes before any parse,
timestamps outside five minutes are refused so a captured request cannot be replayed,
and the comparison is constant-time. It lives under `/api/webhooks` rather than
`/api/email` because it is a different trust domain — every other router opens with
`authMiddleware`, and an exemption buried inside one of them is worse than a separate
path. Rejections return a bare `ok: false` with no reason; the reason goes to the logs.

**A webhook that is not configured is a silent failure, and `GET /api/email/delivery-health`
is what makes it visible.** With `RESEND_WEBHOOK_SECRET` unset the handler refuses
every event — correctly, since it is the only authorization on an unauthenticated
write — but from a mailbox that is indistinguishable from "no reply yet": messages sit
on Sent forever and a hard bounce reads as a success. That is exactly what production
was doing. The endpoint reports whether the secret exists (never its value) and
whether any event has *ever* been applied, and `components/MailboxAdmin.tsx` renders
the problem with the URL the webhook should point at.

The other half of that bug was in the UI: the list badge was hidden for any status
toned `muted`, on the reasoning that a `sent` badge on every row would drown the
bounce two rows below. The effect was the opposite — a message that went out looked
exactly like one that never did, and `queued` looked like success. Every delivery
state now gets a badge and the *tone* does the separating: grey for handed over, green
for arrived, red for did not.

Two rules in that handler are easy to undo. **Webhooks are unordered and redelivered
on any non-2xx**, so events are ranked (`STATUS_RANK`) and the row only ever moves
up — a replayed `delivered` cannot clear a `bounced`, and `complained` outranks
everything because continuing to mail that address is the reputational damage. And
**`email.opened`/`email.clicked` are dropped without being stored**: they are read
receipts, excluded from this system on purpose, and data that does not exist cannot
leak. Do not add them to `RESEND_EVENT_STATUS`.

Everything verified-but-unusable still answers **200** — an event naming a pruned
message, an unknown type, a signed payload that is not JSON — because a non-2xx makes
Resend retry and none of those improve on a retry. `500` is reserved for "we failed to
write", which is the one case that genuinely wants one.

Automated mail is catalogued in `EMAIL_EVENTS` (`src/email/events.ts`) and
rendered from a `scope='system'` template. `transactional` events ignore
`email_prefs`; `notification` ones can be switched off, and absence of a row
means enabled. Templates are `{{name}}` substitution only — values are
HTML-escaped into the HTML part and raw into the text part, a missing **required**
variable refuses the send naming every gap, and an **undeclared** `{{x}}` is
rejected when the template is *saved* rather than when it is sent.

Templates are edited in place, unlike `compliance_config`, and the asymmetry is
deliberate: a rate must not be rewritten because past payroll used the old one,
whereas a rendered subject and body are snapshotted onto the message at send
time, so an email's history is already immutable.

**A mailbox is deactivated by default and purged only on request.** `DELETE
/api/email/mailboxes/:id` sets `is_active = 0` — it stops sending, what it received
stays readable, and it is reversible, which is what "turn this mailbox off" should
mean. `?purge=1` is the irreversible form: it deletes the messages, threads,
attachments, grants, the raw MIME and attachments in R2, and any alias that delivered
into it (an alias has no storage, so one pointing at a mailbox that is gone would
accept mail and drop it). `GET /api/email/mailboxes/:id/impact` is what the
confirmation renders, and it offers the mbox export first — Email Routing keeps no
copy, so what is in the mailbox IS the only record of that correspondence. The system
mailbox is a blocker in both modes.

`PATCH` edits `displayName`, `dailySendCap`, `isActive`, `appName` and
`appointmentId` — an allowlist, so a new column is not writable by accident.
`address` and `kind` are deliberately absent: every stored message points at the row,
so changing either leaves history claiming it arrived somewhere it did not.

`transport.ts` is the only place a message leaves the Worker, and **there are two
providers, because this account is on the Workers Free plan.** Cloudflare Email
Sending splits on exactly that line: sending to a *verified destination address*
is free on every plan and uncapped, sending to an arbitrary recipient needs
Workers Paid. So:

**Resend is the only transport.** There was briefly a second — Cloudflare Email
Sending, via a `send_email` binding — and removing it is worth recording because the
obvious design was the broken one. On the Workers Free plan that path delivers only
to *verified destination addresses*, which are the external addresses Email Routing
forwards TO; once the apex MX moved into Cloudflare every staff address became an
own-domain address, which cannot be one. It was never verified on the account either
(`cf-bounce._domainkey` publishes an empty key), so in practice every send was
refused and fell through to Resend anyway, costing a doomed API call first. Gone,
along with `mailboxes.transport` and `email_delivery.transport_override`.

`email_delivery.transport` stays. It is set only on success, which makes it what the
daily cap counts — a cap counting all delivery rows would charge quota for messages
that never reached Resend.

**Resend's free tier counts per account, not per sender**: 100 a day, 3,000 a month,
which no per-mailbox cap can express. `enqueue` checks `RESEND_DAILY_CAP` (90, for
headroom) across the account as well as the per-mailbox number.

Resend sends from **any address at a verified domain** with no per-address setup, and
puts its SPF and MX on a `send.` subdomain — so the apex SPF that other mail depends
on is never edited, and its DKIM selector (`resend._domainkey`) collides with nothing.

Unset, `RESEND_API_KEY` makes `transport.ts` log the message and report success, so a
deployment that lost the secret degrades to "mail is not going out, loudly in the
logs" rather than throwing inside whatever was sending. **`vitest.config.mts` pins it
to the empty string**, and that line is load-bearing: Miniflare loads `.dev.vars`,
which holds the real key, so without it the suite makes live calls to Resend on every
test that reaches `drainOne`.


**Password reset is self-service, and deliberately has no approval step.** A person
types their email or username and a single-use link, good for **10 minutes**, is
emailed to them. The earlier design queued the request for an HR manager, which meant
somebody locked out at 9pm stayed locked out until a colleague noticed a list.

Removing approval took a protection with it, and the replacements are in
`src/email/password-reset.ts`: approval was what stopped an unauthenticated stranger
causing mail to be sent, so there is now a per-account rate limit (3/hour) and each
request supersedes the previous token, so spamming it yields one usable link rather
than a drawer of them.

**It also SHORTENED the escalation path to superadmin** — from two grants to one,
since approval was the second permission. Three guards close it: `issueResetLink`
refuses a superadmin outright, `PATCH /admin/users/:id` refuses a `recovery_email`
write on a superadmin by anyone but that account, and a superadmin's password is a
direct database operation, the same rule that governs the flag.

The link goes to `recovery_email` when set, otherwise the login address **only if it
is off a domain this system hosts the mail for** — a reset sent to a Pleiades-hosted
mailbox tells a locked-out person to log in to read the email that lets them log in.
That is live, not theoretical: most accounts log in on an external domain and need no
setup, while the ones on `godwinausten.org` need a recovery address on file. Nothing
ever emails a password.

**Inbound** is `src/email/inbound.ts`, plus `mime.ts` (a reader, not a MIME
library — nothing in the runtime parses MIME) and `spam.ts`. Three rules, and all
three exist because Email Routing keeps no copy of a message, so whatever the
handler fails to write is gone:

1. **It never throws.** A thrown `email()` bounces or loses real mail.
2. **The raw bytes go to R2 before anything is parsed.** Parsing is the step most
   likely to be wrong; the original is the part that cannot be rebuilt.
3. **Nothing is ever rejected.** `setReject()` is never called, unknown addresses
   go to the catch-all rather than bouncing (a bounce tells a stranger which
   addresses exist), and suspected spam is filed in the `spam` folder rather than
   dropped — a false positive on a client's reply costs more than a messy folder.

Threading matches `In-Reply-To`/`References` against
`email_delivery.provider_message_id`, then falls back to the most recent thread in
that mailbox from the same counterparty within 30 days, recorded in `matched_by`
rather than hidden. Per-message VERP reply addresses would be exact and are not
available: Cloudflare's subdomain routing takes **literal recipient addresses
only**, so there is no `r+<id>@` to route.

**The Workers Free plan allows 10ms of CPU per invocation**, and MIME parsing is
real CPU where D1 and R2 calls are not. A message over `MAX_PARSE_BYTES` (512 KiB)
gets its headers read and a placeholder body, with the raw file linked — being
killed mid-parse would leave the message in R2 with no row behind it, received and
invisible, which is the worst outcome available. Raise that ceiling on Workers
Paid, where the limit is 30s.

**Spam filtering is the weakest part of this and should be treated as such** —
Cloudflare does phishing detection, not spam filtering. The DMARC verdict does
most of the work because it is the only signal that is not a guess; the heaviest
rule is that a From on one of our own domains which did not pass DMARC is a
forgery, which is the case that makes invoice redirection work.

R2 holds raw MIME under `email-raw/` and attachments under `email-att/`, written
directly with `env.CRM_BUCKET.put()` and **not** added to
`ALLOWED_UPLOAD_PREFIXES` — a caller who could write there could forge received
mail. Their read rule in `src/routes/assets.ts` is the first **dynamic** one:
a stored message is readable by whoever may read the mailbox it arrived in, which
is a per-row question, so it is resolved by looking the object up and delegating
to `canUseMailbox`. A static rule listing every app's `email` feature would hand
anyone with `hr/email` the Legal mailbox's attachments.

The UI is one component, `apps/web/src/components/MailboxTab.tsx`, mounted per
scope: `{ kind: 'app', app: '<name>' }` in each module page and **`{ kind: 'mine' }`**
in the workspace. `mine` (`?app=mine`) is the personal box *plus* every appointment
box the caller holds, which is the single workspace this whole model exists to
produce; `personal` stays strict so an administrative screen can still ask the
narrower question. Mailboxes are created and assigned in
`components/MailboxAdmin.tsx` on HQ, which takes the appointment list
so an address can be attached to a post.

**Inbound HTML is rendered, and `components/MailHtml.tsx` is the only thing allowed
to do it.** The catch-all means anyone on the internet can put content in front of a
reader, and `ga_token` lives in localStorage, so a script running in our origin is a
session takeover from one email. The control is therefore not the sanitiser — it is an
iframe whose `sandbox` has **no `allow-scripts`**, which turns scripting off for that
browsing context by browser enforcement rather than by pattern matching.

Three rules, all pinned by `test/mail-html.test.ts`:

1. **Never add `allow-scripts`.** It is the entire protection.
2. **Never add `allow-same-origin`.** Harmless alone; combined with `allow-scripts` the
   sandbox is worth nothing, and the two arriving in separate commits is how that
   happens. The cost is accepted: an opaque-origin frame cannot be measured, so the
   frame height is estimated with an expand control rather than fitted to content.
3. **No `dangerouslySetInnerHTML` in the mail UI**, which is the line someone adds to
   fix a rendering complaint.

`lib/mail-safety.ts` holds the sanitiser and the sandbox/CSP constants, split out from
the component so the security half has no React import and can be asserted on from the
Worker test pool. The sanitiser is defence in depth behind the sandbox: an allowlist of
tags, attributes and CSS properties, with `<style>`, `<svg>` and `<math>` dropped
outright — a stylesheet exfiltrates by selector, and the foreign-content roots are where
mutation XSS lives. It cannot be unit-tested in the suite (workerd has no `DOMParser`),
so what the suite pins is the static contract.

**Plain text is the default view**, with a "Show formatted" toggle: the sandboxed frame
is then built per message on request rather than automatically on every open. **Remote
images are blocked** by the frame's own `img-src data:` — a remote image in mail is
usually a beacon confirming the address is live and who read it — and loading them is a
per-message choice that is deliberately not remembered. Inline `cid:` images are fetched
by the **parent** and inlined as `data:` URIs, because the frame, lacking
`allow-same-origin`, cannot authenticate to `/api/assets/download`.

The composer writes both parts. `components/RichText.tsx` is a `contentEditable` over
`execCommand` — deprecated and unreplaced; the alternative is reimplementing
selection-aware DOM surgery — and **paste goes through the same sanitiser**, since
copying out of a web page brings that page's markup with it. `body_text` is always
maintained alongside the HTML rather than derived at send time, so a rich message is
never sent as HTML alone.

### The Acquisition AI emailer (`src/outreach/`, `src/routes/emailer.ts`)

Finds leads (Google Places + web search), reads their sites, checks and scores them,
and mails approved folders 10–15 a day with follow-ups; replies stop the sequence and
alert a person, and **the agent never replies**. Plan: `docs/acquisition-emailer-plan.md`;
user and developer guide: `docs/handbook/11-acquisition.md`. Rules that hold it together:

- **Code decides who, when and how many; the model only reads, judges and writes**, in
  tool-less calls parsed by zod (`llm.ts`). Recipients and senders come from rows. Contact
  details come only from deterministic extraction (`extract.ts`, HTMLRewriter), never
  from the model; a fit verdict counts only if its quote is really on the page (`fit.ts`).
- **Every outside call goes through `Deps` (`io.ts`).** Tests pass fakes; the suite
  never spends Places/Tavily/Workers AI or mails anyone. Keep it that way.
- **Background work is D1 jobs, not Workflows** (ADR 0011): `outreach_jobs` claimed by the
  `*/5` cron with a lease, each run in its own invocation via `SELF` as
  `outreach_config.actor_user_id`, which must hold `acquisition/emailer` edit.
- **Two human gates, in code:** a campaign is live only while `approval_hash` matches its
  approved fields (any edit drops it to `pending_approval`), and a target runs only on a
  rubric whose `rubric_approved_hash` matches the current niche + notes.
- **Everything is a setting** (`config.ts`, typed per key, history + revert) except the
  floors: `HARD_CEILING` 40/day, ≤6 emails per lead, bounce auto-pause ≤8%, a spam
  complaint always pauses, the footer (postal address + unsubscribe) always added in code.
- **Exactly once (and no head-of-line deadlock):** `UNIQUE(campaign, contact, step)` on
  `outreach_sends` plus the outbox key `outreach:<campaign>:<contact>:<step>`. Every send
  re-checks kill switch, approval, lead status and suppression immediately before writing.
  `blockingSendStatuses` / `reclaimableSendStatuses` (`campaigns.ts`) partition the five
  send statuses: `planned` and `sent` always block; `drafted` blocks only in test mode
  (`dry_run: true`) so repeated test runs advance through the folder while going live
  still emails leads that only received a test draft; `skipped` and `failed` are
  reclaimable (every permanent lead-level skip already updates the lead or suppression
  list, while transient skips/caps reset the lead to `new`). `planDay` atomically
  reclaims those rows using job key `send:<sendId>:<date>` so prior finished jobs never
  shadow the retry, and `eligibleNewLeads` paginates past JS-side filters instead of
  stopping at `limit * 4`. `dueFollowups` applies the same `NOT EXISTS` guard.
- **Suppressions outlive leads** (`outreach_suppressions`, keyed on address or `@domain`).
- **Budgets are rows** (`outreach_usage`); a spent one defers jobs to the next UTC day.
- `/api/public/unsubscribe/:token` is the **second unauthenticated write** (after the
  Resend webhook): the HMAC under `OUTREACH_UNSUB_SECRET` is its whole authorization; GET
  only shows a button (link scanners fetch URLs), POST acts; it has its own CSP
  (`sandbox allow-forms`) and rate limit.
- Hooks: `email/webhook.ts` → `outreach/delivery.ts` (bounce/complaint), `email/inbound.ts`
  → `outreach/replies.ts` (Acquisition mailboxes, spam folder included). Both never throw.
- The chat agent is `agents/outreach/` (`OutreachAgent` DO, history in its own SQLite).
  It cannot approve, change settings or send — those are not tools.
- Its model calls go through gateway `pleiades-outreach-agent` (`AI_GATEWAY_OUTREACH`) and
  fall back to the binding directly if the gateway refuses, loudly.

### Spreadsheet import (`POST /api/acquisition/lead-groups/:id/import`)

New group (or Import on an open group) takes a CSV, Excel, OpenDocument or Apple
Numbers file. **The browser reads it** (SheetJS, lazy-loaded; a workbook does not fit
the Free plan's 10ms of CPU) and **rules, not a model**, match each column to a lead
field (`apps/web/src/lib/leadImport.ts`); everything unmatched becomes a field of the
GROUP (`lead_groups.fields`, values in `contacts_leads.custom_fields`). The person
confirms every match before a row is written. The server (`src/leads/import.ts`)
allowlists `core` keys against `IMPORTABLE_LEAD_FIELDS` — never a spread, so a file
cannot set outreach state, fit or do-not-contact — and keeps one lead per address: an
existing lead's blanks are filled, nothing is overwritten, and it changes group only on
request. `test/lead-import.test.ts` pins the client catalogue to that allowlist.

### Website leads (`POST /api/acquisition/contacts/intake`)

The marketing site (`godwinausten.org`, a separate repo) captures an email behind
its playbook lead magnet and hands it here as a lead in Acquisition. Before this
existed it validated the address, served the PDF and **threw the address away** —
it logged the domain only, because there was nowhere to put the rest. Everything
captured before 2026-10-02 is gone.

Why it is not `POST /contacts`, which already exists:

- **The payload is narrow.** `POST /contacts` spreads the whole body into the
  insert — fine for an operator who holds the grant, wrong for an external caller,
  which would otherwise set `leadScore`, `contactOwner` or `pipelineStage` itself.
  Intake takes an email, an optional name and a source label and derives the rest.
- **It is idempotent on email.** A visitor downloading the guide twice, or a retry
  after a timeout, is one lead and two `leads_activity` rows. A repeat never
  overwrites the lead, because somebody may have since set an owner, a stage or a
  real name, and a second download is not a reason to reset any of that.
- **It records provenance** in `lead_source` *and* on the activity trail, because
  "came in through the playbook" is what makes the lead worth calling.

A captured lead is filed in the **Website leads** group (`lgrp_website`), and the
"already a lead?" match is on `lower(email)`, the same as the unique index — a lead
typed in by hand as `Owner@Acme.co` is the same person.

`fullName` is NOT NULL and holds the **address**, not a name derived from it:
turning `john.smith@acme.co` into "John Smith" is a guess that reads as a fact and
is wrong for every `info@` and `hello@`. `companyName` takes the domain unless it
is a free mail provider — nobody works at Gmail.

**Authorization is the existing `x-api-key` mechanism and nothing new.** The site
presents a key; `authMiddleware` resolves the `api_keys` row and the login it acts
as; the route is gated like any other on `acquisition/contacts` edit. That login
(`usr_site_intake`) holds that one grant, has no employee record, and its
`password_hash` is `!no-login` — neither PBKDF2 nor a legacy SHA-256 digest, so
`verifyPassword` can never return valid and the account cannot sign in at all. A
leaked website key creates leads; it does not read a payslip.

Deliberately **not** a second unauthenticated write. `POST /api/webhooks/resend`
is the only one of those in the system and its Svix signature is the whole
authorization; adding another trust domain for a form submission would be a far
larger change than the feature is worth.

### Time logging (`src/time`, `src/routes/time.ts`)

Play/pause time logging replaced attendance. **Pay is per task and nobody owes
hours**, and that constraint shapes everything: there are no schedules, no
required hours, no `late` / `absent` / `overtime`, no score, and no route that
lists people ranked by hours. Hours never reach payroll — the accountant's
`get_attendance` tool was removed, and `test/time.test.ts` fails if it or any
`/time` route comes back. Read `docs/attendance-design.md` before changing any of it.

- **Intervals are the record.** `time_entries` holds work and pause intervals as
  UTC epoch **milliseconds** (not the seconds `mode: 'timestamp'` stores elsewhere),
  optionally on a `universal_tasks` row. `work_days` groups them by local date in the
  employee's timezone, **snapshotted** on the day so changing `employees.timezone`
  re-dates nothing. Its `logged_ms` / `paused_ms` are caches, always recomputed
  from the entries, never adjusted by a delta.
- **One running interval per person** is the partial unique index
  `time_entries_one_open`. Every transition in `src/time/store.ts` is one D1 batch
  that closes the open interval conditionally and opens the next only if that close
  was its own, so two tabs racing get one 200 and one 409 carrying the current state.
- **Edits are visible, not approved.** A person changes their own last 14 days; the
  first edit keeps the timer's values in `original_*`. Older entries, and anybody
  else's, are changed by their department head (`sectors.head_employee_id`) or
  `hr/attendance` edit — never on their own record — with a reason in the audit log.
- **Who reads whose time** is one helper, `src/time/access.ts`: self, reporting
  manager, department head, `hr/attendance`. That is why `/api/time` is top level —
  a head reads their people without any HR grant.
- The `*/5` cron closes work timers older than 16 h and pauses older than 12 h,
  marked `auto_closed` and left out of totals by default.
- Deleting a task releases its entries to general work (`task_id → null`) in the
  same batch; deleting a person deletes their days and entries.

### Note dictation (`POST /api/dashboard/notes/transcribe`)

The personal-notes editor has a microphone (`components/DictationTextarea.tsx`, with
the recorder and the insertion rules in `lib/dictation.ts`). Hold it to talk and let
go, or tap to start and tap to finish; Escape discards. Words land at the caret (or
replace the selection) and the caret ends after them, so typing and dictating mix.

- **Whisper turbo on the `AI` binding**, not Deepgram Nova-3. Nova-3 is faster
  (~1s against 1.5–3s) but about ten times the price per audio minute, and Workers
  AI's free allowance is shared with both agents.
- **Live preview without a socket.** While someone speaks, the whole recording so far
  is re-sent at a gap that grows with its length (a quarter of it, never under 1.2s),
  one request in flight. Each answer replaces the last, which is the "correcting as it
  goes" effect; the pass made on release is the one kept.
- **`vad_filter: true` is required** — without it silence comes back as "Thank you."
- **No `initial_prompt`.** Passing the note as context made Whisper return the
  prompt's first word repeated ("Agenda Agenda Agenda") on about half of attempts for
  audio it transcribes correctly bare. Measured, not guessed — do not add it back.
- Under ~1s of audio Whisper invents a word, so the first preview waits for 2s and a
  recording under 0.5s is never sent.
- The browser does the base64; the Worker only parses and forwards, which keeps it
  inside the Free plan's 10ms CPU. Nothing is stored — no audio, no transcript.

### Currencies (`src/routes/currencies.ts`)

`accounts.currency` has been stored since the beginning and was **never read**. Every
amount in the app rendered a hardcoded `$` — so on this database, where all five
accounts are PKR, the Accounts table printed `$` in the balance column and `PKR` in
the column beside it, and payslips, invoices and the asset register were all labelled
in the wrong currency.

Two questions, kept apart because they have different answers:

- **A record that names a currency** — an account. Use its own code.
- **A record that does not** — a transaction, an invoice, a payslip, a line in the
  asset register, which is nearly everything. Use `currencies.is_base`, the company's
  own currency. Exactly one row holds it, enforced by a partial unique index, and it
  is operator-settable from Finance → Accounts (`PUT /api/currencies/base`) rather
  than being a constant somebody has to come back and edit. It cannot be retired or
  deleted while it is the base, since that would leave most of the app's figures with
  no symbol at all.

**The router is top level with the READ open to any authenticated caller.** That is
the point, not an oversight: it lived in `finance.ts` behind
`requireAppAccess('finance')`, which is precisely why every screen outside Finance
printed `$` — a payslip is an HR screen and a deal is an Acquisition screen, and
neither can reach `/api/finance/*`. A list of ISO codes and symbols is less sensitive
than the staff directory and appears on every invoice the company sends. Writing —
adding, retiring, re-denominating — stays on `finance/accounts`.

Client side, `apps/web/src/lib/currency.ts` is the only formatter. `useCurrencies()`
gives `money(value, code?)`, which takes the row's currency when it has one and the
base when it does not; `formatMoney(value, symbol)` is the non-hook form for
`HRReports`, which builds its print documents as HTML strings outside React. The
catalogue is fetched once per page load and shared through a module-level cache, with
`invalidateCurrencies()` notifying mounted components — without that, adding a
currency left it missing from the very dropdown that created it until a reload.

A currency with no symbol falls back to its **code** (`AED 5,000`), never to another
currency's symbol. The server-side PDFs in `src/statements` print bare numbers with no
symbol at all and are deliberately unchanged: `sanitise()` is WinAnsi-only, so `₹`
would render as `?`.

### Bindings and secrets

`wrangler.jsonc` defines `DB` (D1 `pleiades-db`), `ASSETS`, `SELF` (this Worker,
bound to itself), `AI`, `VECTORIZE` (`pleiades-compliance`), `CRM_BUCKET` (R2
`pleiades-docs`, used by `/api/assets` for uploads/downloads),
`COMPLIANCE_BUCKET` (R2 `pleiades-docs`, `compliance-docs/` prefix), and the two Durable Object
bindings `SLACK_AGENT` / `ACCOUNTANT_AGENT` / `OUTREACH_AGENT` (classes `SlackAgent` /
`AccountantAgent` / `OutreachAgent`, the last added under migration tag `v2`).

`SELF` is declared optional in `Env` on purpose: a self-referential service
binding cannot name a script that does not exist yet, so the first deploy of a
renamed script would be impossible otherwise. `executors.ts` falls back to a
plain fetch against `WORKER_ORIGIN` when it is absent.

`CLIENTS_KV_NAMESPACE` and `MEMORY_KV_NAMESPACE` were removed: nothing read
either, and both namespaces were verified empty before the bindings were
dropped. Pleiades keeps its memory in D1 and Vectorize, never KV.

The `VECTORIZE` index carries three metadata indexes — `namespace`, `doc_id`
and `section`. The `filter:` clauses in `agents/accountant/knowledge.ts`
and `journal.ts` depend on them, and they exist only on the live index; nothing
in this repo recreates them. If the index is ever rebuilt, recreate all three or
filtering silently stops narrowing.

There are exactly **eleven secrets**, and the same eleven are *supposed* to exist
both in production (`wrangler secret put NAME`) and in local `.dev.vars`. Keep those
two sets in step — a secret in one and not the other means local and deployed
behaviour differ silently, and that is not hypothetical:

> **`RESEND_WEBHOOK_SECRET` was set in NEITHER place** for as long as mail has been
> live. The webhook fails closed without it, so every delivery event from Resend was
> refused: three messages accepted by Resend, zero events ever applied, a hard bounce
> showing in Resend's dashboard and as a success in Pleiades. Nothing said so, because
> "no events yet" and "every event refused" look identical from a mailbox.
>
> Only `vitest.config.mts` pinned a value, which is why the suite passed throughout —
> a secret present in the tests and nowhere else is the one case `wrangler secret list`
> does not catch, because nobody thinks to run it. `GET /api/email/delivery-health`
> now reports the difference and the Mailboxes tab shows it — see Mail below.

Verify the two sets match with `npx wrangler secret list` against this table rather
than assuming:

| Secret | What it does | Read by |
|---|---|---|
| `JWT_SECRET` | Signs/verifies staff and client-portal JWTs | `middleware/auth.ts`, `routes/auth.ts`, `routes/portal.ts` |
| `AGENT_INTERNAL_SECRET` | Gates the internal `x-agent-actor` header; never leaves the Worker | `middleware/auth.ts`, `agents/slack/index.ts` |
| `SLACK_SIGNING_SECRET` | Verifies Slack's HMAC over the raw body | `agents/slack/lib/slack.ts` |
| `SLACK_BOT_OAUTH_TOKEN` | Posts messages back into Slack | `agents/slack/index.ts`, `utils/slack.ts` |
| `CF_AIG_TOKEN` | AI Gateway auth (`cf-aig-authorization`); both gateways require it | `utils/model.ts` |
| `RESEND_API_KEY` | Mail to anyone outside the company. The sixth, and the plan is why — see Mail | `email/transport.ts` |
| `RESEND_WEBHOOK_SECRET` | Svix signing secret for the delivery webhook. **The only secret whose absence is a refusal, not a degraded mode** — it is the sole authorization on an unauthenticated write | `routes/webhooks.ts`, `email/webhook.ts` |
| `TAVILY_API_KEY` | Web search for the AI emailer's discovery. Used when no key is saved in its Settings | `outreach/config.ts` |
| `GOOGLE_PLACES_API_KEY` | Google Maps lead discovery for the AI emailer (Places API (New), project `acquisition-dept-web-scrapper`). Used when no key is saved in its Settings | `outreach/config.ts` |
| `OUTREACH_CONFIG_KEY` | Encrypts provider API keys saved in the AI emailer's Settings (AES-GCM). Changing it makes saved keys unreadable | `outreach/config.ts` |
| `OUTREACH_UNSUB_SECRET` | Signs the AI emailer's unsubscribe links — the whole authorization of `/api/public/unsubscribe` | `outreach/suppress.ts` |

`.dev.vars.example` is the committed template listing all eleven with a note on
where each is obtained; `.dev.vars` itself is gitignored.

Plaintext, non-sensitive config lives in `wrangler.jsonc` under `vars`:
`AI_GATEWAY_ACCOUNTANT`, `AI_GATEWAY_SLACK`, `AI_GATEWAY_OUTREACH`, `WORKER_ORIGIN`, `LLM_MODEL`. The full
surface is the `Env` type in `src/index.ts`, where every entry names the file
that reads it — do not declare a binding nothing reads.

That rule is now enforced. `Env` used to open with an `[x: string]: any` index
signature, which made `env.ANYTHING` type-check and let six dead entries
accumulate unnoticed (`CLIENTS_KV_NAMESPACE`, `MEMORY_KV_NAMESPACE`, `AGENT_ID`,
`VERBOSE`, `CF_ACCOUNT_ID`, `LLM_PROVIDER`). The index signature is gone and an
unknown `env.*` key is a compile error. Do not reintroduce it.

`WORKER_ORIGIN` and `AGENT_INTERNAL_SECRET` are **required**, not optional.
`WORKER_ORIGIN` used to fall back to a hardcoded `https://office.galabs.workers.dev`
duplicated in `src/index.ts`, so a renamed or preview deployment would silently
call back into production; it must equal the deployed origin. `AGENT_INTERNAL_SECRET`
used to be defaulted to `''` by both senders — that never opened a bypass
(`middleware/auth.ts` refuses an empty expected value) but it made a missing
secret surface as "every agent tool call 401s" instead of "the Worker is
misconfigured".

## Gotchas

- **`scheduled()` in `src/index.ts` must branch on `event.cron`.** It runs three
  crons now — `0 6`, `0 17` and `*/5` — and the accountant's daily check used to
  run for *every* cron event, which was harmless while the only two were twelve
  hours apart. Adding the email sweep without that guard posts an agent turn 288
  times a day. Any new trigger needs its own branch.

- **Match the indentation of the file you are editing**, and note that
  `apps/web/src/components/*` is 2-space while `apps/web/src/lib/*` is tabs.
- **Do not run `npm run format` across the repo.** `.prettierrc`/`.editorconfig` specify tabs, but the existing TypeScript sources are 2-space indented; a blanket format reflows the whole codebase. Match the indentation of the file you are editing.
- The Vite dev proxy targets `127.0.0.1:8788` while `wrangler dev` defaults to `8787`. If `/api` calls 502 in dev, start the worker on 8788 (`npx wrangler dev --port 8788`).
- `wrangler dev`/`deploy` serves assets from `apps/web/dist`, so the SPA must be built before the Worker can serve it. `npm run deploy` builds first; a bare `wrangler deploy` does not.
- **One `GAGrid` instance renders every tab of a module page**, so key it by tab (`key={tab}`) — its page, search and header sort are its own state, and unkeyed they carried from one tab into the next (journal page 2 opened Accounts on an empty page 2). A caller that sorts `data` itself passes `orderKey`, which returns the grid to page 1 when the order changes.
- **Static files never run the Worker.** Headers for the SPA (CSP, framing, referrer) live in `apps/web/public/_headers`; the Worker's header middleware covers `/api/*` only. A new external origin (a font, an image host) needs a CSP entry there, or the browser blocks it.
- **Tests share one client IP.** Rate-limited endpoints count every request in a file against the same bucket; `seed.sql` clears `rate_limits`, and a file that calls them many times without reseeding clears it in a `beforeEach` (see `email-adversarial.test.ts`).
- **The Drizzle schema has drifted from production before.** `role_hierarchy` and `role_permissions` were defined in `schema/auth.ts` for a long time but never existed in the D1 database, so every route touching them returned a 500 that nobody noticed. If you add a table, confirm the migration actually ran against `pleiades-db` (`SELECT name FROM sqlite_master`). `test/schema-drift.test.ts` now catches this class of drift automatically.
- `test/schema.sql` is the **production** DDL, pulled from `sqlite_master`, precisely so the test database cannot drift from the real one. Regenerate it rather than hand-editing.

## Conventions

Components in `PascalCase`, pages named by domain (`Finance.tsx`), schema files by domain (`schema/crm.ts`). Commit subjects are short with conventional prefixes (`feat:`, `fix:`). Call out schema/migration changes explicitly in PRs when `packages/database/migrations/` is touched.
