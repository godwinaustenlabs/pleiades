---
title: Pleiades — the platform
subtitle: What Pleiades is, how to get around it, and how the whole system is put together. Start here.
---

# Part 1 — Using Pleiades

## What Pleiades is

Pleiades is Godwin Austen Labs' internal operating system. HR, finance, legal, technology, operations, acquisition and the committee CRM live in one web app, next to a personal workspace that holds your tasks, calendar, notes, mail and time log. Three AI agents work inside it: an accountant in Finance, an assistant in Slack, and the Acquisition AI emailer.

It is one web address: **https://pleiades.galabs.workers.dev**. It works in any modern browser and can be installed on a phone or desktop as an app (see below).

## Signing in

Open the address and sign in with your work email (or username) and password. Your session stays open for **a week of inactivity**: anyone who uses Pleiades at least once a week stays signed in. Forgotten your password? Use *Forgot password* on the sign-in screen. Signing in, out and resetting are covered in document 01.

## The home screen

After signing in you land on the launcher: one tile per app.

- **Your Workspace** is always there. It is your own tasks, calendar, notes, mail and time.
- Every other tile appears **only if you have access to that app**. If a tile you need is missing, you have not been granted it. Ask whoever runs HQ (document 02).
- Inside an app, the **tabs** you see are also filtered to what you have been granted. Two people opening the same app can see different tabs, and that is by design.

| App | What it is for | Document |
|---|---|---|
| Your Workspace | Your tasks (Kanban), schedule, notes, mail, time, committees | 04, 05, 06 |
| Human Resources | Employees, payroll, committees, reports, SOPs | 07 |
| Finance & Accounts | Ledgers, accounts, journals, invoices, assets, statements, the accountant | 08, 09 |
| Legal & Compliance | Agreements, templates, compliance, IP, requests, parties | 13 |
| Operations | Labs, committees, clients, documents, monthly reports | 13 |
| Technology | Projects, environments, releases, issues, deployments | 13 |
| Acquisition | Campaigns, leads and folders, funnels, deals, outreach tracker | 11 |
| Committee CRM | Committee tickets, planner and documents | 12 |
| HQ | People, posts, permissions and mailboxes | 02, 03 |

## Things that work the same everywhere

- **Tables** (the grid in most tabs) search, sort and page on their own. Use **+ Add** to create a record and the row actions to edit, delete or open it. Buttons you are not allowed to use are not shown at all.
- **Tasks** tabs in each department show that department's board (document 04).
- **Email** tabs show the mailboxes that department holds (document 03).
- **Your profile** opens from your avatar in the header: name, photo, and changing your password or sign-in email (both need your current password).
- **Notifications** (the bell) collect what has been sent to you or your department.

## Installing it as an app

Pleiades is installable. On a phone: open it in the browser, then *Share → Add to Home Screen* (iPhone) or *Install app* (Android/Chrome). On a desktop: the install icon in Chrome's address bar. The installed app always loads live data. It never shows a cached copy of yesterday's figures, so it needs a connection.

## Getting help

- No tile or tab for something you need → ask HQ for access.
- Something looks wrong in the data → tell the owner of that department.
- Something is broken → note what you clicked and the time. Errors show a short *ref* code (for example `ref 3f9a2c1b`) that lets a developer find the exact failure in the logs.

# Part 2 — How it is built

## The shape of the system

Pleiades is **one Cloudflare Worker** named `pleiades` (ADR 0001). It serves a Hono API at `/api/*` and the React single-page app for every other path, from `apps/web/dist`. Everything a request needs is a Cloudflare binding on that one Worker.

```flow
Browser | React SPA (Vite build), JWT in localStorage
Worker | Hono router, /api/* — auth → RBAC → handler
Storage | D1 (SQL), R2 (files), Vectorize (search)
AI | Workers AI through per-agent AI Gateways
```

Besides HTTP, the same Worker has three other entry points:

- `scheduled()` runs **crons**: the email retry sweep, the time-log cleanup, repeating tasks, the accountant's checks and retention sweeps.
- `email()` receives **inbound mail** from Cloudflare Email Routing (document 03).
- Three **Durable Objects** (`SlackAgent`, `AccountantAgent`, `OutreachAgent`) run the agents' conversations. Each conversation is one instance with its own SQLite storage.

## Cloudflare resources

| Resource | Name | Binding | Used for |
|---|---|---|---|
| Worker | `pleiades` | — | API + SPA, crons, inbound mail |
| D1 database | `pleiades-db` | `DB` | All relational data |
| R2 bucket | `pleiades-docs` | `CRM_BUCKET` | Uploaded files, raw mail, attachments, generated PDFs |
| R2 bucket | `pleiades-docs` (`compliance-docs/`) | `COMPLIANCE_BUCKET` | Source documents for the accountant's knowledge base |
| Vectorize index | `pleiades-compliance` | `VECTORIZE` | Semantic search for the accountant (knowledge + journal) |
| Workers AI | — | `AI` | LLM turns, embeddings, Whisper dictation |
| AI Gateways | `pleiades-accounting-agent`, `pleiades-slack-agent`, `pleiades-outreach-agent` | vars | Per-agent logs, rate limits, auth |
| Durable Objects | `SlackAgent`, `AccountantAgent`, `OutreachAgent` | `SLACK_AGENT`, `ACCOUNTANT_AGENT`, `OUTREACH_AGENT` | Agent conversations |
| Service binding | `pleiades` (itself) | `SELF` | Agent tools call the API in-process |
| Static assets | `apps/web/dist` | `ASSETS` | The SPA |
| Email Routing | the company domains | `email()` handler | Inbound mail |

Every D1 and R2 name starts with the script name. `test/config.test.ts` enforces this, because a wrong `database_name` cannot fail an ordinary test (Miniflare gives tests their own database). It only fails in production.

The account is on the **Workers Free plan**: **10 ms of CPU per invocation**. Waiting on D1, R2, fetch or AI costs no CPU, but parsing does. That is why inbound MIME parsing is capped at 512 KiB and dictation does its base64 in the browser. Keep it in mind for anything compute-heavy.

## External services

| Service | Why | Configured by |
|---|---|---|
| **Resend** | All outbound mail to anyone (ADR 0005). Free tier: 100/day account-wide; code caps at 90 | `RESEND_API_KEY`, webhook `RESEND_WEBHOOK_SECRET` |
| **Cloudflare Email Routing** | Delivers inbound mail to the Worker | Cloudflare dashboard |
| **Slack** | The Slack assistant | `SLACK_SIGNING_SECRET`, `SLACK_BOT_OAUTH_TOKEN` |
| **godwinausten.org** | The marketing site posts captured leads to `/api/acquisition/contacts/intake` | An `x-api-key` row in `api_keys` |
| **Google Places API** | Lead discovery for the AI emailer | `GOOGLE_PLACES_API_KEY` or a key saved in its Settings; project `acquisition-dept-web-scrapper` |
| **Tavily** (or Brave/Serper) | Web search for the AI emailer | `TAVILY_API_KEY` or a key saved in its Settings |
| **Reoon / ZeroBounce** (optional) | Mailbox checks before the AI emailer sends | A key saved in its Settings |
| **GitHub** | `godwinaustenlabs/pleiades`. `main` deploys on push | — |

## Repository layout

```
src/                 the Worker
  index.ts           the only entrypoint: mounts routers, fetch/scheduled/email, Env type
  routes/            one Hono router per domain (hr.ts, finance.ts, email.ts, …)
  middleware/        auth.ts (who you are), rbac.ts (what you may do)
  agents/            accountant/ and slack/ — one directory per agent
  email/             outbox, transport, inbound, MIME reader, spam, webhook, templates
  tasks/ time/       repeating tasks, workspace task set, time logging
  statements/        PDF generation (pdf-lib)
  deletion/          impact reports and cascading deletes
  utils/             ids, audit, responses, rate limits, model/gateway, passwords
apps/web/            Vite + React SPA (pages/, components/, lib/, public/_headers)
packages/database/   Drizzle schema (src/schema/) + hand-written SQL migrations
test/                Vitest inside workerd; schema.sql is production's DDL
docs/                ADRs, design docs, this handbook
scripts/             backup, cutover, verification, handbook builder
```

## How a request is handled

```flow
authMiddleware | Resolves the caller from a JWT, API key or agent header
requireAppAccess | Router-wide: any grant in this app
requireFeatureAccess | Per route: view / edit / delete on one feature
Handler | Does the work, logAudit(), returns ok()/created()
```

Every handler has the same shape: `try { … } catch (err) { return serverError(c, err) }`. Responses are always `{ success, data }` or `{ success, error }` (`src/utils/response.ts`). The browser unwraps `.data`. `serverError` never sends internals to the client: it logs the full error under a short ref and returns *Something went wrong (ref …)*. To show a message on purpose, throw `PublicError(message, status)`.

Writes call `logAudit()` (`audit_logs`). Within a module, spreading a request body into an insert is the convention. **Across an ownership boundary** (someone's notes, a task's department, who created something) use an allowlist instead.

## Bindings, variables and secrets

The `Env` type in `src/index.ts` is the full list, and an unknown `env.X` is a compile error. Plain config lives in `wrangler.jsonc` `vars`: `AI_GATEWAY_ACCOUNTANT`, `AI_GATEWAY_SLACK`, `AI_GATEWAY_OUTREACH`, `WORKER_ORIGIN`, `LLM_MODEL`. There are **eleven secrets**, and the same eleven must exist in production (`wrangler secret put`) and in local `.dev.vars`:

| Secret | Purpose |
|---|---|
| `JWT_SECRET` | Signs staff and client-portal sessions |
| `AGENT_INTERNAL_SECRET` | Lets agents call the API as a person (never leaves the Worker) |
| `SLACK_SIGNING_SECRET` / `SLACK_BOT_OAUTH_TOKEN` | Verify Slack requests / post replies |
| `CF_AIG_TOKEN` | Authenticates to the AI Gateways |
| `RESEND_API_KEY` | Outbound mail |
| `RESEND_WEBHOOK_SECRET` | Verifies Resend delivery events. Missing = every event refused |
| `TAVILY_API_KEY` / `GOOGLE_PLACES_API_KEY` | AI emailer discovery (a key saved in its Settings wins) |
| `OUTREACH_CONFIG_KEY` | Encrypts provider keys saved in the AI emailer's Settings |
| `OUTREACH_UNSUB_SECRET` | Signs the AI emailer's unsubscribe links |

Check them with `npx wrangler secret list` against this table rather than assuming. One of them was once missing in both places for months, and nothing said so.

## Scheduled jobs

| Cron (UTC) | What runs |
|---|---|
| `*/5 * * * *` | Email outbox sweep (retries, scheduled sends); close forgotten timers; create due repeating-task occurrences; clear expired rate-limit windows; the AI emailer's tick (discovery, send planning, report, due jobs) |
| `0 6 * * *` | Accountant's morning check; vector and mail retention sweeps |
| `0 17 * * *` | Accountant's evening check |

`scheduled()` **must branch on `event.cron`**. Any new trigger gets its own branch, or it will run every other job too.

## Database and migrations

Persistence is D1 (SQLite) through Drizzle. The schema is split by domain in `packages/database/src/schema/`, and you import `{ getDb, schema }` from `@pleiades/database`. SQL is snake_case and TypeScript camelCase, and primary keys are often not called `id` in SQL. Check the schema file.

Migrations are **hand-written SQL**, numbered, in `packages/database/migrations/` (ADR 0003; drizzle-kit is not used). Before any remote migration:

1. `npm run db:backup`, which writes a Time Travel bookmark plus a full export to `backups/`.
2. Rehearse the file on a copy of production with `PRAGMA foreign_keys = ON` **inside a transaction**.
3. Regenerate `test/schema.sql` from the rehearsed copy.
4. `npx wrangler d1 migrations apply pleiades-db --remote`, run from the repo root.

A migration that rebuilds a table referenced by a foreign key needs `PRAGMA defer_foreign_keys = true` around it. CLAUDE.md explains why, with the incidents.

## Tests and gates

`npm test` runs Vitest inside workerd against a fresh D1 built from `test/schema.sql` (production's exact DDL) plus `test/seed.sql` (a fixture of users and grants). The layers that matter most:

- `test/__snapshots__/routes.txt` lists every registered route, and `responses.txt` the shape of every GET. Regenerate them **deliberately**, in the same commit as the change, never to turn a red build green.
- `modules.test.ts` proves column mappings by writing real rows.
- RBAC, appointment and brute-force tests pin the access model.
- `hardening.test.ts` holds one block per security finding, written as the attack.

Before calling anything done: `npm test`, `npx tsc --noEmit -p tsconfig.json`, `cd apps/web && npx tsc -b`, `npm run build`, `npm run lint` (0 errors; the warnings are tracked debt).

## Running it locally and deploying

```
npm install
cp .dev.vars.example .dev.vars     # fill in the eleven secrets
npm run dev                        # wrangler dev + Vite; Vite proxies /api to :8788
```

If `/api` calls fail with 502 in dev, run the Worker on 8788: `npx wrangler dev --port 8788`. Work happens on `dev`, and `main` is production and **deploys on push**. A manual deploy is `npm run deploy` (it builds the SPA first; a bare `wrangler deploy` does not).

## Conventions and traps

- Match the indentation of the file you are in. `src/` and components are 2-space, `apps/web/src/lib/` is tabs. **Never run `npm run format` over the repo.**
- New feature gate → declare it in `APP_FEATURES` **and** add a grant migration, or only superadmins can reach it.
- New R2 upload location → add it to both `ALLOWED_UPLOAD_PREFIXES` and `READ_RULES` in `src/routes/assets.ts`.
- Static SPA headers (CSP) live in `apps/web/public/_headers`. A new external origin needs an entry there.
- Agents never touch D1. They call the API (ADR 0004).

## Read next

`CLAUDE.md` is the authoritative reference, `SECURITY.md` records every audit finding, and `docs/adr/` records every arguable decision. The rest of this handbook goes app by app.
