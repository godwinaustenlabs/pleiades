import { and, countDistinct, eq, gte, inArray, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { HARD_CEILING, liveSendBlockers } from './config';
import { RESEND_DAILY_CAP } from '../email/transport';
import { enqueue, drainOne } from '../email/outbox';
import { addJob, startRun, finishRun, settleRun } from './jobs';
import { dueFollowups, eligibleNewLeads, isLive, parseDays, reclaimableSendStatuses, statusAfterStep, type CampaignRow } from './campaigns';
import { addWorkingDays, at, localDate, windowFor } from './time';
import { cancelPlannedSends, isSuppressed, unsubscribeToken, unsubscribeUrl } from './suppress';
import { verifyEmail } from './providers';
import { writeEmail, withFooter } from './writer';
import type { Criterion } from './fit';
import { generateId } from '../utils/id';

/**
 * Phase 4: the day's sends.
 *
 * Planning (once per campaign per day, keyed) decides WHO and WHEN, in code: due
 * follow-ups first, then new leads, up to the budget, spaced across the send window
 * with jitter. Each planned send is a `send` job due at its time. The job re-checks
 * everything immediately before writing — kill switch, campaign still approved,
 * lead not replied or opted out since planning, address not suppressed — then writes
 * the email and hands it to the existing outbox, whose UNIQUE idempotency key is the
 * last guarantee that nobody is mailed twice.
 */

export interface Budget { total: number; followups: number; fresh: number; reasons: string[] }

/** Account-wide Resend sends today, as the outbox counts them. */
async function resendSentToday(env: Env, now: number): Promise<number> {
  const d = new Date(now);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const [row] = await getDb(env).select({ n: sql<number>`count(*)` }).from(schema.emailDelivery)
    .where(and(eq(schema.emailDelivery.transport, 'resend'), gte(schema.emailDelivery.queuedAt, start)));
  return Number(row?.n ?? 0);
}

export async function computeBudget(env: Env, cfg: OutreachConfig, c: CampaignRow, dueFollowupCount: number, now: number): Promise<Budget> {
  const db = getDb(env);
  const reasons: string[] = [];
  let ceiling = Math.min(cfg.daily_limit, HARD_CEILING);

  if (cfg.warmup.enabled) {
    const [row] = await db.select({ n: countDistinct(schema.outreachSends.localDate) }).from(schema.outreachSends)
      .innerJoin(schema.outreachCampaigns, eq(schema.outreachCampaigns.id, schema.outreachSends.campaignId))
      .where(and(eq(schema.outreachCampaigns.mailboxId, c.mailboxId), eq(schema.outreachSends.status, 'sent')));
    const allowance = cfg.warmup.start + cfg.warmup.step * Number(row?.n ?? 0);
    if (allowance < ceiling) { ceiling = allowance; reasons.push(`warm-up allows ${allowance} today`); }
  }

  const resendLeft = Math.max(0, RESEND_DAILY_CAP - cfg.transactional_reserve - (await resendSentToday(env, now)));
  const dryRun = cfg.dry_run;
  const providerCap = dryRun ? ceiling : Math.min(ceiling, resendLeft);
  if (!dryRun && resendLeft < ceiling) reasons.push(`Resend quota leaves ${resendLeft} after the ${cfg.transactional_reserve} reserved for transactional mail`);

  let followups: number;
  let fresh: number;
  if (cfg.followups_count_toward_limit) {
    followups = Math.min(dueFollowupCount, providerCap);
    fresh = Math.min(c.dailyNewCap, providerCap - followups);
  } else {
    followups = Math.min(dueFollowupCount, cfg.daily_followup_limit, providerCap);
    fresh = Math.min(c.dailyNewCap, ceiling, providerCap - followups);
  }
  fresh = Math.max(0, fresh);
  return { total: followups + fresh, followups, fresh, reasons };
}

/** Plans today's sends for one campaign. Idempotent per campaign per day. */
export async function planDay(env: Env, deps: Deps, cfg: OutreachConfig, c: CampaignRow, startedBy: string | null) {
  const now = deps.now();
  const date = localDate(now, cfg.timezone);
  const { run, created } = await startRun(env, { kind: 'send', runKey: `send:${c.id}:${date}`, campaignId: c.id, startedBy, now });
  if (!created) return { run, created };

  const blockers = cfg.dry_run ? [] : liveSendBlockers(cfg);
  if (!(await isLive(c))) blockers.push('The campaign is not active with a current approval.');
  if (blockers.length) {
    await finishRun(env, run.id, 'skipped', { reason: blockers.join(' ') }, blockers.join(' '));
    return { run, created, skipped: blockers };
  }

  const [winStart, winEnd] = windowFor(date, cfg.send_window, cfg.timezone);
  const followups = await dueFollowups(env, cfg, c, winEnd);
  const budget = await computeBudget(env, cfg, c, followups.length, now);
  const fresh = await eligibleNewLeads(env, cfg, c, budget.fresh);
  const plan = [
    ...followups.slice(0, budget.followups).map((l) => ({ lead: l, step: l.touchCount })),
    ...fresh.map((l) => ({ lead: l, step: 0 })),
  ];

  const db = getDb(env);
  const reclaimable = reclaimableSendStatuses(cfg.dry_run);
  let t = Math.max(winStart, now + 2 * 60_000);
  let planned = 0;
  let reclaimed = 0;
  let conflicts = 0;
  for (const p of plan) {
    if (t > winEnd) break;
    const existing = await db.query.outreachSends.findFirst({
      where: and(
        eq(schema.outreachSends.campaignId, c.id),
        eq(schema.outreachSends.contactId, p.lead.id),
        eq(schema.outreachSends.step, p.step),
      ),
      columns: { id: true, status: true },
    });

    let scheduledSendId: string | null = null;
    let jobKey: string | null = null;
    if (!existing) {
      const sendId = generateId('osnd');
      const res = await db.insert(schema.outreachSends).values({
        id: sendId, campaignId: c.id, contactId: p.lead.id, step: p.step, scheduledFor: new Date(t),
        status: 'planned', localDate: date, createdAt: new Date(now),
      }).onConflictDoNothing();
      if ((res.meta?.changes ?? 0) > 0) {
        scheduledSendId = sendId;
        jobKey = `send:${sendId}`;
      }
    } else if (reclaimable.includes(existing.status)) {
      const res = await db.update(schema.outreachSends).set({
        status: 'planned', messageId: null, skipReason: null, scheduledFor: new Date(t),
        localDate: date, updatedAt: new Date(now),
      }).where(and(
        eq(schema.outreachSends.id, existing.id),
        inArray(schema.outreachSends.status, reclaimable),
      ));
      if ((res.meta?.changes ?? 0) > 0) {
        scheduledSendId = existing.id;
        // Include `date` so the new job does not collide with the prior attempt's unique key.
        jobKey = `send:${existing.id}:${date}`;
        reclaimed++;
      }
    }

    if (!scheduledSendId || !jobKey) {
      conflicts++;
      continue;
    }

    await addJob(env, { runId: run.id, kind: 'send', payload: { sendId: scheduledSendId }, key: jobKey, at: t });
    if (p.step === 0) {
      await db.update(schema.contactsLeads).set({ outreachStatus: 'queued', campaignId: c.id, updatedAt: new Date(now) })
        .where(eq(schema.contactsLeads.id, p.lead.id));
    }
    planned++;
    const gap = cfg.send_gap_minutes.min + Math.random() * (cfg.send_gap_minutes.max - cfg.send_gap_minutes.min);
    t += Math.round(gap * 60_000);
  }

  const stats = {
    planned,
    ...(reclaimed ? { reclaimed } : {}),
    ...(conflicts ? { conflicts } : {}),
    followups_due: followups.length,
    new_eligible: fresh.length,
    budget: budget.total,
    notes: budget.reasons.join('; '),
  };
  await db.update(schema.outreachRuns).set({ stats: JSON.stringify(stats) }).where(eq(schema.outreachRuns.id, run.id));
  if (planned === 0) await finishRun(env, run.id, 'done', stats);
  return { run, created, planned, budget };
}

/** One planned send. Every check is repeated here, because hours may have passed since planning. */
export async function sendJob(env: Env, deps: Deps, cfg: OutreachConfig, payload: { sendId: string }, runId: string | null) {
  const db = getDb(env);
  const send = await db.query.outreachSends.findFirst({ where: eq(schema.outreachSends.id, payload.sendId) });
  if (!send || send.status !== 'planned') return { skipped: 'not planned' };
  const skip = async (reason: string) => {
    await db.update(schema.outreachSends).set({ status: 'skipped', skipReason: reason, updatedAt: new Date(deps.now()) })
      .where(eq(schema.outreachSends.id, send.id));
    if (send.step === 0) {
      await db.update(schema.contactsLeads).set({ outreachStatus: 'new', updatedAt: new Date(deps.now()) })
        .where(and(eq(schema.contactsLeads.id, send.contactId), eq(schema.contactsLeads.outreachStatus, 'queued')));
    }
    await settleRun(env, runId);
    return { skipped: reason };
  };

  const [campaign, lead] = await Promise.all([
    db.query.outreachCampaigns.findFirst({ where: eq(schema.outreachCampaigns.id, send.campaignId) }),
    db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, send.contactId) }),
  ]);
  if (!campaign || !lead) return skip('campaign or lead deleted');
  if (!cfg.enabled) return skip('the emailer is switched off');
  if (!(await isLive(campaign))) return skip('the campaign is paused or its approval no longer matches');
  if (!cfg.dry_run && liveSendBlockers(cfg).length) return skip(liveSendBlockers(cfg).join(' '));
  if (!lead.email) return skip('no email address');
  if (lead.doNotContact) return skip('do not contact');
  const expected = send.step === 0 ? ['queued', 'new'] : [send.step === 1 ? 'contacted' : `follow_up_${send.step - 1}`];
  if (!expected.includes(lead.outreachStatus)) return skip(`the lead is now ${lead.outreachStatus.replace(/_/g, ' ')}`);
  const suppressed = await isSuppressed(env, lead.email);
  if (suppressed) return skip(`suppressed (${suppressed})`);

  if (send.step === 0 && !cfg.dry_run) {
    const verdict = await verifyEmail(env, deps, cfg, lead.email);
    if (verdict === 'invalid') {
      await db.update(schema.contactsLeads).set({ emailStatus: 'invalid', updatedAt: new Date(deps.now()) }).where(eq(schema.contactsLeads.id, lead.id));
      return skip('the verifier says the address does not exist');
    }
    if (verdict === 'valid') {
      await db.update(schema.contactsLeads).set({ emailStatus: 'valid', emailVerifiedAt: new Date(deps.now()) }).where(eq(schema.contactsLeads.id, lead.id));
    }
  }

  // ── Write it ───────────────────────────────────────────────────────────────
  const target = campaign.targetId
    ? await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, campaign.targetId) })
    : lead.targetId ? await db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, lead.targetId) }) : null;
  const enrichment = lead.enrichment ? JSON.parse(lead.enrichment) : {};
  let passed: { text: string; quote: string | null }[] = [];
  if (target?.rubric && lead.targetId === target.id) {
    const assessment = await db.query.leadFitAssessments.findFirst({
      where: and(eq(schema.leadFitAssessments.contactId, lead.id), eq(schema.leadFitAssessments.targetId, target.id)),
    });
    const criteria = JSON.parse(target.rubric) as Criterion[];
    const results = assessment ? (JSON.parse(assessment.criteria) as { id: string; verdict: string; quote: string | null }[]) : [];
    passed = results.filter((r) => r.verdict === 'pass').map((r) => ({ text: criteria.find((c) => c.id === r.id)?.text ?? r.id, quote: r.quote }));
  }
  const previous = send.step > 0
    ? await db.select({ subject: schema.emailMessages.subject, header: schema.emailMessages.messageIdHeader, refs: schema.emailMessages.referencesHeader, threadId: schema.emailMessages.threadId })
      .from(schema.outreachSends).innerJoin(schema.emailMessages, eq(schema.emailMessages.id, schema.outreachSends.messageId))
      .where(and(eq(schema.outreachSends.campaignId, campaign.id), eq(schema.outreachSends.contactId, lead.id), eq(schema.outreachSends.step, send.step - 1)))
      .then((r) => r[0] ?? null)
    : null;

  const mailbox = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, campaign.mailboxId) });
  if (!mailbox || !mailbox.isActive) return skip('the sender mailbox is missing or switched off');
  const senderName = cfg.sender_name || mailbox.displayName || 'Godwin Austen Labs';

  const draft = await writeEmail(env, deps, cfg, {
    brief: campaign.brief, offer: target?.offer ?? null, cta: target?.cta ?? null, language: target?.language ?? 'en',
    step: send.step, senderName, signature: cfg.signature,
    lead: {
      name: lead.firstName ? [lead.firstName, lead.lastName].filter(Boolean).join(' ') : null, firstName: lead.firstName,
      company: lead.companyName ?? lead.fullName, city: lead.city, summary: enrichment.summary ?? '', hooks: enrichment.hooks ?? [], passed,
    },
    previousSubject: previous?.subject ?? null,
  }, lead.id);

  const token = await unsubscribeToken(env, lead.id);
  const unsub = unsubscribeUrl(env, token);
  const footer = withFooter(draft.body, {
    senderName, signature: cfg.signature, postalAddress: cfg.postal_address ?? '', unsubscribeUrl: unsub, discloseAi: cfg.disclose_ai,
  });
  const subject = send.step > 0 && previous?.subject ? (previous.subject.startsWith('Re:') ? previous.subject : `Re: ${previous.subject}`) : draft.subject;
  const agentRef = { campaignId: campaign.id, campaignName: campaign.name, contactId: lead.id, step: send.step, sendId: send.id, runId };
  const now = new Date(deps.now());

  // ── Dry run: an AI-marked draft in the sender mailbox, nothing sent ─────────
  if (cfg.dry_run) {
    const messageId = generateId('eml');
    await db.insert(schema.emailMessages).values({
      id: messageId, mailboxId: mailbox.id, threadId: previous?.threadId ?? null, direction: 'outbound', folder: 'drafts',
      fromAddress: mailbox.address, fromName: senderName, toAddresses: JSON.stringify([{ email: lead.email, ...(lead.firstName ? { name: lead.firstName } : {}) }]),
      subject, bodyText: footer.text, bodyHtml: footer.html, isRead: true, createdBy: cfg.actor_user_id,
      sentByAgent: 'outreach', agentRef: JSON.stringify({ ...agentRef, dryRun: true }), createdAt: now,
    });
    await db.update(schema.outreachSends).set({ status: 'drafted', messageId, updatedAt: now }).where(eq(schema.outreachSends.id, send.id));
    if (send.step === 0) {
      await db.update(schema.contactsLeads).set({ outreachStatus: 'new', updatedAt: now })
        .where(and(eq(schema.contactsLeads.id, lead.id), eq(schema.contactsLeads.outreachStatus, 'queued')));
    }
    await settleRun(env, runId);
    return { drafted: messageId };
  }

  // ── Live ────────────────────────────────────────────────────────────────────
  const queued = await enqueue(env, {
    mailboxId: mailbox.id,
    to: [{ email: lead.email, ...(lead.firstName ? { name: lead.firstName } : {}) }],
    subject, text: footer.text, html: footer.html,
    headers: {
      'List-Unsubscribe': `<${unsub}>, <mailto:${mailbox.address}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    idempotencyKey: `outreach:${campaign.id}:${lead.id}:${send.step}`,
    ...(previous?.threadId ? { threadId: previous.threadId } : {}),
    ...(previous?.header ? { inReplyTo: previous.header, references: [previous.refs, previous.header].filter(Boolean).join(' ') } : {}),
    actorUserId: cfg.actor_user_id,
    agent: { name: 'outreach', ref: agentRef },
  });
  if ('error' in queued) {
    // A cap is not this lead's fault: put the send back for tomorrow's plan.
    await db.update(schema.outreachSends).set({ status: 'failed', skipReason: queued.error, updatedAt: now }).where(eq(schema.outreachSends.id, send.id));
    if (send.step === 0) {
      await db.update(schema.contactsLeads).set({ outreachStatus: 'new', updatedAt: now })
        .where(and(eq(schema.contactsLeads.id, lead.id), eq(schema.contactsLeads.outreachStatus, 'queued')));
    }
    await settleRun(env, runId);
    return { failed: queued.error };
  }
  if (!queued.deduped) await drainOne(env, queued.messageId);

  const days = parseDays(campaign.followupDays);
  const nextStatus = statusAfterStep(send.step, cfg.followup_count);
  const date = localDate(deps.now(), cfg.timezone);
  const nextFollowupAt = nextStatus === 'completed' || !days[send.step]
    ? null
    : new Date(at(addWorkingDays(date, days[send.step], cfg.business_days_only), cfg.send_window.start, cfg.timezone));
  await db.batch([
    db.update(schema.outreachSends).set({ status: 'sent', messageId: queued.messageId, updatedAt: now }).where(eq(schema.outreachSends.id, send.id)),
    db.update(schema.contactsLeads).set({
      outreachStatus: nextStatus, campaignId: campaign.id, touchCount: send.step + 1,
      ...(send.step === 0 ? { firstContactedAt: now } : {}), lastContactedAt: now, nextFollowupAt, updatedAt: now,
    }).where(eq(schema.contactsLeads.id, lead.id)),
    db.insert(schema.leadsActivity).values({
      id: generateId('act'), contactId: lead.id, activityType: send.step === 0 ? 'agent_email' : 'agent_followup',
      notes: `${send.step === 0 ? 'First email' : `Follow-up ${send.step}`} sent by the AI emailer (${campaign.name}).`,
      automationTrigger: true, timestamp: now, createdAt: now,
    }),
  ]);
  await settleRun(env, runId);
  return { sent: queued.messageId };
}

/** Stops everything planned for a campaign — used by pause and auto-pause. */
export async function cancelCampaignSends(env: Env, campaignId: string, reason: string) {
  const db = getDb(env);
  const planned = await db.select({ contactId: schema.outreachSends.contactId }).from(schema.outreachSends)
    .where(and(eq(schema.outreachSends.campaignId, campaignId), eq(schema.outreachSends.status, 'planned')));
  await db.update(schema.outreachSends).set({ status: 'skipped', skipReason: reason, updatedAt: new Date() })
    .where(and(eq(schema.outreachSends.campaignId, campaignId), eq(schema.outreachSends.status, 'planned')));
  if (planned.length) {
    await db.update(schema.contactsLeads).set({ outreachStatus: 'new' })
      .where(and(inArray(schema.contactsLeads.id, planned.map((p) => p.contactId)), eq(schema.contactsLeads.outreachStatus, 'queued')));
  }
}

export { cancelPlannedSends };
