import { and, eq, inArray } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { realDeps, type Deps } from './io';
import { loadConfig, type OutreachConfig } from './config';
import { claimDueJobs, completeJob, failOrRetry, settleRun } from './jobs';
import { runDiscovery, type TargetRow } from './discover';
import { enrichJob } from './enrich';
import { scoreJob } from './score';
import { planDay, sendJob } from './send';
import { sendReport } from './report';
import { addDays, at, isoWeekday, localDate } from './time';

/**
 * The emailer's heartbeat, on the existing `*\/5` cron.
 *
 * Each tick, if the emailer is switched on:
 *   1. starts discovery for the day's targets once its time has come;
 *   2. inside the send window, plans the day for each active campaign;
 *   3. after the report time, sends the daily report;
 *   4. claims due jobs and runs each in its own invocation.
 *
 * Every step is idempotent by key (run keys, job keys, send keys), so overlapping
 * ticks, a retried cron or a "run now" click cannot double anything.
 */

/** The targets scheduled for a date: a date override replaces the weekday rotation. */
export async function targetsFor(env: Env, date: string): Promise<{ target: TargetRow; dayNotes: string | null }[]> {
  const db = getDb(env);
  let rows = await db.select().from(schema.outreachTargetSchedule).where(eq(schema.outreachTargetSchedule.onDate, date));
  if (rows.length === 0) {
    rows = await db.select().from(schema.outreachTargetSchedule).where(eq(schema.outreachTargetSchedule.weekday, isoWeekday(date)));
  }
  if (rows.length === 0) return [];
  const targets = await db.select().from(schema.outreachTargets)
    .where(and(inArray(schema.outreachTargets.id, rows.map((r) => r.targetId)), eq(schema.outreachTargets.isActive, true)));
  return targets.map((t) => ({ target: t, dayNotes: rows.find((r) => r.targetId === t.id)?.dayNotes ?? null }));
}

export async function outreachTick(env: Env, deps: Deps = realDeps(env)): Promise<Record<string, unknown>> {
  const cfg = await loadConfig(env);
  if (!cfg.enabled) return { ran: false, reason: 'the emailer is switched off' };
  if (!cfg.actor_user_id) return { ran: false, reason: 'no actor is configured' };
  const now = deps.now();
  const today = localDate(now, cfg.timezone);
  const out: Record<string, unknown> = { ran: true };

  // 1. Discovery.
  const discoveryDate = cfg.discovery_timing === 'evening_before' ? addDays(today, 1) : today;
  if (now >= at(today, cfg.discovery_time, cfg.timezone)) {
    const started: string[] = [];
    for (const { target, dayNotes } of await targetsFor(env, discoveryDate)) {
      try {
        const r = await runDiscovery(env, deps, cfg, { target, date: discoveryDate, dayNotes, startedBy: cfg.actor_user_id });
        if (r.created) started.push(target.name);
      } catch (err) {
        console.error(`[outreach] discovery for ${target.id} failed:`, err);
      }
    }
    out.discovery = started;
  }

  // 2. Send planning.
  const [ws, we] = [at(today, cfg.send_window.start, cfg.timezone), at(today, cfg.send_window.end, cfg.timezone)];
  if (cfg.send_days.includes(isoWeekday(today)) && now >= ws && now < we) {
    const campaigns = await getDb(env).select().from(schema.outreachCampaigns).where(eq(schema.outreachCampaigns.status, 'active'));
    const planned: Record<string, unknown> = {};
    for (const c of campaigns) {
      try {
        const r = await planDay(env, deps, cfg, c, cfg.actor_user_id);
        if (r.created) planned[c.name] = (r as any).planned ?? (r as any).skipped;
      } catch (err) {
        console.error(`[outreach] planning ${c.id} failed:`, err);
      }
    }
    out.planned = planned;
  }

  // 3. Report.
  if (now >= at(today, cfg.report_time, cfg.timezone)) {
    try {
      const r = await sendReport(env, deps, cfg, today);
      if (r.created) out.report = (r as any).headline;
    } catch (err) {
      console.error('[outreach] report failed:', err);
    }
  }

  // 4. Jobs.
  out.dispatched = await dispatchDueJobs(env, cfg, now);
  return out;
}

/**
 * Claims due jobs and runs each through a request back into this Worker, as the
 * configured actor. A separate invocation per job is the point: each gets the Free
 * plan's full CPU and subrequest allowance, and the route it lands on is gated on
 * `acquisition/emailer` like anything else the actor does.
 */
export async function dispatchDueJobs(env: Env, cfg: OutreachConfig, now: number): Promise<number> {
  const jobs = await claimDueJobs(env, now, cfg.concurrency);
  if (!jobs.length || !cfg.actor_user_id) return jobs.length;
  const origin = (env.WORKER_ORIGIN ?? '').replace(/\/+$/, '');
  await Promise.allSettled(jobs.map(async (job) => {
    const init: RequestInit = {
      method: 'POST',
      headers: { 'x-agent-actor': cfg.actor_user_id!, 'x-agent-secret': env.AGENT_INTERNAL_SECRET },
    };
    const url = `${origin}/api/acquisition/emailer/jobs/${job.id}/run`;
    const res = env.SELF ? await env.SELF.fetch(url, init) : await fetch(url, init);
    if (!res.ok) console.warn(`[outreach] job ${job.id} returned ${res.status}`);
  }));
  return jobs.length;
}

/** Runs one claimed job. Called by the job route; tests call it directly with fake deps. */
export async function runClaimedJob(env: Env, deps: Deps, jobId: string) {
  const db = getDb(env);
  const job = await db.query.outreachJobs.findFirst({ where: eq(schema.outreachJobs.id, jobId) });
  if (!job) return { error: 'no such job' };
  if (job.status !== 'running') return { skipped: `job is ${job.status}` };
  const cfg = await loadConfig(env);
  try {
    const payload = JSON.parse(job.payload);
    const result = job.kind === 'enrich' ? await enrichJob(env, deps, cfg, payload, job.runId)
      : job.kind === 'score' ? await scoreJob(env, deps, cfg, payload)
        : job.kind === 'send' ? await sendJob(env, deps, cfg, payload, job.runId)
          : { skipped: `unknown kind ${job.kind}` };
    await completeJob(env, job.id, (result as any)?.skipped ? 'skipped' : 'done', result);
    await settleRun(env, job.runId);
    return result;
  } catch (err) {
    await failOrRetry(env, job, err, deps.now());
    await settleRun(env, job.runId);
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
