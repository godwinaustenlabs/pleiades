import { Hono } from 'hono';
import { and, desc, eq, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { requireFeatureAccess } from '../middleware/rbac';
import { generateId } from '../utils/id';
import { logAudit } from '../utils/audit';
import { ok, created, notFound, badRequest, serverError, PublicError } from '../utils/response';
import {
  CONFIG_SCHEMA, DEFAULTS, HARD_CEILING, MAX_BOUNCE_PAUSE_PCT, MAX_EMAILS_PER_LEAD, MODEL_OPTIONS, PROVIDERS,
  clearProviderKey, liveSendBlockers, loadConfig, providerKeyStatus, saveConfig, setProviderKey, type Provider,
} from '../outreach/config';
import { realDeps } from '../outreach/io';
import { usedToday, limitFor, type UsageKind } from '../outreach/usage';
import { compileRubric, criterionShape, rubricSourceHash } from '../outreach/fit';
import { parseList, parseLocations, rubricReady, runDiscovery } from '../outreach/discover';
import { dispatchDueJobs, outreachTick, runClaimedJob } from '../outreach/tick';
import { APPROVED_FIELDS, campaignHash, eligibilityBreakdown, eligibleNewLeads, isLive } from '../outreach/campaigns';
import { addJob } from '../outreach/jobs';
import { cancelCampaignSends } from '../outreach/send';
import { writeEmail } from '../outreach/writer';
import { mxHosts, txtRecords } from '../outreach/providers';
import { suppress } from '../outreach/suppress';
import { localDate } from '../outreach/time';
import { outreachKey } from '../agents/outreach/agent';
import { z } from 'zod';

/**
 * /api/acquisition/emailer — the Acquisition AI emailer.
 *
 * Mounted inside the acquisition router (so `authMiddleware` and
 * `requireAppAccess('acquisition')` already ran) and gated per route on two
 * features, both granted to NOBODY by migration 0058:
 *
 *   acquisition/emailer         view: see it · edit: chat, targets, drafts, discovery
 *   acquisition/emailer_config  view: see settings · edit: settings, keys, schedule,
 *                               approving rubrics and campaigns
 *
 * The split is the accountant's agent / agent_config split, for the same reason:
 * being able to ask the agent for things is not the same trust as deciding what it
 * may do unattended in the company's name.
 */
const emailerRouter = new Hono<{ Bindings: Env }>();
const V = requireFeatureAccess('acquisition', 'emailer', 'view');
const EDIT = requireFeatureAccess('acquisition', 'emailer', 'edit');
const CFG_V = requireFeatureAccess('acquisition', 'emailer_config', 'view');
const CFG = requireFeatureAccess('acquisition', 'emailer_config', 'edit');
const user = (c: any) => c.get('user') as { id: string };

const COUNTRY_NOTES: Record<string, string> = {
  PK: 'Pakistan: PECA 2016 prohibits unsolicited spam; low volume, relevance and an instant opt-out keep outreach on the right side of it. Have Legal confirm.',
  GB: 'United Kingdom: PECR allows B2B email to corporate addresses with an opt-out; sole traders and partnerships need consent.',
  US: 'United States: CAN-SPAM — accurate headers, a postal address and an opt-out honoured within 10 days (ours is instant).',
  AE: 'UAE: unsolicited commercial messages are regulated; send only to business addresses and honour opt-outs at once.',
  SA: 'Saudi Arabia: commercial messages need a clear sender and an opt-out; keep to business addresses.',
  DE: 'Germany / EU: cold B2B email generally needs prior consent under UWG §7 — treat as high risk.',
  FR: 'France / EU: B2B email is allowed if relevant to the recipient\'s job, with an opt-out.',
};

// ── Status ──────────────────────────────────────────────────────────────────

emailerRouter.get('/status', V, async (c) => {
  try {
    const cfg = await loadConfig(c.env);
    const db = getDb(c.env);
    const now = Date.now();
    const usage: Record<string, { used: number; limit: number }> = {};
    for (const k of ['neurons', 'places', 'search', 'verify', 'extract'] as UsageKind[]) {
      usage[k] = { used: Math.round(await usedToday(c.env, k, now)), limit: limitFor(cfg, k) };
    }
    const campaigns = await db.select({ id: schema.outreachCampaigns.id, name: schema.outreachCampaigns.name, status: schema.outreachCampaigns.status, pausedReason: schema.outreachCampaigns.pausedReason })
      .from(schema.outreachCampaigns).orderBy(desc(schema.outreachCampaigns.createdAt)).limit(20);
    const runs = await db.select().from(schema.outreachRuns).orderBy(desc(schema.outreachRuns.startedAt)).limit(8);
    const [jobs] = await db.select({
      queued: sql<number>`sum(case when status = 'queued' then 1 else 0 end)`,
      running: sql<number>`sum(case when status = 'running' then 1 else 0 end)`,
      failed: sql<number>`sum(case when status = 'failed' then 1 else 0 end)`,
    }).from(schema.outreachJobs);
    return ok(c, {
      enabled: cfg.enabled, dryRun: cfg.dry_run, timezone: cfg.timezone, today: localDate(now, cfg.timezone),
      blockers: liveSendBlockers(cfg), usage, campaigns,
      runs: runs.map((r) => ({ ...r, stats: r.stats ? JSON.parse(r.stats) : null })),
      jobs: { queued: Number(jobs?.queued ?? 0), running: Number(jobs?.running ?? 0), failed: Number(jobs?.failed ?? 0) },
    });
  } catch (err) { return serverError(c, err); }
});

// ── Settings ────────────────────────────────────────────────────────────────

emailerRouter.get('/config', CFG_V, async (c) => {
  try {
    const cfg = await loadConfig(c.env);
    const mailboxes = await getDb(c.env).select({ id: schema.mailboxes.id, address: schema.mailboxes.address, displayName: schema.mailboxes.displayName, isActive: schema.mailboxes.isActive })
      .from(schema.mailboxes).where(and(eq(schema.mailboxes.kind, 'app'), eq(schema.mailboxes.appName, 'acquisition')));
    return ok(c, {
      config: cfg, defaults: DEFAULTS, keys: Object.keys(CONFIG_SCHEMA),
      floors: { hardCeiling: HARD_CEILING, maxBouncePausePct: MAX_BOUNCE_PAUSE_PCT, maxEmailsPerLead: MAX_EMAILS_PER_LEAD, pauseOnComplaint: true, footerAlways: true, campaignApprovalAlways: true },
      modelOptions: MODEL_OPTIONS, providerKeys: await providerKeyStatus(c.env), mailboxes,
      blockers: liveSendBlockers(cfg), countryNotes: COUNTRY_NOTES,
    });
  } catch (err) { return serverError(c, err); }
});

/**
 * Saves settings. Turning sending live (enabled and not test mode) is refused while
 * anything a live send needs is missing — every gap is listed at once.
 */
emailerRouter.patch('/config', CFG, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest(c, 'Send an object of settings.');
    const current = await loadConfig(c.env);
    const next = { ...current, ...body };
    if (next.enabled === true && next.dry_run === false) {
      const blockers = liveSendBlockers(next as typeof current);
      if (blockers.length) throw new PublicError(`Live sending needs: ${blockers.join(' ')}`, 400);
    }
    // A custom model id is test-called before it is saved, so a typo fails here, not at 3am.
    for (const key of ['model_chat', 'model_extract', 'model_judge', 'model_write', 'model_classify'] as const) {
      if (typeof body[key] === 'string' && body[key] !== current[key]) {
        const known = (MODEL_OPTIONS.chat as readonly string[]).concat(MODEL_OPTIONS.text);
        if (!known.includes(body[key])) {
          try {
            await realDeps(c.env).llm(body[key], 'Reply with OK.', 'OK?');
          } catch {
            throw new PublicError(`${key}: Workers AI did not answer as "${body[key]}". Check the model id.`, 400);
          }
        }
      }
    }
    return ok(c, await saveConfig(c.env, user(c).id, body));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.get('/config/history', CFG_V, async (c) => {
  try {
    return ok(c, await getDb(c.env).select().from(schema.outreachConfigHistory).orderBy(desc(schema.outreachConfigHistory.changedAt)).limit(100));
  } catch (err) { return serverError(c, err); }
});

/** Puts one setting back to what it was before a change. */
emailerRouter.post('/config/revert/:historyId', CFG, async (c) => {
  try {
    const row = await getDb(c.env).query.outreachConfigHistory.findFirst({ where: eq(schema.outreachConfigHistory.id, c.req.param('historyId')) });
    if (!row) return notFound(c, 'No such change');
    const value = row.oldValue === null ? (DEFAULTS as any)[row.key] : JSON.parse(row.oldValue);
    return ok(c, await saveConfig(c.env, user(c).id, { [row.key]: value }));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.put('/keys/:provider', CFG, async (c) => {
  try {
    const provider = c.req.param('provider') as Provider;
    if (!PROVIDERS.includes(provider)) return badRequest(c, `provider must be one of: ${PROVIDERS.join(', ')}.`);
    const body = await c.req.json().catch(() => ({}));
    await setProviderKey(c.env, user(c).id, provider, String(body?.key ?? ''));
    return ok(c, { provider, set: true });
  } catch (err) { return serverError(c, err); }
});

emailerRouter.delete('/keys/:provider', CFG, async (c) => {
  try {
    const provider = c.req.param('provider') as Provider;
    if (!PROVIDERS.includes(provider)) return badRequest(c, 'Unknown provider.');
    await clearProviderKey(c.env, user(c).id, provider);
    return ok(c, { provider, cleared: true });
  } catch (err) { return serverError(c, err); }
});

/**
 * The sender health card: is this address safe to send cold mail from? Every check
 * is live. Sending is refused by the UI while any is red.
 */
emailerRouter.get('/health', CFG_V, async (c) => {
  try {
    const cfg = await loadConfig(c.env);
    const db = getDb(c.env);
    const box = cfg.sender_mailbox_id ? await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, cfg.sender_mailbox_id) }) : null;
    if (!box) return ok(c, { sender: null, checks: [] });
    const domain = box.address.split('@')[1];
    const deps = realDeps(c.env);
    const checks: { id: string; label: string; ok: boolean | null; detail: string }[] = [];

    let resendOk: boolean | null = null;
    let resendDetail = 'RESEND_API_KEY is not set.';
    if (c.env.RESEND_API_KEY) {
      try {
        const res = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${c.env.RESEND_API_KEY}` } });
        const json = (await res.json()) as { data?: { name: string; status: string }[]; name?: string };
        if (json.name === 'restricted_api_key') {
          // A send-only key (the right kind to deploy) may not list domains. Resend
          // refuses to send from an unverified domain, so a message it has accepted
          // from this domain is the proof instead.
          const [sent] = await db.select({ n: sql<number>`count(*)` }).from(schema.emailDelivery)
            .innerJoin(schema.emailMessages, eq(schema.emailMessages.id, schema.emailDelivery.messageId))
            .where(sql`${schema.emailDelivery.transport} = 'resend' and ${schema.emailDelivery.providerMessageId} is not null and lower(${schema.emailMessages.fromAddress}) like ${`%@${domain.toLowerCase()}`}`);
          resendOk = Number(sent?.n ?? 0) > 0 ? true : null;
          resendDetail = resendOk
            ? `The API key is send-only, so Resend cannot be asked directly; it has accepted ${sent.n} message(s) from ${domain}, which it does only for a verified domain.`
            : `The API key is send-only, so Resend cannot be asked directly, and nothing has been sent from ${domain} yet. Send one test message from this mailbox to confirm.`;
        } else {
          const d = (json.data ?? []).find((x) => domain === x.name || domain.endsWith(`.${x.name}`));
          resendOk = d?.status === 'verified';
          resendDetail = d ? `Resend reports ${d.name}: ${d.status}.` : `${domain} is not a domain in this Resend account.`;
        }
      } catch { resendDetail = 'Could not reach Resend.'; }
    }
    checks.push({ id: 'resend', label: 'Domain verified in Resend', ok: resendOk, detail: resendDetail });

    const spf = await txtRecords(deps, domain);
    const sendSpf = await txtRecords(deps, `send.${domain}`);
    const hasSpf = [...(spf ?? []), ...(sendSpf ?? [])].some((t) => t.startsWith('v=spf1'));
    checks.push({ id: 'spf', label: 'SPF published', ok: spf === null ? null : hasSpf, detail: hasSpf ? 'An SPF record exists.' : 'No SPF record found.' });
    const dkim = await txtRecords(deps, `resend._domainkey.${domain}`);
    checks.push({ id: 'dkim', label: 'DKIM published', ok: dkim === null ? null : dkim.some((t) => t.includes('p=')), detail: dkim?.length ? 'The Resend DKIM key is published.' : 'No resend._domainkey record found.' });
    const dmarc = await txtRecords(deps, `_dmarc.${domain}`);
    checks.push({ id: 'dmarc', label: 'DMARC published', ok: dmarc === null ? null : dmarc.some((t) => t.startsWith('v=DMARC1')), detail: dmarc?.[0] ?? 'No DMARC record found.' });
    const mx = await mxHosts(deps, domain);
    const toCf = (mx ?? []).some((h) => h.endsWith('mx.cloudflare.net'));
    checks.push({ id: 'mx', label: 'Replies reach Pleiades (MX → Cloudflare Email Routing)', ok: mx === null ? null : toCf, detail: mx?.length ? `MX: ${mx.join(', ')}` : 'No MX records.' });
    const [ev] = await db.select({ n: sql<number>`count(*)` }).from(schema.emailDelivery).where(sql`${schema.emailDelivery.lastEventAt} is not null`);
    const webhookOk = !!c.env.RESEND_WEBHOOK_SECRET && Number(ev?.n ?? 0) > 0;
    checks.push({ id: 'webhook', label: 'Delivery webhook live (bounces are seen)', ok: webhookOk, detail: !c.env.RESEND_WEBHOOK_SECRET ? 'RESEND_WEBHOOK_SECRET is not set.' : Number(ev?.n ?? 0) ? 'Resend events are being applied.' : 'No Resend event has ever been applied — check the webhook in Resend.' });

    return ok(c, { sender: box.address, domain, checks, allGreen: checks.every((ch) => ch.ok === true) });
  } catch (err) { return serverError(c, err); }
});

/** Active sign-ins, for choosing whose authority the background runs use. */
emailerRouter.get('/people', CFG_V, async (c) => {
  try {
    const rows = await getDb(c.env).select({ id: schema.usersLogins.id, name: schema.usersLogins.name, email: schema.usersLogins.email })
      .from(schema.usersLogins).where(eq(schema.usersLogins.isActive, true));
    return ok(c, rows);
  } catch (err) { return serverError(c, err); }
});

emailerRouter.get('/usage', V, async (c) => {
  try {
    const cfg = await loadConfig(c.env);
    const out: Record<string, { used: number; limit: number }> = {};
    for (const k of ['neurons', 'places', 'search', 'verify', 'extract'] as UsageKind[]) {
      out[k] = { used: Math.round(await usedToday(c.env, k, Date.now())), limit: limitFor(cfg, k) };
    }
    return ok(c, out);
  } catch (err) { return serverError(c, err); }
});

// ── Targets ─────────────────────────────────────────────────────────────────

const locationsShape = z.array(z.object({
  city: z.string().trim().min(1).max(80),
  // UK → GB: Google and allowed_countries speak ISO 3166-1.
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).transform((c) => (c === 'UK' ? 'GB' : c === 'EL' ? 'GR' : c)),
})).min(1).max(10);
const targetShape = z.object({
  name: z.string().trim().min(1).max(100),
  niche: z.string().trim().min(2).max(200),
  locations: locationsShape,
  notes: z.string().trim().max(3000).nullable().optional(),
  minRating: z.number().min(0).max(5).nullable().optional(),
  minReviews: z.number().int().min(0).nullable().optional(),
  requireWebsite: z.boolean().optional(),
  requireEmail: z.boolean().optional(),
  companySize: z.string().max(40).nullable().optional(),
  jobTitles: z.array(z.string().max(60)).max(10).optional(),
  excludeKeywords: z.array(z.string().max(60)).max(30).optional(),
  excludeDomains: z.array(z.string().max(120)).max(100).optional(),
  offer: z.string().max(1000).nullable().optional(),
  cta: z.string().max(500).nullable().optional(),
  language: z.string().regex(/^[a-z]{2}$/).optional(),
  discoverCount: z.number().int().min(1).max(200).optional(),
  minFit: z.number().int().min(0).max(100).optional(),
  groupId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

function targetValues(t: Partial<z.infer<typeof targetShape>>) {
  const v: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(t)) {
    if (val === undefined) continue;
    v[k] = ['locations', 'jobTitles', 'excludeKeywords', 'excludeDomains'].includes(k) ? JSON.stringify(val) : val;
  }
  return v;
}

const targetOut = async (t: typeof schema.outreachTargets.$inferSelect) => ({
  ...t, rubricEmbedding: undefined,
  locations: parseLocations(t.locations), jobTitles: parseList(t.jobTitles), excludeKeywords: parseList(t.excludeKeywords), excludeDomains: parseList(t.excludeDomains),
  rubric: t.rubric ? JSON.parse(t.rubric) : null,
  rubricStatus: (await rubricReady(t)) ?? 'approved',
});

emailerRouter.get('/targets', V, async (c) => {
  try {
    const rows = await getDb(c.env).select().from(schema.outreachTargets).orderBy(desc(schema.outreachTargets.createdAt));
    return ok(c, await Promise.all(rows.map(targetOut)));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/targets', EDIT, async (c) => {
  try {
    const parsed = targetShape.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const db = getDb(c.env);
    const t = parsed.data;
    let groupId = t.groupId ?? null;
    if (groupId) {
      if (!(await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, groupId) }))) return badRequest(c, 'That lead group does not exist.');
    } else {
      // Agent-found leads get their own folder, named after the target.
      groupId = generateId('lgrp');
      let name = `${t.name}`.slice(0, 80);
      if (await db.query.leadGroups.findFirst({ where: sql`lower(${schema.leadGroups.name}) = ${name.toLowerCase()}` })) name = `${name} (${new Date().toISOString().slice(0, 10)})`;
      await db.insert(schema.leadGroups).values({ id: groupId, name, kind: 'agent', description: `Found by the AI emailer for "${t.name}".`, isSystem: false, createdBy: user(c).id, createdAt: new Date() });
    }
    const id = generateId('otgt');
    await db.insert(schema.outreachTargets).values({ ...(targetValues(t) as any), id, groupId, createdBy: user(c).id, createdAt: new Date() });
    await logAudit(c.env, user(c).id, 'CREATE', 'outreach_targets', id, { name: t.name, niche: t.niche });
    return created(c, { id, groupId });
  } catch (err) { return serverError(c, err); }
});

emailerRouter.patch('/targets/:id', EDIT, async (c) => {
  try {
    const parsed = targetShape.partial().safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const db = getDb(c.env);
    const id = c.req.param('id');
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, id) });
    if (!t) return notFound(c, 'Target not found');
    await db.update(schema.outreachTargets).set({ ...(targetValues(parsed.data) as any), updatedAt: new Date() }).where(eq(schema.outreachTargets.id, id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', id, parsed.data);
    const after = (await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, id) }))!;
    return ok(c, await targetOut(after));
  } catch (err) { return serverError(c, err); }
});

/** Targets are switched off, not deleted: leads, fit assessments and campaigns point at them. */
emailerRouter.delete('/targets/:id', EDIT, async (c) => {
  try {
    const db = getDb(c.env);
    const id = c.req.param('id');
    await db.batch([
      db.update(schema.outreachTargets).set({ isActive: false, updatedAt: new Date() }).where(eq(schema.outreachTargets.id, id)),
      db.delete(schema.outreachTargetSchedule).where(eq(schema.outreachTargetSchedule.targetId, id)),
    ]);
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', id, { isActive: false });
    return ok(c, { id, deactivated: true });
  } catch (err) { return serverError(c, err); }
});

/** Compiles the notes into a rubric. It then waits for approval; nothing runs on it until then. */
emailerRouter.post('/targets/:id/compile', EDIT, async (c) => {
  try {
    const db = getDb(c.env);
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, c.req.param('id')) });
    if (!t) return notFound(c, 'Target not found');
    const cfg = await loadConfig(c.env);
    const criteria = await compileRubric(c.env, realDeps(c.env), cfg, t.niche, t.notes);
    const hash = await rubricSourceHash(t.niche, t.notes);
    await db.update(schema.outreachTargets).set({
      rubric: JSON.stringify(criteria), rubricHash: hash, rubricEmbedding: null,
      rubricApprovedHash: null, rubricApprovedBy: null, rubricApprovedAt: null, updatedAt: new Date(),
    }).where(eq(schema.outreachTargets.id, t.id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', t.id, { compiled: criteria.length });
    return ok(c, { criteria, status: 'waiting for approval' });
  } catch (err) { return serverError(c, err); }
});

/** An operator's own edit of the criteria. Also needs approving afterwards. */
emailerRouter.put('/targets/:id/rubric', EDIT, async (c) => {
  try {
    const parsed = z.object({ criteria: z.array(criterionShape).min(1).max(10) }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const ids = parsed.data.criteria.map((x) => x.id);
    if (new Set(ids).size !== ids.length) return badRequest(c, 'Each criterion needs its own id.');
    const db = getDb(c.env);
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, c.req.param('id')) });
    if (!t) return notFound(c, 'Target not found');
    await db.update(schema.outreachTargets).set({
      rubric: JSON.stringify(parsed.data.criteria), rubricHash: await rubricSourceHash(t.niche, t.notes), rubricEmbedding: null,
      rubricApprovedHash: null, rubricApprovedBy: null, rubricApprovedAt: null, updatedAt: new Date(),
    }).where(eq(schema.outreachTargets.id, t.id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', t.id, { rubricEdited: true });
    return ok(c, { status: 'waiting for approval' });
  } catch (err) { return serverError(c, err); }
});

/** The one place free text becomes the rules for unattended runs: a person approves it. */
emailerRouter.post('/targets/:id/approve-rubric', CFG, async (c) => {
  try {
    const db = getDb(c.env);
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, c.req.param('id')) });
    if (!t) return notFound(c, 'Target not found');
    if (!t.rubric || !t.rubricHash) return badRequest(c, 'Compile the rubric first.');
    if (t.rubricHash !== (await rubricSourceHash(t.niche, t.notes))) return badRequest(c, 'The niche or notes changed since this rubric was compiled. Recompile it, then approve.');
    await db.update(schema.outreachTargets).set({ rubricApprovedHash: t.rubricHash, rubricApprovedBy: user(c).id, rubricApprovedAt: new Date() })
      .where(eq(schema.outreachTargets.id, t.id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', t.id, { rubricApproved: t.rubricHash });
    return ok(c, { approved: true });
  } catch (err) { return serverError(c, err); }
});

// ── Schedule ────────────────────────────────────────────────────────────────

emailerRouter.get('/schedule', V, async (c) => {
  try {
    return ok(c, await getDb(c.env).select().from(schema.outreachTargetSchedule));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/schedule', CFG, async (c) => {
  try {
    const parsed = z.object({
      targetId: z.string(), weekday: z.number().int().min(1).max(7).nullable().optional(),
      onDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), dayNotes: z.string().max(500).nullable().optional(),
    }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const s = parsed.data;
    if ((s.weekday == null) === (s.onDate == null)) return badRequest(c, 'Give a weekday or a date, not both.');
    const db = getDb(c.env);
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, s.targetId) });
    if (!t || !t.isActive) return badRequest(c, 'That target does not exist or is switched off.');
    const id = generateId('osch');
    const res = await db.insert(schema.outreachTargetSchedule).values({
      id, targetId: s.targetId, weekday: s.weekday ?? null, onDate: s.onDate ?? null, dayNotes: s.dayNotes ?? null, createdAt: new Date(),
    }).onConflictDoNothing();
    if ((res.meta?.changes ?? 0) === 0) return c.json({ success: false, error: 'That target is already scheduled then.' }, 409);
    await logAudit(c.env, user(c).id, 'CREATE', 'outreach_target_schedule', id, s);
    return created(c, { id });
  } catch (err) { return serverError(c, err); }
});

emailerRouter.delete('/schedule/:id', CFG, async (c) => {
  try {
    await getDb(c.env).delete(schema.outreachTargetSchedule).where(eq(schema.outreachTargetSchedule.id, c.req.param('id')));
    await logAudit(c.env, user(c).id, 'DELETE', 'outreach_target_schedule', c.req.param('id'));
    return ok(c, { deleted: true });
  } catch (err) { return serverError(c, err); }
});

// ── Runs and jobs ───────────────────────────────────────────────────────────

emailerRouter.get('/runs', V, async (c) => {
  try {
    const rows = await getDb(c.env).select().from(schema.outreachRuns).orderBy(desc(schema.outreachRuns.startedAt)).limit(60);
    return ok(c, rows.map((r) => ({ ...r, stats: r.stats ? JSON.parse(r.stats) : null })));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.get('/runs/:id/jobs', V, async (c) => {
  try {
    const rows = await getDb(c.env).select({
      id: schema.outreachJobs.id, kind: schema.outreachJobs.kind, status: schema.outreachJobs.status, attempts: schema.outreachJobs.attempts,
      error: schema.outreachJobs.error, result: schema.outreachJobs.result, updatedAt: schema.outreachJobs.updatedAt,
    }).from(schema.outreachJobs).where(eq(schema.outreachJobs.runId, c.req.param('id'))).orderBy(desc(schema.outreachJobs.updatedAt)).limit(300);
    return ok(c, rows.map((r) => ({ ...r, result: r.result ? JSON.parse(r.result) : null })));
  } catch (err) { return serverError(c, err); }
});

/** Runs discovery for a target now, whatever the schedule says. */
emailerRouter.post('/runs/discover', EDIT, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const db = getDb(c.env);
    const target = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, String(body?.targetId ?? '')) });
    if (!target || !target.isActive) return badRequest(c, 'That target does not exist or is switched off.');
    const cfg = await loadConfig(c.env);
    const notReady = await rubricReady(target);
    if (notReady) return badRequest(c, notReady);
    const r = await runDiscovery(c.env, realDeps(c.env), cfg, { target, date: localDate(Date.now(), cfg.timezone), startedBy: user(c).id, force: true });
    if (cfg.actor_user_id) c.executionCtx.waitUntil(dispatchDueJobs(c.env, cfg, Date.now()));
    return created(c, { runId: r.run.id, queued: (r as any).queued ?? 0, candidates: (r as any).candidates ?? 0, note: cfg.actor_user_id ? undefined : 'Jobs wait until an actor is set in Settings.' });
  } catch (err) { return serverError(c, err); }
});

/** Re-judges every lead found for a target, e.g. after a scoring rule changed. */
emailerRouter.post('/targets/:id/rescore', EDIT, async (c) => {
  try {
    const db = getDb(c.env);
    const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, c.req.param('id')) });
    if (!t) return notFound(c, 'Target not found');
    const notReady = await rubricReady(t);
    if (notReady) return badRequest(c, notReady);
    const leads = await db.select({ id: schema.contactsLeads.id }).from(schema.contactsLeads).where(eq(schema.contactsLeads.targetId, t.id));
    const now = Date.now();
    let queued = 0;
    for (const l of leads) {
      if (await addJob(c.env, { runId: null, kind: 'score', payload: { contactId: l.id, targetId: t.id }, key: `rescore:${l.id}:${t.rubricHash}:${now}`, at: now })) queued++;
    }
    const cfg = await loadConfig(c.env);
    if (cfg.actor_user_id) c.executionCtx.waitUntil(dispatchDueJobs(c.env, cfg, now));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_targets', t.id, { rescore: queued });
    return ok(c, { queued });
  } catch (err) { return serverError(c, err); }
});

/** Puts every failed job back in the queue with fresh attempts — after a fix, for instance. */
emailerRouter.post('/jobs/retry-failed', EDIT, async (c) => {
  try {
    const now = new Date();
    const res = await getDb(c.env).update(schema.outreachJobs)
      .set({ status: 'queued', attempts: 0, nextAttemptAt: now, leaseUntil: null, updatedAt: now })
      .where(eq(schema.outreachJobs.status, 'failed'));
    const n = res.meta?.changes ?? 0;
    // Their runs reopen so the run's numbers follow the retried jobs.
    await getDb(c.env).update(schema.outreachRuns).set({ status: 'running', finishedAt: null })
      .where(sql`${schema.outreachRuns.id} in (select run_id from outreach_jobs where status = 'queued' and run_id is not null)`);
    const cfg = await loadConfig(c.env);
    if (cfg.actor_user_id) c.executionCtx.waitUntil(dispatchDueJobs(c.env, cfg, now.getTime()));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_jobs', 'failed', { retried: n });
    return ok(c, { retried: n });
  } catch (err) { return serverError(c, err); }
});

/** One tick, now — the same thing the cron does. */
emailerRouter.post('/tick', CFG, async (c) => {
  try {
    return ok(c, await outreachTick(c.env));
  } catch (err) { return serverError(c, err); }
});

/**
 * Runs one job the dispatcher has already claimed. Reached by `dispatchDueJobs` as
 * the configured actor; a separate invocation per job is what gives each its own CPU
 * and subrequest budget on the Free plan.
 */
emailerRouter.post('/jobs/:id/run', EDIT, async (c) => {
  try {
    return ok(c, await runClaimedJob(c.env, realDeps(c.env), c.req.param('id')));
  } catch (err) { return serverError(c, err); }
});

// ── Campaigns ───────────────────────────────────────────────────────────────

const campaignShape = z.object({
  name: z.string().trim().min(1).max(100),
  groupId: z.string().min(1),
  targetId: z.string().nullable().optional(),
  mailboxId: z.string().optional(),
  brief: z.string().trim().min(20).max(3000),
  dailyNewCap: z.number().int().min(1).max(HARD_CEILING).optional(),
  followupDays: z.array(z.number().int().min(1).max(30)).max(MAX_EMAILS_PER_LEAD - 1).optional(),
  minConfidence: z.number().int().min(0).max(100).optional(),
});

async function validateCampaignRefs(env: Env, v: { groupId?: string; targetId?: string | null; mailboxId?: string }) {
  const db = getDb(env);
  if (v.groupId && !(await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, v.groupId) }))) throw new PublicError('That lead group does not exist.', 400);
  if (v.targetId && !(await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, v.targetId) }))) throw new PublicError('That target does not exist.', 400);
  if (v.mailboxId) {
    const box = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, v.mailboxId) });
    if (!box || box.kind !== 'app' || box.appName !== 'acquisition') throw new PublicError('The sender must be one of Acquisition\'s mailboxes.', 400);
  }
}

emailerRouter.get('/campaigns', V, async (c) => {
  try {
    const db = getDb(c.env);
    const cfg = await loadConfig(c.env);
    const rows = await db.select().from(schema.outreachCampaigns).orderBy(desc(schema.outreachCampaigns.createdAt));
    const out = [];
    for (const r of rows) {
      const [stats] = await db.select({
        contacted: sql<number>`sum(case when first_contacted_at is not null then 1 else 0 end)`,
        replied: sql<number>`sum(case when replied_at is not null then 1 else 0 end)`,
        pendingFollowups: sql<number>`sum(case when next_followup_at is not null then 1 else 0 end)`,
      }).from(schema.contactsLeads).where(eq(schema.contactsLeads.campaignId, r.id));
      const target = r.targetId ? await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, r.targetId), columns: { groupId: true, name: true } }) : null;
      const warnings: string[] = [];
      if (target?.groupId && target.groupId !== r.groupId) warnings.push(`This campaign mails a different folder from its target "${target.name}", whose leads are filed elsewhere.`);
      out.push({
        ...r, followupDays: JSON.parse(r.followupDays), live: await isLive(r), warnings,
        notEligible: r.status === 'completed' ? {} : await eligibilityBreakdown(c.env, cfg, r),
        approvalCurrent: !!r.approvalHash && r.approvalHash === (await campaignHash(r)),
        stats: {
          contacted: Number(stats?.contacted ?? 0), replied: Number(stats?.replied ?? 0), pendingFollowups: Number(stats?.pendingFollowups ?? 0),
          eligibleNow: r.status === 'completed' ? 0 : (await eligibleNewLeads(c.env, cfg, r, 200)).length,
        },
      });
    }
    return ok(c, out);
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/campaigns', EDIT, async (c) => {
  try {
    const parsed = campaignShape.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const cfg = await loadConfig(c.env);
    const v = parsed.data;
    const mailboxId = v.mailboxId ?? cfg.sender_mailbox_id;
    if (!mailboxId) return badRequest(c, 'Choose a sender address, here or in Settings.');
    await validateCampaignRefs(c.env, { ...v, mailboxId });
    const id = generateId('ocmp');
    await getDb(c.env).insert(schema.outreachCampaigns).values({
      id, name: v.name, groupId: v.groupId, targetId: v.targetId ?? null, mailboxId, status: 'draft', brief: v.brief,
      dailyNewCap: v.dailyNewCap ?? Math.min(10, cfg.daily_limit), followupDays: JSON.stringify(v.followupDays ?? cfg.followup_days),
      minConfidence: v.minConfidence ?? cfg.min_confidence, createdBy: user(c).id, createdAt: new Date(),
    });
    await logAudit(c.env, user(c).id, 'CREATE', 'outreach_campaigns', id, { name: v.name, groupId: v.groupId });
    return created(c, { id, status: 'draft' });
  } catch (err) { return serverError(c, err); }
});

/**
 * Edits a campaign. Changing anything that was approved invalidates the approval: an
 * active or paused campaign drops back to pending_approval, and nothing sends until a
 * person approves the new version.
 */
emailerRouter.patch('/campaigns/:id', EDIT, async (c) => {
  try {
    const parsed = campaignShape.partial().safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return badRequest(c, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const db = getDb(c.env);
    const id = c.req.param('id');
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, id) });
    if (!row) return notFound(c, 'Campaign not found');
    if (row.status === 'completed') return badRequest(c, 'A completed campaign cannot be edited. Create a new one.');
    await validateCampaignRefs(c.env, parsed.data);
    const patch: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
    if (parsed.data.followupDays) patch.followupDays = JSON.stringify(parsed.data.followupDays);
    const next = { ...row, ...patch } as typeof row;
    const touchedApproved = APPROVED_FIELDS.some((f) => f in parsed.data);
    if (touchedApproved && row.approvalHash && (await campaignHash(next)) !== row.approvalHash && (row.status === 'active' || row.status === 'paused')) {
      patch.status = 'pending_approval';
      await cancelCampaignSends(c.env, id, 'the campaign changed and needs approving again');
    }
    await db.update(schema.outreachCampaigns).set(patch).where(eq(schema.outreachCampaigns.id, id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_campaigns', id, parsed.data);
    return ok(c, { id, status: patch.status ?? row.status });
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/campaigns/:id/submit', EDIT, async (c) => {
  try {
    const db = getDb(c.env);
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, c.req.param('id')) });
    if (!row) return notFound(c, 'Campaign not found');
    if (row.status !== 'draft') return badRequest(c, `It is already ${row.status.replace('_', ' ')}.`);
    await db.update(schema.outreachCampaigns).set({ status: 'pending_approval', updatedAt: new Date() }).where(eq(schema.outreachCampaigns.id, row.id));
    return ok(c, { id: row.id, status: 'pending_approval' });
  } catch (err) { return serverError(c, err); }
});

/** A person says yes to exactly this campaign. The hash pins what was approved. */
emailerRouter.post('/campaigns/:id/approve', CFG, async (c) => {
  try {
    const db = getDb(c.env);
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, c.req.param('id')) });
    if (!row) return notFound(c, 'Campaign not found');
    if (row.status === 'completed') return badRequest(c, 'A completed campaign cannot be restarted.');
    await validateCampaignRefs(c.env, { mailboxId: row.mailboxId });
    const hash = await campaignHash(row);
    await db.update(schema.outreachCampaigns).set({
      status: 'active', approvalHash: hash, approvedBy: user(c).id, approvedAt: new Date(), pausedReason: null, updatedAt: new Date(),
    }).where(eq(schema.outreachCampaigns.id, row.id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_campaigns', row.id, { approved: hash });
    return ok(c, { id: row.id, status: 'active' });
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/campaigns/:id/pause', EDIT, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const reason = String(body?.reason ?? 'Paused by a person.').slice(0, 300);
    const db = getDb(c.env);
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, c.req.param('id')) });
    if (!row) return notFound(c, 'Campaign not found');
    await db.update(schema.outreachCampaigns).set({ status: 'paused', pausedReason: reason, updatedAt: new Date() }).where(eq(schema.outreachCampaigns.id, row.id));
    await cancelCampaignSends(c.env, row.id, `paused: ${reason}`);
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_campaigns', row.id, { paused: reason });
    return ok(c, { id: row.id, status: 'paused' });
  } catch (err) { return serverError(c, err); }
});

/** Resuming needs the config grant: after an auto-pause somebody should have looked. */
emailerRouter.post('/campaigns/:id/resume', CFG, async (c) => {
  try {
    const db = getDb(c.env);
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, c.req.param('id')) });
    if (!row) return notFound(c, 'Campaign not found');
    if (row.status !== 'paused') return badRequest(c, 'Only a paused campaign can be resumed.');
    const current = !!row.approvalHash && row.approvalHash === (await campaignHash(row));
    const status = current ? 'active' : 'pending_approval';
    await db.update(schema.outreachCampaigns).set({ status, pausedReason: null, updatedAt: new Date() }).where(eq(schema.outreachCampaigns.id, row.id));
    await logAudit(c.env, user(c).id, 'UPDATE', 'outreach_campaigns', row.id, { resumed: status });
    return ok(c, { id: row.id, status });
  } catch (err) { return serverError(c, err); }
});

/** Sample emails for real leads in the folder. Nothing is sent or saved. */
emailerRouter.post('/campaigns/:id/preview', EDIT, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const count = Math.max(1, Math.min(3, Number(body?.count) || 2));
    const db = getDb(c.env);
    const row = await db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, c.req.param('id')) });
    if (!row) return notFound(c, 'Campaign not found');
    const cfg = await loadConfig(c.env);
    // Previews may use leads outside the allowed countries: nothing is sent.
    const leads = await db.select().from(schema.contactsLeads)
      .where(and(eq(schema.contactsLeads.groupId, row.groupId), eq(schema.contactsLeads.outreachStatus, 'new'), sql`${schema.contactsLeads.email} is not null`))
      .orderBy(sql`${schema.contactsLeads.fitScore} DESC NULLS LAST`).limit(count);
    if (!leads.length) return badRequest(c, 'There is no lead with an email in this folder to preview with yet.');
    const target = row.targetId ? await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, row.targetId) }) : null;
    const box = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, row.mailboxId) });
    const deps = realDeps(c.env);
    const samples = [];
    for (const lead of leads) {
      const e = lead.enrichment ? JSON.parse(lead.enrichment) : {};
      try {
        const d = await writeEmail(c.env, deps, cfg, {
          brief: row.brief, offer: target?.offer ?? null, cta: target?.cta ?? null, language: target?.language ?? 'en', step: 0,
          senderName: cfg.sender_name || box?.displayName || 'Godwin Austen Labs', signature: cfg.signature,
          lead: { name: lead.firstName ? [lead.firstName, lead.lastName].filter(Boolean).join(' ') : null, firstName: lead.firstName, company: lead.companyName ?? lead.fullName, city: lead.city, summary: e.summary ?? '', hooks: e.hooks ?? [], passed: [] },
        }, `preview:${lead.id}`);
        samples.push({ contactId: lead.id, to: lead.email, company: lead.companyName, subject: d.subject, body: d.body });
      } catch (err) {
        samples.push({ contactId: lead.id, to: lead.email, company: lead.companyName, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return ok(c, { samples, note: 'Footer, sender and unsubscribe link are added at send time.' });
  } catch (err) { return serverError(c, err); }
});

// ── Lead insight ────────────────────────────────────────────────────────────

emailerRouter.get('/leads/:id/insight', V, async (c) => {
  try {
    const db = getDb(c.env);
    const id = c.req.param('id');
    const lead = await db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, id) });
    if (!lead) return notFound(c, 'Lead not found');
    const [evidence, pages, assessments, sends] = await Promise.all([
      db.select().from(schema.leadEvidence).where(eq(schema.leadEvidence.contactId, id)),
      db.select({ url: schema.leadPages.url, fetchedAt: schema.leadPages.fetchedAt }).from(schema.leadPages).where(eq(schema.leadPages.contactId, id)),
      db.select().from(schema.leadFitAssessments).where(eq(schema.leadFitAssessments.contactId, id)).orderBy(desc(schema.leadFitAssessments.createdAt)),
      db.select().from(schema.outreachSends).where(eq(schema.outreachSends.contactId, id)).orderBy(schema.outreachSends.step),
    ]);
    const target = lead.targetId ? await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, lead.targetId) }) : null;
    const criteria = target?.rubric ? JSON.parse(target.rubric) : [];
    const latest = assessments[0];
    return ok(c, {
      lead: { ...lead, enrichment: lead.enrichment ? JSON.parse(lead.enrichment) : null, socials: lead.socials ? JSON.parse(lead.socials) : null },
      evidence, pages,
      fit: latest ? {
        score: lead.fitScore, summary: lead.fitSummary, similarity: latest.similarity, disqualified: latest.disqualified,
        criteria: (JSON.parse(latest.criteria) as any[]).map((r) => ({ ...r, ...(criteria.find((x: any) => x.id === r.id) ?? {}) })),
      } : null,
      target: target ? { id: target.id, name: target.name } : null,
      sends,
    });
  } catch (err) { return serverError(c, err); }
});

// ── Suppressions ────────────────────────────────────────────────────────────

emailerRouter.get('/suppressions', V, async (c) => {
  try {
    return ok(c, await getDb(c.env).select().from(schema.outreachSuppressions).orderBy(desc(schema.outreachSuppressions.createdAt)).limit(500));
  } catch (err) { return serverError(c, err); }
});

emailerRouter.post('/suppressions', EDIT, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const value = String(body?.value ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && !/^@[^\s@]+\.[^\s@]+$/.test(value)) return badRequest(c, 'Give an email address or @domain.');
    await suppress(c.env, value, 'manual', user(c).id);
    await logAudit(c.env, user(c).id, 'CREATE', 'outreach_suppressions', value);
    return created(c, { value });
  } catch (err) { return serverError(c, err); }
});

/** Lifting an opt-out is rare and deliberate: the config grant, and it is audited. */
emailerRouter.delete('/suppressions/:value', CFG, async (c) => {
  try {
    const value = decodeURIComponent(c.req.param('value')).toLowerCase();
    await getDb(c.env).delete(schema.outreachSuppressions).where(eq(schema.outreachSuppressions.value, value));
    await logAudit(c.env, user(c).id, 'DELETE', 'outreach_suppressions', value);
    return ok(c, { value, removed: true });
  } catch (err) { return serverError(c, err); }
});

// ── Chat ────────────────────────────────────────────────────────────────────

emailerRouter.post('/chat', EDIT, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const prompt = String(body?.message ?? '').trim().slice(0, 4000);
    if (!prompt) return badRequest(c, 'Say something.');
    const thread = String(body?.thread ?? 'default').replace(/[^\w-]/g, '').slice(0, 40) || 'default';
    const u = user(c);
    // The token carries an id and nothing else believed; the name comes from the row.
    const login = await getDb(c.env).query.usersLogins.findFirst({ where: eq(schema.usersLogins.id, u.id), columns: { name: true, email: true } });
    const stub = c.env.OUTREACH_AGENT.get(c.env.OUTREACH_AGENT.idFromName(outreachKey(u.id, thread)));
    const res = await stub.fetch('https://outreach-agent.internal/turn', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorUserId: u.id, operatorName: login?.name || login?.email || 'there', prompt, origin: new URL(c.req.url).origin }),
    });
    if (!res.ok) throw new PublicError('The assistant could not answer just now. Try again in a moment.', 500);
    return ok(c, await res.json());
  } catch (err) { return serverError(c, err); }
});

emailerRouter.get('/chat', EDIT, async (c) => {
  try {
    const thread = String(c.req.query('thread') ?? 'default').replace(/[^\w-]/g, '').slice(0, 40) || 'default';
    const stub = c.env.OUTREACH_AGENT.get(c.env.OUTREACH_AGENT.idFromName(outreachKey(user(c).id, thread)));
    const res = await stub.fetch('https://outreach-agent.internal/history');
    return ok(c, await res.json());
  } catch (err) { return serverError(c, err); }
});

export default emailerRouter;

