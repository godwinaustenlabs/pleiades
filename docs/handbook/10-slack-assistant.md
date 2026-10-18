---
title: The Slack assistant
subtitle: Asking Pleiades things from Slack — tasks, repeating tasks, notes, notifications and records — and how the bot is secured and built.
---

# Part 1 — Using it

## Getting set up

The assistant acts **as you**. To recognise you, your **Slack ID** must be on your employee record (HR → Directory → edit → *Slack ID*, for example `U0123ABCD`), and you need an active Pleiades account. If either is missing, it replies *"Your Slack account isn't linked to an active Pleiades user."*

Find your Slack ID in Slack: open your profile, choose **⋯ → Copy member ID**.

## Talking to it

Mention the bot in a channel, message it directly, open its assistant panel, or use its slash command. It remembers the last **five exchanges** in a thread, so *"and move the other one to Friday"* works. It answers in the thread.

## What it can do

| Ask about | Examples |
|---|---|
| **Your tasks** | *"What's on my plate this week?"* (your workspace set: assigned to you, your posts, your committees) |
| **Creating and changing tasks** | *"Create a task for Sara in Tech: renew the SSL cert, due Friday"*, *"Mark the invoice task done"* |
| **Repeating tasks** | *"Every Monday at 9, remind the HR team to check leave requests"*, *"Change that to every two weeks"*, *"Stop the weekly report task"* (it confirms first) |
| **People** | *"Who's in the Finance department?"* |
| **Notes** | *"Note: call the auditor back about the FBR letter"* (your private notes) |
| **Notifications and department messages** | *"Anything for me today?"* |

It can only do what **you** could do in Pleiades. If you cannot edit HR tasks in the app, it cannot either. It reads repeat schedules back from Pleiades in words (*"every Monday at 09:00, Asia/Karachi"*) rather than working out dates itself.

## Accounting questions

The assistant has no accounting tools. Accounting lives with the accountant in Finance (document 09). A Slack message mentioning payroll, tax, ledgers, journals, invoices or the like is refused unless you have accountant access.

# Part 2 — How it is built

## Files (`src/agents/slack/`)

| File | Role |
|---|---|
| `index.ts` | The webhook (`POST /api/agents/slack/event`): verify, identify, hand off. Nothing else |
| `lib/slack.ts` | `verifySlackSignature`, `resolveSlackActor`, `postToSlack`, `replyToSlashCommand` |
| `agent.ts` | `SlackAgent` Durable Object: one instance per conversation (channel + thread) |
| `prompt.ts` | System prompt, carrying today's date in Asia/Karachi |
| `tools.ts` | `get_employee_info`, `get_tasks`, `create_task`, `update_task`, `delete_task`, `get_repeating_task`, `update_repeating_task`, `stop_repeating_task`, `get_notifications`, `get_app_messages`, `manage_personal_notes` |

## The webhook, in order

```flow
Raw body | Read bytes; never parse first
Verify | Slack HMAC v0 over those bytes, 5-min window
Handshake | url_verification answered only after verify
Identify | slack_id → active employee → active login
Ack + work | 200 now; turn runs in waitUntil
```

- **The signature is checked over the exact bytes Slack sent**, before the handshake is answered and before any Slack id is trusted. Re-serialising JSON changes the bytes, and every signature would fail.
- **Identity is resolved server-side**, after verification: `employees.slack_id` (status active), then `users_logins.employee_id` (active). The resolved user id is what the agent acts as. This replaced the old `x-slack-id` header, which was trusted outright (SECURITY.md #1).
- Bot messages, edits and joins are ignored, or the bot would talk to itself. Events handled: `app_mention`, `message`, `assistant_thread_started`, and slash commands (form-encoded, parsed from the same verified bytes and answered via `response_url`).
- Slack retries anything not acknowledged within **3 seconds**, so the webhook returns immediately and the Durable Object turn runs in `ctx.waitUntil`. The reply is posted with `chat.postMessage` using `SLACK_BOT_OAUTH_TOKEN`.
- **The accounting gate:** a keyword regex (`accountant|payroll|withholding|eobi|ledger|journal|tax|filing|invoice`) triggers `mayUseAccountant`, and the message is refused if the user lacks `finance/agent` edit.

## The Durable Object

`conversationKey(channel, threadTs)` picks the instance, so turns in one thread are serialised and two quick messages cannot answer each other. History lives in the object's own SQLite (`this.sql`), and the last `MAX_HISTORY_MESSAGES` (10, which is five exchanges) are replayed as `messages`. `test/slack-memory.test.ts` pins it. The model is `agentModel(env, env.AI_GATEWAY_SLACK)`, Workers AI through the `pleiades-slack-agent` gateway.

## Tools follow ADR 0004

Every tool calls the Worker's API through the `SELF` service binding with `x-agent-actor` + `AGENT_INTERNAL_SECRET`, so the normal auth and RBAC apply (documents 01, 02). Repeat schedules are written and read through the task API's recurrence routes, and the model reads back the server's `summary` rather than computing dates.

## Secrets and setup

`SLACK_SIGNING_SECRET` (Slack app → Basic Information → Signing Secret) and `SLACK_BOT_OAUTH_TOKEN` (`xoxb-…`, OAuth & Permissions). The app's Event Subscriptions and slash command point at `https://pleiades.galabs.workers.dev/api/agents/slack/event`. `utils/slack.ts` also posts task-assignment notices to people with a Slack ID.

## Tests

`test/security.test.ts` and `test/hardening.test.ts` (signature-before-handshake, refusing bad signatures and replays, no trusted Slack header), `test/slack-memory.test.ts`.
