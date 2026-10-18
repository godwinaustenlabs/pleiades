/**
 * Reading a business's website, cheaply and without guessing.
 *
 * Streams the page through HTMLRewriter — no DOM, which on the Workers Free plan's
 * 10 ms of CPU is the difference between finishing and being killed mid-page — and
 * pulls out what can be read deterministically: mailto/tel/WhatsApp links, social
 * profiles, schema.org JSON-LD, the title and description, the visible text (capped)
 * and links to contact/about pages. Nothing here can hallucinate; the model only
 * ever sees the text this returns, and any address it claims that is not in that
 * text is thrown away (enrich.ts).
 */

export const MAX_PAGE_BYTES = 300_000;
export const MAX_TEXT_CHARS = 12_000;

export interface PageFacts {
  url: string;
  title: string;
  description: string;
  text: string;
  emails: string[];
  phones: string[];
  whatsapp: string[];
  socials: Record<string, string>;
  /** Same-site links whose text or path looks like contact/about/team. */
  moreLinks: string[];
  jsonLd: unknown[];
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const PHONE_RE = /(?:\+|00)?\d[\d\s().-]{7,18}\d/g;
const IGNORED_EMAIL_HOSTS = /(example\.(com|org)|sentry\.io|wixpress\.com|godaddy\.com|domain\.com|email\.com|yourdomain)/i;
const ASSET_EXT = /\.(png|jpe?g|gif|webp|svg|css|js)$/i;

const SOCIAL_HOSTS: Record<string, RegExp> = {
  linkedin: /linkedin\.com\/(company|in)\//i,
  facebook: /facebook\.com\//i,
  instagram: /instagram\.com\//i,
  x: /(twitter|x)\.com\//i,
};

/** "name [at] site [dot] com" and friends, rewritten so the regex can see them. */
export function deobfuscate(text: string): string {
  return text
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@')
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
}

export function findEmails(text: string): string[] {
  const out = new Set<string>();
  for (const m of deobfuscate(text).matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/^[.]+|[.]+$/g, '');
    if (IGNORED_EMAIL_HOSTS.test(e) || ASSET_EXT.test(e)) continue;
    out.add(e);
  }
  return [...out];
}

export function findPhones(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/[^\d+]/g, '');
    const n = digits.replace(/^\+/, '').length;
    if (n >= 9 && n <= 15) out.add(m[0].trim());
  }
  return [...out].slice(0, 10);
}

/** wa.me/<n> and api.whatsapp.com/send?phone=<n>. Only links count as evidence of WhatsApp. */
export function whatsappFromHref(href: string): string | null {
  const m = href.match(/wa\.me\/(\+?\d{8,15})/i) ?? href.match(/whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=(\+?\d{8,15})/i);
  return m ? m[1].replace(/^\+?/, '+') : null;
}

function sameSite(base: URL, href: string): URL | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '') ? u : null;
  } catch {
    return null;
  }
}

/** Parses one HTML response. The body is read up to MAX_PAGE_BYTES and no further. */
export async function extractPage(url: string, res: Response): Promise<PageFacts> {
  const base = new URL(url);
  const facts: PageFacts = {
    url, title: '', description: '', text: '', emails: [], phones: [], whatsapp: [], socials: {}, moreLinks: [], jsonLd: [],
  };
  const emails = new Set<string>();
  const phones = new Set<string>();
  const wa = new Set<string>();
  const more = new Set<string>();
  const ldChunks: string[] = [];
  let ld = '';
  let inLd = false;
  let skip = 0;
  let inTitle = false;
  let text = '';
  let linkHref: string | null = null;
  let linkText = '';

  const rewriter = new HTMLRewriter()
    .on('script, style, noscript, svg, template', {
      element(el) {
        const isLd = el.tagName === 'script' && (el.getAttribute('type') ?? '').includes('ld+json');
        if (isLd) { inLd = true; ld = ''; } else skip++;
        el.onEndTag(() => {
          if (isLd) { inLd = false; ldChunks.push(ld); } else skip--;
        });
      },
      text(chunk) { if (inLd) ld += chunk.text; },
    })
    .on('p, div, li, h1, h2, h3, h4, h5, h6, td, th, section, article, header, footer, address, blockquote', {
      // Text from adjacent blocks would otherwise run together ("AboutContact").
      element(el) { el.onEndTag(() => { if (skip === 0) text += '\n'; }); },
    })
    .on('br', { element() { if (skip === 0) text += '\n'; } })
    .on('title', {
      element(el) { inTitle = true; el.onEndTag(() => { inTitle = false; }); },
    })
    .on('meta', {
      element(el) {
        const name = (el.getAttribute('name') ?? el.getAttribute('property') ?? '').toLowerCase();
        if ((name === 'description' || name === 'og:description') && !facts.description) {
          facts.description = (el.getAttribute('content') ?? '').slice(0, 400);
        }
      },
    })
    .on('a[href]', {
      element(el) {
        const href = el.getAttribute('href') ?? '';
        if (href.toLowerCase().startsWith('mailto:')) {
          const e = decodeURIComponent(href.slice(7).split('?')[0]).trim().toLowerCase();
          if (e.includes('@')) emails.add(e);
        } else if (href.toLowerCase().startsWith('tel:')) {
          phones.add(decodeURIComponent(href.slice(4)).trim());
        } else {
          const w = whatsappFromHref(href);
          if (w) wa.add(w);
          for (const [k, re] of Object.entries(SOCIAL_HOSTS)) {
            if (re.test(href) && !facts.socials[k]) facts.socials[k] = href.split('?')[0];
          }
        }
        linkHref = href;
        linkText = '';
        el.onEndTag(() => {
          const u = linkHref ? sameSite(base, linkHref) : null;
          if (u && /(contact|about|team|our-?story|reach|get-?in-?touch)/i.test(`${u.pathname} ${linkText}`)) {
            u.hash = '';
            if (u.href !== base.href) more.add(u.href);
          }
          linkHref = null;
        });
      },
      text(chunk) { if (linkHref) linkText += chunk.text; },
    })
    .onDocument({
      text(chunk) {
        if (inTitle) { facts.title += chunk.text; return; }
        if (skip > 0 || inLd || text.length >= MAX_TEXT_CHARS * 2) return;
        text += chunk.text;
      },
    });

  const capped = await readCapped(res);
  await rewriter.transform(new Response(capped as unknown as BodyInit, { headers: { 'Content-Type': 'text/html' } })).arrayBuffer();

  facts.title = facts.title.replace(/\s+/g, ' ').trim().slice(0, 200);
  facts.text = text.replace(/&nbsp;/g, ' ').replace(/[ \t\r\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, MAX_TEXT_CHARS);
  for (const e of findEmails(facts.text)) emails.add(e);
  for (const p of findPhones(facts.text)) phones.add(p);
  for (const chunk of ldChunks) {
    try {
      const v = JSON.parse(chunk);
      facts.jsonLd.push(v);
      for (const item of Array.isArray(v) ? v : [v]) {
        if (typeof item?.email === 'string') emails.add(item.email.replace(/^mailto:/i, '').toLowerCase());
        if (typeof item?.telephone === 'string') phones.add(item.telephone);
      }
    } catch { /* malformed JSON-LD is common and not worth anything */ }
  }
  facts.emails = [...emails].filter((e) => !IGNORED_EMAIL_HOSTS.test(e) && !ASSET_EXT.test(e)).slice(0, 15);
  facts.phones = [...phones].slice(0, 10);
  facts.whatsapp = [...wa].slice(0, 5);
  facts.moreLinks = [...more].slice(0, 6);
  return facts;
}

async function readCapped(res: Response): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_PAGE_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    parts.push(value);
    total += value.byteLength;
  }
  try { await reader.cancel(); } catch { /* already closed */ }
  const out = new Uint8Array(Math.min(total, MAX_PAGE_BYTES));
  let offset = 0;
  for (const p of parts) {
    const slice = p.subarray(0, Math.min(p.byteLength, out.byteLength - offset));
    out.set(slice, offset);
    offset += slice.byteLength;
    if (offset >= out.byteLength) break;
  }
  return out;
}

/** A page whose HTML is a JavaScript shell: almost no readable text. */
export const isThin = (f: PageFacts) => f.text.length < 400;
