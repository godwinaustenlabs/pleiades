import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { OutreachConfig } from './config';
import { sha256hex } from '../utils/token';
import { isRoleAddress } from './validate';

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
  const allowed = new Set(cfg.allowed_countries);

  const out: typeof rows = [];
  for (const lead of rows) {
    if (out.length >= limit) break;
    const email = lead.email!.toLowerCase();
    if (suppressed.has(email) || suppressed.has(`@${email.split('@')[1]}`)) continue;
    if (!lead.country || !allowed.has(lead.country.toUpperCase())) continue;
    if (!cfg.send_to_role_addresses && isRoleAddress(email)) continue;
    if (lead.targetId) {
      if (lead.fitScore == null || lead.fitScore < (await minFitFor(lead.targetId))) continue;
    }
    out.push(lead);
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
