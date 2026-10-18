import { z } from 'zod';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { llmJson } from './llm';

/**
 * Writing one email.
 *
 * The model gets the campaign brief, the target's offer and call to action, and
 * this lead's facts — including the rubric criteria it PASSED, so the personal line
 * is the reason it was chosen. Nothing else. It has no tools and returns a subject
 * and a body; everything that matters legally or for deliverability is added or
 * checked by code afterwards:
 *
 *   - the footer (sender, postal address, opt-out line, unsubscribe link) is
 *     appended here, never written by the model, and cannot be switched off;
 *   - placeholders, links other than the CTA, spammy phrases and bad lengths are
 *     refused, with one retry that is told what was wrong.
 */

export interface WriteInput {
  brief: string;
  offer: string | null;
  cta: string | null;
  language: string;
  step: number;
  senderName: string;
  signature: string | null;
  lead: {
    name: string | null;
    firstName: string | null;
    company: string;
    city: string | null;
    summary: string;
    hooks: string[];
    passed: { text: string; quote: string | null }[];
  };
  previousSubject?: string | null;
}

export interface Written { subject: string; text: string; html: string }

const SPAM = /\b(100% free|act now|guarantee[d]?|risk[- ]free|no obligation|click here|buy now|limited time|winner|urgent|\$\$\$|cash bonus|earn money)\b/i;
const URL_RE = /https?:\/\/[^\s)>\]]+/gi;

const draftShape = z.object({ subject: z.string().min(3).max(120), body: z.string().min(40).max(2500) });

/** Returns the problems with a draft, in words, or an empty list. */
export function draftProblems(d: { subject: string; body: string }, input: WriteInput): string[] {
  const out: string[] = [];
  const words = d.body.trim().split(/\s+/).length;
  const maxWords = input.step === 0 ? 170 : 90;
  if (words < (input.step === 0 ? 40 : 15)) out.push('the body is too short');
  if (words > maxWords) out.push(`the body is over ${maxWords} words`);
  if (d.subject.length > 80) out.push('the subject is over 80 characters');
  if (/\{\{|\}\}|\[(name|company|first ?name|your name|insert)[^\]]*\]/i.test(`${d.subject} ${d.body}`)) out.push('it contains a placeholder');
  if (SPAM.test(`${d.subject} ${d.body}`)) out.push('it uses spam-trigger phrasing');
  const allowed = (input.cta?.match(URL_RE) ?? []).map((u) => u.toLowerCase());
  const links = d.body.match(URL_RE) ?? [];
  if (links.some((l) => !allowed.some((a) => l.toLowerCase().startsWith(a)))) out.push('it contains a link other than the call-to-action link');
  if (/unsubscribe|opt[ -]?out/i.test(d.body)) out.push('it writes its own opt-out line (the footer adds it)');
  if (input.step === 0 && !d.body.toLowerCase().includes(input.lead.company.toLowerCase().split(' ')[0])) {
    out.push(`it never mentions ${input.lead.company}`);
  }
  return out;
}

export async function writeEmail(env: Env, deps: Deps, cfg: OutreachConfig, input: WriteInput, ref: string): Promise<{ subject: string; body: string }> {
  const facts = [
    `Company: ${input.lead.company}${input.lead.city ? ` (${input.lead.city})` : ''}`,
    input.lead.name ? `Contact: ${input.lead.name}` : 'Contact: unknown — address the team, not a named person',
    input.lead.summary ? `What they do: ${input.lead.summary}` : '',
    input.lead.hooks.length ? `Specific facts from their site: ${input.lead.hooks.join(' | ')}` : '',
    input.lead.passed.length ? `Why they were chosen: ${input.lead.passed.map((p) => p.quote ? `${p.text} — "${p.quote}"` : p.text).join(' | ')}` : '',
  ].filter(Boolean).join('\n');

  const kind = input.step === 0
    ? 'a first cold email: one short personal opening that uses ONE specific fact above, what we offer in one or two sentences, and one low-pressure call to action'
    : `follow-up number ${input.step} to an email with the subject "${input.previousSubject ?? ''}" that got no reply: two to four sentences, friendly, adds one new angle, never guilt-trips`;

  const system =
    'You write B2B cold emails for Godwin Austen Labs that read like a thoughtful person wrote them. Plain text, no markdown, no emojis, no links except the call-to-action link if one is given. ' +
    'Never invent facts about the recipient — use only the facts provided. Never write a signature, footer or opt-out line; they are added separately. ' +
    `Write in ${input.language === 'en' ? 'English' : `the language with code "${input.language}"`}.`;

  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt =
      `Write ${kind}.\n\nCampaign brief from the team:\n${input.brief}\n\n` +
      (input.offer ? `Offer: ${input.offer}\n` : '') + (input.cta ? `Call to action: ${input.cta}\n` : '') +
      `\nAbout the recipient:\n${facts}\n\n` +
      (problems.length ? `A previous draft was rejected because ${problems.join('; ')}. Fix that.\n\n` : '') +
      'Return {"subject":"…","body":"…"} — the body starts with the greeting and ends before any sign-off.';
    const d = await llmJson(env, deps, cfg, 'write', system, prompt, draftShape, ref);
    problems = draftProblems(d, input);
    if (problems.length === 0) return { subject: d.subject.trim(), body: d.body.trim() };
  }
  throw new Error(`Could not write an acceptable email: ${problems.join('; ')}`);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

/** The footer every agent email carries. Built in code; not a setting that can be removed. */
export function withFooter(body: string, f: { senderName: string; signature: string | null; postalAddress: string; unsubscribeUrl: string; discloseAi: boolean }): Written {
  const sig = [f.senderName, f.signature].filter(Boolean).join('\n');
  const footer = [
    f.postalAddress,
    f.discloseAi ? 'This email was drafted with the help of AI and sent on behalf of our team.' : '',
    `Not interested? Reply "stop", or unsubscribe: ${f.unsubscribeUrl}`,
  ].filter(Boolean).join('\n');
  const text = `${body}\n\n${sig}\n\n—\n${footer}`;
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">` +
    body.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('') +
    `<p>${escapeHtml(sig).replace(/\n/g, '<br>')}</p>` +
    `<p style="font-size:11px;color:#777;border-top:1px solid #eee;padding-top:8px">${escapeHtml(f.postalAddress).replace(/\n/g, '<br>')}` +
    (f.discloseAi ? '<br>This email was drafted with the help of AI and sent on behalf of our team.' : '') +
    `<br>Not interested? Reply "stop", or <a href="${escapeHtml(f.unsubscribeUrl)}">unsubscribe</a>.</p></div>`;
  return { subject: '', text, html };
}
