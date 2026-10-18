-- Lead groups, the wider lead record, and AI-sent mail marked as such.
--
-- Milestone 1 of the Acquisition AI emailer (docs/acquisition-emailer-plan.md).
-- Only what this milestone reads and writes is created here. The emailer's own
-- tables (targets, campaigns, sends, suppressions, evidence) arrive with the
-- milestones that use them, so nothing is declared that nothing reads.
--
-- Purely additive: one new table, ADD COLUMNs, indexes, seeded rows and copied
-- grants. No table is rebuilt, so no foreign-key deferral is needed.

-- ── Groups (folders) ─────────────────────────────────────────────────────────
-- A lead belongs to at most one group. NULL is "Unsorted", which is a state rather
-- than a row: deleting a group releases its leads there instead of deleting them.
CREATE TABLE lead_groups (
  group_id     TEXT PRIMARY KEY NOT NULL,
  name         TEXT NOT NULL,
  -- agent | website | manual | import. Says where the group's leads came from,
  -- which is the whole reason agent-found leads are kept apart from the rest.
  kind         TEXT NOT NULL CHECK (kind IN ('agent', 'website', 'manual', 'import')),
  description  TEXT,
  -- The two seeded groups below. Cannot be renamed or deleted: intake and manual
  -- creation file into them by id.
  is_system    INTEGER NOT NULL DEFAULT 0,
  created_by   TEXT REFERENCES users_logins(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER
);

CREATE UNIQUE INDEX lead_groups_name_unique ON lead_groups (lower(name));

INSERT INTO lead_groups (group_id, name, kind, description, is_system, created_at)
VALUES ('lgrp_website', 'Website leads', 'website', 'Captured by godwinausten.org.', 1, unixepoch());

INSERT INTO lead_groups (group_id, name, kind, description, is_system, created_at)
VALUES ('lgrp_manual', 'Manual', 'manual', 'Added by hand in Pleiades.', 1, unixepoch());

-- ── The lead record ──────────────────────────────────────────────────────────
ALTER TABLE contacts_leads ADD COLUMN group_id TEXT REFERENCES lead_groups(group_id);
ALTER TABLE contacts_leads ADD COLUMN updated_at INTEGER;

-- The person
ALTER TABLE contacts_leads ADD COLUMN first_name TEXT;
ALTER TABLE contacts_leads ADD COLUMN last_name TEXT;
ALTER TABLE contacts_leads ADD COLUMN job_title TEXT;
ALTER TABLE contacts_leads ADD COLUMN linkedin_url TEXT;

-- The company
ALTER TABLE contacts_leads ADD COLUMN website TEXT;
ALTER TABLE contacts_leads ADD COLUMN domain TEXT;
ALTER TABLE contacts_leads ADD COLUMN industry TEXT;
ALTER TABLE contacts_leads ADD COLUMN company_size TEXT;
ALTER TABLE contacts_leads ADD COLUMN address TEXT;
ALTER TABLE contacts_leads ADD COLUMN city TEXT;
ALTER TABLE contacts_leads ADD COLUMN country TEXT;
ALTER TABLE contacts_leads ADD COLUMN timezone TEXT;

-- Channels. WhatsApp is its own column because a number being on WhatsApp is a
-- fact somebody observed, not something a phone number implies.
ALTER TABLE contacts_leads ADD COLUMN whatsapp TEXT;
ALTER TABLE contacts_leads ADD COLUMN phone_secondary TEXT;
ALTER TABLE contacts_leads ADD COLUMN socials TEXT;            -- JSON: { linkedin, facebook, instagram, x }

-- Google Maps
ALTER TABLE contacts_leads ADD COLUMN google_place_id TEXT;
ALTER TABLE contacts_leads ADD COLUMN google_rating REAL;
ALTER TABLE contacts_leads ADD COLUMN google_review_count INTEGER;
ALTER TABLE contacts_leads ADD COLUMN google_maps_url TEXT;

-- How far the data can be trusted. Set by the emailer's validation from M2 on;
-- 'unverified' until then, which is what it is.
ALTER TABLE contacts_leads ADD COLUMN email_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE contacts_leads ADD COLUMN email_verified_at INTEGER;
ALTER TABLE contacts_leads ADD COLUMN phone_status TEXT;
ALTER TABLE contacts_leads ADD COLUMN confidence_score INTEGER;
ALTER TABLE contacts_leads ADD COLUMN enrichment TEXT;         -- JSON summary used to personalise

-- Outreach state. Written by people today and by the emailer from M4.
ALTER TABLE contacts_leads ADD COLUMN outreach_status TEXT NOT NULL DEFAULT 'new';
ALTER TABLE contacts_leads ADD COLUMN touch_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts_leads ADD COLUMN first_contacted_at INTEGER;
ALTER TABLE contacts_leads ADD COLUMN last_contacted_at INTEGER;
ALTER TABLE contacts_leads ADD COLUMN next_followup_at INTEGER;
ALTER TABLE contacts_leads ADD COLUMN replied_at INTEGER;
ALTER TABLE contacts_leads ADD COLUMN reply_classification TEXT;
ALTER TABLE contacts_leads ADD COLUMN do_not_contact INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts_leads ADD COLUMN notes TEXT;

CREATE INDEX contacts_leads_group_status ON contacts_leads (group_id, outreach_status);
CREATE INDEX contacts_leads_next_followup ON contacts_leads (next_followup_at) WHERE next_followup_at IS NOT NULL;
-- One lead per address, whatever its case. Production had one lead and no
-- duplicates when this was written (checked 2026-10-18). Rehearse against a copy
-- regardless: this index fails to create if a duplicate has appeared since.
CREATE UNIQUE INDEX contacts_leads_email_unique ON contacts_leads (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX contacts_leads_place_unique ON contacts_leads (google_place_id) WHERE google_place_id IS NOT NULL;

-- File existing leads. The website's intake labels its source; anything else was
-- typed in by somebody.
UPDATE contacts_leads SET group_id = 'lgrp_website'
WHERE group_id IS NULL AND (lead_source LIKE '%Website%' OR lead_source LIKE '%magnet%');

UPDATE contacts_leads SET group_id = 'lgrp_manual' WHERE group_id IS NULL;

-- ── AI-sent mail ─────────────────────────────────────────────────────────────
-- Which agent wrote and sent a message; NULL for anything a person sent. Set only
-- by server code (`enqueue`'s `agent` field), never from a request body, so nobody
-- can label their own mail as AI or pass AI mail off as theirs. Distinct from
-- event_key (a system template) and created_by (whose authority it went under).
ALTER TABLE email_messages ADD COLUMN sent_by_agent TEXT;
-- JSON: { campaignId, contactId, step, runId, editedBy } — what the UI links to.
ALTER TABLE email_messages ADD COLUMN agent_ref TEXT;

CREATE INDEX email_messages_agent_sent ON email_messages (sent_by_agent, created_at) WHERE sent_by_agent IS NOT NULL;

-- ── Grants ───────────────────────────────────────────────────────────────────
-- `acquisition/lead_groups`, copied at the same three levels from
-- `acquisition/contacts`: filing leads is part of working the lead list, so
-- nobody's access changes. Both grant tables, as since 0047.
INSERT INTO user_app_permissions
	(id, user_id, app_name, feature, can_view, can_edit, can_delete, created_at, updated_at)
SELECT
	'uap_' || lower(hex(randomblob(16))),
	p.user_id, 'acquisition', 'lead_groups',
	p.can_view, p.can_edit, p.can_delete,
	unixepoch(), unixepoch()
FROM user_app_permissions p
WHERE p.app_name = 'acquisition' AND p.feature = 'contacts'
  AND NOT EXISTS (
    SELECT 1 FROM user_app_permissions q
    WHERE q.user_id = p.user_id AND q.app_name = 'acquisition' AND q.feature = 'lead_groups'
  );

INSERT INTO appointment_app_permissions
	(id, appointment_id, app_name, feature, can_view, can_edit, can_delete, created_at, updated_at)
SELECT
	'aap_' || lower(hex(randomblob(16))),
	p.appointment_id, 'acquisition', 'lead_groups',
	p.can_view, p.can_edit, p.can_delete,
	unixepoch(), unixepoch()
FROM appointment_app_permissions p
WHERE p.app_name = 'acquisition' AND p.feature = 'contacts'
  AND NOT EXISTS (
    SELECT 1 FROM appointment_app_permissions q
    WHERE q.appointment_id = p.appointment_id AND q.app_name = 'acquisition' AND q.feature = 'lead_groups'
  );
