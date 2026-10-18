---
title: Access control, posts and HQ
subtitle: Who can see and do what — grants, posts (appointments), committees, superadmin — and how HQ manages them.
---

# Part 1 — Using it

## The idea in one paragraph

Everyone has **one login**. What it can reach is the combination of two things: grants given **to the person**, and grants attached to the **posts** (appointments) they hold, such as *CMO* or *Project Manager, Lab X*. Hand a post to someone new and its access, its mailbox and its committee seat move with it. Nobody edits anyone's permissions to do that.

## Levels

Each grant is for one **feature** of one **app**, at one of three levels:

| Level | Means | Includes |
|---|---|---|
| **View** | See it | — |
| **Edit** | Create and change it | View |
| **Delete** | Remove it (and, for mail, bulk-send and archive) | Edit and View |

An app's tile appears on the home screen if you have **any** grant in it. Each tab appears only if you can view the feature behind it.

## HQ — where access is managed

HQ (the *admin* app) has these tabs. Each is shown only to people who hold the matching HQ grant.

| Tab | For | Needs |
|---|---|---|
| **Access** | One person's own grants, plus a read-only panel of everything they can reach and why | `admin/permissions` |
| **Posts** | Create a post, appoint or change its holder, end it, and set what the post can reach | `admin/appointments` (the post and holder) and `admin/permissions` (its access) |
| **Mailboxes** | Create and assign mailboxes | `admin/mailboxes` |
| **Unrouted** | Mail sent to addresses with no mailbox | `admin/mailboxes` |
| **Automations** | The system email templates every department's automatic mail uses | `admin/email_config` |

### Giving someone access the right way

1. **Prefer the post.** If the access belongs to the job, open **Posts**, pick the post and tick the features there. Whoever holds the post gets it, and the next holder will too.
2. **Use Access for the person** only when it belongs to them whatever their job, or when they have no employee record (a contractor, or an integration account).
3. Before granting something on **Access**, read the **effective access panel** above the matrix. It shows what the person already reaches through their posts. A feature missing from the matrix may already come from a post, and granting it again directly creates two places to remove it from later.

### Handing over a post

Open **Posts**, choose the post, and change its holder. The new holder gets the post's grants, its mailbox (with all its past mail) and its committee seat at once. The old holder loses all three. Nothing else needs editing. A post with nobody in it is **vacant**: its grants and mailbox wait for the next holder, and HQ's mailbox admins can still read its mail.

### Accounts

A person's sign-in is created **once**, from their employee record in HR: edit the employee, then **Account** in the form's Appointments section. One person, one account, whatever posts they hold. HQ's Access tab shows deactivated accounts as *Deactivated*.

## Committees

Being a member of a committee automatically gives **view and edit** (not delete) on every CRM feature: tickets, documents, planner, tasks and email. Membership is access, which is why ending or moving a post also moves or empties its committee seat.

## Superadmin

A superadmin passes every check. It can only be set directly in the database, never through the app, and superadmin accounts cannot use the self-service password reset.

## Changes are instant

Taking access away, ending a post, handing it over or deactivating an account takes effect on the person's **next click**. There is no waiting for them to sign out.

# Part 2 — How it is built

## Where it lives

| What | Where |
|---|---|
| The resolver and all gates | `src/middleware/rbac.ts` |
| Feature catalogue | `APP_FEATURES` in `rbac.ts`, the single source for backend and UI |
| Person grants | `user_app_permissions` |
| Post grants | `appointment_app_permissions` (in `schema/hr.ts`, beside `appointments`) |
| Posts | `appointments` (`employee_id` = holder, `is_active` = switch), `src/routes/appointments.ts` |
| UI | `pages/Admin.tsx`, `components/PermissionMatrix.tsx`, `EffectiveAccess.tsx`, `AppointmentAccess.tsx`, `AccountForm.tsx` |
| Client side | `lib/usePermissions.ts`: loads `/api/permissions/me` once and exposes `can(app, feature, level)` |

## The model

```
users_logins.id          → user_app_permissions          (the person's)
users_logins.employee_id → appointments (is_active = 1)
                         → appointment_app_permissions   (the post's)
committee membership     → COMMITTEE_IMPLIED_GRANTS      (crm, view+edit)
```

The effective set is the **OR** of all sources, per `(app, feature)`. It is a union, not "the highest appointment": there is no ordering of posts to take a maximum over, and any invented ordering would let holding a second post *narrow* access. `collectGrantSources` is the only place the tables are read, and `describeGrants(env, userId)` returns the same set broken down by source (`GET /api/admin/users/:id/effective-permissions`). Grants and the employee link are cached per request in `WeakMap`s keyed on the Hono context.

`appointments.is_active` decides whether a post grants anything, deliberately not `appointment_end_date`. A date is a record, and access that lapsed on a date nobody re-reads would lapse at a moment no test can pin.

## Gating a route

```ts
router.use('*', authMiddleware);
router.use('*', requireAppAccess('hr'));           // any grant in the app
router.get('/payroll', requireFeatureAccess('hr', 'payroll', 'view'), handler);
// inside a handler, for a dynamic app:
await checkFeaturePermission(c, dept, 'tasks', 'edit');
```

`delete` implies `edit`, which implies `view`. `dashboard` is the one app-gated router, because every handler already filters on the caller's own id.

## The feature catalogue

| App | Features |
|---|---|
| hr | employees, payroll, tasks, attendance, email, email_templates |
| finance | transactions, invoices, fund_requests, accounts, ledgers, journals, trial_balance, assets, docs, tasks, agent, agent_config, email, email_templates |
| legal | agreements, templates, compliance, ip, tasks, parties, requests, sops, email, email_templates |
| tech | projects, issues, deployments, tasks, epics, stories, releases, environments, email, email_templates |
| acquisition | campaigns, contacts, content, sprints, tasks, funnels, outreach, activity, deals, email, email_templates, lead_groups, emailer, emailer_config |
| ops | labs, committees, clients, docs, tasks, reports, email, email_templates |
| crm | tickets, documents, planner, tasks, email, email_templates |
| dashboard | overview, notes, tasks |
| core | employees, labs, clients, committees, docs |
| admin (HQ) | permissions, appointments, users, api_keys, audit_logs, mailboxes, email_config |

**Adding a feature:** add it to `APP_FEATURES` **and** write a migration granting it. The `INSERT … SELECT` pattern copies an existing grant (see 0024, 0050, 0057), so nobody's access changes, and it must cover **both** grant tables. A feature that is gated but undeclared can never be satisfied, so the tab silently becomes superadmin-only. This has happened three times (finance ledgers/journals, acquisition funnels, and the Ops *Documents* tab, which checked `documents` while Ops declares `docs`).

## Why two HQ features for posts

`admin/appointments` (create, assign, end, delete a post) and `admin/permissions` (what a post may reach) are separate, and that split is a security property. Merged, appointing would be an escalation to everything: create a post, grant it the world, appoint yourself. `POST /api/appointments` therefore ignores any `permissions` key in its body, and `test/appointments-rbac.test.ts` fails if either grant opens the other's routes. Migration 0050 moved appointments out of HR for the same reason: assigning a post confers access.

## Which table a grant belongs in

- **`appointment_app_permissions`**: access that goes with the job. This is normally the right place, because a handover is then one edit to `appointments.employee_id`.
- **`user_app_permissions`**: access that belongs to the person whatever their post. It is the only option for a login with no employee record.

Roles were tried (migration 0020) and removed (0025): a role can only be widened for everyone holding it. An appointment is held by one person at a time, so widening it widens nobody else. **Do not reintroduce** `roles`, `role_app_permissions`, `users_logins.role_id` or `appointments.account_id`.

## Accounts and posts

- One login per person: `users_logins.employee_id` is unique across non-null values (a partial index), so a login may belong to no employee.
- Accounts are provisioned at `POST /api/hr/employees/:id/account` (`hr/employees` edit). It finds the account through the employee, refuses to touch a superadmin's credentials, and refuses an address another account signs in with.
- Deleting a post never touches a login. Deleting an employee is the only thing that deletes a login, and it needs `admin/users` delete on top of `core/employees` delete (document 14).

## Agents and integrations

An agent has no permissions of its own. Its tools call the API as the person (`x-agent-actor`) or as an API key's login, so every rule above applies to them unchanged (ADR 0004).

## Tests to read before changing this

`test/rbac.test.ts`, `test/appointments-rbac.test.ts` (start with the **handover** case), and `test/appointments-bruteforce.test.ts`. The last builds a random organisation from a fixed seed and checks the server's answer against an independently computed union after every handover, toggle and vacancy.
