---
title: Your Workspace
subtitle: Your own corner of Pleiades — overview, Kanban, schedule and calendar sync, committees, posts, notes with voice dictation, notifications and your profile.
---

# Part 1 — Using it

Open **Your Workspace** from the home screen. It is always available: nothing in it depends on a grant, because everything in it is yours.

| Tab | What you get |
|---|---|
| **Overview** | Counts of your tasks (total, completed, in progress, blocked) and today's **active timeline** |
| **Kanban Board** | All your tasks across departments (document 04) |
| **My time** | Your time log: start, pause, switch task, add missed time (document 06) |
| **Schedule** | Your tasks and posts on a calendar, plus calendar sync |
| **Committees** | The committees you sit on |
| **Appointments** | The posts you hold: title, start date and term |
| **Personal Notes** | Private notes, with voice dictation |
| **Email** | Your personal mailbox and the mailboxes of your posts (document 03) |

## Schedule and calendar sync

The Schedule shows tasks on their dates and the upcoming occurrences of repeating tasks (dashed). **Drag a task to another day** to change its date. If the change cannot be saved, it snaps back and tells you.

**Sync to External Calendar** gives you a private address (ending `.ics`) that Google Calendar, Outlook or Apple Calendar can subscribe to. Your tasks and posts then appear there and stay up to date.

- Treat the address like a password. Anyone who has it can read your schedule.
- **Reset** creates a new address and stops the old one working. Do this if you shared it by mistake, or if your link dates from before October 2026 (older links were generated less securely).

## Personal notes and dictation

Notes are yours alone. Nobody else can read them, whatever their grants.

To dictate, use the **microphone** in the note editor:

- **Hold** to talk and let go, or **tap** to start and tap again to finish. **Escape** discards.
- You see a live preview that corrects itself as you speak. The final pass when you stop is the one kept.
- Words land where your cursor is (or replace your selection), so typing and dictating mix freely.
- Very short recordings (under half a second) are ignored. Nothing is stored: no audio and no transcript beyond what lands in your note.

## Notifications and department messages

The **bell** in the header lists notifications sent to you or to your department, such as the accountant's daily check in Finance. People with the right access can send a notification to a department or to everyone from there. Mark items read, or clear them.

## Your profile

Open it from your avatar: your name, photo (with cropping), contact details and **recovery email** (used for password resets, document 01). Changing your password or sign-in email needs your current password.

# Part 2 — How it is built

## Routes

`src/routes/dashboard.ts`, mounted at `/api/dashboard`. It is **app-gated, not feature-gated**, because every handler filters on the caller's own id.

| Route | Purpose |
|---|---|
| `GET /me` | Overview: profile, the workspace task set, appointments, committees, avatar |
| `GET/POST/PATCH/DELETE /notes` | Personal notes (owner only, allowlisted writes) |
| `POST /notes/transcribe` | Dictation |
| `GET/PATCH /preferences` | Free-form UI preferences in `user_dashboard_state` |
| `GET /calendar/token`, `POST /calendar/token/reset` | The ICS feed token |
| `/time/*` | The person's own time log (document 06) |

The public feed is `GET /api/public/calendar/feed/:token[.ics]` (`src/routes/calendar.ts`), the only unauthenticated read besides health. The token *is* the authorization. Tokens come from `generateToken()` (cryptographic) and live in `calendar_feeds`. Reset replaces the row's token. Tokens issued before the October 2026 audit used `Math.random()` (SECURITY.md #6), which is why users are told to reset.

The workspace task set comes from `src/tasks/workspace.ts` and is shared with the Kanban (document 04).

## Notes are a person's own

A note row belongs to its author. Writes use an **allowlist**, never a body spread: before October 2026, a spread let a caller set `user_id` and write into someone else's notes. There is deliberately no `dashboard/notes` grant that reaches other people's notes.

## Dictation (ADR 0010)

```flow
Browser | Records, base64-encodes, re-sends the whole clip as it grows
Worker | Parses JSON, forwards — stays inside 10 ms CPU
Workers AI | Whisper turbo, vad_filter: true, no prompt
Editor | Each answer replaces the preview; release pass is kept
```

- **Whisper turbo on the `AI` binding**, not Deepgram Nova-3: Nova-3 is faster but about ten times the price, and the free Workers AI allowance is shared with both agents.
- **Live preview without a socket:** the recording so far is re-sent at a gap that grows with its length (a quarter of it, never under 1.2 s), one request in flight.
- **`vad_filter: true` is required.** Without it, silence comes back as "Thank you."
- **No `initial_prompt`.** Passing the note as context made Whisper repeat the prompt's first word on about half of attempts (measured). Do not add it back.
- Under ~1 s Whisper invents words, so the first preview waits 2 s and clips under 0.5 s are never sent.
- Rate-limited at 300 calls per user per hour. The UI is `components/DictationTextarea.tsx` and `lib/dictation.ts`.

## Notifications and messages

Two different things:

- **`notifications`** (`/api/notifications`): per-user items with read state. `POST /send` targets a department or everyone. The UI is `components/NotificationCenter.tsx`.
- **`app_messages`** (`/api/messages`): department-to-department messages that can be **resolved**. Agents write here so their output survives nobody being signed in (for example, the accountant's daily check goes to `targetApp: 'finance'`).

## Profile and avatar

`GET/PATCH /api/auth/profile` and `POST /api/auth/profile/avatar` (the image is uploaded to R2 and stored as `employees.profile_photo`). The login payload carries `profilePhoto`, which is how the header avatar (`components/UserAvatar.tsx`, `lib/avatar.ts`) shows the photo rather than initials. `/api/dashboard/me` names it `avatarUrl`.
