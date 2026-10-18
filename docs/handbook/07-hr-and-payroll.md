---
title: Human Resources and payroll
subtitle: The employee directory and master profiles, sign-in accounts, salary structures, monthly payroll, pay slips, reports and SOPs.
---

# Part 1 — Using it

HR's tabs: **Dashboard, Directory, Leave, Committees, Payroll, Tasks, Reports, SOPs, Email**. What you see depends on your HR grants: *employees* for most tabs, *payroll* for Payroll, *tasks*, *email*.

## Dashboard

Headline numbers (total employees, who is logging time now, leave) and shortcuts to **Run Monthly Payroll** and **View Reports**.

## Directory and the master profile

The directory lists every employee: name, employee ID, Slack ID, email, phone, department, primary role and status. **+ Add** creates an employee. The form covers identity (CNIC, date of birth, gender, address, emergency contact), employment (designation, department, sector, reporting manager, employment type, hire, confirmation and contract dates, office, **timezone**), pay (base salary, bank and tax details) and the **Slack ID** (which lets the Slack assistant recognise them, document 10).

**View Master Profile** opens one person across tabs: **Profile, Documents, Payroll, Time, Assets, Performance**.

- **Documents:** personal documents such as contracts and IDs, stored privately.
- **Payroll:** their history, and the **salary schema** wizard. Set the base salary, add earnings and allowances and deductions, choose an effective date, review the monthly net, and confirm.
- **Time:** their time log, for people allowed to see it (document 06).
- **Assets:** equipment assigned to them.
- **Performance:** manual reviews. Evaluation is by people, and there is no score.

### Giving someone a sign-in

Edit the employee in the Directory. In the form's **Appointments** section, **Account** creates or edits their sign-in: email, username, name, password and *active*. Each person gets exactly one account, whatever posts they hold. You cannot edit a superadmin's credentials here, or reuse an address another account signs in with. What they can reach is set in HQ (document 02).

### Removing someone

Deleting an employee opens a **deletion wizard** that lists exactly what would happen to their records first: what is deleted, what is kept, and what files you can download before they go (document 14). Deleting an employee also deletes their sign-in, so it needs HQ's *users* delete grant as well.

## Payroll

**Run Monthly Payroll** is a three-step flow:

1. **Choose the month** (`YYYY-MM`).
2. **Preview.** Each active employee's gross, deductions and net is computed from their **active salary schema**: base + allowances − deductions − active **loan** instalments. Employees without a schema are paid their base salary with no deductions. Totals are shown for the whole run.
3. **Generate.** This writes one payroll record per employee for the month.

**Payroll History** lists the records. **View Pay Slip** opens a printable slip. A record can be updated with bonuses, a raise amount, *paid* status, payment date and the finance transaction reference. Generating payroll **does not post journal entries**. Accounting records the payment in Finance.

Statutory deductions (income-tax withholding, EOBI, optionally PESSI/SESSI) are built by **the accountant agent** from the rates configured in Finance (document 09), and are never typed into code.

## Committees

A read-only list of the organisation's committees: purpose, head and status. Committees are managed in Operations (document 13).

## Reports

Printable reports: **Employee Directory, Time by Task, Leave Summary, Payroll Summary, Tax Report, Asset Register**.

## SOPs

Company-wide standard operating procedures, policies, manuals and templates. Upload, categorise and download them here.

## Leave

**Leave** has two parts:

- **Leave requests**: **New request** (employee, type *Annual, Sick, Casual* or *Unpaid*, first and last day, reason). Requests start **Pending**, and the list shows pending ones by default (*All* shows the rest). **Approve** or **reject** each one, once. Days are calendar days, weekends included.
- **Balances** for a year: per employee and leave type, *used / allowance*. Click an allowance to set it. *Used* fills itself from approved paid leave and cannot be typed in. Unpaid leave draws on no allowance. A balance over its allowance shows red.

The dashboard's *On Leave Today* and *Pending Leaves* tiles read from these requests.

# Part 2 — How it is built

## Routes and gates

`src/routes/hr.ts` at `/api/hr`, gated `requireAppAccess('hr')` and then per feature. Employee CRUD itself lives in **`/api/core/employees`** (`src/routes/core.ts`, `core/employees`), because employees are shared reference data. HR adds the HR-specific routes:

| Area | Routes | Feature |
|---|---|---|
| Accounts | `POST /employees/:id/account`, `GET /employees/:id/permissions` | `hr/employees` |
| Salary | `GET/POST /salary-structures`, `/:employeeId/active`, `/:employeeId/calculate`, `POST /:employeeId/setup` | `hr/payroll` |
| Payroll | `GET/POST/PATCH/DELETE /payroll`, `POST /payroll/generate` | `hr/payroll` |
| Loans | `/loans` | `hr/payroll` |
| Leave | `GET/POST /leave-requests`, `PATCH /leave-requests/:id/approve`, `GET/PUT /leave-balances` | `hr/employees` |
| Performance, assets | `/performance`, `/assets` | `hr/employees` |
| Documents | `/documents` (personal), `/company-documents` (SOPs, the shared `company_documents` store, `department='hr'`) | `hr/employees` |
| Sectors | `/sectors` (departments, with `head_employee_id`) | `hr/employees` |
| Legal tracker | `/legal-tracker` | `hr/employees` |

## Data

`employees` (`employee_id` PK, `slack_id`, `timezone`, `profile_photo`, `reporting_manager_id`, `sector_id`…), `salary_structures` + `salary_components` + `salary_revisions`, `payroll_records` (`gross_salary`, `withholding_tax`, `other_deductions`, `bonuses`, `net_pay`, paid status, reference), `loans` (`monthly_installment`, `status`), `leave_requests`, `leave_balances`, `performance_reviews` (`reviewer_id` nullable since 0048), `employee_documents`, `assets` (also the finance asset register, document 08).

## Payroll generation

`POST /payroll/generate { month }` loops over active employees. For each, it reads the active structure and components, adds a *Loan Repayment* deduction per active loan, computes gross, deductions and net (withholding = the deduction named like *tax*), and inserts a `payroll_records` row. A failure is recorded per employee (`status: error: …`) without aborting the run. The preview uses `GET /salary-structures/:employeeId/calculate`. The accountant can trigger the same generation, but only behind an approval (document 09).

**Hours never reach payroll.** Pay is per task (document 06), and `test/time.test.ts` enforces it.

## Accounts

`POST /api/hr/employees/:id/account` (`components/AccountForm.tsx`) finds the login **through the employee** (`users_logins.employee_id`), so "the account for this person" has one answer. The old route matched by email and created duplicates. It refuses superadmin credentials and an address already used to sign in. Since migration 0050, appointments (posts) are managed in HQ, not HR. HR keeps read access to them for the directory.

## Leave rules (`src/routes/hr.ts`)

- `POST /leave-requests` is an **allowlist** (employee, type, dates, reason). The type must be one of the four, the dates ISO, the end not before the start, and the employee must exist. `status` is always `Pending`.
- `PATCH /leave-requests/:id/approve` takes `Approved` or `Rejected` only and decides a **Pending** request once (409 otherwise, guarded again in the UPDATE's WHERE). Approving paid leave adds the inclusive day count to `leave_balances.total_used` for the start date's year **in the same batch**, creating the row if needed. `approved_by` is the deciding employee.
- `PUT /leave-balances` sets `total_accrued` for (employee, paid type, year). `total_used` is never writable: it moves only with approvals.
- `test/leave.test.ts` pins all of it. The UI is `components/LeaveTab.tsx`.

## Deletion

`DELETE /api/core/employees/:id[?cascade=1]` and `GET …/impact` go through `src/deletion/impact.ts` (document 14). The impact report lists their time, documents (with download links), assets (released to the pool), reviews (kept, reviewer cleared), mailbox (detached, never deleted), posts and the login.

## UI components

`pages/HR.tsx`; `HRDashboard`, `EmployeeProfileTabs`, `SalarySchemaWizard`, `PayrollProcessingView`, `PaySlip`, `HRReports` (builds print documents as HTML strings and formats money with `formatMoney`, document 08), `DocumentsTab`, `AccountForm`, `DeleteWizard`.
