---
title: Files, documents and deleting things
subtitle: Uploading and opening files safely, the shared document store, and how deleting a post, a person or a mailbox is reported before it happens.
---

# Part 1 — Using it

## Uploading and opening files

Anywhere a form has a **file** field (a contract, an SOP, a pay document, a task attachment, a photo) you can upload directly. Files open in a **preview** where the format allows, or download. You can open a file only if you can see the thing it belongs to: a Finance document needs Finance document access, a CRM file needs CRM access, and so on. A shared link does not get around that, because download links carry your own session.

## Document tabs

Several apps have a **Documents** or **SOPs** tab that works the same way: upload with a title and type (SOP, Policy, Manual, Template, Other…), filter, download and delete. Each department sees only its own documents.

## Deleting a post, a person or a mailbox

Deleting something that other records depend on opens a **deletion wizard** that shows the consequences first:

- **What is deleted**, for example logged time, or a post's permissions.
- **What is released**, kept but pointed at nobody: a laptop goes back to the pool, and a performance review keeps its content but loses the reviewer's name.
- **What is detached**, kept and switched off, needing a new owner: a **mailbox**. Mail is never deleted with a person or a post.
- **What is kept**, untouched but listed: the audit log, and finance records that mention them.
- **Downloads**: files that will be destroyed (personal documents, task attachments, a mailbox's archive) are offered for download **before** you confirm.

Some things cannot be deleted at all, and the wizard shows them as **blockers** with no confirm button: a superadmin's record, **your own** record, or deleting a person without HQ's *users* delete grant. A person's sign-in is deleted only when the person (employee) is deleted. Deleting a post never touches anyone's login.

A mailbox is **switched off** by default (it keeps everything and can be turned back on). **Purge** is the separate, irreversible step, and it offers the archive first.

# Part 2 — How it is built

## R2 and `/api/assets` (`src/routes/assets.ts`)

Files live in R2 bucket `pleiades-docs` (`CRM_BUCKET`). `PUT /api/assets/upload/<key>` writes, and `GET /api/assets/download/<key>` (and `GET /api/assets/<key>`) read. Two lists **must be kept in step**:

- **`ALLOWED_UPLOAD_PREFIXES`**: where a caller may write. `avatars/`, `profiles/`, `entity-photos/`, `company-docs/`, `finance-docs/`, `crm-docs/`, `employee-docs/`, `ops-docs/`, `legal-docs/`, `acquisition-docs/`, `task-attachments/`.
- **`READ_RULES`**: which grant each prefix needs to read. For example `employee-docs/` → `hr/employees`, `finance-docs/` → `finance/docs`, `crm-docs/` → `crm/documents`, `ops-docs/` → `ops/docs` or `core/docs`, `legal-docs/` → legal templates, SOPs or agreements, `acquisition-docs/` → acquisition content or campaigns.

A prefix with no read rule is refused, so files upload and then cannot be opened. **Rules match by first prefix, not longest**, so a narrowing rule must come first. That is why `finance-docs/reports/journal/` (`finance/journals`) and `…/ledger/` (`finance/ledgers`) sit above `finance-docs/`.

`email-raw/` and `email-att/` are deliberately **not** uploadable, or a caller could forge received mail. They have the first **dynamic** read rule: look the object up and delegate to `canUseMailbox` (document 03). Legacy prefixes derived from old form titles (`upload_institutional_asset/`, `new_template/`…) are still readable and must not be added to. Upload prefixes are passed explicitly (`pathPrefix` on an `EntityForm` file field).

Download links that a plain `<a>` opens carry `?token=`. That is one of only two paths where a token in the query is accepted (document 01). Previews of those two paths may be framed same-origin. Every other API response forbids framing.

## The shared document store

`company_documents` is **one** table scoped by `department`, not one table per module. Routes filter and **stamp** `department` server-side and never take it from the body. Deletes are scoped to it, so one module cannot delete another's files by id. The UI is `components/DocumentsTab.tsx`, parameterised by endpoint. Adding a docs tab to another module takes:

1. a `docs` entry in that app's `APP_FEATURES`;
2. three routes filtered to the department;
3. a migration granting `<app>/docs`;
4. `<DocumentsTab endpoint="/<app>/documents" … />`.

(Operations' documents are an older table, `core_docs`, document 13.)

## Deletion (`src/deletion/impact.ts`)

One file, two halves that must agree. `appointmentImpact` / `employeeImpact` **describe**, and `deleteAppointment` / `deleteEmployee` **act**, both built from the same queries. **A warning that under-reports is worse than none**, because someone confirms believing the deletion is smaller than it is.

```
GET    /api/appointments/:id/impact          (admin/appointments delete)
DELETE /api/appointments/:id                 refuses, and says why
DELETE /api/appointments/:id?cascade=1       does it
GET    /api/core/employees/:id/impact        (core/employees delete)
DELETE /api/core/employees/:id[?cascade=1]
GET    /api/email/mailboxes/:id/impact
DELETE /api/email/mailboxes/:id[?purge=1]
```

| Fate | Means | Example |
|---|---|---|
| `delete` | The row describes only the relationship | Time entries, a post's grants, series addressed to a post |
| `release` | Survives, pointed at nobody | An asset back to the pool; a review keeps its content (`reviewer_id` nullable since 0048) |
| `detach` | Survives, switched off, needs a new reader | A mailbox (the orphan rule in `canUseMailbox` lets `admin/mailboxes` read it) |
| `keep` | Untouched, listed anyway | `audit_logs`; a finance transaction a payslip named |

Load-bearing rules:

- **A mailbox is never deleted** by deleting a post or a person. Received mail is the only thing that cannot be rebuilt.
- **Deleting an employee is the only thing that deletes a login**, and needs `admin/users` delete **on top of** `core/employees` delete. Otherwise the weaker grant becomes the ability to delete accounts.
- **Blockers are not warnings.** The wizard renders no confirm button for them. A button that always 403s teaches people to ignore the message above it.
- The cascade is **one `db.batch()`**, all or nothing. R2 objects are removed only **after** it commits, because the reverse leaves rows pointing at missing files.
- Files about to be destroyed come back as `downloads` in the report (with `?token=` links), and `components/DeleteWizard.tsx` offers them before the confirm.

`test/deletion.test.ts` covers every fate.
