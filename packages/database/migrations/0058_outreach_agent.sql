-- The Acquisition AI emailer, milestones 2–6 (docs/acquisition-emailer-plan.md).
--
-- Purely additive: new tables, ADD COLUMNs, indexes, two system email templates and
-- two features granted to NOBODY — reaching the emailer is a decision somebody makes
-- in HQ, not access anyone inherits. No table is rebuilt; no foreign-key deferral.

-- ── Configuration ────────────────────────────────────────────────────────────
-- One row per setting, JSON value, validated on save by src/outreach/config.ts.
CREATE TABLE outreach_config (
  config_key  TEXT PRIMARY KEY NOT NULL,
  value       TEXT NOT NULL,
  updated_by  TEXT REFERENCES users_logins(id),
  updated_at  INTEGER NOT NULL
);

-- Every change, so a bad one can be reverted in one step.
CREATE TABLE outreach_config_history (
  history_id  TEXT PRIMARY KEY NOT NULL,
  config_key  TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT NOT NULL,
  changed_by  TEXT REFERENCES users_logins(id),
  changed_at  INTEGER NOT NULL
);
CREATE INDEX outreach_config_history_key ON outreach_config_history (config_key, changed_at);

-- Provider API keys entered in Settings. AES-GCM under OUTREACH_CONFIG_KEY; no route
-- ever returns `ciphertext` or the key it decrypts to.
CREATE TABLE outreach_secrets (
  provider    TEXT PRIMARY KEY NOT NULL,   -- tavily | brave | serper | google_places | reoon | zerobounce
  ciphertext  TEXT NOT NULL,
  iv          TEXT NOT NULL,
  last4       TEXT,
  set_by      TEXT REFERENCES users_logins(id),
  set_at      INTEGER NOT NULL
);

-- What every budget is counted from. Never a counter that can drift.
CREATE TABLE outreach_usage (
  usage_id    TEXT PRIMARY KEY NOT NULL,
  day         TEXT NOT NULL,               -- yyyy-MM-dd, UTC
  kind        TEXT NOT NULL,               -- neurons | search | places | verify | extract
  provider    TEXT,
  amount      REAL NOT NULL,
  ref         TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX outreach_usage_day_kind ON outreach_usage (day, kind);

-- ── Targeting ────────────────────────────────────────────────────────────────
CREATE TABLE outreach_targets (
  target_id          TEXT PRIMARY KEY NOT NULL,
  name               TEXT NOT NULL,
  niche              TEXT NOT NULL,
  locations          TEXT NOT NULL,        -- JSON [{ city, country }]
  notes              TEXT,
  rubric             TEXT,                 -- JSON criteria compiled from niche + notes
  rubric_hash        TEXT,                 -- of the niche + notes the rubric came from
  rubric_embedding   TEXT,                 -- JSON vector of the rubric text
  rubric_approved_by TEXT REFERENCES users_logins(id),
  rubric_approved_at INTEGER,
  rubric_approved_hash TEXT,               -- the rubric_hash that was approved
  min_rating         REAL,
  min_reviews        INTEGER,
  require_website    INTEGER NOT NULL DEFAULT 1,
  require_email      INTEGER NOT NULL DEFAULT 1,
  company_size       TEXT,
  job_titles         TEXT,                 -- JSON
  exclude_keywords   TEXT,                 -- JSON
  exclude_domains    TEXT,                 -- JSON
  offer              TEXT,
  cta                TEXT,
  language           TEXT NOT NULL DEFAULT 'en',
  discover_count     INTEGER NOT NULL DEFAULT 40,
  min_fit            INTEGER NOT NULL DEFAULT 60,
  group_id           TEXT REFERENCES lead_groups(group_id),
  is_active          INTEGER NOT NULL DEFAULT 1,
  created_by         TEXT REFERENCES users_logins(id),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER
);

CREATE TABLE outreach_target_schedule (
  schedule_id  TEXT PRIMARY KEY NOT NULL,
  target_id    TEXT NOT NULL REFERENCES outreach_targets(target_id),
  weekday      INTEGER CHECK (weekday IS NULL OR weekday BETWEEN 1 AND 7),  -- 1 = Monday
  on_date      TEXT,                                                        -- yyyy-MM-dd
  day_notes    TEXT,
  created_at   INTEGER NOT NULL,
  CHECK ((weekday IS NULL) <> (on_date IS NULL))
);
CREATE UNIQUE INDEX outreach_schedule_weekday ON outreach_target_schedule (weekday, target_id) WHERE weekday IS NOT NULL;
CREATE UNIQUE INDEX outreach_schedule_date ON outreach_target_schedule (on_date, target_id) WHERE on_date IS NOT NULL;

-- ── What was found, and how far it is trusted ────────────────────────────────
CREATE TABLE lead_evidence (
  evidence_id  TEXT PRIMARY KEY NOT NULL,
  contact_id   TEXT NOT NULL REFERENCES contacts_leads(contact_id),
  field        TEXT NOT NULL,
  value        TEXT NOT NULL,
  source_type  TEXT NOT NULL,              -- website | places | search | verifier | dns
  source_url   TEXT,
  observed_at  INTEGER NOT NULL
);
CREATE INDEX lead_evidence_contact ON lead_evidence (contact_id, field);

-- The cleaned text of the pages read, which fit judgements must quote from.
CREATE TABLE lead_pages (
  page_id     TEXT PRIMARY KEY NOT NULL,
  contact_id  TEXT NOT NULL REFERENCES contacts_leads(contact_id),
  url         TEXT NOT NULL,
  text        TEXT NOT NULL,
  fetched_at  INTEGER NOT NULL
);
CREATE INDEX lead_pages_contact ON lead_pages (contact_id);

CREATE TABLE lead_fit_assessments (
  assessment_id TEXT PRIMARY KEY NOT NULL,
  contact_id    TEXT NOT NULL REFERENCES contacts_leads(contact_id),
  target_id     TEXT NOT NULL REFERENCES outreach_targets(target_id),
  rubric_hash   TEXT NOT NULL,
  similarity    REAL,
  criteria      TEXT NOT NULL,             -- JSON [{ id, verdict, quote, url }]
  fit_score     INTEGER NOT NULL,
  disqualified  TEXT,
  summary       TEXT,
  created_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX lead_fit_unique ON lead_fit_assessments (contact_id, target_id, rubric_hash);

ALTER TABLE contacts_leads ADD COLUMN target_id TEXT REFERENCES outreach_targets(target_id);
ALTER TABLE contacts_leads ADD COLUMN fit_score INTEGER;
ALTER TABLE contacts_leads ADD COLUMN fit_summary TEXT;
ALTER TABLE contacts_leads ADD COLUMN campaign_id TEXT;
ALTER TABLE contacts_leads ADD COLUMN source_type TEXT;   -- places | search | website-intake | manual | import

-- ── Background work ──────────────────────────────────────────────────────────
-- A run is one phase for one target or campaign on one day; `run_key` makes
-- starting it idempotent (two cron ticks cannot start two).
CREATE TABLE outreach_runs (
  run_id       TEXT PRIMARY KEY NOT NULL,
  kind         TEXT NOT NULL,              -- discover | send | report
  run_key      TEXT NOT NULL UNIQUE,
  target_id    TEXT REFERENCES outreach_targets(target_id),
  campaign_id  TEXT,
  status       TEXT NOT NULL,              -- running | done | failed | skipped
  stats        TEXT,                       -- JSON
  error        TEXT,
  started_by   TEXT REFERENCES users_logins(id),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER
);
CREATE INDEX outreach_runs_started ON outreach_runs (started_at);

-- One unit of work, small enough for one invocation on the Workers Free plan. The
-- claim is a lease (`lease_until`), the same discipline as the email outbox.
CREATE TABLE outreach_jobs (
  job_id           TEXT PRIMARY KEY NOT NULL,
  run_id           TEXT REFERENCES outreach_runs(run_id),
  kind             TEXT NOT NULL,          -- enrich | score | send
  payload          TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL UNIQUE,
  status           TEXT NOT NULL,          -- queued | running | done | failed | skipped
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER NOT NULL,
  lease_until      INTEGER,
  result           TEXT,
  error            TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX outreach_jobs_due ON outreach_jobs (status, next_attempt_at);
CREATE INDEX outreach_jobs_run ON outreach_jobs (run_id);

-- ── Campaigns and sends ──────────────────────────────────────────────────────
CREATE TABLE outreach_campaigns (
  campaign_id      TEXT PRIMARY KEY NOT NULL,
  name             TEXT NOT NULL,
  group_id         TEXT NOT NULL REFERENCES lead_groups(group_id),
  target_id        TEXT REFERENCES outreach_targets(target_id),
  mailbox_id       TEXT NOT NULL REFERENCES mailboxes(mailbox_id),
  status           TEXT NOT NULL,          -- draft | pending_approval | active | paused | completed
  brief            TEXT NOT NULL,
  daily_new_cap    INTEGER NOT NULL DEFAULT 10,
  followup_days    TEXT NOT NULL DEFAULT '[3,7]',
  min_confidence   INTEGER NOT NULL DEFAULT 70,
  approval_hash    TEXT,                   -- of the fields that were approved
  approved_by      TEXT REFERENCES users_logins(id),
  approved_at      INTEGER,
  paused_reason    TEXT,
  created_by       TEXT REFERENCES users_logins(id),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER
);

CREATE TABLE outreach_sends (
  send_id        TEXT PRIMARY KEY NOT NULL,
  campaign_id    TEXT NOT NULL REFERENCES outreach_campaigns(campaign_id),
  contact_id     TEXT NOT NULL REFERENCES contacts_leads(contact_id),
  step           INTEGER NOT NULL,
  message_id     TEXT REFERENCES email_messages(message_id),
  scheduled_for  INTEGER NOT NULL,
  status         TEXT NOT NULL,            -- planned | sent | drafted | skipped | failed
  skip_reason    TEXT,
  local_date     TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER
);
CREATE UNIQUE INDEX outreach_sends_unique ON outreach_sends (campaign_id, contact_id, step);
CREATE INDEX outreach_sends_day ON outreach_sends (local_date);

-- An opt-out must outlive the lead, the campaign and any re-import. Deleting a lead
-- never deletes its suppression. `value` is a lower-cased address or '@domain'.
CREATE TABLE outreach_suppressions (
  value       TEXT PRIMARY KEY NOT NULL,
  reason      TEXT NOT NULL,               -- unsubscribed | bounced | complained | manual | replied_stop
  source      TEXT,
  created_at  INTEGER NOT NULL
);

-- ── Mail plumbing ────────────────────────────────────────────────────────────
-- Custom headers to send with a message (List-Unsubscribe). `enqueue()` accepted a
-- `headers` field and stored it nowhere, so none were ever sent.
ALTER TABLE email_messages ADD COLUMN extra_headers TEXT;

INSERT OR IGNORE INTO email_templates
  (template_id, key, scope, app_name, name, description, subject, body_text, variables, created_at, updated_at)
VALUES (
  'tpl_outreach_reply', 'outreach_reply', 'system', NULL,
  'AI emailer: a prospect replied',
  'Sent at once to the configured reply-alert recipients when someone answers the AI emailer. The agent never replies itself.',
  'Reply from {{leadName}} ({{classification}})',
  '{{leadName}} at {{company}} replied to the AI emailer.' || char(10) || char(10)
    || 'Classified as: {{classification}}' || char(10)
    || 'Campaign: {{campaign}}' || char(10) || char(10)
    || '{{excerpt}}' || char(10) || char(10)
    || 'Open the conversation: {{threadUrl}}' || char(10) || char(10)
    || 'The sequence for this lead has stopped. Nobody has replied yet — that is up to you.',
  '[{"name":"leadName","label":"Lead","required":true},'
    || '{"name":"company","label":"Company","required":false},'
    || '{"name":"classification","label":"Classification","required":true},'
    || '{"name":"campaign","label":"Campaign","required":false},'
    || '{"name":"excerpt","label":"Reply excerpt","required":true},'
    || '{"name":"threadUrl","label":"Link","required":true}]',
  unixepoch(), unixepoch()
);

INSERT OR IGNORE INTO email_templates
  (template_id, key, scope, app_name, name, description, subject, body_text, variables, created_at, updated_at)
VALUES (
  'tpl_outreach_report', 'outreach_report', 'system', NULL,
  'AI emailer: daily report',
  'The AI emailer''s end-of-day report to the configured report recipients.',
  'AI emailer — {{date}}: {{headline}}',
  '{{body}}' || char(10) || char(10) || 'Open the emailer: {{url}}',
  '[{"name":"date","label":"Date","required":true},'
    || '{"name":"headline","label":"Headline","required":true},'
    || '{"name":"body","label":"Report","required":true},'
    || '{"name":"url","label":"Link","required":true}]',
  unixepoch(), unixepoch()
);

-- `acquisition/emailer` and `acquisition/emailer_config` are declared in
-- APP_FEATURES and deliberately granted to nobody here: who may drive an agent that
-- mails strangers in the company's name is decided in HQ, one person or post at a time.
