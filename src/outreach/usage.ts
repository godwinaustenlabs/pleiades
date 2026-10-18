import { and, eq, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { generateId } from '../utils/id';
import type { OutreachConfig } from './config';

/**
 * The ledger every budget is counted from: neurons, searches, Places calls,
 * verifications, page extractions — one row per spend.
 *
 * Rows, not counters, for the same reason as the email caps: a counter can drift
 * from what happened, a sum of what happened cannot. Days are UTC, because that is
 * when Workers AI's free allowance and the providers' daily windows reset.
 */

export type UsageKind = 'neurons' | 'search' | 'places' | 'verify' | 'extract';

/** Thrown when a budget is spent. A job that hits it waits for tomorrow rather than failing. */
export class BudgetExhausted extends Error {
  constructor(readonly kind: UsageKind, readonly limit: number) {
    super(`The daily ${kind} budget (${limit}) is spent. It resets at 00:00 UTC.`);
    this.name = 'BudgetExhausted';
  }
}

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function usedToday(env: Env, kind: UsageKind, now: number): Promise<number> {
  const [row] = await getDb(env)
    .select({ n: sql<number>`coalesce(sum(${schema.outreachUsage.amount}), 0)` })
    .from(schema.outreachUsage)
    .where(and(eq(schema.outreachUsage.day, utcDay(now)), eq(schema.outreachUsage.kind, kind)));
  return Number(row?.n ?? 0);
}

export async function recordUsage(env: Env, kind: UsageKind, amount: number, now: number, provider?: string, ref?: string) {
  if (!(amount > 0)) return;
  await getDb(env).insert(schema.outreachUsage).values({
    id: generateId('ou'), day: utcDay(now), kind, provider: provider ?? null, amount, ref: ref ?? null, createdAt: new Date(now),
  });
}

export function limitFor(cfg: OutreachConfig, kind: UsageKind): number {
  switch (kind) {
    case 'neurons': return cfg.neuron_budget;
    case 'search': return cfg.search_daily_limit;
    case 'places': return cfg.places_daily_limit;
    case 'verify': return cfg.verify_daily_limit;
    case 'extract': return cfg.extract_daily_limit;
  }
}

/** Refuses before spending, so a budget is never overshot by more than one call. */
export async function assertBudget(env: Env, cfg: OutreachConfig, kind: UsageKind, now: number, cost = 1) {
  const limit = limitFor(cfg, kind);
  if ((await usedToday(env, kind, now)) + cost > limit) throw new BudgetExhausted(kind, limit);
}

/**
 * Neurons per million tokens, from Workers AI's published prices
 * ($0.011 per 1,000 neurons). Approximate by design — the gateway's own logs are
 * the exact record; this only has to stop the emailer eating the allowance the
 * accountant, the Slack agent and dictation share.
 */
const PRICE_PER_M: Record<string, [number, number]> = {
  '@cf/openai/gpt-oss-120b': [0.35, 0.75],
  '@cf/openai/gpt-oss-20b': [0.2, 0.3],
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': [0.29, 2.25],
  '@cf/meta/llama-3.1-8b-instruct-fast': [0.045, 0.384],
  '@cf/baai/bge-m3': [0.012, 0],
  '@cf/baai/bge-base-en-v1.5': [0.067, 0],
};

export function estimateNeurons(model: string, inputTokens: number, outputTokens: number): number {
  const [pin, pout] = PRICE_PER_M[model] ?? [0.35, 0.75];
  const dollars = (inputTokens * pin + outputTokens * pout) / 1_000_000;
  return Math.ceil((dollars / 0.011) * 1000);
}
