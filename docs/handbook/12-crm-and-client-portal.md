---
title: Committee CRM and the client portal
subtitle: Committees as client engagements — tickets, planner, documents and tasks for the team, and a separate portal where clients raise and follow their requests.
---

# Part 1 — Using it

## Committees, in this system

A **committee** is a working group, usually serving one **client**. Operations creates committees and chooses who sits on them (document 13). Sitting on a committee is what gives you its CRM: members get **view and edit** on every CRM feature automatically.

## The CRM (staff)

Open **Committee CRM** and pick one of **your committees** (only those you sit on are listed). Tabs:

| Tab | What it holds |
|---|---|
| **Overview** | Open tickets, active tasks, upcoming milestones and recent communications for the committee |
| **Support Tickets** | Requests from the client or the team: subject, category (General Support, Technical, Billing, Feedback), priority (Low → Urgent), description. Open one to read the **conversation**, add notes and **Mark Resolved** |
| **Task Board** | The committee's tasks (document 04) |
| **Planner** | Dated events: meetings, deadlines, other milestones |
| **Documents** | Contracts, presentations and other files for the committee |
| **Email** | The CRM mailboxes (document 03) |

## The client portal (clients)

Clients sign in at **/portal** with an account staff create for them (Operations → Clients → the client → portal login). In the portal a client can:

- See **their organisation's committees**, and only those.
- **Raise a service ticket**: choose the committee, category (General Support, Technical Issue, Billing & Finance, Feedback/Suggestion), priority (Low – General Inquiry … Urgent – Mission Critical), subject and description.
- Follow their tickets' status, and withdraw one.

The team's internal ticket notes are **not** shown in the portal. Clients see the ticket and its status, and replies come by email or meeting.

# Part 2 — How it is built

## Staff CRM (`src/routes/crm.ts`, `/api/crm`)

`authMiddleware` + `requireAppAccess('crm')`, then per committee:

| Route | Purpose |
|---|---|
| `GET /my-committees` | Committees where `committee_members.employee_id` = the caller's employee |
| `GET/POST /committees/:id/tickets`, `GET/PATCH/DELETE /tickets/:id`, `GET/POST /tickets/:id/notes` | Tickets and their notes (`crm_tickets`, `crm_ticket_notes`) |
| `GET/POST /committees/:id/planner`, `PATCH/DELETE /planner/:id` | `crm_planner_events` |
| `GET/POST /committees/:id/documents`, `POST …/documents/upload`, `PATCH/DELETE /documents/:id` | `crm_documents`, files in R2 |
| `POST /provision`, `DELETE /deprovision/:committeeId` | Add or remove members (also needs `requireAppAccess('ops')`) |

### Membership is access

`rbac.ts` adds `COMMITTEE_IMPLIED_GRANTS` (every `crm` feature at view+edit, **not** delete) for anyone with a committee seat. It is a defined rule, not a fallback. So `src/routes/hr.ts` and the appointment routes **move the seat on a handover** and **vacate it** when a post ends, moves committee, or is deleted. A seat left behind is access left behind. `crm_ticket_notes.author_id` is nullable (migration 0048), so a leaver's notes survive with the author cleared.

## The client portal (`src/routes/portal.ts`, `/api/portal`)

A **separate auth world**. It does not use `authMiddleware`. `clientAuth` verifies `JWT_SECRET` but requires `type: 'client'` (so neither token type works in the other world) and slides the session on the same constants as staff (document 01).

| Route | Purpose |
|---|---|
| `POST /login` | Rate-limited (`portalLogin`), constant-time unknown account, 5-try lockout, PBKDF2 with upgrade-on-login |
| `GET /whoami` | The client identity |
| `GET /committees` | `committees.client_id = token.clientId` |
| `GET/POST /tickets`, `GET/DELETE /tickets/:id` | Tickets on those committees only. Every lookup re-checks that the ticket's committee belongs to the caller's client |

Client logins live in `client_logins` (FK to `clients`) and are provisioned by staff at `POST /api/core/clients/:id/provision-login` (`GET …/portal-status` shows whether one exists). The SPA stores the token as `ga_client_token`, and a 401 there redirects to the portal sign-in rather than the staff one (`lib/session.ts`).

## UI

`pages/CRM.tsx` (the committee picker drives every tab; `TaskBoard` is given `department="CRM"` and the `committeeId`) and `pages/ClientPortal.tsx`.

## Changing it safely

- Any new portal route must scope by `client.clientId` **through the committee**, never trust an id in the request.
- If you add a CRM feature, remember committee members get it at view+edit automatically.
