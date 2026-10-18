---
title: Time logging
subtitle: Play/pause logging of work against tasks — what it is for, what it deliberately is not, and how it works.
---

# Part 1 — Using it

## What it is for, and what it is not

Pay at Godwin Austen Labs is **per task**, and nobody owes hours. Time logging exists to show **how effort turns into finished work**: how long a task took, and who contributed how much. It is a record, not a condition of working.

So Pleiades never sets required hours or shifts, never labels anyone *late*, *absent* or *overtime*, never feeds hours into payroll, never ranks people by hours, and never tracks activity or takes screenshots. The words are *Start*, *Pause*, *Done for now* and *time logged*, never *clock in*.

## Logging time

The timer sits on **Your Workspace → Overview** and in full under **My time**.

- **Start** begins a work session, optionally against a task (it remembers the last one you used).
- **Pause** for a break, then **Resume**.
- **Change the task** in the picker while working and the running session switches over to it, without stopping.
- **Done for now** ends the session.

Only one session runs at a time. If you start in a second tab, that tab shows the session already running instead.

## Forgot to log?

Add it afterwards with **Add time** (or *Add time you forgot to log* on the timer): pick the task (or *General work*), the start, the hours and minutes, and an optional note. If you updated a task on a day you logged no time, the timer suggests adding some for it. Forgotten timers are closed for you. A work session left running for **16 hours**, or a pause for **12 hours**, is closed automatically, marked as such, and left out of totals unless you include it.

## Editing your own log

You can correct **your own last 14 days** freely. Every change is visible: the first edit keeps the timer's original values next to yours. There is no approval step. Older entries, or anyone else's, are changed by **your department head** or someone with **HR attendance** access, never by you, and a reason is recorded.

## Who can see your time

You; your **reporting manager**; your **department head**; and people with **HR attendance** access. A department head sees their people under **My time** (*Showing: …*), and HR sees it on the employee's profile (**Time** tab). Each task shows **Time logged** by contributor when you open it.

# Part 2 — How it is built

Read `docs/attendance-design.md` before changing any of this. ADR 0006 records the decision.

## Data

| Table | Holds |
|---|---|
| `time_entries` | Work and pause intervals in **UTC epoch milliseconds** (not the seconds `mode: 'timestamp'` stores elsewhere), optional `task_id`, `kind`, `auto_closed`, `original_*` on first edit |
| `work_days` | Groups entries by local date in the employee's timezone, **snapshotted** on the day. `logged_ms` / `paused_ms` are caches, always recomputed from entries and never adjusted by a delta |
| `employees.timezone` | The day boundary per person (migration 0053) |

## Correctness rules

- **One running interval per person:** the partial unique index `time_entries_one_open`. Every transition in `src/time/store.ts` is **one D1 batch** that closes the open interval conditionally and opens the next only if that close was its own. Two racing tabs therefore get one 200 and one 409 carrying the current state.
- **Snapshotted days:** changing `employees.timezone` re-dates nothing already recorded.
- **Forgotten timers:** the `*/5` cron's `sweepForgotten()` closes work over 16 h and pauses over 12 h, with `auto_closed` set.
- **Deleting a task** releases its entries to general work (`task_id → null`) in the same batch. Deleting a person deletes their days and entries.

## Routes

| Route | Who |
|---|---|
| `/api/dashboard/time/*`: `state`, `start`, `pause`, `resume`, `switch`, `done`, `entries`, `days`, `missed`, `tasks` | The person, on their own log |
| `/api/time/people`, `/people/:employeeId/days[/:date]`, `/people/:id/entries`, `PATCH/DELETE /entries/:id` | Managers, heads, `hr/attendance` |
| `/api/time/tasks/:taskId` | Per-task contribution |
| `/api/time/now`, `/api/time/report` | Who is working now; aggregate report |

`/api/time` is **top level**, not under HR, because a department head reads their own people without any HR grant. **Who reads whose time** is decided in one helper, `src/time/access.ts`: self, reporting manager, department head (`sectors.head_employee_id`), `hr/attendance`. Edits outside your own 14 days need head or `hr/attendance` edit, never on your own record, with a reason written to the audit log.

## Guarded by tests

`test/time.test.ts` fails if the accountant's old `get_attendance` tool comes back, if hours reach payroll, or if any route lists people **ranked by hours**. Those are product constraints written as tests, not style preferences. The `attendance` table it replaced was dropped in migration 0055, after an exact verification of the copy (15 entries, 223,386 s).

## UI

`components/TimeWidget.tsx` (the controls), `TimeLog.tsx` (a day-by-day log, *Show 30 more days*), `TimeEntryForm.tsx` (add or edit), `TeamTime.tsx` (head/manager view), `TaskTimePanel.tsx` (inside a task), and the shared timer state, `useTimer()` in `lib/time.ts`.
