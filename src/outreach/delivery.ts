import { and, eq, gte, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { loadConfig } from './config';
import { cancelCampaignSends } from './send';
import { cancelPlannedSends, suppress } from './suppress';
import { generateId } from '../utils/id';

/**
 * What the delivery webhook means for the emailer.
 *
 * Called by `email/webhook.ts` after it has applied a Resend event to an AI-sent
 * message. A hard bounce suppresses the address; a spam complaint suppresses it AND
 * pauses the campaign (that floor cannot be switched off); and a 7-day bounce rate
 * over the configured percentage pauses the campaign too. Never throws — a failure
 * here must not turn a delivery event into a 500 and a Resend retry storm.
 */
export async function onDeliveryEvent(env: Env, messageId: string, status: string): Promise<void> {
  try {
    if (status !== 'bounced' && status !== 'complained') return;
    const db = getDb(env);
    const send = await db.query.outreachSends.findFirst({ where: eq(schema.outreachSends.messageId, messageId) });
    if (!send) return;
    const [lead, campaign] = await Promise.all([
      db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, send.contactId) }),
      db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, send.campaignId) }),
    ]);
    const now = new Date();
    if (lead) {
      if (lead.email) await suppress(env, lead.email, status, messageId);
      await db.update(schema.contactsLeads).set({
        outreachStatus: status === 'bounced' ? 'bounced' : 'do_not_contact',
        ...(status === 'bounced' ? { emailStatus: 'invalid' } : { doNotContact: true }),
        nextFollowupAt: null, updatedAt: now,
      }).where(eq(schema.contactsLeads.id, lead.id));
      await cancelPlannedSends(env, lead.id, status);
      await db.insert(schema.leadsActivity).values({
        id: generateId('act'), contactId: lead.id, activityType: `agent_${status}`, automationTrigger: true, timestamp: now, createdAt: now,
        notes: status === 'bounced' ? 'The AI emailer\'s message bounced; the address is suppressed.' : 'The recipient marked the AI emailer\'s message as spam; the address is suppressed.',
      });
    }
    if (!campaign || campaign.status !== 'active') return;

    if (status === 'complained') {
      await pause(env, campaign.id, 'A recipient marked an email as spam. Review the brief and the list before resuming.');
      return;
    }

    const cfg = await loadConfig(env);
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [row] = await db.select({
      sent: sql<number>`count(*)`,
      bounced: sql<number>`sum(case when ${schema.emailDelivery.status} = 'bounced' then 1 else 0 end)`,
    }).from(schema.outreachSends)
      .innerJoin(schema.emailDelivery, eq(schema.emailDelivery.messageId, schema.outreachSends.messageId))
      .where(and(eq(schema.outreachSends.campaignId, campaign.id), gte(schema.outreachSends.scheduledFor, since)));
    const sent = Number(row?.sent ?? 0);
    const bounced = Number(row?.bounced ?? 0);
    // Too few sends to call it a rate: one bounce out of three is noise, not a pattern.
    if (sent >= 10 && (bounced / sent) * 100 > cfg.bounce_pause_pct) {
      await pause(env, campaign.id, `${bounced} of the last ${sent} emails bounced (over ${cfg.bounce_pause_pct}%). Check the list's email quality before resuming.`);
    }
  } catch (err) {
    console.error('[outreach] delivery hook failed:', err);
  }
}

export async function pause(env: Env, campaignId: string, reason: string) {
  const db = getDb(env);
  await db.update(schema.outreachCampaigns).set({ status: 'paused', pausedReason: reason, updatedAt: new Date() })
    .where(eq(schema.outreachCampaigns.id, campaignId));
  await cancelCampaignSends(env, campaignId, `campaign paused: ${reason}`);
  await db.insert(schema.appMessages).values({
    id: generateId('msg'), senderApp: 'acquisition', targetApp: 'acquisition', senderId: null,
    type: 'agent_alert', title: 'AI emailer campaign paused', message: reason, priority: 'high', createdAt: new Date(),
  });
}
