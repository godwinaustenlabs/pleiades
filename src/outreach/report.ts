import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { dispatch, appUrl } from '../email/events';
import { usedToday, limitFor, type UsageKind } from './usage';
import { eligibleNewLeads } from './campaigns';
import { repliesBetween } from './replies';
import { startRun, finishRun } from './jobs';
import { targetsFor } from './tick';
import { rubricReady } from './discover';
import { addDays, localDate } from './time';
import { localDayBounds } from '../time/clock';
import { generateId } from '../utils/id';

/**
 * The end-of-day report: what was sent, what came back, what was found, what it
 * cost, what went wrong, and what is set up for tomorrow. Emailed to the report
 * recipients and posted to Acquisition's notifications. A campaign whose folder has
 * nothing left to send is marked completed here, and the report says so.
 */

export async function buildReport(env: Env, deps: Deps, cfg: OutreachConfig, date: string) {
  const db = getDb(env);
  const [from, to] = localDayBounds(date, cfg.timezone).map((ms) => new Date(ms));

  const sends = await db.select({
    step: schema.outreachSends.step, status: schema.outreachSends.status, reason: schema.outreachSends.skipReason,
    delivery: schema.emailDelivery.status, campaign: schema.outreachSends.campaignId,
  }).from(schema.outreachSends)
    .leftJoin(schema.emailDelivery, eq(schema.emailDelivery.messageId, schema.outreachSends.messageId))
    .where(eq(schema.outreachSends.localDate, date));
  const count = (f: (s: (typeof sends)[number]) => boolean) => sends.filter(f).length;
  const sentNew = count((s) => s.status === 'sent' && s.step === 0);
  const sentFu = count((s) => s.status === 'sent' && s.step > 0);
  const drafted = count((s) => s.status === 'drafted');
  const bounced = count((s) => s.delivery === 'bounced');
  const delivered = count((s) => s.delivery === 'delivered');
  const skipReasons = new Map<string, number>();
  for (const s of sends) if (s.status === 'skipped' || s.status === 'failed') skipReasons.set(s.reason ?? 'unknown', (skipReasons.get(s.reason ?? 'unknown') ?? 0) + 1);

  const replies = await repliesBetween(env, from, to);
  const found = await db.select({ n: sql<number>`count(*)` }).from(schema.leadsActivity)
    .where(and(eq(schema.leadsActivity.activityType, 'agent_found'), gte(schema.leadsActivity.createdAt, from), lt(schema.leadsActivity.createdAt, to)));
  const runs = await db.select().from(schema.outreachRuns)
    .where(and(gte(schema.outreachRuns.startedAt, from), lt(schema.outreachRuns.startedAt, to)));
  const failedJobs = await db.select({ kind: schema.outreachJobs.kind, error: schema.outreachJobs.error }).from(schema.outreachJobs)
    .where(and(eq(schema.outreachJobs.status, 'failed'), gte(schema.outreachJobs.updatedAt, from), lt(schema.outreachJobs.updatedAt, to)));

  const usage: string[] = [];
  for (const kind of ['neurons', 'places', 'search', 'verify', 'extract'] as UsageKind[]) {
    usage.push(`${kind} ${Math.round(await usedToday(env, kind, deps.now()))}/${limitFor(cfg, kind)}`);
  }

  // Campaign progress, and completion.
  const campaigns = await db.select().from(schema.outreachCampaigns).where(sql`${schema.outreachCampaigns.status} in ('active','paused')`);
  const progress: string[] = [];
  const finished: string[] = [];
  for (const c of campaigns) {
    const [contacted] = await db.select({ n: sql<number>`count(*)` }).from(schema.contactsLeads)
      .where(and(eq(schema.contactsLeads.campaignId, c.id), isNotNull(schema.contactsLeads.firstContactedAt)));
    const [pendingFu] = await db.select({ n: sql<number>`count(*)` }).from(schema.contactsLeads)
      .where(and(eq(schema.contactsLeads.campaignId, c.id), isNotNull(schema.contactsLeads.nextFollowupAt)));
    const remaining = (await eligibleNewLeads(env, cfg, c, 500)).length;
    if (c.status === 'active' && remaining === 0 && Number(pendingFu?.n ?? 0) === 0 && Number(contacted?.n ?? 0) > 0) {
      await db.update(schema.outreachCampaigns).set({ status: 'completed', updatedAt: new Date() }).where(eq(schema.outreachCampaigns.id, c.id));
      finished.push(c.name);
    }
    progress.push(`• ${c.name}${c.status === 'paused' ? ` (PAUSED: ${c.pausedReason ?? ''})` : ''}: ${contacted?.n ?? 0} contacted, ${remaining} eligible left, ${pendingFu?.n ?? 0} follow-ups pending`);
  }

  const tomorrow = addDays(date, 1);
  const tomorrowTargets = await targetsFor(env, tomorrow);
  const tomorrowLines: string[] = [];
  for (const { target } of tomorrowTargets) {
    const notReady = await rubricReady(target);
    tomorrowLines.push(`• ${target.name}${notReady ? ` — WILL NOT RUN: ${notReady}` : ''}`);
  }

  const headline = cfg.dry_run
    ? `${drafted} draft(s) written (test mode), ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}`
    : `${sentNew} sent, ${sentFu} follow-up(s), ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}`;

  const lines = [
    `Report for ${date} (${cfg.timezone})${cfg.dry_run ? ' — TEST MODE, nothing was sent' : ''}`,
    '',
    'SENT',
    `First emails: ${sentNew} · Follow-ups: ${sentFu} · Drafts (test mode): ${drafted} · Delivered: ${delivered} · Bounced: ${bounced}`,
    ...(skipReasons.size ? ['Skipped:', ...[...skipReasons].map(([r, n]) => `• ${n} × ${r}`)] : []),
    '',
    'REPLIES',
    ...(replies.length ? replies.map((r) => `• ${r.name}${r.company ? ` (${r.company})` : ''}: ${String(r.kind ?? 'reply').replace(/_/g, ' ')}`) : ['None today.']),
    '',
    'FOUND',
    `${Number(found[0]?.n ?? 0)} new lead(s) filed.`,
    ...runs.filter((r) => r.kind === 'discover').map((r) => {
      const s = r.stats ? JSON.parse(r.stats) : {};
      return `• ${r.status === 'skipped' ? `Skipped: ${r.error}` : `${s.candidates ?? 0} candidates, ${s.queued ?? 0} queued${s.stopped ? ` — stopped: ${s.stopped}` : ''}`}`;
    }),
    '',
    'CAMPAIGNS',
    ...(progress.length ? progress : ['No active campaigns.']),
    ...(finished.length ? ['', `Finished (nothing left to send): ${finished.join(', ')}`] : []),
    '',
    'BUDGETS USED TODAY',
    usage.join(' · '),
    ...(failedJobs.length ? ['', 'PROBLEMS', ...failedJobs.slice(0, 10).map((j) => `• ${j.kind}: ${(j.error ?? '').slice(0, 160)}`)] : []),
    '',
    `TOMORROW (${tomorrow})`,
    ...(tomorrowLines.length ? tomorrowLines : ['No target is scheduled — no discovery will run.']),
  ];
  return { headline, body: lines.join('\n') };
}

export async function sendReport(env: Env, deps: Deps, cfg: OutreachConfig, date: string) {
  const { run, created } = await startRun(env, { kind: 'report', runKey: `report:${date}`, now: deps.now() });
  if (!created) return { run, created };
  const { headline, body } = await buildReport(env, deps, cfg, date);
  for (const to of cfg.report_recipients) {
    await dispatch(env, {
      event: 'outreach_report', to: [{ email: to }], idempotencyKey: `outreach_report:${date}:${to}`,
      values: { date, headline, body, url: appUrl(env, '/acquisition') },
    });
  }
  await getDb(env).insert(schema.appMessages).values({
    id: generateId('msg'), senderApp: 'acquisition', targetApp: 'acquisition', senderId: null, type: 'agent_report',
    title: `AI emailer — ${date}: ${headline}`, message: body.slice(0, 4000), priority: 'low', createdAt: new Date(deps.now()),
  });
  await finishRun(env, run.id, 'done', { headline, recipients: cfg.report_recipients.length });
  return { run, created, headline };
}

export const todayLocal = (cfg: OutreachConfig, now: number) => localDate(now, cfg.timezone);
