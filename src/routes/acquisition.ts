import { Hono } from 'hono';
import { eq, and, gte, lte, desc, ne, isNull, isNotNull, inArray, sql, count } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { authMiddleware } from '../middleware/auth';
import { requireAppAccess, requireFeatureAccess } from '../middleware/rbac';
import { generateId } from '../utils/id';
import { logAudit } from '../utils/audit';
import { ok, created, notFound, badRequest, serverError, PublicError } from '../utils/response';
import { chunk } from '../utils/batch';
import emailerRouter from './emailer';
import { importIntoGroup, foldCustomFieldEdits } from '../leads/import';

/**
 * Domains that are never a company, so `companyName` stays empty rather than
 * claiming somebody works at Gmail.
 *
 * Not exhaustive and does not need to be: the cost of a miss is one lead with
 * its domain in the company column, which is visibly wrong and trivially fixed,
 * against the cost of a false company name on every consumer address.
 */
const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'hotmail.com',
  'hotmail.co.uk', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com',
  'zoho.com', 'mail.com',
]);

/**
 * The two system lead groups, seeded by migration 0057 and referenced by id.
 * Intake files into the first; a lead created by hand with no group named goes in
 * the second. Neither can be renamed or deleted.
 */
export const LEAD_GROUP_WEBSITE = 'lgrp_website';
export const LEAD_GROUP_MANUAL = 'lgrp_manual';

/** `website` is reserved for the system group: only intake files leads there. */
const CREATABLE_GROUP_KINDS = ['manual', 'import', 'agent'] as const;

/**
 * Where a lead stands in outreach. People set these by hand today; the AI emailer
 * moves leads through them from milestone 4.
 */
export const OUTREACH_STATUSES = [
  'new', 'queued', 'contacted', 'follow_up_1', 'follow_up_2', 'follow_up_3', 'follow_up_4', 'replied', 'interested',
  'not_interested', 'bounced', 'unsubscribed', 'do_not_contact', 'completed',
] as const;

/**
 * The zone a "day" means in the Outreach Tracker, which stores plain dates.
 * The emailer's Settings make it configurable in milestone 2; until then it is the
 * company's own, the same zone the Slack agent's prompt uses.
 */
const OUTREACH_TIMEZONE = 'Asia/Karachi';

/** Lower-cased and trimmed, or null for blank. One lead per address, whatever its case. */
function normaliseEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const email = String(value).trim().toLowerCase();
  return email || null;
}

/**
 * Columns stored as timestamps. A form or the agent sends these as ISO strings or
 * epoch milliseconds, and Drizzle's timestamp mode needs a Date, so they are
 * converted before a write rather than failing it.
 */
const LEAD_TIMESTAMPS = [
  'emailVerifiedAt', 'firstContactedAt', 'lastContactedAt', 'nextFollowupAt', 'repliedAt',
] as const;

function coerceLeadTimestamps(body: Record<string, unknown>): void {
  for (const key of LEAD_TIMESTAMPS) {
    if (!(key in body)) continue;
    const v = body[key];
    if (v === null || v === '') { body[key] = null; continue; }
    const d = new Date(typeof v === 'number' ? v : String(v));
    if (Number.isNaN(d.getTime())) throw new PublicError(`${key} is not a valid date.`, 400);
    body[key] = d;
  }
}

/** Refuses an address another lead already has, as a 409 naming that lead. */
async function assertEmailFree(db: ReturnType<typeof getDb>, email: string | null, exceptId?: string): Promise<void> {
  if (!email) return;
  const clash = await db.query.contactsLeads.findFirst({
    where: and(
      sql`lower(${schema.contactsLeads.email}) = ${email}`,
      exceptId ? ne(schema.contactsLeads.id, exceptId) : undefined,
    ),
    columns: { id: true, fullName: true },
  });
  if (clash) throw new PublicError(`${email} is already a lead (${clash.fullName}, ${clash.id}).`, 409);
}

/**
 * The group a write names. `undefined` means "not mentioned"; `null` or
 * `'unsorted'` means Unsorted; anything else must exist.
 */
async function resolveGroupId(db: ReturnType<typeof getDb>, value: unknown): Promise<string | null | undefined> {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === 'unsorted') return null;
  const id = String(value);
  const group = await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, id), columns: { id: true } });
  if (!group) throw new PublicError('That lead group does not exist.', 400);
  return id;
}

const acquisitionRouter = new Hono<{ Bindings: Env }>();
acquisitionRouter.use('*', authMiddleware);
acquisitionRouter.use('*', requireAppAccess('acquisition'));

/*
 * The AI emailer, under this router so authMiddleware and the app gate apply; its own
 * routes are gated on acquisition/emailer and acquisition/emailer_config.
 */
acquisitionRouter.route('/emailer', emailerRouter);

/* ── USERS ── */
acquisitionRouter.get('/users', requireFeatureAccess('acquisition', 'tasks', 'view'), async (c) => {
  try {
    const db = getDb(c.env);
    // Grants are per user, so ask directly which users hold acquisition.
    const perms = await db.query.userAppPermissions.findMany({
      where: eq(schema.userAppPermissions.appName, 'acquisition'),
    });
    const permittedUserIds = new Set(perms.filter((p) => p.canView).map((p) => p.userId));

    const allUsers = await db.query.usersLogins.findMany({
      with: { employee: true },
      columns: { passwordHash: false }
    });

    const acquisitionUsers = allUsers.filter(u => u.isSuperadmin || permittedUserIds.has(u.id));
    const result = acquisitionUsers.map(u => ({
      id: u.id,
      email: u.email,
      name: u.employee?.name || u.username || u.email,
    }));
    
    return ok(c, result);
  } catch (err) { return serverError(c, err); }
});

/* ── CAMPAIGNS ── */
acquisitionRouter.get('/campaigns', requireFeatureAccess('acquisition', 'campaigns', 'view'), async (c) => {
  try {
    const { status } = c.req.query();
    const rows = await getDb(c.env).query.campaigns.findMany({
      where: status ? eq(schema.campaigns.status, status) : undefined,
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/campaigns', requireFeatureAccess('acquisition', 'campaigns', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('camp');
    await db.insert(schema.campaigns).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'campaigns', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/campaigns/:id', requireFeatureAccess('acquisition', 'campaigns', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.campaigns.findFirst({ where: eq(schema.campaigns.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/campaigns/:id', requireFeatureAccess('acquisition', 'campaigns', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.campaigns).set(body).where(eq(schema.campaigns.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'campaigns', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/campaigns/:id', requireFeatureAccess('acquisition', 'campaigns', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.campaigns).where(eq(schema.campaigns.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'campaigns', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── CONTACTS & LEADS ── */
acquisitionRouter.get('/contacts', requireFeatureAccess('acquisition', 'contacts', 'view'), async (c) => {
  try {
    const { stage, owner, group, status } = c.req.query();
    const rows = await getDb(c.env).query.contactsLeads.findMany({
      where: and(
        stage ? eq(schema.contactsLeads.pipelineStage, stage) : undefined,
        owner ? eq(schema.contactsLeads.contactOwner, owner) : undefined,
        // `group=unsorted` is the leads in no group, which is a state, not a row.
        group === 'unsorted' ? isNull(schema.contactsLeads.groupId)
          : group ? eq(schema.contactsLeads.groupId, group) : undefined,
        status ? eq(schema.contactsLeads.outreachStatus, status) : undefined,
      ),
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/contacts', requireFeatureAccess('acquisition', 'contacts', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('lead');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    coerceLeadTimestamps(body);
    const email = normaliseEmail(body.email);
    await assertEmailFree(db, email);
    // A lead typed in by hand with no group named is filed under Manual, so it is
    // never silently Unsorted.
    const groupId = await resolveGroupId(db, body.groupId);
    delete body.customFields;
    await foldCustomFieldEdits(c.env, body, groupId === undefined ? LEAD_GROUP_MANUAL : groupId, null);
    await db.insert(schema.contactsLeads).values({
      ...body, id, email, groupId: groupId === undefined ? LEAD_GROUP_MANUAL : groupId, createdAt: new Date(),
    });
    await logAudit(c.env, user.id, 'CREATE', 'contacts_leads', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
/**
 * POST /acquisition/contacts/intake
 *
 * One captured email from the marketing site's lead magnet, turned into a lead.
 *
 * ## Why this is not `POST /contacts`
 *
 * It is called by another service rather than by a person in a form, and that
 * changes three things:
 *
 *  - **The payload is narrow.** `POST /contacts` spreads the whole body into the
 *    insert, which is fine for an operator who already holds the grant and wrong
 *    for an external caller — it would let the site set `leadScore`,
 *    `contactOwner` or `pipelineStage` to anything. This takes an email, an
 *    optional name, and a source label, and derives the rest here.
 *  - **It has to be idempotent.** A visitor who downloads the guide twice, or a
 *    retry after a timeout, must not produce two leads. Matched on email.
 *  - **It records WHERE the lead came from**, as a `leads_activity` row as well
 *    as `leadSource`, because "came in through the playbook" is the fact that
 *    makes the lead worth calling and it is lost if it only lives in a log line.
 *
 * ## Authorization
 *
 * Nothing new: the site presents `x-api-key`, which `authMiddleware` resolves to
 * the `api_keys` row and the user it acts as, and this route is then gated like
 * any other on `acquisition/contacts` edit. That key names a login holding that
 * one grant and nothing else, so a leaked website key can create leads and
 * cannot read a payslip.
 *
 * Deliberately NOT a second unauthenticated write. `POST /api/webhooks/resend`
 * is the only one of those in the system and its signature is the whole
 * authorization; adding another trust domain for a form submission would be a
 * much larger change than the feature is worth.
 */
acquisitionRouter.post('/contacts/intake', requireFeatureAccess('acquisition', 'contacts', 'edit'), async (c) => {
  try {
    const db = getDb(c.env);
    const user = c.get('user' as any);
    const body = await c.req.json().catch(() => ({}));

    const email = String(body?.email ?? '').trim().toLowerCase();
    // Deliberately loose. This is already-validated input arriving from a form
    // that rejected what the browser would not accept, and the cost of being
    // stricter here is dropping a real lead over an address shape we had not
    // thought of. One `@`, something either side, no whitespace.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return badRequest(c, 'A valid email is required.');
    }

    const at = email.lastIndexOf('@');
    const domain = email.slice(at + 1);

    /**
     * `source` says which magnet, and defaults to saying at least that much.
     *
     * Capped and stripped of newlines because it is rendered in a grid and
     * exported to CSV, where an embedded newline becomes a broken row.
     */
    const source = String(body?.source ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
      || 'Website — lead magnet';

    // Capture the submission timestamp (caller-supplied ISO/epoch if valid, else now)
    // and mention it on both the lead record and the activity trail.
    const rawTs = body?.capturedAt ?? body?.timestamp;
    const parsedTs = rawTs !== undefined && rawTs !== null && rawTs !== ''
      ? new Date(typeof rawTs === 'number' && rawTs < 1e12 ? rawTs * 1000 : rawTs)
      : new Date();
    const capturedAt = Number.isNaN(parsedTs.getTime()) ? new Date() : parsedTs;
    const capturedIso = capturedAt.toISOString();

    // Case-insensitive, matching the unique index from 0057: a lead typed in by hand
    // as `Owner@Acme.co` is the same person, and an exact match would miss it and
    // then fail the index on insert.
    const existing = await db.query.contactsLeads.findFirst({
      where: sql`lower(${schema.contactsLeads.email}) = ${email}`,
    });

    if (existing) {
      /**
       * Already a lead. Record the fresh download and leave the lead alone.
       *
       * Overwriting would be worse than doing nothing: somebody may have since
       * set an owner, a stage or a real name, and a second PDF download is not a
       * reason to reset any of that. The repeat interest is the useful part, and
       * it goes on the activity trail.
       */
      const activityId = generateId('act');
      await db.insert(schema.leadsActivity).values({
        id: activityId,
        contactId: existing.id,
        activityType: 'lead_magnet_download',
        notes: `Downloaded again — ${source} at ${capturedIso}`,
        automationTrigger: true,
        timestamp: capturedAt,
        createdAt: new Date(),
      });
      await logAudit(c.env, user.id, 'CREATE', 'leads_activity', activityId, { email, source, capturedAt: capturedIso, repeat: true });
      return ok(c, { id: existing.id, created: false, repeat: true, capturedAt: capturedIso });
    }

    const id = generateId('lead');
    await db.insert(schema.contactsLeads).values({
      id,
      /**
       * `fullName` is NOT NULL and we do not know their name, so it holds the
       * ADDRESS rather than a name derived from it.
       *
       * `john.smith@acme.com` becoming "John Smith" is a guess that looks like a
       * fact, and it would be wrong for every `info@`, `hello@` and
       * `firstname.lastname` that is not a person's name. The address is the only
       * thing the visitor actually told us; whoever calls them can put a real
       * name in afterwards.
       */
      fullName: body?.name ? String(body.name).trim().slice(0, 120) : email,
      // The domain is a fact about the address, not an inferred company name, so
      // it is only set when it is plausibly one — a free mail provider is not.
      companyName: FREE_MAIL_DOMAINS.has(domain) ? null : domain,
      email,
      leadSource: source,
      groupId: LEAD_GROUP_WEBSITE,
      // Every intake lands at the top of the funnel. Anything else would be the
      // site deciding how warm its own leads are.
      pipelineStage: 'new',
      notes: `Captured from ${source} at ${capturedIso}`,
      createdAt: capturedAt,
    });

    const activityId = generateId('act');
    await db.insert(schema.leadsActivity).values({
      id: activityId,
      contactId: id,
      activityType: 'lead_magnet_download',
      notes: `Captured from ${source} at ${capturedIso}`,
      automationTrigger: true,
      timestamp: capturedAt,
      createdAt: new Date(),
    });

    await logAudit(c.env, user.id, 'CREATE', 'contacts_leads', id, { email, source, capturedAt: capturedIso, via: 'intake' });
    return created(c, { id, created: true, capturedAt: capturedIso });
  } catch (err) { return serverError(c, err); }
});

acquisitionRouter.get('/contacts/:id', requireFeatureAccess('acquisition', 'contacts', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/contacts/:id', requireFeatureAccess('acquisition', 'contacts', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    coerceLeadTimestamps(body);
    if ('email' in body) {
      body.email = normaliseEmail(body.email);
      await assertEmailFree(db, body.email, id);
    }
    if ('groupId' in body) body.groupId = await resolveGroupId(db, body.groupId);
    // A group's own fields arrive as `cf_<key>` and are folded into custom_fields;
    // the JSON column itself is never written from a body.
    delete body.customFields;
    if (Object.keys(body).some((k) => k.startsWith('cf_'))) {
      const cur = await db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, id), columns: { groupId: true, customFields: true } });
      if (!cur) return notFound(c);
      await foldCustomFieldEdits(c.env, body, 'groupId' in body ? (body.groupId as string | null) : cur.groupId, cur.customFields);
    }
    await db.update(schema.contactsLeads).set({ ...body, updatedAt: new Date() }).where(eq(schema.contactsLeads.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'contacts_leads', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/contacts/:id', requireFeatureAccess('acquisition', 'contacts', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    // Delete associated activities first to avoid foreign key constraint failure
    await db.delete(schema.leadsActivity).where(eq(schema.leadsActivity.contactId, id));
    await db.delete(schema.contactsLeads).where(eq(schema.contactsLeads.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'contacts_leads', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── LEAD GROUPS ── */

/**
 * Folders of leads, so agent-found, website, imported and hand-entered lists stay
 * apart. Every group with its lead count, plus Unsorted (`id: 'unsorted'`), which
 * is leads in no group rather than a row — so the counts always add up to the
 * whole table.
 */
acquisitionRouter.get('/lead-groups', requireFeatureAccess('acquisition', 'lead_groups', 'view'), async (c) => {
  try {
    const db = getDb(c.env);
    const groups = await db.query.leadGroups.findMany({
      orderBy: (g, { desc: d, asc }) => [d(g.isSystem), asc(g.name)],
    });
    // One grouped count rather than one per folder.
    const counts = await db
      .select({ groupId: schema.contactsLeads.groupId, n: count() })
      .from(schema.contactsLeads)
      .groupBy(schema.contactsLeads.groupId);
    const byGroup = new Map(counts.map((r) => [r.groupId ?? 'unsorted', Number(r.n)]));
    return ok(c, [
      ...groups.map((g) => ({ ...g, leadCount: byGroup.get(g.id) ?? 0 })),
      {
        id: 'unsorted', name: 'Unsorted', kind: 'manual', description: 'Leads in no group.',
        isSystem: true, createdBy: null, createdAt: null, updatedAt: null,
        leadCount: byGroup.get('unsorted') ?? 0,
      },
    ]);
  } catch (err) { return serverError(c, err); }
});

/** An allowlist, not a spread: `isSystem` and the `website` kind are not a caller's to set. */
acquisitionRouter.post('/lead-groups', requireFeatureAccess('acquisition', 'lead_groups', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json().catch(() => ({}));
    const name = String(body?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) return badRequest(c, 'A group needs a name.');
    if (name.toLowerCase() === 'unsorted') return badRequest(c, '"Unsorted" is reserved for leads in no group.');
    const kind = String(body?.kind ?? 'manual');
    if (!(CREATABLE_GROUP_KINDS as readonly string[]).includes(kind)) {
      return badRequest(c, `kind must be one of: ${CREATABLE_GROUP_KINDS.join(', ')}.`);
    }
    const taken = await db.query.leadGroups.findFirst({
      where: sql`lower(${schema.leadGroups.name}) = ${name.toLowerCase()}`, columns: { id: true },
    });
    if (taken) throw new PublicError(`A group called "${name}" already exists.`, 409);

    const id = generateId('lgrp');
    const values = {
      id, name, kind,
      description: body?.description ? String(body.description).slice(0, 500) : null,
      isSystem: false, createdBy: user.id, createdAt: new Date(),
    };
    await db.insert(schema.leadGroups).values(values);
    await logAudit(c.env, user.id, 'CREATE', 'lead_groups', id, { name, kind });
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});

acquisitionRouter.patch('/lead-groups/:id', requireFeatureAccess('acquisition', 'lead_groups', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    const group = await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, id) });
    if (!group) return notFound(c, 'Lead group not found');
    const body = await c.req.json().catch(() => ({}));

    const patch: { name?: string; description?: string | null; updatedAt: Date } = { updatedAt: new Date() };
    if (typeof body.name === 'string') {
      // Intake and manual creation find these by id, but people find them by name.
      if (group.isSystem) return badRequest(c, `"${group.name}" is a system group and cannot be renamed.`);
      const name = body.name.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!name || name.toLowerCase() === 'unsorted') return badRequest(c, 'That name is not available.');
      const taken = await db.query.leadGroups.findFirst({
        where: and(sql`lower(${schema.leadGroups.name}) = ${name.toLowerCase()}`, ne(schema.leadGroups.id, id)),
        columns: { id: true },
      });
      if (taken) throw new PublicError(`A group called "${name}" already exists.`, 409);
      patch.name = name;
    }
    if ('description' in body) patch.description = body.description ? String(body.description).slice(0, 500) : null;

    await db.update(schema.leadGroups).set(patch).where(eq(schema.leadGroups.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'lead_groups', id, patch);
    return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});

/**
 * Deletes a group and releases its leads to Unsorted. Leads are never deleted
 * with their folder: a folder is how they are filed, not what they are.
 */
acquisitionRouter.delete('/lead-groups/:id', requireFeatureAccess('acquisition', 'lead_groups', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    const group = await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, id) });
    if (!group) return notFound(c, 'Lead group not found');
    if (group.isSystem) return badRequest(c, `"${group.name}" is a system group and cannot be deleted.`);

    const [{ n }] = await db.select({ n: count() }).from(schema.contactsLeads).where(eq(schema.contactsLeads.groupId, id));
    // One batch: the release and the delete land together or not at all.
    await db.batch([
      db.update(schema.contactsLeads).set({ groupId: null, updatedAt: new Date() }).where(eq(schema.contactsLeads.groupId, id)),
      db.delete(schema.leadGroups).where(eq(schema.leadGroups.id, id)),
    ]);
    await logAudit(c.env, user.id, 'DELETE', 'lead_groups', id, { name: group.name, releasedLeads: Number(n) });
    return ok(c, { id, deleted: true, releasedLeads: Number(n) });
  } catch (err) { return serverError(c, err); }
});

/**
 * Moves leads into a group (`:id = 'unsorted'` takes them out of every group).
 * Needs `contacts` edit as well as `lead_groups` edit, since it rewrites the leads.
 */
acquisitionRouter.post('/lead-groups/:id/leads', requireFeatureAccess('acquisition', 'lead_groups', 'edit'),
  requireFeatureAccess('acquisition', 'contacts', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const target = await resolveGroupId(db, c.req.param('id'));
    const body = await c.req.json().catch(() => ({}));
    const ids: string[] = Array.isArray(body?.contactIds)
      ? [...new Set(body.contactIds.map((v: unknown) => String(v)).filter(Boolean) as string[])]
      : [];
    if (ids.length === 0) return badRequest(c, 'contactIds must list at least one lead.');
    if (ids.length > 500) return badRequest(c, 'Move at most 500 leads at a time.');

    const now = new Date();
    // Chunked for D1's bound-parameter limit.
    for (const part of chunk(ids, 50)) {
      await db.update(schema.contactsLeads).set({ groupId: target ?? null, updatedAt: now })
        .where(inArray(schema.contactsLeads.id, part));
    }
    await logAudit(c.env, user.id, 'UPDATE', 'contacts_leads', target ?? 'unsorted', { moved: ids.length, groupId: target ?? null });
    return ok(c, { moved: ids.length, groupId: target ?? null });
  } catch (err) { return serverError(c, err); }
});

/**
 * Rows of an imported spreadsheet into a group, in batches of at most 100 — see
 * src/leads/import.ts. The file is read in the browser; this takes rows already
 * split into built-in fields and the group's own, and adds any new fields to the
 * group. Needs `contacts` edit as well as `lead_groups` edit, since it writes leads.
 */
acquisitionRouter.post('/lead-groups/:id/import', requireFeatureAccess('acquisition', 'lead_groups', 'edit'),
  requireFeatureAccess('acquisition', 'contacts', 'edit'), async (c) => {
  try {
    const user = c.get('user' as any); const id = c.req.param('id');
    if (id === 'unsorted') return badRequest(c, 'Import into a group, not Unsorted.');
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') return badRequest(c, 'Expected a JSON body.');
    const result = await importIntoGroup(c.env, id, body);
    const { fields, ...counts } = result;
    await logAudit(c.env, user.id, 'CREATE', 'contacts_leads', id, { import: true, ...counts, file: typeof body.fileName === 'string' ? body.fileName.slice(0, 120) : undefined });
    return ok(c, { ...counts, fields });
  } catch (err) { return serverError(c, err); }
});

/* ── LEADS ACTIVITY ── */
acquisitionRouter.get('/activity', requireFeatureAccess('acquisition', 'activity', 'view'), async (c) => {
  try {
    const { contact_id } = c.req.query();
    const rows = await getDb(c.env).query.leadsActivity.findMany({
      where: contact_id ? eq(schema.leadsActivity.contactId, contact_id) : undefined,
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/activity', requireFeatureAccess('acquisition', 'activity', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('act');
    await db.insert(schema.leadsActivity).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'leads_activity', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/activity/:id', requireFeatureAccess('acquisition', 'activity', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.leadsActivity.findFirst({ where: eq(schema.leadsActivity.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/activity/:id', requireFeatureAccess('acquisition', 'activity', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.leadsActivity).set(body).where(eq(schema.leadsActivity.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'leads_activity', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/activity/:id', requireFeatureAccess('acquisition', 'activity', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.leadsActivity).where(eq(schema.leadsActivity.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'leads_activity', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── FUNNELS & PIPELINES ── */
acquisitionRouter.get('/funnels', requireFeatureAccess('acquisition', 'funnels', 'view'), async (c) => {
  try { return ok(c, await getDb(c.env).query.funnelsPipelines.findMany()); }
  catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/funnels', requireFeatureAccess('acquisition', 'funnels', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('fun');
    if (typeof body.stages === 'string') {
      try { body.stages = JSON.parse(body.stages); } catch {}
    }
    await db.insert(schema.funnelsPipelines).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'funnels_pipelines', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/funnels/:id', requireFeatureAccess('acquisition', 'funnels', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.funnelsPipelines.findFirst({ where: eq(schema.funnelsPipelines.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/funnels/:id', requireFeatureAccess('acquisition', 'funnels', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    if (typeof body.stages === 'string') {
      try { body.stages = JSON.parse(body.stages); } catch {}
    }
    await db.update(schema.funnelsPipelines).set(body).where(eq(schema.funnelsPipelines.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'funnels_pipelines', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/funnels/:id', requireFeatureAccess('acquisition', 'funnels', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.funnelsPipelines).where(eq(schema.funnelsPipelines.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'funnels_pipelines', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── CONTENT CALENDAR ── */
acquisitionRouter.get('/content', requireFeatureAccess('acquisition', 'content', 'view'), async (c) => {
  try {
    const { status, campaign_id } = c.req.query();
    const rows = await getDb(c.env).query.contentCalendar.findMany({
      where: and(
        status ? eq(schema.contentCalendar.status, status) : undefined,
        campaign_id ? eq(schema.contentCalendar.campaignId, campaign_id) : undefined
      ),
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/content', requireFeatureAccess('acquisition', 'content', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('cnt');
    await db.insert(schema.contentCalendar).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'content_calendar', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/content/:id', requireFeatureAccess('acquisition', 'content', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.contentCalendar.findFirst({ where: eq(schema.contentCalendar.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/content/:id', requireFeatureAccess('acquisition', 'content', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.contentCalendar).set(body).where(eq(schema.contentCalendar.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'content_calendar', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/content/:id', requireFeatureAccess('acquisition', 'content', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.contentCalendar).where(eq(schema.contentCalendar.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'content_calendar', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── SPRINTS ── */
acquisitionRouter.get('/sprints', requireFeatureAccess('acquisition', 'sprints', 'view'), async (c) => {
  try {
    const { status } = c.req.query();
    const rows = await getDb(c.env).query.sprints.findMany({
      where: status ? eq(schema.sprints.status, status) : undefined,
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/sprints', requireFeatureAccess('acquisition', 'sprints', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('spr');
    await db.insert(schema.sprints).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'sprints', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/sprints/:id', requireFeatureAccess('acquisition', 'sprints', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.sprints.findFirst({ where: eq(schema.sprints.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/sprints/:id', requireFeatureAccess('acquisition', 'sprints', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.sprints).set(body).where(eq(schema.sprints.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'sprints', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/sprints/:id', requireFeatureAccess('acquisition', 'sprints', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.sprints).where(eq(schema.sprints.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'sprints', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── ACQ TASKS ── */
acquisitionRouter.get('/tasks', requireFeatureAccess('acquisition', 'tasks', 'view'), async (c) => {
  try {
    const { sprint_id, status, assignee } = c.req.query();
    const rows = await getDb(c.env).query.acqTasks.findMany({
      where: and(
        sprint_id ? eq(schema.acqTasks.sprintId, sprint_id) : undefined,
        status ? eq(schema.acqTasks.status, status) : undefined,
        assignee ? eq(schema.acqTasks.assignee, assignee) : undefined
      ),
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/tasks', requireFeatureAccess('acquisition', 'tasks', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('at');
    await db.insert(schema.acqTasks).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'acq_tasks', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/tasks/:id', requireFeatureAccess('acquisition', 'tasks', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.acqTasks.findFirst({ where: eq(schema.acqTasks.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/tasks/:id', requireFeatureAccess('acquisition', 'tasks', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.acqTasks).set(body).where(eq(schema.acqTasks.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'acq_tasks', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/tasks/:id', requireFeatureAccess('acquisition', 'tasks', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.acqTasks).where(eq(schema.acqTasks.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'acq_tasks', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── OUTREACH LOGS ── */
acquisitionRouter.get('/outreach', requireFeatureAccess('acquisition', 'outreach', 'view'), async (c) => {
  try {
    const { date, start_date, end_date } = c.req.query();
    
    if (start_date && end_date) {
      const rows = await getDb(c.env).query.outreachLogs.findMany({
        where: and(
          gte(schema.outreachLogs.date, start_date),
          lte(schema.outreachLogs.date, end_date)
        ),
        orderBy: (fields, { desc }) => [desc(fields.date)]
      });
      return ok(c, rows);
    }

    const rows = await getDb(c.env).query.outreachLogs.findMany({
      where: date ? eq(schema.outreachLogs.date, date) : undefined,
      orderBy: (fields, { desc }) => [desc(fields.createdAt)]
    });
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/outreach', requireFeatureAccess('acquisition', 'outreach', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('out');
    await db.insert(schema.outreachLogs).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'outreach_logs', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
/**
 * GET /outreach/agent?start_date=yyyy-MM-dd&end_date=yyyy-MM-dd
 *
 * What the AI emailer sent, per day — shown in the Outreach Tracker beside the
 * numbers people type in, never written into them.
 *
 * Counted from `email_messages` rather than kept as counters on `outreach_logs`,
 * for two reasons. A counter can drift from what was actually sent; rows cannot.
 * And the tracker autosaves its whole form, so a tab left open over the morning
 * would overwrite any number the agent had incremented since it loaded.
 *
 * A message counts once it was handed to the provider (`email_delivery.sent_at`),
 * on the day it was handed over in the company's zone. Queued, failed and
 * suppressed sends are not "sent". A follow-up is any step after the first.
 */
acquisitionRouter.get('/outreach/agent', requireFeatureAccess('acquisition', 'outreach', 'view'), async (c) => {
  try {
    const { start_date, end_date } = c.req.query();
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRe.test(start_date ?? '') || !dateRe.test(end_date ?? '')) {
      return badRequest(c, 'start_date and end_date are required, as yyyy-MM-dd.');
    }
    if (start_date > end_date) return badRequest(c, 'start_date must not be after end_date.');

    // A day either side of the UTC dates, so every instant that is on one of these
    // dates in the company's zone is fetched; the exact day is decided below.
    const from = new Date(Date.parse(`${start_date}T00:00:00Z`) - 86_400_000);
    const to = new Date(Date.parse(`${end_date}T00:00:00Z`) + 2 * 86_400_000);

    const rows = await getDb(c.env)
      .select({ agentRef: schema.emailMessages.agentRef, sentAt: schema.emailDelivery.sentAt })
      .from(schema.emailMessages)
      .innerJoin(schema.emailDelivery, eq(schema.emailDelivery.messageId, schema.emailMessages.id))
      .where(and(
        isNotNull(schema.emailMessages.sentByAgent),
        eq(schema.emailMessages.direction, 'outbound'),
        isNotNull(schema.emailDelivery.sentAt),
        gte(schema.emailDelivery.sentAt, from),
        lte(schema.emailDelivery.sentAt, to),
      ));

    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: OUTREACH_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    });
    const days = new Map<string, { date: string; emailsSent: number; followupsSent: number }>();
    for (const r of rows) {
      if (!r.sentAt) continue;
      const date = localDate.format(r.sentAt);
      if (date < start_date || date > end_date) continue;
      let step = 0;
      try { step = Number(JSON.parse(r.agentRef ?? '{}')?.step) || 0; } catch { /* malformed ref: a first touch */ }
      const day = days.get(date) ?? { date, emailsSent: 0, followupsSent: 0 };
      if (step > 0) day.followupsSent++; else day.emailsSent++;
      days.set(date, day);
    }
    return ok(c, { timezone: OUTREACH_TIMEZONE, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.get('/outreach/:id', requireFeatureAccess('acquisition', 'outreach', 'view'), async (c) => {
  try {
    const row = await getDb(c.env).query.outreachLogs.findFirst({ where: eq(schema.outreachLogs.id, c.req.param('id')) });
    if (!row) return notFound(c); return ok(c, row);
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/outreach/:id', requireFeatureAccess('acquisition', 'outreach', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.outreachLogs).set(body).where(eq(schema.outreachLogs.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'outreach_logs', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/outreach/:id', requireFeatureAccess('acquisition', 'outreach', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.outreachLogs).where(eq(schema.outreachLogs.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'outreach_logs', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── DEAL PIPELINES ── */
acquisitionRouter.get('/deal-pipelines', requireFeatureAccess('acquisition', 'deals', 'view'), async (c) => {
  try { return ok(c, await getDb(c.env).query.dealPipelines.findMany({
    with: { dealStages: { orderBy: (stages, { asc }) => [asc(stages.orderIndex)] } }
  })); }
  catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/deal-pipelines', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('dpip');
    await db.insert(schema.dealPipelines).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'deal_pipelines', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/deal-pipelines/:id', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.dealPipelines).set(body).where(eq(schema.dealPipelines.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'deal_pipelines', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/deal-pipelines/:id', requireFeatureAccess('acquisition', 'deals', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    // Also delete stages and deals first
    await db.delete(schema.deals).where(eq(schema.deals.pipelineId, id));
    await db.delete(schema.dealStages).where(eq(schema.dealStages.pipelineId, id));
    await db.delete(schema.dealPipelines).where(eq(schema.dealPipelines.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'deal_pipelines', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── DEAL STAGES ── */
acquisitionRouter.get('/deal-stages', requireFeatureAccess('acquisition', 'deals', 'view'), async (c) => {
  try { 
    const { pipeline_id } = c.req.query();
    const rows = await getDb(c.env).query.dealStages.findMany({
      where: pipeline_id ? eq(schema.dealStages.pipelineId, pipeline_id) : undefined,
      orderBy: (fields, { asc }) => [asc(fields.orderIndex)]
    });
    return ok(c, rows);
  }
  catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/deal-stages', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('dstg');
    await db.insert(schema.dealStages).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'deal_stages', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/deal-stages/:id', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.dealStages).set(body).where(eq(schema.dealStages.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'deal_stages', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/deal-stages/:id', requireFeatureAccess('acquisition', 'deals', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.deals).where(eq(schema.deals.stageId, id));
    await db.delete(schema.dealStages).where(eq(schema.dealStages.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'deal_stages', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

/* ── DEALS ── */
acquisitionRouter.get('/deals', requireFeatureAccess('acquisition', 'deals', 'view'), async (c) => {
  try { 
    const { pipeline_id } = c.req.query();
    const rows = await getDb(c.env).query.deals.findMany({
      where: pipeline_id ? eq(schema.deals.pipelineId, pipeline_id) : undefined,
      with: { contact: true }
    });
    return ok(c, rows);
  }
  catch (err) { return serverError(c, err); }
});
acquisitionRouter.post('/deals', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = generateId('deal');
    await db.insert(schema.deals).values({ ...body, id, createdAt: new Date() });
    await logAudit(c.env, user.id, 'CREATE', 'deals', id, body);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.patch('/deals/:id', requireFeatureAccess('acquisition', 'deals', 'edit'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any);
    const body = await c.req.json(); const id = c.req.param('id');
    delete body.id; delete body.createdAt; delete body.updatedAt;
    await db.update(schema.deals).set(body).where(eq(schema.deals.id, id));
    await logAudit(c.env, user.id, 'UPDATE', 'deals', id, body); return ok(c, { id });
  } catch (err) { return serverError(c, err); }
});
acquisitionRouter.delete('/deals/:id', requireFeatureAccess('acquisition', 'deals', 'delete'), async (c) => {
  try {
    const db = getDb(c.env); const user = c.get('user' as any); const id = c.req.param('id');
    await db.delete(schema.deals).where(eq(schema.deals.id, id));
    await logAudit(c.env, user.id, 'DELETE', 'deals', id); return ok(c, { id, deleted: true });
  } catch (err) { return serverError(c, err); }
});

export default acquisitionRouter;
