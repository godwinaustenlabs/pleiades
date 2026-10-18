import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';
import { usersLogins } from './auth';
import { contactsLeads, leadGroups } from './acquisition';
import { mailboxes, emailMessages } from './email';

/**
 * The Acquisition AI emailer (migration 0058). See docs/acquisition-emailer-plan.md
 * and src/outreach/ for what each table is for; the short version is in the SQL.
 */

export const outreachConfig = sqliteTable('outreach_config', {
  key: text('config_key').primaryKey(),
  /** JSON. Validated per key by src/outreach/config.ts. */
  value: text('value').notNull(),
  updatedBy: text('updated_by').references(() => usersLogins.id),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const outreachConfigHistory = sqliteTable('outreach_config_history', {
  id: text('history_id').primaryKey(),
  key: text('config_key').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value').notNull(),
  changedBy: text('changed_by').references(() => usersLogins.id),
  changedAt: integer('changed_at', { mode: 'timestamp' }).notNull(),
});

export const outreachSecrets = sqliteTable('outreach_secrets', {
  provider: text('provider').primaryKey(),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  last4: text('last4'),
  setBy: text('set_by').references(() => usersLogins.id),
  setAt: integer('set_at', { mode: 'timestamp' }).notNull(),
});

export const outreachUsage = sqliteTable('outreach_usage', {
  id: text('usage_id').primaryKey(),
  day: text('day').notNull(),
  /** neurons | search | places | verify | extract */
  kind: text('kind').notNull(),
  provider: text('provider'),
  amount: real('amount').notNull(),
  ref: text('ref'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const outreachTargets = sqliteTable('outreach_targets', {
  id: text('target_id').primaryKey(),
  name: text('name').notNull(),
  niche: text('niche').notNull(),
  /** JSON [{ city, country }] */
  locations: text('locations').notNull(),
  notes: text('notes'),
  rubric: text('rubric'),
  rubricHash: text('rubric_hash'),
  rubricEmbedding: text('rubric_embedding'),
  rubricApprovedBy: text('rubric_approved_by').references(() => usersLogins.id),
  rubricApprovedAt: integer('rubric_approved_at', { mode: 'timestamp' }),
  rubricApprovedHash: text('rubric_approved_hash'),
  minRating: real('min_rating'),
  minReviews: integer('min_reviews'),
  requireWebsite: integer('require_website', { mode: 'boolean' }).notNull().default(true),
  requireEmail: integer('require_email', { mode: 'boolean' }).notNull().default(true),
  companySize: text('company_size'),
  jobTitles: text('job_titles'),
  excludeKeywords: text('exclude_keywords'),
  excludeDomains: text('exclude_domains'),
  offer: text('offer'),
  cta: text('cta'),
  language: text('language').notNull().default('en'),
  discoverCount: integer('discover_count').notNull().default(40),
  minFit: integer('min_fit').notNull().default(60),
  groupId: text('group_id').references(() => leadGroups.id),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdBy: text('created_by').references(() => usersLogins.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
});

export const outreachTargetSchedule = sqliteTable('outreach_target_schedule', {
  id: text('schedule_id').primaryKey(),
  targetId: text('target_id').notNull().references(() => outreachTargets.id),
  /** 1 = Monday … 7 = Sunday. Exactly one of weekday / onDate is set. */
  weekday: integer('weekday'),
  onDate: text('on_date'),
  dayNotes: text('day_notes'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const leadEvidence = sqliteTable('lead_evidence', {
  id: text('evidence_id').primaryKey(),
  contactId: text('contact_id').notNull().references(() => contactsLeads.id),
  field: text('field').notNull(),
  value: text('value').notNull(),
  sourceType: text('source_type').notNull(),
  sourceUrl: text('source_url'),
  observedAt: integer('observed_at', { mode: 'timestamp' }).notNull(),
});

export const leadPages = sqliteTable('lead_pages', {
  id: text('page_id').primaryKey(),
  contactId: text('contact_id').notNull().references(() => contactsLeads.id),
  url: text('url').notNull(),
  text: text('text').notNull(),
  fetchedAt: integer('fetched_at', { mode: 'timestamp' }).notNull(),
});

export const leadFitAssessments = sqliteTable('lead_fit_assessments', {
  id: text('assessment_id').primaryKey(),
  contactId: text('contact_id').notNull().references(() => contactsLeads.id),
  targetId: text('target_id').notNull().references(() => outreachTargets.id),
  rubricHash: text('rubric_hash').notNull(),
  similarity: real('similarity'),
  /** JSON [{ id, verdict, quote, url }] */
  criteria: text('criteria').notNull(),
  fitScore: integer('fit_score').notNull(),
  disqualified: text('disqualified'),
  summary: text('summary'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const outreachRuns = sqliteTable('outreach_runs', {
  id: text('run_id').primaryKey(),
  /** discover | send | report */
  kind: text('kind').notNull(),
  runKey: text('run_key').notNull().unique(),
  targetId: text('target_id').references(() => outreachTargets.id),
  campaignId: text('campaign_id'),
  /** running | done | failed | skipped */
  status: text('status').notNull(),
  stats: text('stats'),
  error: text('error'),
  startedBy: text('started_by').references(() => usersLogins.id),
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
});

export const outreachJobs = sqliteTable('outreach_jobs', {
  id: text('job_id').primaryKey(),
  runId: text('run_id').references(() => outreachRuns.id),
  /** enrich | score | send */
  kind: text('kind').notNull(),
  payload: text('payload').notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  /** queued | running | done | failed | skipped */
  status: text('status').notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp' }).notNull(),
  leaseUntil: integer('lease_until', { mode: 'timestamp' }),
  result: text('result'),
  error: text('error'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const outreachCampaigns = sqliteTable('outreach_campaigns', {
  id: text('campaign_id').primaryKey(),
  name: text('name').notNull(),
  groupId: text('group_id').notNull().references(() => leadGroups.id),
  targetId: text('target_id').references(() => outreachTargets.id),
  mailboxId: text('mailbox_id').notNull().references(() => mailboxes.id),
  /** draft | pending_approval | active | paused | completed */
  status: text('status').notNull(),
  brief: text('brief').notNull(),
  dailyNewCap: integer('daily_new_cap').notNull().default(10),
  /** JSON number[] — business days after the previous touch. */
  followupDays: text('followup_days').notNull().default('[3,7]'),
  minConfidence: integer('min_confidence').notNull().default(70),
  approvalHash: text('approval_hash'),
  approvedBy: text('approved_by').references(() => usersLogins.id),
  approvedAt: integer('approved_at', { mode: 'timestamp' }),
  pausedReason: text('paused_reason'),
  createdBy: text('created_by').references(() => usersLogins.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
});

export const outreachSends = sqliteTable('outreach_sends', {
  id: text('send_id').primaryKey(),
  campaignId: text('campaign_id').notNull().references(() => outreachCampaigns.id),
  contactId: text('contact_id').notNull().references(() => contactsLeads.id),
  /** 0 = first touch, 1..n = follow-ups. UNIQUE with campaign + contact. */
  step: integer('step').notNull(),
  messageId: text('message_id').references(() => emailMessages.id),
  scheduledFor: integer('scheduled_for', { mode: 'timestamp' }).notNull(),
  /** planned | sent | drafted | skipped | failed */
  status: text('status').notNull(),
  skipReason: text('skip_reason'),
  localDate: text('local_date').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
});

export const outreachSuppressions = sqliteTable('outreach_suppressions', {
  value: text('value').primaryKey(),
  /** unsubscribed | bounced | complained | manual | replied_stop */
  reason: text('reason').notNull(),
  source: text('source'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
