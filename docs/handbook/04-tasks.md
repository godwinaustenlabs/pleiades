---
title: Tasks and repeating tasks
subtitle: Department boards, your own Kanban, assignment, attachments and repeating work.
---

# Part 1 — Using it

## Where tasks are

- **Each app's Tasks tab** (HR, Finance, Legal, Tech, Ops, Acquisition) is that department's board. In the **CRM** the board belongs to the committee you have selected.
- **Your Workspace → Kanban Board** is *your* board: every task assigned to you, plus tasks on any **post you hold** and any **committee you sit on**, from every department. The **Schedule** tab shows the same set on a calendar.

## The board

Four columns: **To Do, In Progress, Completed, Blocked** (a task can also be marked *Review*). Drag a card between columns or within one to reorder it. Priority is shown as a coloured dot: **Urgent, High, Medium, Low**.

## Creating a task

Choose **New Task** on a board and fill in:

| Field | Notes |
|---|---|
| Title, Description | What needs doing |
| Task Type | Administrative, Operational, Technical, Meeting… |
| Priority, Status | |
| Start date, Due date | Due dates put the task on calendars |
| Assign To | One or more people (hold Cmd/Ctrl to pick several) |
| Repeat | See below |

Assignees are **emailed once** when they are first given a task (and posted in Slack if they have a Slack ID). Editing the task later does not re-notify them. Open a task to add **attachments** or to see **time logged** against it (document 06).

You need the department's **tasks** grant: *edit* to create, change and move tasks, *delete* to remove them.

## Repeating tasks

The **Repeat** section of the form offers *Does not repeat*, **Every hour**, **Every day**, **Every week** (on the start day), **Every month** (on the start date), or **Custom**: every N hours, days, weeks or months, on chosen weekdays, or on a chosen day of the month. Choose when it **starts** and whether it **ends** (*Never*, *On a date*).

How it behaves:

- Each occurrence is a **real, ordinary task** on the board, created **a short time ahead**: one period early, never more than a week. Tomorrow's daily task is there today, and a monthly one does not appear a month early.
- The calendar shows further upcoming occurrences **dashed**. They become real tasks when their time comes. Hourly series are not projected.
- Editing, completing or deleting **one occurrence** affects only that one. A task that belongs to a series says *Part of a repeating task*.
- **Editing or stopping the series** changes the future only. Upcoming occurrences nobody has started are replaced or removed, and past or started ones are left alone.
- "On the 31st" means the last day in shorter months (28/29 Feb, 30 Apr), then back to the 31st.
- Times follow the series' timezone, so "Mondays at 09:00" stays 09:00 across daylight-saving changes.
- If Pleiades is down for a while, only the **latest** missed occurrence is created, not a backlog.
- Assignees are notified **once, when the series is created**, never per occurrence.

You can also manage repeating tasks from Slack (document 10).

# Part 2 — How it is built

## Data

| Table | Holds |
|---|---|
| `universal_tasks` | Every department's tasks. PK column `task_id`; `department` is HR / Finance / Legal / Ops / Acquisition / Tech / CRM; `board_position`, `status`, dates, `recurrence_id` + `occurrence_at` |
| `task_assignments` | Many-to-many tasks ↔ employees. Assignment lives **only** here (there is no `assignee_id` column) |
| `task_recurrences` | One row per series: the template task, the rule, `next_run_at`, `is_active` |
| `task_attachments` | Files on a task, in R2 under `task-attachments/` |

`acq_tasks` and the old `tasks` declaration are history. Department tasks are `universal_tasks`.

## Routes (`src/routes/tasks.ts`)

`GET /api/tasks` (`?department=` or `?scope=workspace`), `POST`, `PATCH /:id`, `DELETE /:id`, `POST /reorder`, `GET|POST /:id/attachments`, and the series routes `POST /recurrences/preview`, `GET /recurrences/upcoming`, `GET|PATCH /recurrences/:id`, `POST /recurrences/:id/stop`.

There is **no router-level gate**. Each handler checks the stored task's department with `checkFeaturePermission(c, dept, 'tasks', level)`.

## The workspace set

"My tasks" (assigned to me, on a post I hold, or on a committee I sit on) is computed in **one** place, `src/tasks/workspace.ts`, and read by both `GET /api/dashboard/me` (calendar) and `GET /api/tasks?scope=workspace` (Kanban). They used to compute it separately, and a committee task appeared on calendars but on no board. `test/workspace-tasks.test.ts` pins the two to the same set.

## Notifications

`src/email/task-notify.ts` emails new assignees, beside the Slack post. It never throws (`employees.email` is nullable) and uses the idempotency key `task_assigned:<task>:<employee>`. That key matters, because `PATCH /tasks/:id` deletes and re-inserts every assignment row on each edit. Without it, changing a due date would re-mail the team.

## Repeating tasks (`src/tasks/recurrence.ts`, `recurring.ts`, ADR 0007)

```flow
Series | task_recurrences row: template + rule
*/5 cron | runDueSeries() — and on create/edit
Occurrence | ordinary universal_tasks row + task_assignments
Calendar | /recurrences/upcoming projects the rest, inert
```

- `recurrence.ts` is the pure rule engine: next instant, month-end clamping, wall-clock times in the series zone (hourly is absolute). `test/recurrence.test.ts` includes a seeded brute-force comparison against a day-by-day enumerator.
- **Exactly once:** an occurrence's task id is derived from (series, instant), and `(recurrence_id, occurrence_at)` is a partial unique index, so every insert is `ON CONFLICT DO NOTHING`. `next_run_at` advances by compare-and-set, so two overlapping writers cannot duplicate.
- **Lead time:** one period ahead, capped at a week. **After an outage:** only the latest missed occurrence.
- **Edits affect the future:** unstarted upcoming occurrences are deleted and recreated, and past or started ones are untouched. Inactive assignees are skipped at creation.
- **Deletion:** deleting a post deletes series addressed to it (and the impact report lists them). Deleting a person clears them as creator.
- The Slack agent never computes dates. It reads back the server's `summary` of the rule.
- `test/recurring-tasks.test.ts` covers the API, the cron, idempotency and the cascades.

## Reorder is authorised per stored department

`POST /api/tasks/reorder` loads every listed task and requires `tasks/edit` on **each distinct stored department**, or nothing moves. It used to check `tasks[0].department` as sent in the body, so naming your own department first let you re-status anyone's tasks (fixed 18 October 2026, pinned in `test/hardening.test.ts`). Mixed batches stay allowed, because the workspace board spans departments. At most 500 per call.

## Changing tasks safely

- Never add an `assignee_id` column. Assignment is `task_assignments`.
- A new notification on a task event needs an idempotency key, for the reason above.
- Keep the workspace set in `workspace.ts`. Do not compute it a second way.
