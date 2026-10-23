/**
 * Checking what was found, and scoring how far to trust it.
 *
 * Built-in checks are free and always run: shape, a domain that accepts mail, not a
 * throwaway provider, not an address on a different site, seen by more than one
 * source. A paid verifier, if configured, is asked only about addresses that are
 * about to be emailed (send.ts). The score is arithmetic in this file — a model's
 * opinion of an address is never part of it.
 */

export type EmailStatus = 'unverified' | 'likely_valid' | 'valid' | 'risky' | 'invalid' | 'catch_all';

const ROLE_LOCALS = new Set([
  'info', 'contact', 'hello', 'hi', 'sales', 'support', 'admin', 'office', 'enquiries', 'enquiry', 'inquiries',
  'reception', 'help', 'team', 'mail', 'booking', 'bookings', 'appointments', 'marketing', 'careers', 'hr',
]);
const NO_REPLY = /^(no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|bounce)/i;
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'yopmail.com',
  'trashmail.com', 'getnada.com', 'sharklasers.com', 'dispostable.com', 'maildrop.cc', 'throwawaymail.com',
]);
const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com', 'aol.com',
  'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com', 'zoho.com', 'mail.com', 'yahoo.co.uk', 'hotmail.co.uk',
]);

export const isRoleAddress = (email: string) => ROLE_LOCALS.has(email.split('@')[0]);
export const isFreeMail = (email: string) => FREE_MAIL.has(email.split('@')[1] ?? '');

export function emailShapeOk(email: string): boolean {
  return /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(email) && !email.includes('..') && email.length <= 254;
}

/** The registrable-looking part of a hostname: www stripped, lower-cased. */
export function siteDomain(urlOrHost: string | null | undefined): string | null {
  if (!urlOrHost) return null;
  try {
    const host = urlOrHost.includes('://') ? new URL(urlOrHost).hostname : urlOrHost;
    return host.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** Does the address belong to the business's own site (same domain or a subdomain of it)? */
export function emailMatchesSite(email: string, website: string | null): boolean {
  const site = siteDomain(website);
  const host = email.split('@')[1];
  if (!site || !host) return false;
  return host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`);
}

export interface EmailCheck {
  status: EmailStatus;
  role: boolean;
  reasons: string[];
}

/**
 * The built-in verdict. `mx` is the MX lookup's answer (null = could not tell).
 * Nothing here has seen the mailbox itself — that needs a verifier — so the best a
 * clean address can be is `likely_valid`.
 */
export function checkEmail(email: string, website: string | null, mx: string[] | null): EmailCheck {
  const reasons: string[] = [];
  const role = isRoleAddress(email);
  if (!emailShapeOk(email)) return { status: 'invalid', role, reasons: ['not a valid address'] };
  if (NO_REPLY.test(email.split('@')[0])) return { status: 'invalid', role, reasons: ['a no-reply address'] };
  const domain = email.split('@')[1];
  if (DISPOSABLE.has(domain)) return { status: 'invalid', role, reasons: ['a disposable mail provider'] };
  if (mx && mx.length === 0) return { status: 'invalid', role, reasons: [`${domain} accepts no mail`] };
  if (mx === null) reasons.push('mail servers could not be checked');
  if (!emailMatchesSite(email, website) && !isFreeMail(email)) reasons.push('not on the business\'s own domain');
  if (isFreeMail(email)) reasons.push('a free mail address');
  if (role) reasons.push('a role address');
  const risky = mx === null || (!emailMatchesSite(email, website) && !isFreeMail(email));
  return { status: risky ? 'risky' : 'likely_valid', role, reasons };
}

/** Country calling codes for the countries the emailer is likely to work in. */
const CALLING: Record<string, string> = {
  PK: '92', AE: '971', SA: '966', QA: '974', OM: '968', BH: '973', KW: '965', GB: '44', US: '1', CA: '1',
  IN: '91', BD: '880', MY: '60', SG: '65', AU: '61', DE: '49', FR: '33', NL: '31', IE: '353', TR: '90', EG: '20',
};

/** Best-effort E.164. A leading 0 is a national trunk prefix and is replaced by the country's code. */
export function toE164(raw: string, country: string | null): string | null {
  let s = raw.replace(/[^\d+]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!s.startsWith('+')) {
    const cc = country ? CALLING[country.toUpperCase()] : undefined;
    if (s.startsWith('0') && cc) s = `+${cc}${s.slice(1)}`;
    else if (cc && s.startsWith(cc) && s.length > cc.length + 7) s = `+${s}`;
    else return null;
  }
  const digits = s.slice(1);
  return /^\d{8,15}$/.test(digits) ? s : null;
}

export interface ConfidenceInput {
  emailStatus: EmailStatus;
  emailOnSite: boolean;
  /** Distinct source types that reported this email (website, search, places…). */
  emailSources: number;
  phoneAgrees: boolean;
  hasName: boolean;
  role: boolean;
}

/**
 * 0–100. Weighted in code, explained by the evidence rows behind it.
 * A valid verifier verdict is worth most; agreement between independent sources
 * is what lifts a merely plausible address.
 */
export function confidenceScore(i: ConfidenceInput): number {
  const base: Record<EmailStatus, number> = {
    valid: 55, likely_valid: 40, catch_all: 25, risky: 15, unverified: 10, invalid: 0,
  };
  if (i.emailStatus === 'invalid') return 0;
  let score = base[i.emailStatus];
  if (i.emailOnSite) score += 15;
  score += Math.min(2, Math.max(0, i.emailSources - 1)) * 10;
  if (i.phoneAgrees) score += 10;
  if (i.hasName) score += 5;
  if (i.role) score -= 5;
  return Math.max(0, Math.min(100, score));
}

/** Social profiles and directories are not the business's site and cannot be read for contacts. */
export const NOT_A_WEBSITE = /(^|\.)(instagram|facebook|fb|linkedin|twitter|x|tiktok|youtube|linktr|linktree|wa|whatsapp|booksy|fresha|treatwell|yelp|google)\.[a-z.]+$/i;

/**
 * ISO 3166-1 alpha-2, which is what Google returns and what allowed_countries is
 * compared against. People type "UK"; the code is GB — and in production that one
 * difference silently excluded every lead stamped from a target's "UK" locations.
 */
const COUNTRY_ALIASES: Record<string, string> = { UK: 'GB', EL: 'GR' };
export function normalizeCountry(cc: string | null | undefined): string | null {
  if (!cc) return null;
  const up = cc.trim().toUpperCase();
  return COUNTRY_ALIASES[up] ?? (up || null);
}

/** A website URL that is really a social profile or directory listing, or null. */
export function ownWebsite(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return NOT_A_WEBSITE.test(new URL(url).hostname) ? null : url; } catch { return null; }
}
