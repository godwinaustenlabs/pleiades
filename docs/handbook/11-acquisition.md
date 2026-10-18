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

### A lead

**+ Add** (or *Import CSV*) creates leads **in the folder you are looking at**. A lead has:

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

## The AI cold emailer (being built)

An agent that will find leads (Google Maps and web search), check them against several sources, score how well they match the niche, location and notes you set for each day, file them into a folder, and send **10–15 personalised cold emails a day** with follow-ups from an address you choose. Every reply is reported **instantly** to people you name, and **the AI never replies itself**. A daily report goes to the people you configure. Everything is tunable in its Settings page: limits, whether follow-ups count, schedule, models, sources, countries.

**Status (18 October 2026):** milestone 1 is built (folders, the wider lead record, the AI badge in mail, AI counts in the tracker). Discovery, scoring, sending and replies follow in milestones 2–6. The full design is `docs/acquisition-emailer-plan.md`.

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
| `POST /lead-groups/:id/leads` | Move up to 500 leads (`:id = unsorted` removes them from any group). Needs `lead_groups` **and** `contacts` edit |
| `GET /outreach/agent?start_date&end_date` | AI-sent counts per day, registered **before** `/outreach/:id` |

## Data (migration 0057)

- `lead_groups`: `group_id`, `name` (unique on `lower(name)`), `kind` (`agent|website|manual|import`), `is_system`, `created_by`.
- `contacts_leads` gained ~35 columns: `group_id`; person and company fields; `whatsapp`, `phone_secondary`, `socials` (JSON); Google Maps (`google_place_id` unique when set, rating, review count, URL); data trust (`email_status` default `unverified`, `email_verified_at`, `phone_status`, `confidence_score`, `enrichment` JSON); outreach state (`outreach_status` default `new`, `touch_count`, first/last contacted, `next_followup_at`, `replied_at`, `reply_classification`, `do_not_contact`); `notes`, `updated_at`. **Unique index on `lower(email)`**.
- `group_id NULL` means **Unsorted**, a state rather than a row.
- Other tables: `campaigns`, `leads_activity`, `funnels_pipelines`, `content_calendar`, `sprints`, `acq_tasks` (legacy), `outreach_logs`, `deal_pipelines`, `deal_stages`, `deals`.

## Why the tracker's AI counts are not columns

`OutreachTracker.tsx` autosaves its **whole** record 1.2 s after any change. If the agent incremented `outreach_logs.emails_sent`, a tab left open since morning would overwrite the agent's number with its stale one on the next keystroke. So the counts are **computed from `email_messages`** (`sent_by_agent IS NOT NULL`, joined to `email_delivery.sent_at`, bucketed by day in `Asia/Karachi`; a follow-up is `agent_ref.step > 0`). Rows cannot drift, and the form cannot overwrite them.

## Tests

`test/lead-intake.test.ts`, `test/lead-groups.test.ts` (folders, release-on-delete, duplicates in every path, intake case-insensitivity, the grant), `test/agent-mail.test.ts` (the AI marker and the tracker counts).

## The AI emailer: architecture in brief

From `docs/acquisition-emailer-plan.md`. Read the plan before building any milestone.

```flow
Targets | Niche, locations, notes per day → approved rubric
Discover | Google Places + Tavily, deduped
Enrich | HTMLRewriter / Browser Rendering, evidence rows
Score | Confidence (data) + fit (rubric), in code
Send | 10–15/day, spaced, idempotent, via enqueue()
Replies | Inbound hook → stop sequence → alert humans
```

- **Same Worker** (ADR 0001): a new `OutreachAgent` Durable Object for chat and **Workflows** for the background phases (one instance per lead, so it fits the Free plan's 50 subrequests and 10 ms per step). A gateway `pleiades-outreach-agent`.
- **Code decides who, when and how many. The model only writes and judges**, in tool-less calls whose outputs are schema-checked. Recipients and sender come from rows, never from model output, which is the defence against prompt injection from scraped pages and replies.
- **Human gates in code:** approving a campaign and approving each compiled rubric (`agent_approvals`).
- **Exactly once:** `UNIQUE(campaign, contact, step)` plus the outbox idempotency key `outreach:<campaign>:<contact>:<step>`.
- **Safety floors:** unsubscribe link and postal address always added by code, a suppression list that outlives leads, auto-pause on complaints and on bounce rates, a hard daily ceiling, and a transactional reserve on the shared Resend quota.
- **Configured, not coded:** everything in its Settings page (`outreach_config`), with provider keys stored encrypted (`OUTREACH_CONFIG_KEY`). `TAVILY_API_KEY` and `GOOGLE_PLACES_API_KEY` are already set as secrets but read by nothing yet.
