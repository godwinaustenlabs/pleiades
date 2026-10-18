import { and, eq, inArray, lte, or, sql, lt } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { generateId } from '../utils/id';
import { BudgetExhausted } from './usage';

/**
 * The emailer's background work: runs, and the jobs inside them.
 *
 * Not Cloudflare Workflows (docs/adr/0011): a job is a row before it is an attempt,
 * the 5-minute cron claims due rows with a lease, and each claimed job is run in its
 * OWN invocation (a request back into this Worker through `SELF`) so it gets the Free
 * plan's full 10 ms of CPU and 50 subrequests to itself. The same discipline as the
 * email outbox: a conditional claim, a lease that expires if the Worker is evicted,
 * bounded retries, and an idempotency key that is UNIQUE in the database.
 */

export const LEASE_MS = 5 * 60_000;
export const MAX_JOB_ATTEMPTS = 3;

export type RunKind = 'discover' | 'send' | 'report';
export type JobKind = 'enrich' | 'score' | 'send';

/** Starts a run, or returns the one already started under the same key. */
export async function startRun(env: Env, r: {
  kind: RunKind; runKey: string; targetId?: string | null; campaignId?: string | null; startedBy?: string | null; now: number;
}): Promise<{ run: typeof schema.outreachRuns.$inferSelect; created: boolean }> {
  const db = getDb(env);
  const id = generateId('orun');
  await db.insert(schema.outreachRuns).values({
    id, kind: r.kind, runKey: r.runKey, targetId: r.targetId ?? null, campaignId: r.campaignId ?? null,
    status: 'running', startedBy: r.startedBy ?? null, startedAt: new Date(r.now),
  }).onConflictDoNothing();
  const run = (await db.query.outreachRuns.findFirst({ where: eq(schema.outreachRuns.runKey, r.runKey) }))!;
  return { run, created: run.id === id };
}

export async function finishRun(env: Env, runId: string, status: 'done' | 'failed' | 'skipped', stats: Record<string, unknown>, error?: string) {
  await getDb(env).update(schema.outreachRuns)
    .set({ status, stats: JSON.stringify(stats), error: error ?? null, finishedAt: new Date() })
    .where(eq(schema.outreachRuns.id, runId));
}

/** Merges counters into a run's stats. */
export async function bumpRunStats(env: Env, runId: string, add: Record<string, number>) {
  const db = getDb(env);
  const run = await db.query.outreachRuns.findFirst({ where: eq(schema.outreachRuns.id, runId) });
  if (!run) return;
  const stats = run.stats ? JSON.parse(run.stats) : {};
  for (const [k, v] of Object.entries(add)) stats[k] = (Number(stats[k]) || 0) + v;
  await db.update(schema.outreachRuns).set({ stats: JSON.stringify(stats) }).where(eq(schema.outreachRuns.id, runId));
}

/** Queues a job. A repeated key is a no-op — that is the exactly-once guarantee. */
export async function addJob(env: Env, j: { runId: string | null; kind: JobKind; payload: unknown; key: string; at: number }): Promise<boolean> {
  const res = await getDb(env).insert(schema.outreachJobs).values({
    id: generateId('ojob'), runId: j.runId, kind: j.kind, payload: JSON.stringify(j.payload), idempotencyKey: j.key,
    status: 'queued', attempts: 0, nextAttemptAt: new Date(j.at), createdAt: new Date(j.at), updatedAt: new Date(j.at),
  }).onConflictDoNothing();
  return (res.meta?.changes ?? 0) > 0;
}

/**
 * Claims up to `limit` due jobs. Due means queued and past `next_attempt_at`, or
 * running with an expired lease (the Worker that held it was evicted). Each claim
 * is a conditional UPDATE that only one claimant can win.
 */
export async function claimDueJobs(env: Env, now: number, limit: number) {
  const db = getDb(env);
  const candidates = await db.select().from(schema.outreachJobs).where(or(
    and(eq(schema.outreachJobs.status, 'queued'), lte(schema.outreachJobs.nextAttemptAt, new Date(now))),
    and(eq(schema.outreachJobs.status, 'running'), lt(schema.outreachJobs.leaseUntil, new Date(now))),
  )).orderBy(schema.outreachJobs.nextAttemptAt).limit(limit * 3);

  const claimed: (typeof candidates)[number][] = [];
  for (const job of candidates) {
    if (claimed.length >= limit) break;
    const res = await db.update(schema.outreachJobs)
      .set({ status: 'running', leaseUntil: new Date(now + LEASE_MS), attempts: sql`${schema.outreachJobs.attempts} + 1`, updatedAt: new Date(now) })
      .where(and(
        eq(schema.outreachJobs.id, job.id),
        or(
          eq(schema.outreachJobs.status, 'queued'),
          and(eq(schema.outreachJobs.status, 'running'), lt(schema.outreachJobs.leaseUntil, new Date(now))),
        ),
      ));
    if ((res.meta?.changes ?? 0) === 1) claimed.push({ ...job, status: 'running', attempts: job.attempts + 1 });
  }
  return claimed;
}

export async function completeJob(env: Env, jobId: string, status: 'done' | 'skipped', result?: unknown) {
  await getDb(env).update(schema.outreachJobs)
    .set({ status, result: result === undefined ? null : JSON.stringify(result), leaseUntil: null, error: null, updatedAt: new Date() })
    .where(eq(schema.outreachJobs.id, jobId));
}

/**
 * After a throw. A spent budget waits for the next UTC day and does not use up an
 * attempt; anything else retries with backoff until MAX_JOB_ATTEMPTS, then fails
 * with the error kept — a job that failed must say why.
 */
export async function failOrRetry(env: Env, job: { id: string; attempts: number }, err: unknown, now: number) {
  const db = getDb(env);
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof BudgetExhausted) {
    const tomorrow = new Date(now);
    tomorrow.setUTCHours(24, 5, 0, 0);
    await db.update(schema.outreachJobs).set({
      status: 'queued', attempts: Math.max(0, job.attempts - 1), nextAttemptAt: tomorrow, leaseUntil: null, error: message, updatedAt: new Date(now),
    }).where(eq(schema.outreachJobs.id, job.id));
    return;
  }
  const terminal = job.attempts >= MAX_JOB_ATTEMPTS;
  await db.update(schema.outreachJobs).set({
    status: terminal ? 'failed' : 'queued',
    nextAttemptAt: new Date(now + 60_000 * 4 ** job.attempts),
    leaseUntil: null, error: message.slice(0, 1000), updatedAt: new Date(now),
  }).where(eq(schema.outreachJobs.id, job.id));
}

/** Closes a run once none of its jobs is still queued or running. */
export async function settleRun(env: Env, runId: string | null) {
  if (!runId) return;
  const db = getDb(env);
  const open = await db.select({ n: sql<number>`count(*)` }).from(schema.outreachJobs)
    .where(and(eq(schema.outreachJobs.runId, runId), inArray(schema.outreachJobs.status, ['queued', 'running'])));
  if (Number(open[0]?.n ?? 0) > 0) return;
  const counts = await db.select({ kind: schema.outreachJobs.kind, status: schema.outreachJobs.status, n: sql<number>`count(*)` })
    .from(schema.outreachJobs).where(eq(schema.outreachJobs.runId, runId))
    .groupBy(schema.outreachJobs.kind, schema.outreachJobs.status);
  const run = await db.query.outreachRuns.findFirst({ where: eq(schema.outreachRuns.id, runId) });
  if (!run || run.status !== 'running') return;
  const stats = run.stats ? JSON.parse(run.stats) : {};
  stats.jobs = Object.fromEntries(counts.map((c) => [`${c.kind}_${c.status}`, Number(c.n)]));
  await finishRun(env, runId, 'done', stats);
}
