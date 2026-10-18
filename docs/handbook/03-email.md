---
title: Email and mailboxes
subtitle: Reading and sending mail in Pleiades, how mailboxes and their access work, and how mail moves in and out of the system.
---

# Part 1 — Using it

## Where mail lives

Pleiades is the mail system for the company's addresses. Mail is read in two places:

- **Your Workspace → Email** shows your **personal** mailbox plus the mailbox of **every post you hold** (for example `cto@`), side by side.
- **Each app's Email tab** (HR, Finance, Acquisition, …) shows that department's mailboxes, such as `hr@`, `payroll@` or `sales@`.

Use the mailbox switcher at the top to move between mailboxes you can read.

## Folders and actions

Folders: **Inbox, Sent, Drafts, Archive, Spam, Trash**, plus **Scheduled** (messages waiting to go out) and, in a department's Email tab, **Templates**.

- **Open** a message to read it. Mail shows as **plain text** by default. *Show formatted* renders the original layout safely, and **remote images stay blocked** unless you load them for that one message (they are often trackers).
- **Reply, Reply all, Forward** from the bar under a message. *View whole conversation* opens the thread.
- **Flag** (star), **mark unread**, **mark as spam / not spam**, **archive** and **trash** from the toolbar. On a phone, swipe a row to trash it or toggle read. A trashed message can be undone for a few seconds.
- **Search** looks across the mailbox (Trash is excluded).
- **Export** downloads the whole mailbox as an mbox archive.
- **Notifications**: allow browser notifications to be told about new mail while the tab is open.

## Writing mail

**Compose** appears only in mailboxes you may send from. The composer supports rich text, attachments and Cc/Bcc. Drafts save automatically. You can **schedule** a message to go later, and it then waits under *Scheduled* until sent or cancelled.

A department's **Templates** view is where its message templates are written and edited (with `{{placeholders}}` such as `{{firstName}}`). Editing them needs that department's *email templates* grant, which is separate from sending. The composer does not insert templates.

A message goes out **from the mailbox you are in**. You cannot type a different From address.

## Delivery badges

Every sent message shows its delivery state:

| Badge | Meaning |
|---|---|
| Queued / Sending | Not handed over yet |
| Sent (grey) | Our mail provider accepted it. **Not proof it arrived** |
| Delivered (green) | The recipient's server accepted it |
| Delayed | Still trying |
| Bounced / Complained (red) | Did not arrive, or was marked as spam. Do not keep mailing that address |
| Failed / Suppressed | We stopped trying |

## Mail written by the AI

Mail sent by the **Acquisition AI emailer** carries a **✦ AI** badge in the list, a *Sent by: the AI emailer* line inside the message, and an *AI emailer →* label in conversations. In Sent and Drafts you can filter **All · By people · By AI**. If someone edits an AI draft before sending it, the badge reads **AI · edited**. A reply to the AI emailer is tagged **Reply to AI outreach**, with how it was classified. That conversation is yours to answer, because the agent never replies. The badges are internal: recipients never see them.

## Limits

- Each mailbox has a **daily sending limit**, and the whole company shares about **90 messages a day** to outside addresses (the mail provider's free tier is 100). Password resets and notifications count too. When the limit is reached you are told, and sending resumes at 00:00 UTC.
- Sending to **more than 10 recipients at once** needs the department's *delete*-level email grant.

## Who can read and send

| Mailbox kind | Example | Who reads it |
|---|---|---|
| Personal | `ahmad@` | Only that person. Nobody can be granted someone else's personal mail |
| Post | `cto@` | Whoever holds that post right now. A vacant post's mail is readable by mailbox admins |
| Department | `hr@`, `sales@` | Holders of that app's **email** grant (view reads, edit sends). A mailbox can instead have its own list of people, which then replaces the grant |
| Alias | `info@` | Delivers into another mailbox |
| Catch-all | anything unmatched | HQ mailbox admins (the **Unrouted** tab) |

Mailboxes are created and assigned in **HQ → Mailboxes**. Creating one does not let you read it. Turning a mailbox off keeps everything it received. Purging is a separate, irreversible step that offers an mbox download first.

## Spam and retention

Suspected spam is filed in **Spam**, never deleted on arrival, because a misfiled client reply costs more than a messy folder. **Trash and Spam are emptied after 30 days.** Nothing else expires.

# Part 2 — How it is built

## Map

| Concern | File |
|---|---|
| Routes (`/api/email/*`) | `src/routes/email.ts` |
| Mailboxes and access (`canUseMailbox`) | `src/email/mailboxes.ts` |
| Outbox: enqueue, drain, sweep, prune | `src/email/outbox.ts` |
| The only place mail leaves: Resend | `src/email/transport.ts` |
| Inbound handler | `src/email/inbound.ts`, `mime.ts`, `spam.ts` |
| Delivery webhook | `src/routes/webhooks.ts`, `src/email/webhook.ts` |
| Automated mail catalogue and templates | `src/email/events.ts`, `render.ts` |
| UI | `components/MailboxTab.tsx`, `MailHtml.tsx`, `RichText.tsx`, `MailboxAdmin.tsx`, `lib/mail-safety.ts` |

Tables: `mailboxes`, `mailbox_grants`, `email_threads`, `email_messages`, `email_delivery`, `email_attachments`, `email_templates`, `email_prefs`. R2 holds raw MIME under `email-raw/` and attachments under `email-att/`.

## Outbound

```flow
enqueue | Writes email_messages + email_delivery (queued). Checks caps
waitUntil(drainOne) | Claims the row with a lease, sends now
Resend | HTTP API; sets sent + provider id
Webhook | delivered / bounced / complained / delayed
```

- **The outbox is a row before it is an attempt.** `enqueue()` writes the message and its delivery row, then the caller runs `ctx.waitUntil(drainOne(...))`. The `*/5` cron is only the reaper, for retries (backoff 1m, 4m, 16m, 1h, 4h, five attempts), Workers evicted mid-send, and `scheduled_for`.
- **Exactly once.** `drainOne` claims with `UPDATE … WHERE status IN ('queued','failed')` and proceeds only if one row changed. The claim is a **lease** (an expiry in `next_attempt_at`), so a Worker evicted mid-send does not strand the row in `sending`. `email_delivery.idempotency_key` is **UNIQUE in the database**: automated sends key on `<event>:<entity>:<recipient>`, so a handler that runs twice mails once.
- **Caps** (`overCap`): the per-mailbox `daily_send_cap`, plus `RESEND_DAILY_CAP` (90) across the account, counted from rows where `transport='resend'` (set only on success). Drafts do not count.
- **The From line** is the mailbox row the caller was authorised to send from, never a body field. A mailbox *is* a sending identity, and there is no senders table.
- **Resend is the only transport** (ADR 0005). Cloudflare Email Sending was tried and removed, because on the Free plan it only reaches verified destination addresses. With `RESEND_API_KEY` unset, transport logs and reports success, so a lost secret is loud in the logs rather than a crash. `vitest.config.mts` pins it to empty so tests never mail anyone.

## The delivery webhook

`POST /api/webhooks/resend` is the **only unauthenticated POST that writes**, so the Svix signature is the whole authorization and everything fails closed. An unset `RESEND_WEBHOOK_SECRET` refuses every event. The signature is checked over the raw bytes before parsing, with a 5-minute replay window and a constant-time compare. Events are unordered and redelivered, so statuses are **ranked** (`STATUS_RANK`) and only move up: a replayed `delivered` cannot clear a `bounced`, and `complained` outranks everything. `email.opened` / `email.clicked` are **dropped unstored** (read receipts are excluded on purpose). Verified-but-useless events return 200, and only a failed write returns 500. `GET /api/email/delivery-health` reports whether the secret exists and whether any event has ever applied. That endpoint exists because the secret was once missing everywhere and nothing noticed.

## Inbound

Cloudflare Email Routing hands each message to the Worker's `email()` handler, which calls `handleInbound`. Email Routing keeps **no copy**, so three rules hold:

1. **It never throws.** A thrown `email()` bounces or loses real mail.
2. **Raw bytes go to R2 before anything is parsed.**
3. **Nothing is rejected.** Unknown addresses go to the catch-all, and spam goes to the spam folder.

`mime.ts` is a reader, not a library. Messages over `MAX_PARSE_BYTES` (512 KiB) get headers and a placeholder body with the raw file linked, because of the Free plan's 10 ms CPU limit. **Threading** matches `In-Reply-To`/`References` against `email_delivery.provider_message_id`, then falls back to the newest thread with the same counterparty in that mailbox within 30 days, and records which in `matched_by`. Spam scoring leans on the DMARC verdict. A From on our own domain that fails DMARC is treated as a forgery.

## Access: `canUseMailbox`

One implementation, and **the order of its branches is the security property**:

1. `personal`: the owner only. There is no grantable feature for someone else's private mail.
2. `appointment`: the current holder (resolved via `actorEmployeeId`, from the database, not the token). It takes **no** `mailbox_grants`. A vacant or ended post's mailbox goes to `admin/mailboxes`.
3. `app` **with** `mailbox_grants` rows: those rows are the whole answer, and the app grant stops applying. This is how `payroll@` is narrower than `hr/email`.
4. `app` without rows: `<app>/email` (view reads, edit sends, delete archives and allows bulk sends over `BULK_RECIPIENT_THRESHOLD` = 10).

Orphan rule: a personal box with no owner, or a post box with no post, is readable by `admin/mailboxes`, because deleting a person or post **detaches** their mailbox rather than deleting it. Received mail is the one thing that cannot be rebuilt. R2 reads of `email-raw/` and `email-att/` are resolved per object by delegating to `canUseMailbox`. These prefixes are deliberately **not** uploadable, or a caller could forge received mail.

## Rendering mail safely

Mail HTML is untrusted, and the session token sits in localStorage. `MailHtml.tsx` is the only thing allowed to render it, inside an iframe whose `sandbox` has **no `allow-scripts` and no `allow-same-origin`**. Never add either, and never use `dangerouslySetInnerHTML` in the mail UI (`test/mail-html.test.ts`). The sanitiser in `lib/mail-safety.ts` is defence in depth. Remote images are blocked by the frame's `img-src data:`, and inline `cid:` images are fetched by the parent and inlined. The composer's paste goes through the same sanitiser, and `body_text` is always kept beside the HTML.

## AI-marked mail

`email_messages.sent_by_agent` (`'outreach'`) and `agent_ref` (JSON: campaign, contact, step, editedBy) are set only through `enqueue()`'s `agent` field, which no route reads from a body (migration 0057). The list route returns `sentByAgent` / `agentEdited` and accepts `?origin=agent|human`. Saving an AI draft keeps the mark and adds `editedBy`. `test/agent-mail.test.ts` pins all of this.

## Automated mail and templates

Every automatic email is catalogued in `EMAIL_EVENTS` and rendered from a `scope='system'` template. `transactional` events ignore `email_prefs`, and `notification` events can be switched off (no row means enabled). Templates use `{{name}}` substitution only: values are HTML-escaped in the HTML part and raw in the text part. A missing required variable refuses the send, and an undeclared one is rejected when the template is **saved**. `<app>/email_templates` is a separate grant from sending, and is granted view-only by migration 0039.

## Retention and deletion

The daily `0 6` cron runs `prune()`: Trash and Spam older than 30 days, plus stale drafts, are deleted along with their R2 objects. `DELETE /api/email/mailboxes/:id` deactivates and keeps everything. `?purge=1` deletes messages, threads, attachments, grants, R2 objects and any alias pointing at the mailbox. The system mailbox is a blocker for both. `GET …/impact` drives the confirmation and offers the mbox export first.
