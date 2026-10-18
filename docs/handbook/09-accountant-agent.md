---
title: The accountant agent
subtitle: An AI accountant inside Finance — what it can do, how approvals work, compliance settings, its knowledge base and daily checks, and how it is built.
---

# Part 1 — Using it

## What it is

**Finance → Accountant** is an AI assistant that works on the company's books and payroll the way an accountant would. It can read ledgers, accounts, journals, the trial balance, invoices, payroll, loans and assets. It can draft statements and reports, compute statutory salary components, and explain what is due. **It cannot change the books on its own.** Anything that would change them becomes an **approval** that a person accepts or rejects.

You need **Finance → agent (edit)** to talk to it. Changing the rates it uses needs **agent_config**.

## The three tabs

| Tab | What you do there |
|---|---|
| **Chat** | Ask in plain language: *"What's our trial balance this month?"*, *"Generate the P&L for September"*, *"Set up Ahmad's salary at 180,000 with standard deductions"*. Approvals it raises appear right under its reply |
| **Compliance settings** | The rates, thresholds and deadlines it must use (below), plus its knowledge documents |
| **Approvals** | Every pending request, with the change spelled out |

## Approvals

When the agent wants to do something consequential, it stops and shows exactly what it proposes: *"Post a journal: debit Rent Expense 120,000, credit Meezan Current 120,000"*.

- **Approve** carries it out immediately. **Reject** discards it.
- An approval is for **that exact change**. If anything differs, it is refused.
- Approvals **expire after an hour**. A stale *yes* does not count.
- The change is recorded as done **on behalf of the person who asked**, not the approver.

What needs approval: posting a **journal entry**, recording a **transaction**, opening a **ledger** or an **account**, setting a **salary structure**, **running payroll** for a month, and **posting depreciation**. What does not: reading anything, and generating draft statements and reports (they change no books).

## Compliance settings

These are the **only** numbers the agent may quote or use. It never invents a rate. If one it needs is missing, it says which and stops. Settings are grouped: company details (legal name, NTN, province, registrations), tax year, income tax, minimum tax, advance tax, salary withholding slabs, vendor/contractor withholding, EOBI, PESSI/SESSI, WWF/WPPF, sales tax, SECP, and filing deadlines.

A rate change is a **new dated entry**, not an overwrite. Documents made last year can still be explained by the rate that applied then.

## Knowledge documents

Upload compliance manuals, circulars and procedures under Compliance settings. The agent searches them to explain rules, formats and procedures, and cites them. A document **explains**. It never sets a number: if a document says *"the rate is 29%"* but the setting differs, the agent tells you about the disagreement instead of picking one.

## The daily check

Twice a day, at **11:00 and 22:00 Pakistan time**, the agent checks unprompted. In the morning it reports what is due (approaching filings, months with no depreciation posted, periods with no statement). In the evening it reports what is still outstanding. It may generate a draft monthly statement. Anything else becomes an approval. The result appears in Finance's **notifications**. If nothing is due, it says so in one line.

It only runs once someone sets **whose authority it runs under** (the *daily runner actor* in Compliance settings). If that account is deactivated, the check stops.

## And in Slack?

The accountant itself is only in Finance. The Slack assistant (document 10) has no accounting tools. It does apply the accountant's access rule, though: a Slack message that mentions accounting topics (accountant, payroll, withholding, EOBI, ledger, journal, tax, filing, invoice) is refused unless you have accountant access.

# Part 2 — How it is built

Design spec: `docs/pleiades-accountant-agent-spec.md`. Build record: `docs/pleiades-accounting-agent.md`.

## Files (`src/agents/accountant/`)

| File | Role |
|---|---|
| `agent.ts` | `AccountantAgent` Durable Object (Agents SDK): one instance per conversation, so turns serialise |
| `prompt.ts` | System prompt. `compliance_config` is injected each turn |
| `tools.ts` | The tool surface (zod schemas), every one an API call |
| `executors.ts` | The registry mapping a gated tool to the API call that performs it |
| `approvals.ts` | Request, hash, approve, execute |
| `access.ts` | `mayUseAccountant`, the entry check |
| `compliance.ts` | Turns configuration into payroll components (deterministic, not the model) |
| `config.ts` | Loads effective-dated `compliance_config` |
| `knowledge.ts` | RAG over `COMPLIANCE_BUCKET` documents in Vectorize |
| `journal.ts` | The agent's working journal: what it did and why, recallable by meaning |
| `daily-runner.ts` | The twice-daily cron run |

Routes: `src/routes/agent.ts` at `/api/finance/agent`: `POST /chat` (agent edit), `GET /approvals` + `POST /approvals/:id` (agent view / edit), `GET/PUT /config` + `/config/preview` (agent_config), `/knowledge*` (agent_config to manage, agent view to search), `GET /journal`.

## A turn

```flow
POST /chat | Access check, then the Durable Object
History | Last ~8 conversation_turns become messages
generateText | Workers AI via AI Gateway, with tools
Tools | Each calls the Worker API as x-agent-actor
Reply | Text + any approvals raised
```

The model is `LLM_MODEL` (`@cf/openai/gpt-oss-120b`) on the `AI` binding, built by `agentModel(env, env.AI_GATEWAY_ACCOUNTANT)` in `src/utils/model.ts`. The gateway `pleiades-accounting-agent` is an Authenticated Gateway, and `CF_AIG_TOKEN` is sent as `cf-aig-authorization` via `extraHeaders`. If the token is unset, it logs a warning and calls the binding directly rather than failing every turn. Using the binding means no third-party quota can stop a payroll run mid-way.

## The three rules (for this agent and any other)

1. **No direct database access.** Tools call the Worker's own API through the `SELF` service binding, with `x-agent-actor` + `AGENT_INTERNAL_SECRET`. Every call passes the same middleware as a browser, so the agent can never exceed the person it acts for. There is no `query_d1` tool, ever (ADR 0004, SECURITY.md).
2. **Consequential actions are gated in code**, via `agent_approvals`, not by asking the model nicely.
3. **Compliance figures come from `compliance_config`**, never from code, the prompt or retrieved prose.

## Approvals in detail (`approvals.ts`)

A gated tool calls `requestApproval(toolName, payload, summary)`, which stores the payload, its **SHA-256 over canonically ordered keys**, `requested_by`, and an expiry of **one hour**. `POST /approvals/:id` re-checks status, expiry, tool and hash, then runs the stored payload through the `executors` registry **as `requested_by`** (approval is authorisation, not impersonation, and the audit trail must name the person the agent acted for). It records `execution_status` / `execution_result` and marks the approval consumed **after** a successful execute, so an approved action that failed is visible rather than silently used up. Single use: a token cannot be replayed. A missing database row cannot be argued with, which is the point: a prompt instruction can be.

Gated tools: `create_journal_entry`, `record_transaction`, `create_ledger`, `create_account`, `set_salary_structure`, `generate_payroll`, `post_depreciation`.

## Who may drive it

`mayUseAccountant` requires an active account and `finance/agent` at **edit** (or superadmin). It is applied by the route gate for the UI. The Slack webhook also calls it directly, for any message matching an accounting keyword regex, because no Hono middleware carries the actor there. That message is refused rather than answered by an assistant with no right to the subject.

It resolves grants through `rbac.ts` (`describeGrants`), the same union every route uses, so `finance/agent` held **through a post** counts. It used to read `user_app_permissions` alone, which since 0047 refused post-held access on the Slack path (fixed 18 October 2026, `test/accountant-access.test.ts`).

## Knowledge and memory

- **Knowledge** (`knowledge.ts`): documents uploaded to `COMPLIANCE_BUCKET` (kept apart from `CRM_BUCKET`, so a manual is never served through `/api/assets`), chunked and embedded with `@cf/baai/bge-base-en-v1.5` (768-d) into `VECTORIZE` (`pleiades-compliance`). `knowledge_documents` tracks status (`pending`/`indexed`/`failed`). Every result carries an *authority* note: prose explains, config decides.
- **Journal** (`journal.ts`): `record_action` / `recall_actions` keep what it did and why (with `entities`, the record ids it touched), searchable by meaning and filterable by period. Vectors older than 365 days are pruned by the `0 6` cron.
- The Vectorize index has three metadata indexes (`namespace`, `doc_id`, `section`) that exist **only on the live index**. If it is ever rebuilt, recreate all three, or filtering silently stops working.

## The daily runner (`daily-runner.ts`)

Crons `0 6` and `0 17` UTC call `runDailyCheck()`. It reads `daily_runner_actor` from config. If that is **unset it refuses** (choosing whose authority an unattended job uses is a trust decision, not one for code to guess), and it refuses if the account is inactive. It posts a turn to its own conversation per day and slot (`conv_runner_<date>_<slot>`), writes the reply to `app_messages` (`targetApp: 'finance'`, priority high if approvals were raised) and records the run in the journal. It proposes and never files. An unattended job that could file with a government portal is exactly what must not exist.

## Tests

`test/pleiades.test.ts` (memory reaches the model, auto-execution including the failure path), `test/daily-runner.test.ts`, `test/journal-retention.test.ts`, `test/statements.test.ts`, `test/reports*.test.ts`, `test/ai-gateway.test.ts` (the gateway header).
