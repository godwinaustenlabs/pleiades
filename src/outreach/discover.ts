import { inArray, isNotNull } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { searchPlaces, webSearch } from './providers';
import { normalizeCountry, ownWebsite, siteDomain } from './validate';
import { addJob, finishRun, settleRun, startRun } from './jobs';
import { BudgetExhausted } from './usage';
import { chunk } from '../utils/batch';
import { rubricSourceHash } from './fit';

/**
 * Phase 1: find businesses for a target.
 *
 * Queries are built in code from the target (niche × each location). Google Maps
 * gives businesses with a website, phone and rating; web search finds the ones Maps
 * does not. Everything is de-duplicated BEFORE any money is spent on reading a site:
 * against existing leads (by domain and Maps place id), suppressions, the target's
 * excluded domains and keywords, and the company's own clients. Each survivor becomes
 * one `enrich` job.
 */

export interface Candidate {
  name: string;
  website: string | null;
  domain: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  placeId: string | null;
  rating: number | null;
  reviews: number | null;
  mapsUrl: string | null;
  source: 'places' | 'search';
  snippet: string | null;
}

/** Sites that list businesses rather than being one. A result on these is not a lead. */
const DIRECTORY_HOSTS = /(^|\.)(facebook|instagram|linkedin|twitter|x|youtube|tiktok|pinterest|yelp|tripadvisor|google|maps\.google|wikipedia|yellowpages|justdial|olx|zameen|daraz|marham|oladoc|sehat|amazon|indeed|glassdoor|crunchbase|clutch|bing|reddit|quora|medium)\.[a-z.]+$/i;

export type TargetRow = typeof schema.outreachTargets.$inferSelect;

export const parseList = (json: string | null | undefined): string[] => {
  try { const v = JSON.parse(json ?? '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};
export const parseLocations = (json: string): { city: string; country: string }[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((l) => l && l.city).map((l) => ({ city: String(l.city), country: normalizeCountry(String(l.country ?? '')) ?? '' })) : [];
  } catch { return []; }
};

/** A rubric runs only once a person has approved the version compiled from the current notes. */
export async function rubricReady(t: TargetRow): Promise<string | null> {
  if (!t.rubric || !t.rubricHash) return 'Its rubric has not been compiled from the notes yet.';
  if (t.rubricHash !== (await rubricSourceHash(t.niche, t.notes))) return 'The niche or notes changed since the rubric was compiled. Recompile and approve it.';
  if (t.rubricApprovedHash !== t.rubricHash) return 'Its rubric is waiting for approval.';
  return null;
}

export async function runDiscovery(env: Env, deps: Deps, cfg: OutreachConfig, opts: {
  target: TargetRow; date: string; dayNotes?: string | null; startedBy?: string | null; force?: boolean;
}) {
  const { target } = opts;
  const { run, created } = await startRun(env, {
    kind: 'discover', runKey: `discover:${target.id}:${opts.date}${opts.force ? `:${deps.now()}` : ''}`,
    targetId: target.id, startedBy: opts.startedBy ?? null, now: deps.now(),
  });
  if (!created) return { run, created };

  const notReady = await rubricReady(target);
  if (notReady) {
    await finishRun(env, run.id, 'skipped', { reason: notReady }, notReady);
    return { run, created, skipped: notReady };
  }

  const locations = parseLocations(target.locations);
  const excludeDomains = new Set(parseList(target.excludeDomains).map((d) => d.toLowerCase().replace(/^www\./, '')));
  const excludeWords = parseList(target.excludeKeywords).map((w) => w.toLowerCase()).filter(Boolean);
  const hint = opts.dayNotes?.trim() ? ` ${opts.dayNotes.trim().slice(0, 60)}` : '';
  const found = new Map<string, Candidate>();
  const stats: Record<string, number | string> = { places_calls: 0, search_calls: 0 };
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const add = (c: Candidate) => {
    const key = c.domain ?? (c.placeId ? `place:${c.placeId}` : null);
    if (key && !found.has(key)) found.set(key, c);
  };

  try {
    for (const loc of locations) {
      if (found.size >= target.discoverCount) break;
      if (cfg.use_places) {
        stats.places_calls = Number(stats.places_calls) + 1;
        for (const p of await searchPlaces(env, deps, cfg, `${target.niche}${hint} in ${loc.city}${loc.country ? `, ${loc.country}` : ''}`)) {
          const site = ownWebsite(p.website);
          if (target.requireWebsite && !site) { skip(p.website ? 'only a social or directory page' : 'no website'); continue; }
          if (target.minRating != null && (p.rating ?? 0) < target.minRating) { skip('rating below minimum'); continue; }
          if (target.minReviews != null && (p.reviews ?? 0) < target.minReviews) { skip('too few reviews'); continue; }
          add({
            name: p.name, website: site, domain: siteDomain(site), phone: p.phone, address: p.address,
            city: p.city ?? loc.city, country: normalizeCountry(p.country) ?? (loc.country || null), placeId: p.placeId,
            rating: p.rating, reviews: p.reviews, mapsUrl: p.mapsUrl, source: 'places', snippet: null,
          });
        }
      }
      if (cfg.use_search && found.size < target.discoverCount) {
        stats.search_calls = Number(stats.search_calls) + 1;
        for (const r of await webSearch(env, deps, cfg, `${target.niche}${hint} ${loc.city} contact email`)) {
          const domain = siteDomain(r.url);
          if (!domain || DIRECTORY_HOSTS.test(domain)) { skip('directory or social site'); continue; }
          add({
            name: r.title.split(/[|–—-]/)[0].trim().slice(0, 120) || domain, website: new URL(r.url).origin, domain,
            phone: null, address: null, city: loc.city, country: loc.country || null, placeId: null,
            rating: null, reviews: null, mapsUrl: null, source: 'search', snippet: r.snippet.slice(0, 400),
          });
        }
      }
    }
  } catch (err) {
    if (!(err instanceof BudgetExhausted)) throw err;
    stats.stopped = err.message; // keep what was found; the report says which budget
  }

  // ── De-duplicate against everything already known ──────────────────────────
  const db = getDb(env);
  const all = [...found.values()];
  const domains = all.map((c) => c.domain).filter((d): d is string => !!d);
  const placeIds = all.map((c) => c.placeId).filter((p): p is string => !!p);
  const known = new Set<string>();
  for (const part of chunk(domains, 50)) {
    for (const r of await db.select({ d: schema.contactsLeads.domain }).from(schema.contactsLeads).where(inArray(schema.contactsLeads.domain, part))) {
      if (r.d) known.add(r.d);
    }
  }
  for (const part of chunk(placeIds, 50)) {
    for (const r of await db.select({ p: schema.contactsLeads.googlePlaceId }).from(schema.contactsLeads).where(inArray(schema.contactsLeads.googlePlaceId, part))) {
      if (r.p) known.add(`place:${r.p}`);
    }
  }
  const suppressed = new Set((await db.select({ v: schema.outreachSuppressions.value }).from(schema.outreachSuppressions)).map((r) => r.v));
  const clientDomains = new Set(
    (await db.select({ e: schema.clients.contactEmail }).from(schema.clients).where(isNotNull(schema.clients.contactEmail)))
      .map((r) => r.e?.split('@')[1]?.toLowerCase()).filter(Boolean) as string[],
  );

  let queued = 0;
  for (const c of all) {
    if (queued >= target.discoverCount) { skip('over the run size'); continue; }
    if ((c.domain && known.has(c.domain)) || (c.placeId && known.has(`place:${c.placeId}`))) { skip('already a lead'); continue; }
    if (c.domain && (excludeDomains.has(c.domain) || suppressed.has(`@${c.domain}`))) { skip('excluded or suppressed domain'); continue; }
    if (c.domain && clientDomains.has(c.domain)) { skip('an existing client'); continue; }
    const hay = `${c.name} ${c.snippet ?? ''}`.toLowerCase();
    if (excludeWords.some((w) => hay.includes(w))) { skip('excluded keyword'); continue; }
    const added = await addJob(env, {
      runId: run.id, kind: 'enrich', payload: { candidate: c, targetId: target.id },
      key: `enrich:${target.id}:${c.domain ?? `place:${c.placeId}`}`, at: deps.now(),
    });
    if (added) queued++; else skip('already queued for this target');
  }

  const final = { ...stats, candidates: all.length, queued, skipped: skipped as unknown as string };
  await getDb(env).update(schema.outreachRuns).set({ stats: JSON.stringify(final) }).where(inArray(schema.outreachRuns.id, [run.id]));
  if (queued === 0) await finishRun(env, run.id, 'done', final);
  else await settleRun(env, run.id);
  return { run, created, queued, candidates: all.length, skipped };
}
