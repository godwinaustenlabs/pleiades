import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { OutreachConfig } from './config';
import { sha256hex } from '../utils/token';
import { isRoleAddress, normalizeCountry } from './validate';

/**
 * Campaigns: which folder is mailed, from which address, saying what.
 *
 * Starting one is the single point where a person must say yes — required in code,
 * not asked of the model. Approval records a hash of exactly the fields approved.
 * A campaign is LIVE only while that hash still matches; editing any approved field
 * moves it back to `pending_approval`, so nothing can be changed under an approval.
 */

export type CampaignRow = typeof schema.outreachCampaigns.$inferSelect;

export const APPROVED_FIELDS = ['groupId', 'targetId', 'mailboxId', 'brief', 'dailyNewCap', 'followupDays', 'minConfidence'] as const;

export async function campaignHash(c: Pick<CampaignRow, (typeof APPROVED_FIELDS)[number]>): Promise<string> {
  return sha256hex(JSON.stringify(APPROVED_FIELDS.map((f) => c[f] ?? null)));
}

export async function isLive(c: CampaignRow): Promise<boolean> {
  return c.status === 'active' && !!c.approvalHash && c.approvalHash === (await campaignHash(c));
}

export const parseDays = (json: string): number[] => {
  try { const v = JSON.parse(json); return Array.isArray(v) ? v.map(Number).filter((n) => n > 0) : []; } catch { return []; }
};

/**
 * New leads this campaign may email, best first. Every rule here is a code rule:
 * folder, status, a usable address, confidence, fit (when the lead was found for a
 * target), an allowed country, role addresses if allowed, not do-not-contact, not
 * suppressed. A lead with no known country is not mailed — consent rules are per
 * country, so "unknown" cannot be assumed to be allowed.
 */
export async function eligibleNewLeads(env: Env, cfg: OutreachConfig, c: CampaignRow, limit: number) {
  if (limit <= 0) return [];
  const db = getDb(env);
  const statuses = cfg.send_to_likely_valid ? ['valid', 'likely_valid'] : ['valid'];
  const rows = await db.select().from(schema.contactsLeads).where(and(
    eq(schema.contactsLeads.groupId, c.groupId),
    eq(schema.contactsLeads.outreachStatus, 'new'),
    eq(schema.contactsLeads.doNotContact, false),
    isNotNull(schema.contactsLeads.email),
    inArray(schema.contactsLeads.emailStatus, statuses),
    gte(schema.contactsLeads.confidenceScore, c.minConfidence),
  )).orderBy(sql`${schema.contactsLeads.fitScore} DESC NULLS LAST`, sql`${schema.contactsLeads.confidenceScore} DESC`).limit(limit * 4);

  const targets = new Map<string, number>();
  const minFitFor = async (targetId: string) => {
    if (!targets.has(targetId)) {
      const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, targetId), columns: { minFit: true } });
      targets.set(targetId, t?.minFit ?? cfg.min_fit);
    }
    return targets.get(targetId)!;
  };
  const suppressed = new Set((await db.select({ v: schema.outreachSuppressions.value }).from(schema.outreachSuppressions)).map((r) => r.v));
  const allowed = new Set(cfg.allowed_countries.map((c) => normalizeCountry(c)));

  const out: typeof rows = [];
  for (const lead of rows) {
    if (out.length >= limit) break;
    const email = lead.email!.toLowerCase();
    if (suppressed.has(email) || suppressed.has(`@${email.split('@')[1]}`)) continue;
    if (!lead.country || !allowed.has(normalizeCountry(lead.country))) continue;
    if (!cfg.send_to_role_addresses && isRoleAddress(email)) continue;
    if (lead.targetId) {
      if (lead.fitScore == null || lead.fitScore < (await minFitFor(lead.targetId))) continue;
    }
    out.push(lead);
  }
  return out;
}

/**
 * Why the folder's new leads are not eligible, counted by the first rule each one
 * fails — the same rules, in the same order, as eligibleNewLeads. "Nothing was sent"
 * with no reason is how a campaign pointed at the wrong folder went unnoticed for days.
 */
export async function eligibilityBreakdown(env: Env, cfg: OutreachConfig, c: CampaignRow): Promise<Record<string, number>> {
  const db = getDb(env);
  const rows = await db.select().from(schema.contactsLeads).where(and(
    eq(schema.contactsLeads.groupId, c.groupId), eq(schema.contactsLeads.outreachStatus, 'new'),
  ));
  const statuses = new Set(cfg.send_to_likely_valid ? ['valid', 'likely_valid'] : ['valid']);
  const suppressed = new Set((await db.select({ v: schema.outreachSuppressions.value }).from(schema.outreachSuppressions)).map((r) => r.v));
  const allowed = new Set(cfg.allowed_countries.map((x) => normalizeCountry(x)));
  const minFit = new Map<string, number>();
  const out: Record<string, number> = {};
  const add = (k: string) => { out[k] = (out[k] ?? 0) + 1; };
  for (const l of rows) {
    const email = l.email?.toLowerCase() ?? null;
    if (l.doNotContact) { add('do not contact'); continue; }
    if (!email) { add('no email address'); continue; }
    if (!statuses.has(l.emailStatus)) { add(`email ${l.emailStatus.replace('_', ' ')}`); continue; }
    if ((l.confidenceScore ?? 0) < c.minConfidence) { add(`confidence below ${c.minConfidence}`); continue; }
    if (suppressed.has(email) || suppressed.has(`@${email.split('@')[1]}`)) { add('suppressed'); continue; }
    if (!l.country) { add('country unknown'); continue; }
    if (!allowed.has(normalizeCountry(l.country))) { add(`country ${l.country} not allowed`); continue; }
    if (!cfg.send_to_role_addresses && isRoleAddress(email)) { add('role address'); continue; }
    if (l.targetId) {
      if (!minFit.has(l.targetId)) {
        const t = await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, l.targetId), columns: { minFit: true } });
        minFit.set(l.targetId, t?.minFit ?? cfg.min_fit);
      }
      if (l.fitScore == null) { add('no fit score (failed a must, or not scored)'); continue; }
      if (l.fitScore < minFit.get(l.targetId)!) { add(`fit below ${minFit.get(l.targetId)}`); continue; }
    }
    add('eligible');
  }
  return out;
}

/** Leads in this campaign whose next follow-up is due by `until`. */
export async function dueFollowups(env: Env, cfg: OutreachConfig, c: CampaignRow, until: number) {
  if (cfg.followup_count === 0) return [];
  const db = getDb(env);
  const rows = await db.select().from(schema.contactsLeads).where(and(
    eq(schema.contactsLeads.campaignId, c.id),
    isNotNull(schema.contactsLeads.nextFollowupAt),
    sql`${schema.contactsLeads.nextFollowupAt} <= ${Math.floor(until / 1000)}`,
    eq(schema.contactsLeads.doNotContact, false),
    inArray(schema.contactsLeads.outreachStatus, ['contacted', 'follow_up_1', 'follow_up_2', 'follow_up_3', 'follow_up_4']),
  ));
  return rows.filter((l) => l.touchCount >= 1 && l.touchCount <= cfg.followup_count);
}

/** What an outreach status becomes after sending step `step` (0 = first email). */
export function statusAfterStep(step: number, followupCount: number): string {
  if (step >= followupCount) return 'completed';
  return step === 0 ? 'contacted' : `follow_up_${step}`;
}
