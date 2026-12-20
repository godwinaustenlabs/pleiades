# Pleiades AI Emailer — Complete User Guide & How It Works

A step-by-step guide to configuring, operating, monitoring, and understanding the **Acquisition → AI Emailer** inside Pleiades.

> **Core philosophy:** The AI Emailer finds businesses, reads their websites, checks their contact details, scores how well they match your criteria, and sends personalised cold outreach emails (with follow-ups) on a safe daily schedule. **When a prospect replies, the sequence stops immediately and alerts a human. The agent never replies to a prospect.**

---

## Table of Contents

1. [How the AI Emailer Works (Architecture & Flow)](#1-how-the-ai-emailer-works-architecture--flow)
2. [What Code Decides vs What AI Decides](#2-what-code-decides-vs-what-ai-decides)
3. [Permissions & Getting Access](#3-permissions--getting-access)
4. [First-Time Setup (Settings Tab)](#4-first-time-setup-settings-tab)
5. [Managing Lead Folders & Importing Spreadsheets](#5-managing-lead-folders--importing-spreadsheets)
6. [Step-by-Step: Creating, Approving & Scheduling Targets](#6-step-by-step-creating-approving--scheduling-targets)
7. [Step-by-Step: Creating, Previewing & Launching Campaigns](#7-step-by-step-creating-previewing--launching-campaigns)
8. [Test Mode vs Live Mode (and How Draft Reclaiming Works)](#8-test-mode-vs-live-mode-and-how-draft-reclaiming-works)
9. [Daily Send Budget, Warm-Up & Resend Quota Math](#9-daily-send-budget-warm-up--resend-quota-math)
10. [Using the Built-In Chat Assistant](#10-using-the-built-in-chat-assistant)
11. [Monitoring: Overview, Runs, Lead Insight, Tracker & Email Tab](#11-monitoring-overview-runs-lead-insight-tracker--email-tab)
12. [Replies, Out-of-Office, Unsubscribes, Bounces & Suppressions](#12-replies-out-of-office-unsubscribes-bounces--suppressions)
13. [The Daily Report & Campaign Completion](#13-the-daily-report--campaign-completion)
14. [Hard Safety Floors & Legal Compliance Notes](#14-hard-safety-floors--legal-compliance-notes)
15. [Troubleshooting Playbook](#15-troubleshooting-playbook)
16. [Technical Reference (Tables, Routes, Files & Cron)](#16-technical-reference-tables-routes-files--cron)

---

## 1. How the AI Emailer Works (Architecture & Flow)

The AI Emailer runs on Pleiades' existing 5-minute Cloudflare Worker cron (`*/5 * * * *`). Instead of using heavy workflow runners, every unit of work is stored as a row in D1 (`outreach_runs` and `outreach_jobs`) and executed one job per Worker invocation so it stays cleanly inside the Workers Free plan limits.

```mermaid
flowchart LR
    A["1. Targets\n(Niche, places, notes)"] --> B["Human Approval\n(Rubric hash)"]
    B --> C["2. Discovery\n(Google Places + Web Search)"]
    C --> D["3. Dedupe\n(Skip leads, clients,\nsuppressions, directories)"]
    D --> E["4. Enrich\n(HTMLRewriter + Tavily\n+ DNS + Evidence rows)"]
    E --> F["5. Score\n(Confidence + Quote-checked Fit)"]
    F --> G["6. Campaign\n(Folder + Brief + Limits)"]
    G --> H["Human Approval\n(Campaign hash)"]
    H --> I["7. Daily Plan\n(Follow-ups first, then\nhighest-fit new leads)"]
    I --> J["8. Send Job\n(Re-checks everything,\nwrites email + footer)"]
    J --> K["Resend Outbox\n(Idempotency key)"]
    K --> L["Replies / Bounces /\nUnsubscribes"]
    L --> M["Stop sequence,\nsuppress if needed,\nalert humans"]
```

### The Daily Heartbeat (`outreachTick`)

Every 5 minutes, if **Emailer on** is enabled and **Runs as** is configured, the cron tick executes four idempotent steps in order:

1. **Discovery:** Once the configured `discovery_time` arrives, finds targets scheduled for today (if `same_morning`) or tomorrow (if `evening_before`, the default) and queues `enrich` jobs.
2. **Send Planning:** On enabled `send_days`, while inside `send_window`, calls `planDay()` once per active campaign per local date. It selects due follow-ups first, then eligible new leads, and creates timed `send` jobs spaced randomly across the send window.
3. **Daily Report:** Once `report_time` arrives, generates and sends the end-of-day report once per local date (and auto-completes campaigns with nothing left to send).
4. **Job Dispatch:** Claims up to `concurrency` due jobs (leased for 5 minutes) and invokes each one through `POST /api/acquisition/emailer/jobs/:id/run` running as the configured `actor_user_id`.

Because every run, job, send, and email delivery uses a unique database key, overlapping ticks, retries, or clicking **Run a tick now** will never duplicate work or double-send an email.

---

## 2. What Code Decides vs What AI Decides

A core design rule of the AI Emailer is strict separation of authority:

| Handled in Deterministic Code (Never AI) | Handled by Workers AI (Tool-less JSON) |
|---|---|
| Who gets emailed (`eligibleNewLeads`, `dueFollowups`) | Compiling target notes into a structured rubric checklist |
| Email/phone/WhatsApp extraction (`HTMLRewriter`, regex, JSON-LD) | Summarising a business website (`summary`, `services`, `people`, `hooks`) |
| Email DNS/MX checks & confidence score | Judging each rubric criterion (`pass` / `fail` / `unknown` with exact page quote) |
| Verifying every AI quote actually appears on the scraped page | Writing the email subject & body from your brief and verified hooks |
| Daily budgets, warm-up math, send window & spacing | Classifying human replies (`interested`, `not_interested`, `unsubscribe`, `other`) |
| Appending postal address, signature & signed unsubscribe link | Answering questions & drafting targets/campaigns in the Chat tab |
| Stopping sequences on reply, opt-out, bounce or complaint | — |
| Checking approval hashes before running | — |

Any contact detail hallucinated by a model is ignored. Any fit verdict whose quote cannot be found verbatim in the fetched webpage text is automatically downgraded to `unknown`.

---

## 3. Permissions & Getting Access

Nobody has access to the AI Emailer by default — not even someone who holds every other Acquisition permission. Access is split into **two separate features** managed in **HQ (`/admin`)**:

| Feature | View | Edit |
|---|---|---|
| `acquisition / emailer` | Open Overview, Targets, Campaigns, Runs; view Lead Insight | Use Chat, create/edit Targets & Campaigns, compile rubrics, preview emails, pause campaigns, trigger discovery/rescore/retry-failed, add manual suppressions |
| `acquisition / emailer_config` | Open the Settings tab and inspect Sender Health / change history | Edit Settings & API keys, run ticks manually, edit the Discovery Schedule, **approve rubrics & campaigns**, resume paused campaigns, remove suppressions |

> **Tip:** Grant these permissions on the **Post / Appointment** in HQ whenever the access belongs to a role (e.g., Head of Growth), or directly on the **User** for a contractor or standalone account.

---

## 4. First-Time Setup (Settings Tab)

Open **Acquisition → AI Emailer → Settings**. Changes are staged locally until you click **Save** in the floating bar at the bottom. Every save is validated all-or-nothing (if one field is invalid, none of the patch is saved) and recorded in **Recent changes** with a one-click **Revert** button.

### General
- **Emailer on (kill switch):** Off stops every background tick, discovery, send plan, and already-queued send job at once.
- **Test mode (`dry_run`):** When checked, the emailer writes AI-marked drafts into the sender mailbox's **Drafts** folder and sends nothing over Resend. Leave this **on** during initial setup.
- **Runs as (`actor_user_id`):** The person whose permissions every background job uses. They must hold `acquisition / emailer` edit (or be superadmin); the server refuses to save anyone else.
- **Timezone:** IANA timezone (default `Asia/Karachi`) used for send windows, discovery time, report time, and business-day calculations.

### Sending
- **Sender address (`sender_mailbox_id`):** Must be an active **Acquisition app mailbox** (e.g., `hello@godwinausten.org`). Mail sent by the agent automatically appears in Acquisition → Email.
- **Sender name & Signature:** Displayed in the `From` header and email footer.
- **Daily email limit:** 1–40 (hard ceiling is **40**).
- **Follow-ups count toward the daily limit:**
  - When **checked**: `followups + new leads <= effective ceiling`.
  - When **unchecked**: follow-ups have their own `daily_followup_limit`, and `daily_limit + daily_followup_limit` still cannot exceed **40**.
- **Number of follow-ups:** 0–5 (so at most 6 total emails per lead).
- **Days between touches:** Comma-separated positive integers (e.g., `3, 7`). Must have at least as many entries as `followup_count`.
- **Count business days only:** Skips weekends when scheduling follow-ups.
- **Send days:** Mon–Sun toggle pills controlling which days `planDay()` runs.
- **Send window:** Local start/end times (e.g., `10:00` to `16:00`). End must be after start.
- **Gap between sends (minutes):** Random jitter interval between scheduled sends (e.g., `8` to `25` minutes) so emails go out naturally instead of in a burst.
- **Warm-up for a new sender:** Starts at `start` emails on day 1 and adds `step` emails per distinct local date that has at least one `sent` email from that mailbox (e.g., start `3`, step `2` → 3, 5, 7, 9…).
- **Reserved for password resets and notifications:** Number of emails held back from Resend's 90/day app quota for transactional mail (default `40`).
- **Company postal address:** Required before live sending. Automatically appended to every email footer.
- **Disclose AI:** Optional line in the footer noting the message was drafted with AI.

### Targeting and Quality
- **Countries that may be emailed:** Two-letter ISO 3166-1 codes (e.g., `PK, GB, AE`). `UK` is automatically normalized to `GB`, and `EL` to `GR`. Leads with unknown country are never emailed.
- **When to find each day's leads:** `evening_before` (default `19:00`) or `same_morning`.
- **Minimum confidence:** Default threshold (0–100) for new campaigns.
- **Minimum fit:** Fallback threshold (0–100) when a target doesn't set its own.
- **Similarity threshold:** Cosine similarity cutoff (0–1, default `0.3`) below which a lead skips LLM fit judgement to save neurons.
- **Search Google Maps / Search the web:** Enable or disable either discovery source.
- **Email role addresses:** Whether addresses like `info@`, `hello@`, `admin@` may be mailed.
- **Email likely_valid addresses:** Whether addresses that pass built-in checks (syntax, MX record, non-disposable, domain match) may be mailed without a paid verifier.

### AI Models (Workers AI)
Configure the model ID for each task (`model_chat`, `model_extract`, `model_judge`, `model_write`, `model_classify`, `model_embed`). Select **Custom…** to enter any `@cf/vendor/model` ID — the server runs a live test call before saving so typos fail immediately.

- **Daily neuron budget:** Shared Workers AI Free allowance is 10,000 neurons/day (default cap `6,000`). When exhausted, jobs defer to `00:05 UTC` the next day **without** burning retry attempts.

### Data Sources, Daily Limits & API Keys
- **Web search provider:** `tavily` (default), `brave`, `serper`, or `none`.
- **Email checking (verifier):** `none` (built-in free checks only), `reoon`, or `zerobounce`.
- **Daily limits:** `places_daily_limit`, `search_daily_limit`, `verify_daily_limit`, `extract_daily_limit`, and `concurrency` (jobs dispatched per 5-minute tick, 1–10).
- **API keys:** Stored encrypted with AES-GCM under `OUTREACH_CONFIG_KEY`. Write-only — the UI only ever displays `set ✓ ··1234`. Keys saved in Settings override Worker secrets (`TAVILY_API_KEY`, `GOOGLE_PLACES_API_KEY`).

### People
- **Daily report goes to:** Comma-separated email addresses receiving the end-of-day report.
- **Report time:** Local time (default `16:30`) when the daily report runs.
- **Replies are reported at once to:** Required before live sending. Comma-separated email addresses alerted immediately whenever a prospect replies.

### Sender Health Card
Automatically checks six live signals for your chosen sender domain. Fix anything red before going live:

1. **Domain verified in Resend** (note: send-only keys cannot list domains, so once Resend accepts at least one email from that domain, the check turns green).
2. **SPF published** (`v=spf1` TXT record on the domain or `send.<domain>`).
3. **DKIM published** (`resend._domainkey.<domain>`).
4. **DMARC published** (`_dmarc.<domain>`).
5. **Replies reach Pleiades** (MX points to `mx.cloudflare.net` for Cloudflare Email Routing).
6. **Delivery webhook live** (`RESEND_WEBHOOK_SECRET` set and at least one Resend webhook event applied).

---

## 5. Managing Lead Folders & Importing Spreadsheets

Leads live in **Acquisition → Leads & Contacts**, organized into **folders (lead groups)**:

- **All leads** — every lead in Acquisition.
- **Website leads** (`lgrp_website`) — system folder populated automatically by `godwinausten.org` intake.
- **Manual** (`lgrp_manual`) — system folder for manually created leads.
- **AI Emailer folders** (marked with ✦) — created automatically for each Target.
- **Custom / Imported folders** — created via **New group**.
- **Unsorted** — leads with no folder (`group_id IS NULL`). Deleting a folder never deletes leads; it moves them to Unsorted.

### Importing a Spreadsheet (CSV, `.xlsx`, `.xls`, `.ods`, `.numbers`)
1. Click **New group** (to create a folder with a file) or open a folder and click **Import**.
2. Parsing happens entirely in your browser (nothing is uploaded until you confirm). Multi-sheet files let you pick a sheet.
3. Review every column match: known headers and recognizable values (emails, URLs, phones, LinkedIn, Maps links) map to built-in lead fields. Unmatched columns become custom fields on that folder.
4. Choose duplicate handling for existing email addresses (**fill blank fields only** or **leave alone**, optionally moving them into this group).
5. Click **Import** — every duplicate check is enforced on `lower(email)`.

> **Important:** Imported spreadsheets cannot overwrite protected outreach fields (`outreach_status`, `fit_score`, `do_not_contact`, `group_id`).

---

## 6. Step-by-Step: Creating, Approving & Scheduling Targets

A **Target** defines what kinds of businesses the emailer should search for and how to score them. Open **AI Emailer → Targets**.

### Step 1: Create a Target
Click **New target** and fill in:
- **Name:** Short label (e.g., `Aesthetics Clinics · UK`). A new ✦ folder with this name is created automatically in Leads & Contacts.
- **Niche:** Plain phrase (e.g., `private aesthetics clinics`).
- **Locations:** `City, CC` pairs separated by `;` or new lines (e.g., `London, GB; Manchester, GB`). `UK` is converted to `GB`.
- **Notes:** Free-text description of what makes a good or bad lead (e.g., *"Independent, owner-run clinics only. Must offer dermal fillers or laser treatments. Avoid NHS trusts and franchises."*).
- **Optional filters:** Minimum Google rating, minimum review count, excluded keywords, offer, call to action (may contain one link), leads to discover per run (default `40`), and minimum fit score to email (default `60`).

### Step 2: Compile the Rubric
Click **Compile rubric**. Workers AI converts your niche and notes into a structured checklist with three weights:
- **`must`** — mandatory requirement. Failing **any** `must` disqualifies the lead (`fit_score = NULL`).
- **`strong`** — heavily weighted positive signal.
- **`nice`** — bonus signal.

### Step 3: Approve the Rubric (Human Gate #1)
Someone with **`acquisition / emailer_config` edit** clicks **Approve rubric**.
- Approval stores a hash of the current `niche` + `notes`.
- Nothing can run on a target until its rubric is approved.
- If you later edit `niche` or `notes`, you must **Recompile rubric** and **Approve rubric** again.

### Step 4: Schedule It (or Run Immediately)
- Use the **Schedule** grid at the bottom of the Targets view (requires `emailer_config` edit):
  - **Weekday rotation:** Assign a target to run every Monday, Tuesday, etc.
  - **Specific date override:** Add a date entry (with optional day notes). A date entry replaces that weekday's rotation for that single day.
- Or click **Find leads now** to run discovery immediately.
- Click **Re-score leads** after updating scoring rules or a rubric to re-judge all leads already found for that target.

### What Happens During Discovery & Enrichment
1. Searches Google Places API (New) and/or your configured web search provider (Tavily/Brave/Serper).
2. **Dedupes before spending:** Skips domains/places that are already leads, existing clients, suppressed/excluded domains, social/directory sites, missing required websites, or below minimum rating/reviews.
3. For each new candidate, queues an `enrich` job that fetches the site (respecting `robots.txt`), falls back to Tavily Extract if a site blocks direct fetching (e.g., 403/JS-heavy), extracts emails/phones/WhatsApp/socials deterministically via `HTMLRewriter`, checks DNS MX records, optionally runs a paid verifier, writes `lead_evidence` rows, and computes `confidence_score` (0–100).
4. Queues a `score` job that checks rubric similarity and asks the judge model for pass/fail/unknown verdicts with exact quotes. Any fabricated quote is downgraded to `unknown`. Note: thin sites whose criteria are mostly `unknown` keep a neutral score (50) instead of being discarded.

---

## 7. Step-by-Step: Creating, Previewing & Launching Campaigns

A **Campaign** mails one lead folder, from one sender mailbox, using one brief. Open **AI Emailer → Campaigns**.

### Step 1: Create a Draft Campaign
Click **New campaign**:
- **Name:** Internal label (e.g., `Clinics in UK`).
- **Target:** Picking a target automatically selects that target's lead folder (so you don't accidentally mail an empty folder).
- **Lead folder to email:** Which group's `new` leads to pull from.
- **New leads per day:** Cap on fresh first-touch emails per day for this campaign (subject to the global daily limit and warm-up).
- **Brief:** At least 20 characters describing what you offer, who it's for, tone, and the call to action.
- **Follow-up after (days):** Comma-separated business days after each touch (e.g., `3, 7`).
- **Minimum confidence:** Minimum `confidence_score` (0–100) required to email a lead.

### Step 2: Preview Real Sample Emails
Click **Preview** on your draft. The emailer writes sample emails for up to 2 real leads in the folder using your brief and their enriched data. **Nothing is sent or saved.**

### Step 3: Ask for Approval & Approve (Human Gate #2)
1. Click **Ask for approval** (moves status from `draft` → `pending_approval`).
2. Someone with **`acquisition / emailer_config` edit** clicks **Approve**.
   - Approval records an SHA-256 `approval_hash` of: `groupId`, `targetId`, `mailboxId`, `brief`, `dailyNewCap`, `followupDays`, `minConfidence`.
   - **Any edit** to any of those fields automatically drops an active or paused campaign back to `pending_approval`, cancels queued sends, and stops sending until approved again.

### Step 4: Check Eligibility Warnings
Each campaign card displays:
- `X contacted · Y replied · Z follow-ups pending · W eligible now`
- If the campaign points at a different folder from its target, a **warning banner** appears.
- If `eligibleNow` is `0`, a breakdown lists the exact first rule each `new` lead failed (for example: `12 × country US not allowed · 5 × confidence below 70 · 3 × already drafted (test mode)`).

### Step 5: Pause or Resume Anytime
- **Pause** (`emailer` edit): Immediately pauses the campaign, cancels all currently `planned` sends, and resets `queued` leads back to `new` (they will be cleanly reclaimed if you resume later).
- **Resume** (`emailer_config` edit): Resumes the campaign if its approval hash still matches (otherwise sends it back to `pending_approval`).

---

## 8. Test Mode vs Live Mode (and How Draft Reclaiming Works)

Understanding the five statuses in `outreach_sends` explains how both Test Mode and Live Mode behave safely:

| `outreach_sends.status` | Meaning | In Test Mode (`dry_run: true`) | In Live Mode (`dry_run: false`) |
|---|---|---|---|
| `planned` | Scheduled & waiting in the job queue | **Blocks** (won't double-plan) | **Blocks** (won't double-plan) |
| `sent` | Delivered live through the outbox | **Blocks** (never sent twice) | **Blocks** (never sent twice) |
| `drafted` | Written to Drafts folder during test mode | **Blocks** (advances to next leads each day!) | **Reclaimable** (gets its real live email!) |
| `skipped` | Cancelled by pause, edit, kill switch, or skip rule | **Reclaimable** (if lead itself is still eligible) | **Reclaimable** (if lead itself is still eligible) |
| `failed` | Outbox refused (e.g., daily cap reached) | **Reclaimable** (retried next day) | **Reclaimable** (retried next day) |

### Recommended Launch Workflow
1. Start with **Test mode ON** and **Emailer ON**.
2. Approve a target and campaign, then let it run for 1–2 days (or click **Run a tick now** during the send window).
3. Each test day advances through new leads in the folder and writes AI-marked drafts in **Acquisition → Email → Drafts**. Leads remain `new`.
4. Read the drafts to verify tone, accuracy, postal address, and unsubscribe link.
5. Once satisfied and **Sender health** is green, turn **Test mode OFF** in Settings (make sure all Live Sending blockers are cleared).
6. On the next send window, leads that previously only got a test draft — or were paused/skipped/cap-failed — are **automatically reclaimed** and emailed live (using a fresh job key `send:<sendId>:<date>` so prior finished jobs never shadow the retry). Your old test drafts stay safely in the Drafts folder as history.

> **Safety guarantee:** Every permanent lead-level skip (`suppressed`, `do not contact`, invalid verifier verdict, replied, bounced, unsubscribed) already updates `contacts_leads` or `outreach_suppressions`, so reclaiming `skipped`/`failed` rows can never re-mail an ineligible lead. Even if a race ever occurred, `email_delivery.idempotency_key` (`outreach:<campaign>:<contact>:<step>`) strictly prevents double-sending.

---

## 9. Daily Send Budget, Warm-Up & Resend Quota Math

Before planning a campaign's day, `computeBudget()` calculates how many emails can be planned:

1. **Global ceiling:** `min(daily_limit, 40)`
2. **Warm-up cap (if enabled):**
   ```
   allowance = warmup.start + warmup.step × (distinct local dates with status = 'sent' from this mailbox)
   ```
   Example (`start = 3, step = 2`): Day 1 sends up to 3, Day 2 up to 5, Day 3 up to 7, etc., until it reaches `daily_limit`.
   *(Note: only actual `sent` days advance warm-up; test-mode drafts do not count.)*
3. **Resend provider cap (live mode only):**
   ```
   resendLeft = max(0, RESEND_DAILY_CAP - transactional_reserve - resendSentTodayUTC)
   providerCap = min(ceiling, resendLeft)
   ```
4. **Follow-ups always get priority over new leads:**
   - If `followups_count_toward_limit` is **on**:
     - `followups = min(dueFollowupCount, providerCap)`
     - `fresh = max(0, min(dailyNewCap, providerCap - followups))`
   - If `followups_count_toward_limit` is **off**:
     - `followups = min(dueFollowupCount, daily_followup_limit, providerCap)`
     - `fresh = max(0, min(dailyNewCap, ceiling, providerCap - followups))`

Eligibility picks leads ordered by `fit_score DESC NULLS LAST, confidence_score DESC`, paginating past filtered-out rows so high-scoring ineligible leads (e.g., wrong country or role address) never starve eligible leads further down the list.

---

## 10. Using the Built-In Chat Assistant

Open **AI Emailer → Chat** (requires `acquisition / emailer` edit). Each user gets a persistent conversation backed by an `OutreachAgent` Durable Object.

### What the Chat Assistant CAN do
- Check live status, budgets, campaigns, schedule, and recent runs
- List lead folders, search leads by group/status, and explain why a lead received its scores
- Draft new targets, update targets, and compile rubrics
- Start immediate discovery runs
- Draft campaigns, generate email previews, and submit campaigns for approval
- Mark a lead do-not-contact or pause a campaign (after confirming with you)

### What the Chat Assistant CANNOT do (by design)
- Approve rubrics or campaigns
- Change Settings or API keys
- Edit the discovery Schedule
- Send emails or reply to leads directly

### Example Prompts
- *"What's the status of the emailer today, and why hasn't Clinics in UK sent anything?"*
- *"Set up a target for private dental clinics in Lahore and Karachi, owner-run only, 4+ stars."*
- *"Explain why Endless Aesthetics got its fit score."*
- *"Draft a campaign for the Clinics in UK folder asking for a 15-minute intro call."*
- *"Preview 2 emails for Clinics in UK."*

---

## 11. Monitoring: Overview, Runs, Lead Insight, Tracker & Email Tab

- **Overview tab:** Live mode banner (`Switched off` / `Test mode` / `Live`), local date & timezone, job queue counts (`queued`, `running`, `failed`), **Before live sending** blocker checklist, daily usage bars (`neurons`, `places`, `search`, `verify`, `extract`), active campaigns, recent runs, and **Run a tick now** (`emailer_config` edit).
- **Runs tab:** Every `discover`, `send`, and `report` run with status and JSON stats (for send runs: `planned`, `reclaimed`, `conflicts`, `followups_due`, `new_eligible`, `budget`, `notes`). Click any run to expand every job inside it (`enrich`, `score`, `send`), attempt count, and exact error or result. Use **Retry failed jobs** after fixing an outage or config issue to re-queue all failed jobs with fresh attempts.
- **Lead Insight (`Why this score`):** Opened from any lead in Leads & Contacts. Displays Confidence, Fit, Email check, enrichment summary, each rubric criterion with its verdict and verbatim quote, similarity score, every `lead_evidence` row with source URL, fetched pages, and the lead's `outreach_sends` timeline.
- **Outreach Tracker:** Shows a read-only **Sent by the AI emailer** section computed directly from `email_messages` (`sent_by_agent IS NOT NULL`), separate from your manual DMs/emails/calls so autosaves can never overwrite AI metrics.
- **Email tab:** AI-authored drafts and sent messages carry the **✦ AI** badge and can be filtered with **By AI**. Replies from prospects are tagged **Reply to AI outreach**.

---

## 12. Replies, Out-of-Office, Unsubscribes, Bounces & Suppressions

Every reply and delivery event runs through non-throwing hooks so inbound mail and webhooks never fail.

### When a Prospect Replies (`email/inbound.ts` → `src/outreach/replies.ts`)
1. Matches the inbound message by thread ID (containing an AI-sent message) or sender email address belonging to a contacted campaign lead.
2. Checks auto-reply headers (`Auto-Submitted`, `X-Autoreply`, `X-Autorespond`, `Precedence: auto_reply`) and subject patterns (`Out of Office`, `Automatic Reply`, etc.):
   - **Out-of-office:** Tagged as `out_of_office`, **no alert**, **no status change**. If a return date is mentioned, pushes `next_followup_at` past their return.
3. Checks explicit stop words (`stop`, `unsubscribe`, `remove me`, `opt out`, `do not contact`):
   - Immediately opts out and suppresses without spending a model call.
4. Otherwise classifies with Workers AI (`interested`, `not_interested`, `unsubscribe`, `other`), updates the lead status, clears `next_followup_at`, cancels any remaining `planned` sends, logs `agent_reply` activity, tags the mailbox message, creates an in-app notification, and immediately emails `reply_alert_recipients`.
   - `not_interested` also sets `do_not_contact = true`.
   - If the AI model is unavailable (outage or budget spent), the reply is classified as `other` — **the sequence still stops and humans are still alerted**.

### Unsubscribe Links (`/api/public/unsubscribe/:token`)
- Every email footer and `List-Unsubscribe` header contains a signed `<contactId>.<HMAC>` link (signed with `OUTREACH_UNSUB_SECRET`).
- **GET** only renders a confirmation button (so automated email security link scanners never accidentally unsubscribe people).
- **POST** (button click or RFC 8058 one-click unsubscribe) validates the HMAC in constant time, suppresses the email address permanently, marks the lead `unsubscribed` + `do_not_contact = true`, cancels planned sends, and logs activity.

### Bounces & Spam Complaints (`email/webhook.ts` → `src/outreach/delivery.ts`)
- **Hard bounce:** Suppresses the address permanently, sets `outreach_status = 'bounced'`, `email_status = 'invalid'`, cancels planned sends.
- **Spam complaint:** Suppresses the address, sets `do_not_contact = true`, **and immediately pauses the campaign** (hard safety floor that cannot be turned off).
- **High bounce rate:** Once a campaign has sent at least **10** emails in the last 7 days, if `(bounced / sent) * 100 > bounce_pause_pct`, the campaign auto-pauses and alerts Acquisition.

### Suppressions (`outreach_suppressions`)
Keyed on lower-cased email address (`ali@example.com`) or whole domain (`@example.com`). Suppressions **outlive deleting a lead, ending a campaign, or re-importing a spreadsheet**. Adding a manual suppression requires `emailer` edit; removing one requires `emailer_config` edit and is audit-logged.

---

## 13. The Daily Report & Campaign Completion

Once `report_time` arrives each day, `sendReport()` creates one report per local date, emails `report_recipients`, and posts an Acquisition notification covering:
- Headline (drafts written in test mode, or live emails/follow-ups/replies)
- Sent counts, delivered, bounced, and grouped skip/failure reasons
- Replies received today
- New leads found & discovery run summaries
- Campaign progress (`contacted`, `eligible left`, `follow-ups pending`, pause reason)
- Budgets used today (`neurons`, `places`, `search`, `verify`, `extract`)
- Any failed jobs from the day
- Targets scheduled for tomorrow (including warnings if a rubric is not approved!)

**Automatic completion:** An active campaign is marked `completed` during the daily report only when it has **contacted > 0 leads**, has **0 eligible new leads left**, and has **0 pending follow-ups**.

---

## 14. Hard Safety Floors & Legal Compliance Notes

These limits are enforced in code and cannot be bypassed from Settings:

- **Maximum daily emails:** `40` (`HARD_CEILING`)
- **Maximum emails per lead:** `6` (1 initial + up to 5 follow-ups)
- **Maximum bounce auto-pause threshold:** `8%`
- **Spam complaint:** Always pauses the campaign
- **Footer:** Always includes company postal address and signed unsubscribe link
- **Human approvals:** Neither a rubric nor a campaign can run unattended without a valid approval hash

### Built-In Country Compliance Guidance
| Code | Summary |
|---|---|
| `PK` | PECA 2016 prohibits unsolicited spam; keep volume low, relevant, and honour instant opt-outs. Confirm with Legal. |
| `GB` | PECR allows B2B email to corporate addresses with an opt-out; sole traders and partnerships need consent. |
| `US` | CAN-SPAM requires accurate headers, a postal address, and honouring opt-outs within 10 days (ours is instant). |
| `AE` | Unsolicited commercial messages are regulated; email business addresses only and honour opt-outs immediately. |
| `SA` | Requires clear sender identity and opt-out; keep to business addresses. |
| `DE` | Cold B2B email generally requires prior consent under UWG §7 — treat as high risk. |
| `FR` | B2B email allowed if relevant to the recipient's role, with an opt-out. |

---

## 15. Troubleshooting Playbook

### Campaign is Active & Live, but Sends `planned: 0` Every Day
Check **Runs** → open the latest `send` run:
1. **`"skipped"` with blocker message:** Check Settings for missing postal address, sender mailbox, allowed countries, reply alert recipients, or stale campaign approval.
2. **`"budget": 0`:** Either Resend's daily reserve consumed the quota, or `daily_limit` / `warmup` is 0.
3. **`"new_eligible": 0`:** Open **Campaigns** and read the yellow breakdown box (e.g., wrong country, `confidence below 70`, `fit below 60`, wrong folder, or all leads `already sent` / `already drafted (test mode)`).
4. **Historical head-of-line deadlock (fixed Dec 2026):** Previously, if top-ranked leads had `drafted` (from test mode), `skipped` (from a pause/edit), or `failed` (from a cap) rows in `outreach_sends` while `outreach_status` remained `'new'`, `eligibleNewLeads()` kept selecting them and `INSERT ... ON CONFLICT DO NOTHING` produced `planned: 0` indefinitely. Today, `eligibleNewLeads()` filters blocking statuses via `NOT EXISTS` (paginating past JS-side filters), and `planDay()` atomically reclaims `drafted` (in live mode), `skipped`, and `failed` rows with a fresh job key `send:<sendId>:<date>`. If a run ever shows `"conflicts": N`, check `outreach_sends` for unexpected concurrent updates.

### "Nothing in this folder can be emailed yet"
Common causes:
- Campaign points to a different folder than its target (look for the `⚠` warning on the campaign card).
- Country code mismatch (`UK` is normalized to `GB`, check Settings → Allowed countries).
- Leads are `unverified` or `risky` (only `valid` and, if enabled, `likely_valid` are mailed).
- Target has `min_fit` set and leads haven't been scored yet or failed a `must` criterion.

### Jobs Stuck or Failed
- Open **Runs**, expand the run, and read each job's `error` column.
- A **spent budget** (`neurons`, `places`, `search`, `verify`, `extract`) automatically defers jobs to `00:05 UTC` the next day without failing them.
- After fixing an API key, model ID, or provider outage, click **Retry failed jobs** in **Runs**.

### Sender Health Has a Red Dot
- **Domain verified in Resend** gray/red with a send-only key: send one manual test email from that mailbox first so Resend records an accepted message.
- **SPF / DKIM / DMARC / MX:** Verify DNS records in Cloudflare match Resend and Cloudflare Email Routing.
- **Delivery webhook:** Confirm `RESEND_WEBHOOK_SECRET` is configured and Resend's webhook points to Pleiades.

### Campaign Paused Unexpectedly
Check `pausedReason` on the campaign card:
- Spam complaint (always pauses)
- 7-day bounce rate exceeded `bounce_pause_pct` (with ≥ 10 sends)
- A human clicked Pause or edited an approved field (which moves status to `pending_approval`)

---

## 16. Technical Reference (Tables, Routes, Files & Cron)

### Key Source Files
| Path | Responsibility |
|---|---|
| `src/outreach/config.ts` | Typed settings, defaults, safety floors, history & revert, encrypted provider keys |
| `src/outreach/tick.ts` | 5-minute cron heartbeat (`outreachTick`), job dispatcher (`dispatchDueJobs`), `runClaimedJob` |
| `src/outreach/jobs.ts` | D1 job queue, leases, backoff retries, run lifecycle |
| `src/outreach/discover.ts` | Google Places & web search discovery, pre-spend dedupe |
| `src/outreach/enrich.ts` | Fetching sites (`robots.txt`, Tavily fallback), `HTMLRewriter`, DNS/verifier, confidence |
| `src/outreach/extract.ts` / `validate.ts` | Deterministic contact extraction, E.164 phones, country normalization, email checks |
| `src/outreach/fit.ts` / `score.ts` | Rubric compilation, quote verification, fit scoring |
| `src/outreach/campaigns.ts` | Approval hashing, `blockingSendStatuses` / `reclaimableSendStatuses`, paginated eligibility, breakdown, due follow-ups |
| `src/outreach/writer.ts` | Email generation, quality/spam checks, mandatory footer |
| `src/outreach/send.ts` | Budget math, `planDay` (including reclaiming non-sent rows), `sendJob`, `cancelCampaignSends` |
| `src/outreach/suppress.ts` | Suppressions, HMAC unsubscribe tokens, `applyUnsubscribe` |
| `src/outreach/replies.ts` | Inbound reply hook, OOO detection, stop-word handling, classification, alerts |
| `src/outreach/delivery.ts` | Resend webhook hook for bounces, complaints, and auto-pause |
| `src/outreach/report.ts` | End-of-day report builder, auto-completion |
| `src/routes/emailer.ts` | `/api/acquisition/emailer/*` API routes |
| `src/routes/unsubscribe.ts` | Public signed `/api/public/unsubscribe/:token` route |
| `src/agents/outreach/` | `OutreachAgent` Durable Object & tool definitions |

### Database Tables (Migrations 0057–0060)
- `outreach_config`, `outreach_config_history`, `outreach_secrets`, `outreach_usage`
- `outreach_targets`, `outreach_target_schedule`
- `lead_groups`, `contacts_leads`, `lead_evidence`, `lead_pages`, `lead_fit_assessments`
- `outreach_runs`, `outreach_jobs`
- `outreach_campaigns`, `outreach_sends`, `outreach_suppressions`

### Primary API Routes (`/api/acquisition/emailer`)
- **Status & tick:** `GET /status`, `GET /usage`, `POST /tick`
- **Settings & keys:** `GET /config`, `PATCH /config`, `GET /config/history`, `POST /config/revert/:historyId`, `PUT /keys/:provider`, `DELETE /keys/:provider`, `GET /health`, `GET /people`
- **Targets & schedule:** `GET/POST /targets`, `PATCH/DELETE /targets/:id`, `POST /targets/:id/compile`, `PUT /targets/:id/rubric`, `POST /targets/:id/approve-rubric`, `POST /targets/:id/rescore`, `GET/POST /schedule`, `DELETE /schedule/:id`
- **Runs & jobs:** `GET /runs`, `GET /runs/:id/jobs`, `POST /runs/discover`, `POST /jobs/retry-failed`, `POST /jobs/:id/run`
- **Campaigns:** `GET/POST /campaigns`, `PATCH /campaigns/:id`, `POST /campaigns/:id/preview`, `POST /campaigns/:id/submit`, `POST /campaigns/:id/approve`, `POST /campaigns/:id/pause`, `POST /campaigns/:id/resume`
- **Insight, suppressions & chat:** `GET /leads/:id/insight`, `GET/POST /suppressions`, `DELETE /suppressions/:value`, `GET/POST /chat`
- **Public:** `GET/POST /api/public/unsubscribe/:token`
