---
title: Acquisition and the AI emailer
subtitle: Leads and lead folders, website sign-ups, campaigns, funnels, deals, the outreach tracker — and the AI cold emailer being built on top of them.
---

# Part 1 — Using it

Acquisition's tabs: **Marketing Funnels, Deals Pipeline, Campaigns, Leads & Contacts, Documents, Sprints, Tasks, Outreach Tracker, Email**.

## Leads & Contacts

### Folders (lead groups)

Above the leads table is a row of **folders**. Pick one to see only its leads:

- **All leads**, every lead.
- **Website leads**, captured automatically by godwinausten.org (for example from the playbook download). System folder.
- **Manual**, leads typed in or imported with no folder chosen. System folder.
- Any folder you create with **New group**, for example *Dentists Lahore*. Folders made by the AI emailer will show a ✦ icon.
- **Unsorted**, leads in no folder (shown only when there are some).

With a folder selected, **New group**'s neighbours let you **rename** or **delete** it. Deleting a folder **never deletes leads**. They move to Unsorted. The two system folders cannot be renamed or deleted. Folder actions need the *lead groups* grant.

### Importing a spreadsheet

**New group** opens a small dialog: name the folder and, if you like, **attach a spreadsheet** — CSV, Excel (`.xlsx`, `.xls`), OpenDocument (`.ods`) or Apple Numbers (`.numbers`). With a folder open, **Import** next to it (or the grid's import button) adds a file to that folder instead.

1. **The file is read in your browser.** Nothing is uploaded until you press *Import*. A title row or blank lines above the table are skipped; with several sheets you choose one.
2. **Every column is matched to a lead field, and you see each match.** A column whose header is a known name (*E-mail Address*, *Business Name*, *Tel.*, *Address, full*…) or whose values are unmistakable (nearly all emails, web addresses, LinkedIn or Google Maps links, phone numbers) becomes that built-in field. **Every other column becomes a column of the folder** — *Clinic type*, *Beds*, *Tier* — with a type guessed from its values. Change any row of the table: to another field, to a new folder column, or to *Don't import*. The matching is fixed rules, not AI, so the same file always gets the same answer.
3. **Duplicates.** An email address that is already a lead never becomes a second lead. By default the file **fills in that lead's blank fields and never overwrites** anything already set; or choose *Leave it alone*. It stays in its own folder (for example an AI emailer folder) unless you tick *Also move it into this group*. Repeats inside the file are merged; a value in the email column that is not an address is left out and counted.
4. **The result** says how many leads were added, filled in, moved and skipped, and how many columns the folder gained.

With the folder open, its own columns appear in the grid after *City*, and in the lead form, where you can edit them by hand. A folder imported into again reuses a column with the same name rather than adding a second one.

### A lead

**+ Add** creates leads **in the folder you are looking at**. A lead has:

- **The person:** full, first and last name, job title, email, phone, second phone, **WhatsApp** (with country code), LinkedIn.
- **The company:** company name, website, industry, size, address, city, country.
- **Pipeline:** source, pipeline stage, owner, lead score.
- **Outreach status:** *New, Queued, Contacted, Follow-up 1 sent, Follow-up 2 sent, Replied, Interested, Not interested, Bounced, Unsubscribed, Do not contact, Sequence completed.*
- **Email check:** *unverified* until the AI emailer checks it.
- **Notes.**

**One lead per email address**, whatever its capitals. Adding or changing a lead to an address another lead already has is refused, and the message names the existing lead. A website sign-up from an address that is already a lead does not create a second one. It is logged on the existing lead's activity instead.

## Campaigns, Documents, Sprints

Registers with the usual table and form: campaigns (type, objective, budget, dates, leads, ROI, status), acquisition documents (uploaded files with a category and status), and sprints (dates, goals, status).

## Marketing Funnels and Deals

- **Funnels:** named funnels with stages, entry counts, conversions and a conversion rate, drawn as an interactive pipeline and linked to a campaign.
- **Deals Pipeline:** create pipelines (*Enterprise Sales*…) with ordered stages, then move deals (amount, contact, close date, owner) through them.

## Outreach Tracker

A daily log of outreach: **DMs sent, emails sent, calls made, replies, forwards, meetings booked** and notes. Pick a day on the week strip and type. It saves itself. **Report** shows any date range with totals, and **Download CSV** exports it.

Under the daily numbers, **Sent by the AI emailer** shows how many emails and follow-ups the AI sent that day. These are counted from the mail it actually sent, are **separate** from your own numbers, and are never added into them. The report has **AI Emails** and **AI Follow-ups** totals and an *AI emails* column.

## Email

The department's mailboxes (document 03). Mail the AI emailer sends from them carries the **✦ AI** badge, and *By AI* filters to it.

## The AI Emailer

The **AI Emailer** tab finds leads for the niches and places you choose, checks them, scores how well they fit your notes, and emails approved folders, **10–15 a day by default**, with follow-ups. **When someone replies, it stops and tells a person at once. It never replies itself.**

### Getting access

Nobody has it by default. In **HQ**, grant:

- **Acquisition → emailer** (*view* to see it, *edit* to chat, create targets and campaigns, and run discovery);
- **Acquisition → emailer_config** (*edit* to change Settings and the schedule, and to **approve** rubrics and campaigns).

### Setting it up (once)

Open **AI Emailer → Settings**:

1. **Runs as**: the person whose permissions the background work uses. They need *emailer edit*.
2. **Sender address**: one of Acquisition's mailboxes. The **Sender health** card checks it: the domain verified in Resend, SPF, DKIM, DMARC, replies routed to Pleiades, and bounces being reported. Sort out anything red first.
3. **Company postal address** (it goes in every footer), **countries** that may be emailed, and **who gets replies** and **the daily report**.
4. Limits: daily emails, whether **follow-ups count toward the limit** (a checkbox), the number of follow-ups and the days between them, send days and hours, gaps, warm-up.
5. Models (Workers AI, per task), data sources and their daily limits, and API keys. Keys are write-only: you see *set ✓ ··1234*, never the key.
6. Leave **Test mode** on at first: the emailer then writes AI-marked **drafts** in the sender mailbox and sends nothing. Each test day advances to the next leads instead of re-drafting the same ones. When you turn Test mode **off** to go live, leads that only ever received a test draft are automatically eligible again and receive their real email (the earlier drafts stay in the Drafts folder as history).

Some safety lines can't be crossed from Settings: at most 40 emails a day and 6 per lead, a spam complaint always pauses the campaign, every email carries the postal address and an unsubscribe link, and nothing is ever sent without an approved campaign.

### Telling it what to look for (Targets)

1. **New target**: a niche (*private dental clinics*), places (*Lahore, PK; Karachi, PK*), and **notes** on what makes a good or bad lead (*owner-run only, must offer implants, avoid hospitals*). Add filters if you like: minimum Google rating and reviews, excluded keywords, the offer and call to action, how many to find per run, and the minimum fit.
2. **Compile rubric**: the notes become a short checklist (*must*, *strong*, *nice*). Read it.
3. **Approve rubric** (needs emailer_config). Nothing runs on a rubric until a person approves it. Changing the niche or notes means compiling and approving again.
4. **Schedule**: put the target on weekdays, or on a specific date with notes for that day. A date replaces the weekday rotation for that day. By default, leads are found **the evening before**.
5. **Find leads now** runs discovery straight away.

New leads land in the target's own folder (marked ✦) in Leads & Contacts. **Why this score** on a lead shows every piece of evidence and where it was seen, each checklist verdict with the quote it rests on, and what has been sent.

### Mailing a folder (Campaigns)

1. **New campaign**: the folder, the target, the **brief** (what we offer, to whom, the tone, the ask), new leads per day, follow-up days, minimum confidence.
2. **Preview** writes two sample emails for real leads. Nothing is sent or saved.
3. **Ask for approval**, then someone with emailer_config **approves**. Editing the brief, folder, sender, limits or follow-ups afterwards sends it back for approval.
4. During the send window, the day's emails go out spaced apart. Follow-ups go in the same thread. **Pause** stops everything at once.

A lead is emailed only if all of these hold:
- the address passed the checks and the lead meets the confidence and fit scores;
- its country is allowed;
- it has not replied, opted out, bounced or been marked do-not-contact;
- it is not on the suppression list.

### Replies, opt-outs and the report

- A **reply** stops that lead's sequence, records whether they are *interested*, *not interested* and so on, tags the message **Reply to AI outreach** in the mailbox, and emails the reply recipients straight away. Out-of-office replies are recognised and don't count.
- **"Stop"**, the **unsubscribe** link, a **bounce** or a **spam complaint** suppresses the address for good. A complaint, or a high bounce rate, also pauses the campaign.
- At the report time, the **daily report** goes to the report recipients. It covers what was sent, replies, new leads, campaign progress, budgets used, problems, and what is scheduled for tomorrow.
- **Chat** answers questions and drafts targets and campaigns (*"Set up a target for gyms in DHA Lahore, 4.5 stars and up"*). It can't approve, change Settings or send.
- **Runs** shows every discovery, send day and report, with each job's result or the reason it failed.

# Part 2 — How it is built

## Routes (`src/routes/acquisition.ts`, `/api/acquisition`)

`requireAppAccess('acquisition')`, then per feature: `campaigns`, `contacts`, `content`, `sprints`, `tasks`, `funnels`, `outreach`, `activity`, `deals`, `lead_groups`, `email`. Notable routes:

| Route | Notes |
|---|---|
| `GET /contacts?group=<id|unsorted>&status=&stage=&owner=` | Filtered lead list |
| `POST /contacts` | Spread body (module convention), email lower-cased, **409** on a duplicate, default group `lgrp_manual` |
| `PATCH /contacts/:id` | 409 on an email clash, `groupId` validated, form dates coerced to timestamps, `updated_at` stamped |
| `POST /contacts/intake` | The website's lead magnet. Narrow payload, idempotent on `lower(email)`, files into `lgrp_website`, records `leads_activity`. Authorised by an `x-api-key` whose login (`usr_site_intake`, `password_hash='!no-login'`) holds only `acquisition/contacts` edit |
| `GET/POST/PATCH/DELETE /lead-groups` | Allowlisted bodies; `website` kind and `isSystem` are not settable; system groups are immutable; delete **releases** leads (one batch) |
| `POST /lead-groups/:id/import` | Spreadsheet rows, ≤100 per call, already split into `core` (allowlisted `IMPORTABLE_LEAD_FIELDS`) and `custom` (declared group fields). Adds new `fields` to the group, dedupes on `lower(email)` within the batch and against the table, fills blanks only (`onDuplicate: fill|skip`, `moveExisting`). One `db.batch`. Needs `lead_groups` **and** `contacts` edit |
| `POST /lead-groups/:id/leads` | Move up to 500 leads (`:id = unsorted` removes them from any group). Needs `lead_groups` **and** `contacts` edit |
| `GET /outreach/agent?start_date&end_date` | AI-sent counts per day, registered **before** `/outreach/:id` |

## Data (migration 0057)

- `lead_groups`: `group_id`, `name` (unique on `lower(name)`), `kind` (`agent|website|manual|import`), `is_system`, `created_by`.
- `contacts_leads` gained ~35 columns: `group_id`; person and company fields; `whatsapp`, `phone_secondary`, `socials` (JSON); Google Maps (`google_place_id` unique when set, rating, review count, URL); data trust (`email_status` default `unverified`, `email_verified_at`, `phone_status`, `confidence_score`, `enrichment` JSON); outreach state (`outreach_status` default `new`, `touch_count`, first/last contacted, `next_followup_at`, `replied_at`, `reply_classification`, `do_not_contact`); `notes`, `updated_at`. **Unique index on `lower(email)`**.
- `group_id NULL` means **Unsorted**, a state rather than a row.
- Other tables: `campaigns`, `leads_activity`, `funnels_pipelines`, `content_calendar`, `sprints`, `acq_tasks` (legacy), `outreach_logs`, `deal_pipelines`, `deal_stages`, `deals`.

## Spreadsheet import (migration 0060, `src/leads/import.ts`)

- `lead_groups.fields` (JSON `[{key,label,type}]`) and `contacts_leads.custom_fields` (JSON `{key: value}`). JSON rather than a column per header: a spreadsheet's columns are the operator's, not the schema's.
- **Parsing is in the browser** (`apps/web/src/lib/spreadsheet.ts`, SheetJS 0.20.3 from cdn.sheetjs.com — the npm registry copy is 0.18.5 with open advisories — lazy-loaded as its own chunk). Unzipping a workbook is far beyond the Free plan's 10 ms CPU. Cells are read as displayed, except a General-format number shown as `4.47701E+11` (the value is used, so a phone keeps its digits) and dates (`YYYY-MM-DD`, read in UTC because that is how SheetJS builds them).
- **Matching is rules** (`apps/web/src/lib/leadImport.ts`): exact header synonyms → the group's existing fields by label → a field name plus qualifier words only, when exactly one fits → value sniffing (≥80%) → a new group field typed from its values. Each built-in field is claimed once.
- **The server trusts none of it**: `core` keys are an allowlist (a file cannot set `outreach_status`, `fit_score`, `do_not_contact`, `group_id`…), custom keys must be declared fields, values are trimmed and capped at 2,000 chars, at most 80 fields per group. `test/lead-import.test.ts` pins the client catalogue to the server allowlist.
- The lead form shows a group's fields as `cf_<key>`; `POST`/`PATCH /contacts` fold those into `custom_fields` for the lead's own group only, and never write `customFields` from a body.

## Why the tracker's AI counts are not columns

`OutreachTracker.tsx` autosaves its **whole** record 1.2 s after any change. If the agent incremented `outreach_logs.emails_sent`, a tab left open since morning would overwrite the agent's number with its stale one on the next keystroke. So the counts are **computed from `email_messages`** (`sent_by_agent IS NOT NULL`, joined to `email_delivery.sent_at`, bucketed by day in `Asia/Karachi`; a follow-up is `agent_ref.step > 0`). Rows cannot drift, and the form cannot overwrite them.

## Tests

`test/lead-intake.test.ts`, `test/lead-import.test.ts` (column matching, cell reading, the allowlist, duplicates, hand edits), `test/lead-groups.test.ts` (folders, release-on-delete, duplicates in every path, intake case-insensitivity, the grant), `test/agent-mail.test.ts` (the AI marker and the tracker counts).

## The AI emailer: how it is built

See CLAUDE.md (*The Acquisition AI emailer*), ADR 0011 and `docs/acquisition-emailer-plan.md`.

```flow
Targets | Niche, places, notes → approved rubric
Discover | Places + search, deduped before spending
Enrich | HTMLRewriter, evidence rows, built-in checks
Score | Confidence (data) + fit (quote-checked rubric)
Send | Planned in code, re-checked, via enqueue()
Replies | Inbound hook → stop → alert a person
```

| File (`src/outreach/`) | Role |
|---|---|
| `config.ts` | Typed settings, floors, history, encrypted provider keys |
| `io.ts` | The `Deps` seam (fetch, model, embeddings, clock); the gateway with a fallback |
| `usage.ts`, `llm.ts` | Budgets counted from rows; tool-less JSON model calls |
| `providers.ts` | Google Places, Tavily/Brave/Serper, Tavily extract, Reoon/ZeroBounce, DNS over HTTPS |
| `extract.ts`, `validate.ts` | Page reading; address and phone checks; the confidence score |
| `fit.ts`, `score.ts` | Rubric compile, quote-checked judgement, the fit score |
| `discover.ts`, `enrich.ts` | Phases 1 and 2 |
| `campaigns.ts`, `writer.ts`, `send.ts` | Approval hash, eligibility (with `blockingSendStatuses` / `reclaimableSendStatuses` and paginated filtering), writing + footer, planning (including reclaiming `drafted` when live, `skipped` and `failed` rows) + the send job |
| `suppress.ts`, `delivery.ts`, `replies.ts`, `report.ts` | Opt-outs and unsubscribe tokens; bounces and complaints; replies; the daily report |
| `jobs.ts`, `tick.ts` | The D1 job queue and the cron heartbeat |

Routes are `src/routes/emailer.ts` (`/api/acquisition/emailer/*`, gated on `emailer` / `emailer_config`) and `src/routes/unsubscribe.ts` (`/api/public/unsubscribe/:token`). The chat is `src/agents/outreach/`. The UI is `components/EmailerPanel.tsx` with `EmailerTargets`, `EmailerCampaigns`, `EmailerRuns`, `EmailerSettings` and `LeadInsight`. Tests: `test/outreach-units.test.ts` and `test/outreach-pipeline.test.ts` (end to end with fake providers and model).
