---
title: Finance and accounts
subtitle: Ledgers, accounts, the general journal, trial balance, invoices, fund requests, the asset register, statements and reports, and currencies.
---

# Part 1 — Using it

Finance's tabs: **Ledger Viewer, Ledgers, Accounts, General Journal, Trial Balance, Invoices, Fund Requests, Documents, Tasks, Assets, Statements, Accountant, Email**. Each needs its own Finance grant (*ledgers*, *accounts*, *journals*, *trial balance*, *invoices*, *fund requests*, *docs*, *assets*, *agent*…).

## How the books are organised

- A **ledger** is a book: a named group of accounts.
- An **account** is where money is counted: a bank account, an expense or income head, a liability. It has a **type** (asset, liability, equity, income, expense), an opening balance, a bank and number if relevant, and a **currency**.
- The **General Journal** records every movement as a double entry: one or more **debit** lines and one or more **credit** lines that must add up to the same amount. A compound entry (several lines on each side) is normal.

## Day-to-day

### General Journal

**+ Add** opens the entry form: date, description, then debit and credit lines (each one an account and an amount). The form will not save an entry whose debits and credits differ (the server checks too, to within 0.01). You can **attach an invoice**. The journal shows **every entry by default**, sortable. Narrow it by date when you need to.

### Ledger Viewer and Trial Balance

- **Ledger Viewer:** pick an account to see its entries and running balance for a period. The default period runs from the **15th of one month to the 15th of the next**.
- **Trial Balance:** every account's debit and credit totals to date, the basis for the statements.

### Invoices and fund requests

- **Invoices:** number (unique), issue and due dates, amount, status, type, vendor or client, committee, and the invoice document.
- **Fund Requests:** a request for money (name, date, amount, purpose), with **approval** status, who approved and when, and **disbursement** status and date. Can be tied to a committee.

### Currencies

Every amount shows its currency. An account uses its own; anything without one (a transaction, an invoice, a payslip, an asset) uses the company's **base currency**, which is PKR. In **Accounts** you can add, retire or change the base currency (needs *accounts* edit). A currency with no symbol shows its code (`AED 5,000`).

## The asset register (Assets tab)

Equipment and property with cost, purchase date, salvage value, useful life, class, serial number, vendor and linked accounts.

- **Depreciation** is straight-line and monthly. The register shows depreciation **posted** to the books separately from depreciation **accrued** to date, and the gap between them as *unposted*. Running the month posts a balanced journal. Running the same month twice changes nothing.
- An asset with posted depreciation **cannot be deleted**. **Dispose** of it instead, which stops depreciation from that date.

## Statements and reports

- **Statements** (the Statements tab): **Profit & loss** for a period, and **Assets & liabilities**. The latter shows the asset register **beside** the ledger (never added to it) with a reconciliation line, so you can see where they differ. Accounts with no type appear under *Not classified* and are left out of totals.
- **Reports** are generated from the tab they describe: the **General Journal** report from the General Journal tab (every entry, both sides, the narration), and the **Ledger** report from the Ledger Viewer (one account, one ledger book, or every account), for any date range. Leaving the dates empty means *the complete history*.
- Each is generated as a **PDF**, labelled **DRAFT**, versioned (a new one never overwrites an old one) and listed for download. Very long reports print a capped number of rows and say how many they left out, but totals always cover every row.

## Documents

Accounting's document store: upload, categorise and download. Generated statements land here too.

## The Accountant

An AI agent that reads the books, drafts statements, prepares payroll components and proposes entries. It never changes the books without a person approving (document 09).

# Part 2 — How it is built

## Routes

`src/routes/finance.ts` at `/api/finance` (`requireAppAccess('finance')`, then per feature). Four routers are mounted **inside** it rather than at the top level: `agent.ts` → `/finance/agent`, `assets-register.ts` → `/finance/assets`, `statements.ts` → `/finance/statements`, `reports.ts` → `/finance/reports`. That is why there is no `agent` app in `APP_FEATURES`. Its features are `finance/agent` and `finance/agent_config`.

Other routes: `ledgers`, `accounts`, `journals`, `transactions` (API-only, used by the accountant; no tab), `invoices`, `fund-requests`, `pl-reports`, `documents`, `ledger-view`, `trial-balance`, and `export/journals|ledgers` (CSV).

## Data

| Table | Notes |
|---|---|
| `ledgers` | `ledger_id`, name |
| `accounts` | `account_id`, `ledger_id`, `account_type` (nullable; case normalised when read), `currency`, balances, status |
| `general_journals` | `journal_id`, `entry_date`, `description`, `ledger_id`, `invoice_id`, and **`lines`** (JSON array of `{ accountId, type: 'debit'|'credit', amount }`). Older rows use `debit_account_id` / `credit_account_id` / `amount`, which `getJournalLines()` turns into two lines, so **always read lines through it** |
| `transactions`, `invoices`, `fund_requests`, `pl_reports` | As named |
| `assets` | Shared with HR. Cost, salvage, life, class, `accumulated_depreciation` (**not** writable through the API; it is a consequence of posting), `last_depreciation_period` (makes a re-run a no-op), disposal |
| `currencies` | `code` is the natural key; exactly one `is_base` row (partial unique index, migration 0051) |
| `generated_documents` | Every generated PDF, versioned by a unique index; files in R2 under `finance-docs/` |

## Period figures

`/trial-balance` is cumulative to date. Period figures (statements, accounts for a period) use the **period-delta** pattern from `GET /accounts`: sum lines before the start, then within the period. `getDefaultDates()` gives the 15th-to-15th default.

## PDF generation (`src/statements`)

`layout.ts` is a small typographic kit over **pdf-lib** (pure JS, no binding, standard fonts): section headings, totals, notes, and tables whose header repeats on every page. Two rules in it are easy to break:

- **Every string drawn goes through `sanitise()`.** The standard fonts are WinAnsi, and pdf-lib *throws* on anything outside that set. A curly quote in one narration would otherwise fail the report only for the date ranges containing it.
- **Wrap by word index, never by character offset.** Offsets do not survive whitespace collapsing, and the bug they produce is a duplicated tail.

`render.ts` + `data.ts` produce **statements** (they summarise), `reports-render.ts` + `reports.ts` produce **reports** (they transcribe every entry), and `file.ts` handles versioning, the R2 write and the `generated_documents` row. Totals cover every matching row, while the listing is capped at `MAX_DETAIL_ROWS` with a printed count of what was left out. The two ledger filters differ: the journal report's `ledgerId` filters on the ledger each **entry** is stamped with, while the ledger report's `ledger` scope selects the **accounts** in that ledger. Statements are gated on `finance/docs`. Reports reuse `finance/journals` and `finance/ledgers`, and the R2 read rules match, so generating and downloading need the same grant. `scripts/preview-report.ts` renders both from fixtures with no Worker. Use it to look at layout changes.

## Currencies (`src/routes/currencies.ts`)

The router is **top level, with reads open to any signed-in user**. Payslips (HR) and deals (Acquisition) need a symbol and cannot reach `/api/finance/*`, which is why every non-Finance screen used to print `$` on a PKR database. Writes stay on `finance/accounts`. Client side, `lib/currency.ts` is the **only** formatter: `useCurrencies()` → `money(value, code?)`, and `formatMoney(value, symbol)` for HTML-string print documents. The catalogue is cached per page load, and `invalidateCurrencies()` refreshes mounted components. Server PDFs print bare numbers (no symbol), because `₹` and friends are outside WinAnsi.

## Depreciation

A pure, shared straight-line function computes the schedule. `POST /finance/assets/post-depreciation` posts one balanced compound journal for the period and stamps `last_depreciation_period`. Delete is refused once anything has posted, and disposal is the way out. Tests cover the arithmetic, fully depreciated assets and disposed assets.

## UI

`pages/Finance.tsx` (one `GAGrid` keyed by tab, so paging and sorting do not carry between tabs), `JournalEntryForm`, `AssetRegister`, `StatementsPanel`, `ReportsPanel`, `AccountantPanel`, `DocumentsTab`.
