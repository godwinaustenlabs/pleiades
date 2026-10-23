import { eq, sql } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import { generateId } from '../utils/id';
import { chunk } from '../utils/batch';
import { PublicError } from '../utils/response';

/**
 * Importing a spreadsheet into a lead group.
 *
 * The browser reads the file (CSV, XLSX/XLS, ODS, Apple Numbers — SheetJS, in
 * `apps/web/src/lib/leadImport.ts`) and proposes which column is which; the person
 * confirms or changes that; then the rows arrive here in batches, already split into
 * built-in values (`core`) and the group's own columns (`custom`). Reading the file
 * here would not fit: unzipping and parsing a workbook is real CPU, and the Free plan
 * gives a request 10ms of it.
 *
 * What the server does not take on trust:
 *
 *  - **Which columns a row may write.** `core` keys are checked against
 *    IMPORTABLE_LEAD_FIELDS — an allowlist, never a spread — so a file cannot set
 *    outreach state, a fit score, the AI emailer's target or a do-not-contact flag
 *    by naming a column after it. `test/lead-import.test.ts` pins the client's
 *    catalogue to this list.
 *  - **Custom keys** must be declared fields of the group (existing or added by this
 *    request), and both the number of fields and the size of a value are bounded.
 *  - **Duplicates.** One lead per address, the same rule as every other write: a row
 *    whose email is already a lead never creates a second one. It fills that lead's
 *    BLANK fields and leaves everything somebody already set alone; it moves to this
 *    group only when the person asked for that.
 */

export const IMPORTABLE_LEAD_FIELDS = [
  'fullName', 'firstName', 'lastName', 'jobTitle', 'companyName', 'email', 'phone', 'phoneSecondary',
  'whatsapp', 'website', 'linkedinUrl', 'industry', 'companySize', 'address', 'city', 'country',
  'timezone', 'leadSource', 'pipelineStage', 'contactOwner', 'leadScore', 'googleRating',
  'googleReviewCount', 'googleMapsUrl', 'notes',
] as const;
export type ImportableField = (typeof IMPORTABLE_LEAD_FIELDS)[number];

const NUMERIC: Partial<Record<ImportableField, 'int' | 'real'>> = {
  leadScore: 'int', googleRating: 'real', googleReviewCount: 'int',
};

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'url', 'email', 'phone'] as const;
export interface GroupField { key: string; label: string; type: (typeof CUSTOM_FIELD_TYPES)[number] }

export const MAX_GROUP_FIELDS = 80;
export const MAX_IMPORT_ROWS = 100;
const MAX_VALUE = 2000;
const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function parseGroupFields(raw: string | null | undefined): GroupField[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((f) => f && typeof f.key === 'string' && KEY_RE.test(f.key)) : [];
  } catch { return []; }
}

export function parseCustomValues(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/** The group's fields with `incoming` added after them; an existing key keeps its definition. */
export function mergeFields(existing: GroupField[], incoming: unknown): { fields: GroupField[]; added: number } {
  if (incoming !== undefined && !Array.isArray(incoming)) throw new PublicError('fields must be a list.', 400);
  const out = [...existing];
  const have = new Set(existing.map((f) => f.key));
  let added = 0;
  for (const f of (incoming ?? []) as any[]) {
    const key = String(f?.key ?? '');
    if (!KEY_RE.test(key)) throw new PublicError(`"${key}" is not a valid field key (lower case, digits and _).`, 400);
    if (have.has(key)) continue;
    if ((IMPORTABLE_LEAD_FIELDS as readonly string[]).includes(key)) throw new PublicError(`"${key}" is a built-in field.`, 400);
    const type = (CUSTOM_FIELD_TYPES as readonly string[]).includes(f?.type) ? f.type : 'text';
    const label = String(f?.label ?? key).replace(/\s+/g, ' ').trim().slice(0, 80) || key;
    out.push({ key, label, type });
    have.add(key);
    added++;
  }
  if (out.length > MAX_GROUP_FIELDS) throw new PublicError(`A group can have at most ${MAX_GROUP_FIELDS} custom fields.`, 400);
  return { fields: out, added };
}

const clean = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\u0000/g, '').trim();
  return s ? s.slice(0, MAX_VALUE) : null;
};

/** Hostname without www, or null. */
export function domainOf(website: string | null): string | null {
  if (!website) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    return u.hostname.replace(/^www\./i, '').toLowerCase() || null;
  } catch { return null; }
}

export interface CleanRow {
  core: Partial<Record<ImportableField, string | number | null>>;
  custom: Record<string, string>;
  /** Present in the file but not an address. Kept out of `email`, never silently lost. */
  badEmail: string | null;
}

/** One row, reduced to allowed keys and clean values. */
export function cleanRow(row: any, fieldKeys: Set<string>): CleanRow {
  const core: CleanRow['core'] = {};
  for (const [k, v] of Object.entries(row?.core ?? {})) {
    if (!(IMPORTABLE_LEAD_FIELDS as readonly string[]).includes(k)) throw new PublicError(`"${k}" is not a field an import can set.`, 400);
    const key = k as ImportableField;
    const s = clean(v);
    if (s === null) continue;
    const num = NUMERIC[key];
    if (num) {
      const n = Number(s.replace(/,/g, ''));
      if (Number.isFinite(n)) core[key] = num === 'int' ? Math.round(n) : n;
      continue;
    }
    core[key] = s;
  }
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(row?.custom ?? {})) {
    if (!fieldKeys.has(k)) throw new PublicError(`"${k}" is not a field of this group.`, 400);
    const s = clean(v);
    if (s !== null) custom[k] = s;
  }
  let badEmail: string | null = null;
  if (typeof core.email === 'string') {
    // "Name <a@b.co>" and "mailto:" are common in exports.
    const m = core.email.match(/[^\s<>"'(),;:]+@[^\s<>"'(),;]+/);
    const e = m ? m[0].replace(/^mailto:/i, '').toLowerCase().replace(/\.$/, '') : '';
    if (EMAIL_RE.test(e)) core.email = e;
    else { badEmail = core.email; delete core.email; }
  }
  return { core, custom, badEmail };
}

/** NOT NULL, so something: the person, the business, or the address — in that order. */
export function nameFor(core: CleanRow['core']): string {
  const s = (k: ImportableField) => (typeof core[k] === 'string' ? (core[k] as string) : '');
  return s('fullName') || [s('firstName'), s('lastName')].filter(Boolean).join(' ')
    || s('companyName') || s('email') || s('phone') || 'Unnamed lead';
}

export interface ImportResult {
  created: number; updated: number; moved: number; skipped: number;
  invalidEmails: number; fieldsAdded: number; fields: GroupField[];
}

/**
 * One batch of rows into `groupId`. `onDuplicate`: `fill` completes an existing
 * lead's blanks (default), `skip` leaves it alone. `moveExisting` also refiles it here.
 */
export async function importIntoGroup(
  env: Env, groupId: string,
  body: { fields?: unknown; rows?: unknown; onDuplicate?: unknown; moveExisting?: unknown },
): Promise<ImportResult> {
  const db = getDb(env);
  const group = await db.query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, groupId) });
  if (!group) throw new PublicError('That lead group does not exist.', 404);
  if (!Array.isArray(body.rows)) throw new PublicError('rows must be a list.', 400);
  if (body.rows.length > MAX_IMPORT_ROWS) throw new PublicError(`Send at most ${MAX_IMPORT_ROWS} rows at a time.`, 400);
  const onDuplicate = body.onDuplicate === 'skip' ? 'skip' : 'fill';
  const moveExisting = body.moveExisting === true;

  const { fields, added } = mergeFields(parseGroupFields(group.fields), body.fields);
  const keys = new Set(fields.map((f) => f.key));

  // Rows of this batch, merged by email so one address is one lead even within a file.
  const result: ImportResult = { created: 0, updated: 0, moved: 0, skipped: 0, invalidEmails: 0, fieldsAdded: added, fields };
  const byEmail = new Map<string, CleanRow>();
  const noEmail: CleanRow[] = [];
  for (const raw of body.rows) {
    const r = cleanRow(raw, keys);
    if (r.badEmail) result.invalidEmails++;
    if (Object.keys(r.core).length === 0 && Object.keys(r.custom).length === 0) { result.skipped++; continue; }
    const email = typeof r.core.email === 'string' ? r.core.email : null;
    if (!email) { noEmail.push(r); continue; }
    const prev = byEmail.get(email);
    if (!prev) { byEmail.set(email, r); continue; }
    // A repeat inside the file fills the first one's blanks.
    for (const [k, v] of Object.entries(r.core)) if (prev.core[k as ImportableField] == null) prev.core[k as ImportableField] = v;
    for (const [k, v] of Object.entries(r.custom)) if (!(k in prev.custom)) prev.custom[k] = v;
    result.skipped++;
  }

  // Which addresses are already leads. Emails are stored lower-cased; the unique index is on lower(email).
  const existing = new Map<string, typeof schema.contactsLeads.$inferSelect>();
  for (const part of chunk([...byEmail.keys()], 80)) {
    const found = await db.select().from(schema.contactsLeads)
      .where(sql`lower(${schema.contactsLeads.email}) in (${sql.join(part.map((e) => sql`${e}`), sql`, `)})`);
    for (const l of found) if (l.email) existing.set(l.email.toLowerCase(), l);
  }

  const now = new Date();
  const writes: any[] = [];
  const insert = (r: CleanRow) => {
    const core = { ...r.core } as Record<string, unknown>;
    if (!core.domain && typeof core.website === 'string') core.domain = domainOf(core.website);
    writes.push(db.insert(schema.contactsLeads).values({
      ...core,
      id: generateId('lead'),
      fullName: nameFor(r.core),
      email: (r.core.email as string | undefined) ?? null,
      groupId,
      leadSource: (r.core.leadSource as string | undefined) ?? 'import',
      sourceType: 'import',
      customFields: Object.keys(r.custom).length ? JSON.stringify(r.custom) : null,
      createdAt: now, updatedAt: now,
    } as typeof schema.contactsLeads.$inferInsert));
    result.created++;
  };

  for (const [email, r] of byEmail) {
    const lead = existing.get(email);
    if (!lead) { insert(r); continue; }
    if (onDuplicate === 'skip' && !moveExisting) { result.skipped++; continue; }
    const patch: Record<string, unknown> = {};
    if (onDuplicate === 'fill') {
      // Blanks only: whatever somebody already set on this lead stays.
      for (const [k, v] of Object.entries(r.core)) {
        const cur = (lead as Record<string, unknown>)[k];
        if (k !== 'email' && (cur === null || cur === undefined || cur === '')) patch[k] = v;
      }
      const cur = parseCustomValues(lead.customFields);
      const merged = { ...r.custom, ...cur };
      if (Object.keys(merged).length !== Object.keys(cur).length) patch.customFields = JSON.stringify(merged);
      if (!lead.domain && !patch.domain && typeof (patch.website ?? lead.website) === 'string') {
        const d = domainOf(String(patch.website ?? lead.website));
        if (d) patch.domain = d;
      }
    }
    if (moveExisting && lead.groupId !== groupId) { patch.groupId = groupId; result.moved++; }
    if (Object.keys(patch).length === 0) { result.skipped++; continue; }
    writes.push(db.update(schema.contactsLeads).set({ ...patch, updatedAt: now }).where(eq(schema.contactsLeads.id, lead.id)));
    result.updated++;
  }
  for (const r of noEmail) insert(r);

  if (added) writes.unshift(db.update(schema.leadGroups).set({ fields: JSON.stringify(fields), updatedAt: now }).where(eq(schema.leadGroups.id, groupId)));
  // One batch: the batch's rows and the group's new fields land together or not at all.
  if (writes.length) await db.batch(writes as [any, ...any[]]);
  return result;
}

/**
 * `cf_<key>` entries on a hand-edited lead (the lead form shows a group's fields
 * under those names), folded into `custom_fields`. Only the lead's group's fields;
 * a blank value removes the entry. Mutates `body`, removing the `cf_` keys.
 */
export async function foldCustomFieldEdits(
  env: Env, body: Record<string, unknown>, groupId: string | null | undefined, current: string | null | undefined,
): Promise<void> {
  const entries = Object.keys(body).filter((k) => k.startsWith('cf_'));
  if (entries.length === 0) return;
  const group = groupId ? await getDb(env).query.leadGroups.findFirst({ where: eq(schema.leadGroups.id, groupId), columns: { fields: true } }) : null;
  const keys = new Set(parseGroupFields(group?.fields).map((f) => f.key));
  const values = parseCustomValues(current);
  for (const k of entries) {
    const key = k.slice(3);
    const v = clean(body[k]);
    delete body[k];
    if (!keys.has(key)) continue;
    if (v === null) delete values[key]; else values[key] = v;
  }
  body.customFields = Object.keys(values).length ? JSON.stringify(values) : null;
}
