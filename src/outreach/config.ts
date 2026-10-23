import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { generateId } from '../utils/id';
import { logAudit } from '../utils/audit';
import { isValidTimeZone } from '../time/clock';
import { PublicError } from '../utils/response';
import { describeGrants } from '../middleware/rbac';

/**
 * The AI emailer's settings: one typed, validated value per key.
 *
 * Everything the operator can tune lives here, edited in Acquisition → AI Emailer →
 * Settings, and nothing about the agent's behaviour is hard-coded except the safety
 * FLOORS below. Those are the settings that, mis-set, would get the sending domain
 * blacklisted or break the law — so they can be moved, but not past a line.
 */

/** No daily limit can exceed this. A constant, not a setting: Workers Free + Resend free tier. */
export const HARD_CEILING = 40;
/** Bounce-rate auto-pause cannot be set above this percentage. */
export const MAX_BOUNCE_PAUSE_PCT = 8;
/** First email plus follow-ups. */
export const MAX_EMAILS_PER_LEAD = 6;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time as HH:MM');
const emailList = z.array(z.string().trim().toLowerCase().email()).max(20);
const iso2 = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'a two-letter country code').transform((c) => (c === 'UK' ? 'GB' : c === 'EL' ? 'GR' : c));

/** Workers AI models offered per task. "Custom" ids are accepted and test-called on save by the route. */
export const MODEL_OPTIONS = {
  chat: ['@cf/openai/gpt-oss-120b', '@cf/openai/gpt-oss-20b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
  text: ['@cf/openai/gpt-oss-120b', '@cf/openai/gpt-oss-20b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fast'],
  embed: ['@cf/baai/bge-m3', '@cf/baai/bge-base-en-v1.5'],
} as const;

const modelId = z.string().regex(/^@cf\/[\w.-]+\/[\w.-]+$/, 'a Workers AI model id like @cf/openai/gpt-oss-120b');

export const CONFIG_SCHEMA = {
  enabled: z.boolean(),
  dry_run: z.boolean(),
  actor_user_id: z.string().min(1).nullable(),
  timezone: z.string().refine(isValidTimeZone, 'an IANA timezone such as Asia/Karachi'),

  sender_mailbox_id: z.string().min(1).nullable(),
  sender_name: z.string().trim().max(80).nullable(),
  signature: z.string().trim().max(500).nullable(),
  daily_limit: z.number().int().min(1).max(HARD_CEILING),
  followups_count_toward_limit: z.boolean(),
  daily_followup_limit: z.number().int().min(0).max(HARD_CEILING),
  followup_count: z.number().int().min(0).max(MAX_EMAILS_PER_LEAD - 1),
  followup_days: z.array(z.number().int().min(1).max(30)).max(MAX_EMAILS_PER_LEAD - 1),
  business_days_only: z.boolean(),
  send_days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  send_window: z.object({ start: time, end: time }),
  send_gap_minutes: z.object({ min: z.number().int().min(1).max(240), max: z.number().int().min(1).max(240) }),
  warmup: z.object({ enabled: z.boolean(), start: z.number().int().min(1).max(HARD_CEILING), step: z.number().int().min(0).max(20) }),
  transactional_reserve: z.number().int().min(0).max(90),
  postal_address: z.string().trim().max(300).nullable(),
  disclose_ai: z.boolean(),

  allowed_countries: z.array(iso2).max(60),
  discovery_timing: z.enum(['evening_before', 'same_morning']),
  discovery_time: time,
  min_confidence: z.number().int().min(0).max(100),
  min_fit: z.number().int().min(0).max(100),
  min_similarity: z.number().min(0).max(1),
  use_places: z.boolean(),
  use_search: z.boolean(),
  send_to_role_addresses: z.boolean(),
  send_to_likely_valid: z.boolean(),

  model_chat: modelId,
  model_extract: modelId,
  model_judge: modelId,
  model_write: modelId,
  model_classify: modelId,
  model_embed: modelId,
  neuron_budget: z.number().int().min(0).max(1_000_000),

  search_provider: z.enum(['tavily', 'brave', 'serper', 'none']),
  verifier: z.enum(['none', 'reoon', 'zerobounce']),
  places_daily_limit: z.number().int().min(0).max(1000),
  search_daily_limit: z.number().int().min(0).max(1000),
  verify_daily_limit: z.number().int().min(0).max(1000),
  extract_daily_limit: z.number().int().min(0).max(1000),
  concurrency: z.number().int().min(1).max(10),

  report_recipients: emailList,
  report_time: time,
  reply_alert_recipients: emailList,

  bounce_pause_pct: z.number().min(0.5).max(MAX_BOUNCE_PAUSE_PCT),
} as const;

export type ConfigKey = keyof typeof CONFIG_SCHEMA;
export type OutreachConfig = { [K in ConfigKey]: z.infer<(typeof CONFIG_SCHEMA)[K]> };

export const DEFAULTS: OutreachConfig = {
  enabled: false,
  dry_run: true,
  actor_user_id: null,
  timezone: 'Asia/Karachi',
  sender_mailbox_id: null,
  sender_name: null,
  signature: null,
  daily_limit: 15,
  followups_count_toward_limit: true,
  daily_followup_limit: 15,
  followup_count: 2,
  followup_days: [3, 7],
  business_days_only: true,
  send_days: [1, 2, 3, 4, 5],
  send_window: { start: '10:00', end: '16:00' },
  send_gap_minutes: { min: 8, max: 25 },
  warmup: { enabled: true, start: 3, step: 2 },
  transactional_reserve: 40,
  postal_address: null,
  disclose_ai: false,
  allowed_countries: [],
  discovery_timing: 'evening_before',
  discovery_time: '19:00',
  min_confidence: 70,
  min_fit: 60,
  min_similarity: 0.3,
  use_places: true,
  use_search: true,
  send_to_role_addresses: true,
  send_to_likely_valid: true,
  model_chat: '@cf/openai/gpt-oss-120b',
  model_extract: '@cf/openai/gpt-oss-20b',
  model_judge: '@cf/openai/gpt-oss-120b',
  model_write: '@cf/openai/gpt-oss-120b',
  model_classify: '@cf/openai/gpt-oss-20b',
  model_embed: '@cf/baai/bge-m3',
  neuron_budget: 6000,
  search_provider: 'tavily',
  verifier: 'none',
  places_daily_limit: 20,
  search_daily_limit: 30,
  verify_daily_limit: 20,
  extract_daily_limit: 20,
  concurrency: 5,
  report_recipients: [],
  report_time: '16:30',
  reply_alert_recipients: [],
  bounce_pause_pct: 3,
};

/** The settings in force: stored values over defaults. A stored value that no longer validates falls back, loudly. */
export async function loadConfig(env: Env): Promise<OutreachConfig> {
  const rows = await getDb(env).select().from(schema.outreachConfig);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const row of rows) {
    const key = row.key as ConfigKey;
    if (!(key in CONFIG_SCHEMA)) continue;
    try {
      const parsed = CONFIG_SCHEMA[key].safeParse(JSON.parse(row.value));
      if (parsed.success) out[key] = parsed.data;
      else console.warn(`[outreach] stored ${key} no longer validates; using the default`);
    } catch {
      console.warn(`[outreach] stored ${key} is not JSON; using the default`);
    }
  }
  return out as OutreachConfig;
}

/** Checks that span keys. Returns the first problem in words, or null. */
export function crossCheck(c: OutreachConfig): string | null {
  const [sh, sm] = c.send_window.start.split(':').map(Number);
  const [eh, em] = c.send_window.end.split(':').map(Number);
  if (eh * 60 + em <= sh * 60 + sm) return 'The send window must end after it starts.';
  if (c.send_gap_minutes.min > c.send_gap_minutes.max) return 'The minimum gap between sends cannot exceed the maximum.';
  if (c.followup_days.length < c.followup_count) {
    return `Give a number of days for each of the ${c.followup_count} follow-up(s).`;
  }
  if (!c.followups_count_toward_limit && c.daily_limit + c.daily_followup_limit > HARD_CEILING) {
    return `The daily limit plus the follow-up limit cannot exceed ${HARD_CEILING}.`;
  }
  return null;
}

/**
 * What a live send needs that is not a setting's own validity: an actor, a sender,
 * a postal address (it goes in every footer), and at least one allowed country.
 * Returned as a list so Settings can show every gap at once.
 */
export function liveSendBlockers(c: OutreachConfig): string[] {
  const out: string[] = [];
  if (!c.actor_user_id) out.push('Choose whose authority the emailer runs under.');
  if (!c.sender_mailbox_id) out.push('Choose a sender address.');
  if (!c.postal_address) out.push('Add the company postal address — it goes in every email footer.');
  if (c.allowed_countries.length === 0) out.push('Allow at least one country to email.');
  if (c.reply_alert_recipients.length === 0) out.push('Name at least one person to alert when someone replies.');
  return out;
}

/**
 * Saves a partial update. Every key is validated, then the whole result is
 * cross-checked, then each change is written with its history row. All or nothing:
 * a patch with one bad value saves none of it.
 */
export async function saveConfig(env: Env, userId: string, patch: Record<string, unknown>): Promise<OutreachConfig> {
  const current = await loadConfig(env);
  const next: Record<string, unknown> = { ...current };
  const changed: ConfigKey[] = [];

  for (const [key, value] of Object.entries(patch)) {
    if (!(key in CONFIG_SCHEMA)) throw new PublicError(`Unknown setting "${key}".`, 400);
    const parsed = CONFIG_SCHEMA[key as ConfigKey].safeParse(value);
    if (!parsed.success) {
      throw new PublicError(`${key}: ${parsed.error.issues[0]?.message ?? 'invalid value'}.`, 400);
    }
    if (JSON.stringify(parsed.data) !== JSON.stringify(current[key as ConfigKey])) {
      next[key] = parsed.data;
      changed.push(key as ConfigKey);
    }
  }

  const problem = crossCheck(next as OutreachConfig);
  if (problem) throw new PublicError(problem, 400);

  const db = getDb(env);
  if (changed.includes('sender_mailbox_id') && next.sender_mailbox_id) {
    const box = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, String(next.sender_mailbox_id)) });
    if (!box || !box.isActive) throw new PublicError('That sender mailbox does not exist or is switched off.', 400);
    // Acquisition must be able to read what the agent sends, under the address it went from.
    if (box.kind !== 'app' || box.appName !== 'acquisition') {
      throw new PublicError('The sender must be one of Acquisition\'s own mailboxes, so its mail shows in the Acquisition Email tab.', 400);
    }
  }
  if (changed.includes('actor_user_id') && next.actor_user_id) {
    const login = await db.query.usersLogins.findFirst({ where: eq(schema.usersLogins.id, String(next.actor_user_id)) });
    if (!login || login.isActive === false) throw new PublicError('That account does not exist or is deactivated.', 400);
    // Every background job runs through the API as this person, gated on emailer edit.
    // Without it each job would 403 quietly; refuse the setting instead.
    if (!login.isSuperadmin) {
      const grants = await describeGrants(env, login.id);
      const g = grants?.effective.find((x) => x.appName === 'acquisition' && x.feature === 'emailer');
      if (!g || !(g.canEdit || g.canDelete)) {
        throw new PublicError('That person does not hold acquisition / emailer (edit), which every background job needs. Grant it in HQ first.', 400);
      }
    }
  }

  const now = new Date();
  for (const key of changed) {
    const value = JSON.stringify(next[key]);
    const prior = await db.query.outreachConfig.findFirst({ where: eq(schema.outreachConfig.key, key) });
    await db.batch([
      db.insert(schema.outreachConfig)
        .values({ key, value, updatedBy: userId, updatedAt: now })
        .onConflictDoUpdate({ target: schema.outreachConfig.key, set: { value, updatedBy: userId, updatedAt: now } }),
      db.insert(schema.outreachConfigHistory).values({
        id: generateId('och'), key, oldValue: prior?.value ?? null, newValue: value, changedBy: userId, changedAt: now,
      }),
    ]);
  }
  if (changed.length) await logAudit(env, userId, 'UPDATE', 'outreach_config', changed.join(','), Object.fromEntries(changed.map((k) => [k, next[k]])));
  return next as OutreachConfig;
}

// ── Provider keys ───────────────────────────────────────────────────────────

export const PROVIDERS = ['tavily', 'brave', 'serper', 'google_places', 'reoon', 'zerobounce'] as const;
export type Provider = (typeof PROVIDERS)[number];

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

async function aesKey(env: Env): Promise<CryptoKey> {
  if (!env.OUTREACH_CONFIG_KEY) throw new PublicError('OUTREACH_CONFIG_KEY is not set, so provider keys cannot be stored.', 500);
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.OUTREACH_CONFIG_KEY));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Stores a key, encrypted. Write-only: nothing returns it. */
export async function setProviderKey(env: Env, userId: string, provider: Provider, secret: string): Promise<void> {
  const value = secret.trim();
  if (value.length < 8 || value.length > 500) throw new PublicError('That does not look like an API key.', 400);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), new TextEncoder().encode(value)));
  const row = { ciphertext: b64(ct), iv: b64(iv), last4: value.slice(-4), setBy: userId, setAt: new Date() };
  await getDb(env).insert(schema.outreachSecrets).values({ provider, ...row })
    .onConflictDoUpdate({ target: schema.outreachSecrets.provider, set: row });
  await logAudit(env, userId, 'UPDATE', 'outreach_secrets', provider, { last4: row.last4 });
}

export async function clearProviderKey(env: Env, userId: string, provider: Provider): Promise<void> {
  await getDb(env).delete(schema.outreachSecrets).where(eq(schema.outreachSecrets.provider, provider));
  await logAudit(env, userId, 'DELETE', 'outreach_secrets', provider);
}

/** Worker secrets set before Settings existed; a key saved in Settings wins over these. */
function envFallback(env: Env, provider: Provider): string | undefined {
  if (provider === 'tavily') return env.TAVILY_API_KEY || undefined;
  if (provider === 'google_places') return env.GOOGLE_PLACES_API_KEY || undefined;
  return undefined;
}

export async function getProviderKey(env: Env, provider: Provider): Promise<string | null> {
  const row = await getDb(env).query.outreachSecrets.findFirst({ where: eq(schema.outreachSecrets.provider, provider) });
  if (row) {
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(row.iv) }, await aesKey(env), unb64(row.ciphertext));
      return new TextDecoder().decode(pt);
    } catch (err) {
      console.error(`[outreach] could not decrypt the ${provider} key (was OUTREACH_CONFIG_KEY changed?)`, err);
    }
  }
  return envFallback(env, provider) ?? null;
}

/** What Settings may show about each key: set or not, the last four, who and when. Never the key. */
export async function providerKeyStatus(env: Env) {
  const rows = await getDb(env).select({
    provider: schema.outreachSecrets.provider, last4: schema.outreachSecrets.last4,
    setBy: schema.outreachSecrets.setBy, setAt: schema.outreachSecrets.setAt,
  }).from(schema.outreachSecrets);
  return PROVIDERS.map((p) => {
    const row = rows.find((r) => r.provider === p);
    if (row) return { provider: p, set: true, source: 'settings' as const, last4: row.last4, setBy: row.setBy, setAt: row.setAt };
    const fb = envFallback(env, p);
    return fb
      ? { provider: p, set: true, source: 'worker_secret' as const, last4: fb.slice(-4), setBy: null, setAt: null }
      : { provider: p, set: false, source: null, last4: null, setBy: null, setAt: null };
  });
}
