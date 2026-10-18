import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { getProviderKey } from './config';
import { assertBudget, recordUsage } from './usage';

/**
 * The outside data sources, each a small adapter returning plain data.
 *
 * - Google Places API (New) Text Search, with a field mask: one call returns up to
 *   20 businesses WITH website, phone and rating, so no Details call is needed.
 * - Web search: Tavily (default — free, no card), Brave or Serper.
 * - Tavily extract: the fallback reader for a site whose HTML is a JavaScript shell.
 * - Email verification: Reoon or ZeroBounce, optional.
 * - DNS over HTTPS (Cloudflare 1.1.1.1) for MX records — free, no key.
 *
 * A provider that fails returns nothing rather than throwing: one dead source must
 * not stop a run that has another. Budgets are checked before every call.
 */

export interface PlaceResult {
  placeId: string;
  name: string;
  address: string | null;
  website: string | null;
  phone: string | null;
  rating: number | null;
  reviews: number | null;
  mapsUrl: string | null;
  city: string | null;
  country: string | null;
}

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
}

const PLACES_FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.websiteUri',
  'places.internationalPhoneNumber', 'places.nationalPhoneNumber', 'places.rating',
  'places.userRatingCount', 'places.googleMapsUri', 'places.addressComponents',
].join(',');

export async function searchPlaces(env: Env, deps: Deps, cfg: OutreachConfig, query: string): Promise<PlaceResult[]> {
  const key = await getProviderKey(env, 'google_places');
  if (!key) return [];
  await assertBudget(env, cfg, 'places', deps.now());
  try {
    const res = await deps.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACES_FIELDS },
      body: JSON.stringify({ textQuery: query, pageSize: 20 }),
    });
    await recordUsage(env, 'places', 1, deps.now(), 'google_places', query.slice(0, 80));
    if (!res.ok) {
      console.warn(`[outreach] Places ${res.status} for "${query}"`);
      return [];
    }
    const json = (await res.json()) as { places?: any[] };
    return (json.places ?? []).map((p) => {
      const comp = (type: string) => (p.addressComponents ?? []).find((c: any) => (c.types ?? []).includes(type));
      return {
        placeId: String(p.id),
        name: String(p.displayName?.text ?? ''),
        address: p.formattedAddress ?? null,
        website: p.websiteUri ?? null,
        phone: p.internationalPhoneNumber ?? p.nationalPhoneNumber ?? null,
        rating: typeof p.rating === 'number' ? p.rating : null,
        reviews: typeof p.userRatingCount === 'number' ? p.userRatingCount : null,
        mapsUrl: p.googleMapsUri ?? null,
        city: comp('locality')?.longText ?? comp('administrative_area_level_2')?.longText ?? null,
        country: comp('country')?.shortText ?? null,
      };
    }).filter((p) => p.placeId && p.name);
  } catch (err) {
    console.warn('[outreach] Places call failed:', err);
    return [];
  }
}

export async function webSearch(env: Env, deps: Deps, cfg: OutreachConfig, query: string): Promise<SearchResult[]> {
  const provider = cfg.search_provider;
  if (provider === 'none') return [];
  const key = await getProviderKey(env, provider);
  if (!key) return [];
  await assertBudget(env, cfg, 'search', deps.now());
  try {
    let results: SearchResult[] = [];
    if (provider === 'tavily') {
      const res = await deps.fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 10, search_depth: 'basic', include_answer: false }),
      });
      if (res.ok) {
        const json = (await res.json()) as { results?: any[] };
        results = (json.results ?? []).map((r) => ({ url: String(r.url), title: String(r.title ?? ''), snippet: String(r.content ?? '') }));
      }
    } else if (provider === 'brave') {
      const res = await deps.fetch(`https://api.search.brave.com/res/v1/web/search?count=10&q=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      });
      if (res.ok) {
        const json = (await res.json()) as { web?: { results?: any[] } };
        results = (json.web?.results ?? []).map((r) => ({ url: String(r.url), title: String(r.title ?? ''), snippet: String(r.description ?? '') }));
      }
    } else if (provider === 'serper') {
      const res = await deps.fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
        body: JSON.stringify({ q: query, num: 10 }),
      });
      if (res.ok) {
        const json = (await res.json()) as { organic?: any[] };
        results = (json.organic ?? []).map((r) => ({ url: String(r.link), title: String(r.title ?? ''), snippet: String(r.snippet ?? '') }));
      }
    }
    await recordUsage(env, 'search', 1, deps.now(), provider, query.slice(0, 80));
    return results.filter((r) => /^https?:\/\//.test(r.url));
  } catch (err) {
    console.warn(`[outreach] ${provider} search failed:`, err);
    return [];
  }
}

/** Tavily's page reader, for sites that render nothing without JavaScript. */
export async function tavilyExtract(env: Env, deps: Deps, cfg: OutreachConfig, url: string): Promise<string | null> {
  const key = await getProviderKey(env, 'tavily');
  if (!key) return null;
  await assertBudget(env, cfg, 'extract', deps.now());
  try {
    const res = await deps.fetch('https://api.tavily.com/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ urls: [url], extract_depth: 'basic' }),
    });
    await recordUsage(env, 'extract', 1, deps.now(), 'tavily', url.slice(0, 120));
    if (!res.ok) return null;
    const json = (await res.json()) as { results?: { raw_content?: string }[] };
    return json.results?.[0]?.raw_content ?? null;
  } catch {
    return null;
  }
}

/** MX hosts for a domain, via DNS over HTTPS. Empty means "accepts no mail". */
export async function mxHosts(deps: Deps, domain: string): Promise<string[] | null> {
  try {
    const res = await deps.fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { Accept: 'application/dns-json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    if (json.Status === 3) return []; // NXDOMAIN
    return (json.Answer ?? []).filter((a) => a.type === 15).map((a) => a.data.split(' ').pop()!.replace(/\.$/, ''));
  } catch {
    return null; // unknown, not "no mail"
  }
}

/** TXT records, for the sender health card (SPF, DKIM, DMARC). */
export async function txtRecords(deps: Deps, name: string): Promise<string[] | null> {
  try {
    const res = await deps.fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, {
      headers: { Accept: 'application/dns-json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { Answer?: { type: number; data: string }[] };
    return (json.Answer ?? []).filter((a) => a.type === 16).map((a) => a.data.replace(/^"|"$/g, '').replace(/" "/g, ''));
  } catch {
    return null;
  }
}

export type VerifierVerdict = 'valid' | 'invalid' | 'catch_all' | 'risky' | 'unknown';

/** Asks the configured verifier about one address. `null` means none is configured or it could not answer. */
export async function verifyEmail(env: Env, deps: Deps, cfg: OutreachConfig, email: string): Promise<VerifierVerdict | null> {
  if (cfg.verifier === 'none') return null;
  const key = await getProviderKey(env, cfg.verifier);
  if (!key) return null;
  try {
    await assertBudget(env, cfg, 'verify', deps.now());
  } catch {
    return null; // out of checks today: fall back to the built-in checks, and the report says so
  }
  try {
    let status = '';
    if (cfg.verifier === 'reoon') {
      const res = await deps.fetch(`https://emailverifier.reoon.com/api/v1/verify?email=${encodeURIComponent(email)}&key=${encodeURIComponent(key)}&mode=power`);
      if (!res.ok) return null;
      status = String(((await res.json()) as any).status ?? '').toLowerCase();
    } else {
      const res = await deps.fetch(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}`);
      if (!res.ok) return null;
      status = String(((await res.json()) as any).status ?? '').toLowerCase();
    }
    await recordUsage(env, 'verify', 1, deps.now(), cfg.verifier, email.split('@')[1]);
    if (status === 'valid' || status === 'safe') return 'valid';
    if (status === 'invalid' || status === 'disabled' || status === 'spamtrap' || status === 'abuse' || status === 'do_not_mail') return 'invalid';
    if (status.includes('catch')) return 'catch_all';
    if (status === 'disposable' || status === 'role_account' || status === 'inbox_full') return 'risky';
    return 'unknown';
  } catch {
    return null;
  }
}
