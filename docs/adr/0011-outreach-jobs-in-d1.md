# 0011 — The AI emailer's background work is a job table in D1, not Workflows

**Status:** Accepted (migration 0058)

**Context.** The Acquisition AI emailer finds, reads, scores and mails leads in the
background. Each lead needs several slow steps (search, up to three page fetches, DNS,
two or three model calls), and the account is on the Workers Free plan: 10 ms of CPU
and 50 external subrequests per invocation. The plan proposed Cloudflare Workflows.

**Options.** (a) Workflows: durable steps, but a new product to bind, configure and
test, with per-instance subrequest limits on Free. (b) A job table in D1, claimed by the
existing five-minute cron, each job run in its own invocation — the pattern the email
outbox and repeating tasks already use.

**Decision.** (b). `outreach_runs` groups `outreach_jobs` (enrich, score, send). The cron
claims due jobs with a conditional UPDATE that only one claimant wins and a lease that
expires if the Worker is evicted, then runs each through a request back into this
Worker (`SELF`) as the configured actor — so every job gets its own CPU and subrequest
budget and passes the same RBAC as a person. Idempotency keys are UNIQUE in the
database; runs are keyed by phase, target or campaign, and date. A spent budget defers a
job to the next UTC day without using an attempt; anything else retries with backoff
and fails after three attempts, keeping the reason.

**Consequences.** No new binding, fully testable in the existing workerd suite with fake
providers, and the same mental model as the outbox. Throughput is bounded by the cron
(concurrency per tick is a setting), which at 10–40 leads a day is far more than needed.
Approvals for campaigns and rubrics live on their own rows (a hash of what was approved)
rather than in `agent_approvals`, so they do not appear in the accountant's queue.
