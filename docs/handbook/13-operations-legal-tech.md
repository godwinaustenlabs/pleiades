---
title: Operations, Legal and Technology
subtitle: The three register-style apps — labs, committees, clients and the monthly reporting cycle; agreements, compliance and IP; projects, environments, releases, issues and deployments.
---

# Part 1 — Using it

All three apps use the standard table: search, sort, **+ Add**, edit and delete in the row actions, each tab gated by its own feature grant. They all have a **Tasks** board (document 04) and an **Email** tab (document 03).

## Operations

| Tab | Records |
|---|---|
| **Labs** | Name, category, status, date established, ops lead, photo |
| **Committees** | Name, type, purpose/mandate, date formed, active, associated lab and client. Members are chosen here, and membership gives CRM access (document 12) |
| **Clients** | Client name, primary contact, email, phone, address, industry, contract, onboarding date, logo. From a client you can create their **client portal login** and see whether one exists |
| **Documents** | Titled files with tags and a *confidential* flag |
| **Monthly Reports** | The monthly reporting cycle (below) |

### The monthly reporting cycle

A monthly report carries a period (for example *Q1 2026*, with start and end dates) and its figures: total income, expenses, salary, other capital inputs, drawings, tax, gross and net profit, plus the report document. It then collects a sign-off from each department: **Finance, HR, Legal and Ops clearance**, each with notes, and finally **Ops final approval**.

## Legal & Compliance

| Tab | Records |
|---|---|
| **Agreements** | Title, type, payment terms, status, effective and expiry dates, auto-renewal, base template, primary party, associated committee and client, the signed document |
| **Templates** | Name, version, *is latest version*, jurisdiction, approved by, the file |
| **Compliance** | Obligations: what applies to which department or role, the assigned officer, due date, proof and linked agreement |
| **Intellectual Property** | Asset name, registration number, registered owner, filing date, owning party, documents |
| **Legal Requests** | Requests to Legal: category, priority, assignee, date submitted, related party and agreement, resolution notes |
| **SOPs** | Legal SOPs and policies: department, policy type, owner, last reviewed, the document |
| **Parties** | Counterparties: entity name, contact information, risk, logo |

## Technology

| Tab | Records |
|---|---|
| **Projects** | Name, description, status, priority, owner, dates, budget, client, committee |
| **Environments** | Name, type, uptime %, error rate %, average latency, monthly cost |
| **Releases** | Name, version (for example v2.1.0), date, notes, owner, CI/CD |
| **Issues** | Title, severity, assignee, reported date, SLA target, resolved date, linked story |
| **Deployments** | Name, initiated by, CI/CD result, logs |

# Part 2 — How it is built

## Routes

| App | Router | Gate |
|---|---|---|
| Operations | `src/routes/ops.ts` (`/api/ops`: labs, committees, docs, reports) plus shared records in `src/routes/core.ts` (`/api/core`: labs, clients, committees and members, docs, monthly-reports, employee-lab) | `ops/*`, `core/*` |
| Legal | `src/routes/legal.ts` (`/api/legal/*`) | `legal/*` |
| Technology | `src/routes/tech.ts` (`/api/tech/*`) | `tech/*` |

`core` holds reference data several apps read (employees, labs, clients, committees), so it is its own app in `APP_FEATURES` with no UI of its own. Committee membership routes (`/api/core/committees/:id/members`) are where seats are added and removed. Remember that a seat is access (document 02). Client portal logins are provisioned at `POST /api/core/clients/:id/provision-login`.

Monthly reports are `monthly_reports` rows (`schema/core.ts`), served by both `/api/ops/reports` and `/api/core/monthly-reports`, and carrying the per-department clearance and notes fields.

## Documents

Operations' documents are `core_docs` rows (`/api/ops/docs` reads, `/api/core/docs` writes). Legal's SOPs and templates are legal tables with files attached. HR and Finance use the shared `company_documents` store, scoped by a `department` column the routes stamp and filter **server-side** (document 14). Files go to `ops-docs/` and `legal-docs/` in R2. Each prefix must be in both `ALLOWED_UPLOAD_PREFIXES` and `READ_RULES`.

## Known issues worth fixing

- **Fixed 18 October 2026:** the Ops Documents tab declared `feature: 'documents'` while Ops grants `docs`, so it was superadmin-only. It now uses `docs`.
- **Tech `epics` and `stories`** are declared features with routes but no tab.
- Several Ops money fields are labelled with `$` (*Total Income ($)*). The company's base currency is PKR (document 08), so those labels should use `useCurrencies()`.
- The legal and tech routers were once gated only by `requireAppAccess`, so a `tasks`-only grant could read everything. Migration 0024 declared their features and gated them. Keep every new route feature-gated.

## UI

`pages/Ops.tsx`, `pages/Legal.tsx`, `pages/Tech.tsx`. Each is one page with a `GAGrid` (keyed by tab), an `EntityForm` per tab with explicit upload prefixes (`pathPrefix`; never derived from a form title), `TaskBoard` and `MailboxTab`.
