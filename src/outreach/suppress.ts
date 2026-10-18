import { and, eq, inArray } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { generateId } from '../utils/id';

/**
 * Opt-outs, and the links that create them.
 *
 * A suppression is keyed on the ADDRESS (or a whole '@domain'), not on the lead, so
 * it outlives deleting the lead, ending the campaign and re-importing the list. Every
 * send re-checks it immediately before going out.
 *
 * The unsubscribe link carries `<contactId>.<HMAC>` under OUTREACH_UNSUB_SECRET. That
 * signature is the entire authorization of /api/public/unsubscribe — the second
 * unauthenticated write in the system after the Resend webhook, and for the same
 * kind of reason: the law requires it to work without signing in.
 */

export async function isSuppressed(env: Env, email: string | null | undefined): Promise<string | null> {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  const rows = await getDb(env).select().from(schema.outreachSuppressions)
    .where(inArray(schema.outreachSuppressions.value, [e, `@${e.split('@')[1]}`]));
  return rows[0]?.reason ?? null;
}

export async function suppress(env: Env, value: string, reason: string, source?: string) {
  await getDb(env).insert(schema.outreachSuppressions)
    .values({ value: value.trim().toLowerCase(), reason, source: source ?? null, createdAt: new Date() })
    .onConflictDoNothing();
}

/** Skips every send still planned for a lead. */
export async function cancelPlannedSends(env: Env, contactId: string, reason: string) {
  const db = getDb(env);
  await db.update(schema.outreachSends).set({ status: 'skipped', skipReason: reason, updatedAt: new Date() })
    .where(and(eq(schema.outreachSends.contactId, contactId), eq(schema.outreachSends.status, 'planned')));
}

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(env: Env, data: string): Promise<string> {
  if (!env.OUTREACH_UNSUB_SECRET) throw new Error('OUTREACH_UNSUB_SECRET is not set; unsubscribe links cannot be signed.');
  const key = await crypto.subtle.importKey('raw', enc.encode(env.OUTREACH_UNSUB_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(`unsubscribe:${data}`)));
}

export async function unsubscribeToken(env: Env, contactId: string): Promise<string> {
  return `${contactId}.${await hmac(env, contactId)}`;
}

/** The contact id the token names, or null if it was not signed by us. Constant-time compare. */
export async function verifyUnsubscribeToken(env: Env, token: string): Promise<string | null> {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const contactId = token.slice(0, dot);
  const given = token.slice(dot + 1);
  let expected: string;
  try { expected = await hmac(env, contactId); } catch { return null; }
  if (given.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? contactId : null;
}

export function unsubscribeUrl(env: Env, token: string): string {
  return `${(env.WORKER_ORIGIN ?? '').replace(/\/+$/, '')}/api/public/unsubscribe/${token}`;
}

/** Records an opt-out for a lead: suppression, status, and no further sends. Idempotent. */
export async function applyUnsubscribe(env: Env, contactId: string, source: string): Promise<boolean> {
  const db = getDb(env);
  const lead = await db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, contactId) });
  if (!lead) return false;
  const now = new Date();
  if (lead.email) await suppress(env, lead.email, 'unsubscribed', source);
  await db.update(schema.contactsLeads).set({
    outreachStatus: 'unsubscribed', doNotContact: true, nextFollowupAt: null, updatedAt: now,
  }).where(eq(schema.contactsLeads.id, contactId));
  await cancelPlannedSends(env, contactId, 'unsubscribed');
  await db.insert(schema.leadsActivity).values({
    id: generateId('act'), contactId, activityType: 'unsubscribed', notes: `Opted out (${source}).`,
    automationTrigger: true, timestamp: now, createdAt: now,
  });
  return true;
}
