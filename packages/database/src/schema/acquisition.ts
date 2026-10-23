import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const campaigns = sqliteTable('campaigns', {
  id: text('campaign_id').primaryKey(),
  campaignName: text('campaign_name').notNull(),
  type: text('type'),
  objective: text('objective'),
  budget: real('budget'),
  startDate: text('start_date'),
  endDate: text('end_date'),
  leadsGenerated: integer('leads_generated'),
  roi: real('roi'),
  status: text('status'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

/**
 * A folder of leads. A lead is in at most one; `groupId = null` is "Unsorted",
 * which is a state rather than a row (deleting a group releases its leads there).
 *
 * `kind` keeps agent-found leads apart from website and hand-entered ones. The two
 * `isSystem` groups are seeded by migration 0057 and referenced by id
 * (`LEAD_GROUP_WEBSITE`, `LEAD_GROUP_MANUAL` in src/routes/acquisition.ts).
 */
export const leadGroups = sqliteTable('lead_groups', {
  id: text('group_id').primaryKey(),
  name: text('name').notNull(),
  /** agent | website | manual | import */
  kind: text('kind').notNull(),
  description: text('description'),
  isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
  createdBy: text('created_by'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
  /** Migration 0060. JSON [{ key, label, type }]: the group's own columns, from an imported file. */
  fields: text('fields'),
});

export const contactsLeads = sqliteTable('contacts_leads', {
  id: text('contact_id').primaryKey(),
  fullName: text('full_name').notNull(),
  companyName: text('company_name'),
  email: text('email'),
  phone: text('phone'),
  leadSource: text('lead_source'),
  pipelineStage: text('pipeline_stage'),
  contactOwner: text('contact_owner'),
  leadScore: integer('lead_score'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),

  // Migration 0057 — groups and the wider record the AI emailer fills in.
  groupId: text('group_id').references(() => leadGroups.id),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),

  firstName: text('first_name'),
  lastName: text('last_name'),
  jobTitle: text('job_title'),
  linkedinUrl: text('linkedin_url'),

  website: text('website'),
  domain: text('domain'),
  industry: text('industry'),
  companySize: text('company_size'),
  address: text('address'),
  city: text('city'),
  country: text('country'),
  timezone: text('timezone'),

  /** E.164. Only ever set from evidence that the number is on WhatsApp. */
  whatsapp: text('whatsapp'),
  phoneSecondary: text('phone_secondary'),
  /** JSON: { linkedin, facebook, instagram, x } */
  socials: text('socials'),

  googlePlaceId: text('google_place_id'),
  googleRating: real('google_rating'),
  googleReviewCount: integer('google_review_count'),
  googleMapsUrl: text('google_maps_url'),

  /** unverified | likely_valid | valid | risky | invalid | catch_all */
  emailStatus: text('email_status').notNull().default('unverified'),
  emailVerifiedAt: integer('email_verified_at', { mode: 'timestamp' }),
  phoneStatus: text('phone_status'),
  /** 0–100, computed from evidence in code — never asserted by a model. */
  confidenceScore: integer('confidence_score'),
  /** JSON summary the emailer personalises from. */
  enrichment: text('enrichment'),

  /** See OUTREACH_STATUSES in src/routes/acquisition.ts. */
  outreachStatus: text('outreach_status').notNull().default('new'),
  touchCount: integer('touch_count').notNull().default(0),
  firstContactedAt: integer('first_contacted_at', { mode: 'timestamp' }),
  lastContactedAt: integer('last_contacted_at', { mode: 'timestamp' }),
  nextFollowupAt: integer('next_followup_at', { mode: 'timestamp' }),
  repliedAt: integer('replied_at', { mode: 'timestamp' }),
  replyClassification: text('reply_classification'),
  doNotContact: integer('do_not_contact', { mode: 'boolean' }).notNull().default(false),
  notes: text('notes'),

  // Migration 0058 — the AI emailer's targeting and fit.
  /** outreach_targets.target_id it was found for. No FK in Drizzle to avoid an import cycle; the SQL has one. */
  targetId: text('target_id'),
  fitScore: integer('fit_score'),
  fitSummary: text('fit_summary'),
  campaignId: text('campaign_id'),
  /** places | search | website-intake | manual | import */
  sourceType: text('source_type'),
  /** Migration 0060. JSON { key: value } for the fields its group defines. */
  customFields: text('custom_fields'),
});

export const leadsActivity = sqliteTable('leads_activity', {
  id: text('activity_id').primaryKey(),
  activityType: text('activity_type'),
  timestamp: integer('timestamp', { mode: 'timestamp' }),
  notes: text('notes'),
  automationTrigger: integer('automation_trigger', { mode: 'boolean' }),
  contactId: text('contact_id').references(() => contactsLeads.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const funnelsPipelines = sqliteTable('funnels_pipelines', {
  id: text('funnel_id').primaryKey(),
  funnelName: text('funnel_name').notNull(),
  conversionRatePct: real('conversion_rate_pct'),
  stages: text('stages', { mode: 'json' }), // JSONB representation
  leadEntryCount: integer('lead_entry_count'),
  conversions: integer('conversions'),
  campaignId: text('campaign_id').references(() => campaigns.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const contentCalendar = sqliteTable('content_calendar', {
  id: text('content_id').primaryKey(),
  contentTitle: text('content_title').notNull(),
  channel: text('channel'),
  owner: text('owner'),
  publishDate: text('publish_date'),
  status: text('status'),
  engagement: integer('engagement'),
  views: integer('views'),
  clickThroughRate: real('click_through_rate'),
  campaignId: text('campaign_id').references(() => campaigns.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const sprints = sqliteTable('sprints', {
  id: text('sprint_id').primaryKey(),
  sprintName: text('sprint_name').notNull(),
  startDate: text('start_date'),
  endDate: text('end_date'),
  sprintGoals: text('sprint_goals'),
  status: text('status'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const acqTasks = sqliteTable('acq_tasks', {
  id: text('task_id').primaryKey(),
  taskName: text('task_name').notNull(),
  description: text('description'),
  priority: text('priority'),
  dueDate: text('due_date'), // Used by Slack Agent filter
  assignee: text('assignee'),

  status: text('status'),
  actualEffort: real('actual_effort'),
  sprintId: text('sprint_id').references(() => sprints.id),
  campaignId: text('campaign_id').references(() => campaigns.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const outreachLogs = sqliteTable('outreach_logs', {
  id: text('log_id').primaryKey(),
  date: text('date').notNull(),
  dmsSent: integer('dms_sent').default(0),
  emailsSent: integer('emails_sent').default(0),
  callsMade: integer('calls_made').default(0),
  repliesReceived: integer('replies_received').default(0),
  forwards: integer('forwards').default(0),
  meetingsBooked: integer('meetings_booked').default(0),
  notes: text('notes'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const dealPipelines = sqliteTable('deal_pipelines', {
  id: text('pipeline_id').primaryKey(),
  pipelineName: text('pipeline_name').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const dealStages = sqliteTable('deal_stages', {
  id: text('stage_id').primaryKey(),
  pipelineId: text('pipeline_id').references(() => dealPipelines.id).notNull(),
  stageName: text('stage_name').notNull(),
  orderIndex: integer('order_index').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const deals = sqliteTable('deals', {
  id: text('deal_id').primaryKey(),
  dealName: text('deal_name').notNull(),
  amount: real('amount').default(0),
  pipelineId: text('pipeline_id').references(() => dealPipelines.id).notNull(),
  stageId: text('stage_id').references(() => dealStages.id).notNull(),
  contactId: text('contact_id').references(() => contactsLeads.id),
  closeDate: text('close_date'),
  owner: text('owner'),
  notes: text('notes'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
