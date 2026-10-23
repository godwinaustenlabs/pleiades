import { eq } from 'drizzle-orm';
import { getDb, schema } from '@pleiades/database';
import { Env } from '../index';
import type { Deps } from './io';
import type { OutreachConfig } from './config';
import { cosine, embedTexts } from './llm';
import { fitScore, judgeLead, rubricText, type Criterion } from './fit';
import { parseList, rubricReady } from './discover';
import { generateId } from '../utils/id';

/**
 * Phase 3 for one lead: how well does it match what was asked for?
 *
 *   1. Hard filters, in code (excluded keywords; an email, if the target needs one).
 *   2. A cheap semantic pre-filter: cosine between the rubric and the lead's profile.
 *      Below `min_similarity` the expensive judgement is skipped.
 *   3. The rubric judgement (fit.ts), every verdict quote-checked.
 *   4. The score, in code. A failed `must` leaves the lead with no fit score, which is
 *      what keeps it out of every send; thin evidence is flagged in the summary.
 */
export async function scoreJob(env: Env, deps: Deps, cfg: OutreachConfig, payload: { contactId: string; targetId: string }) {
  const db = getDb(env);
  const [lead, target] = await Promise.all([
    db.query.contactsLeads.findFirst({ where: eq(schema.contactsLeads.id, payload.contactId) }),
    db.query.outreachTargets.findFirst({ where: eq(schema.outreachTargets.id, payload.targetId) }),
  ]);
  if (!lead || !target) return { skipped: 'lead or target deleted' };
  const notReady = await rubricReady(target);
  if (notReady) return { skipped: notReady };

  const criteria = JSON.parse(target.rubric!) as Criterion[];
  const enrichment = lead.enrichment ? JSON.parse(lead.enrichment) : {};
  const pages = await db.select({ url: schema.leadPages.url, text: schema.leadPages.text })
    .from(schema.leadPages).where(eq(schema.leadPages.contactId, lead.id));
  const facts = [
    `Name: ${lead.companyName ?? lead.fullName}`,
    lead.city ? `City: ${lead.city}` : '', lead.country ? `Country: ${lead.country}` : '',
    lead.googleRating != null ? `Google rating: ${lead.googleRating} from ${lead.googleReviewCount ?? 0} reviews` : '',
    lead.website ? `Website: ${lead.website}` : '',
  ].filter(Boolean).join('\n');

  const record = async (fit: number | null, summary: string, extra: { similarity?: number; criteria?: unknown; disqualified?: string | null; score?: number }) => {
    const now = new Date(deps.now());
    await db.batch([
      db.insert(schema.leadFitAssessments).values({
        id: generateId('lfa'), contactId: lead.id, targetId: target.id, rubricHash: target.rubricHash!,
        similarity: extra.similarity ?? null, criteria: JSON.stringify(extra.criteria ?? []),
        fitScore: extra.score ?? fit ?? 0, disqualified: extra.disqualified ?? null, summary, createdAt: now,
      }).onConflictDoUpdate({
        // A re-score of the same lead against the same rubric replaces the old verdicts.
        target: [schema.leadFitAssessments.contactId, schema.leadFitAssessments.targetId, schema.leadFitAssessments.rubricHash],
        set: { similarity: extra.similarity ?? null, criteria: JSON.stringify(extra.criteria ?? []), fitScore: extra.score ?? fit ?? 0, disqualified: extra.disqualified ?? null, summary, createdAt: now },
      }),
      db.update(schema.contactsLeads).set({ fitScore: fit, fitSummary: summary.slice(0, 300), updatedAt: now })
        .where(eq(schema.contactsLeads.id, lead.id)),
    ]);
    return { fit, summary };
  };

  // 1. Hard filters.
  const hay = `${lead.companyName ?? ''} ${enrichment.summary ?? ''}`.toLowerCase();
  const word = parseList(target.excludeKeywords).find((w) => w && hay.includes(w.toLowerCase()));
  if (word) return record(null, `Excluded: mentions "${word}".`, { disqualified: `keyword:${word}` });
  if (target.requireEmail && !lead.email) return record(null, 'No email address was found.', { disqualified: 'no_email' });

  // 2. Similarity.
  const profile = [enrichment.summary, (enrichment.services ?? []).join(', '), pages[0]?.text.slice(0, 1500)].filter(Boolean).join('\n');
  let rubricVec: number[] | null = null;
  try { rubricVec = target.rubricEmbedding ? JSON.parse(target.rubricEmbedding) : null; } catch { rubricVec = null; }
  const toEmbed = rubricVec ? [profile || lead.companyName || ''] : [rubricText(target.niche, criteria), profile || lead.companyName || ''];
  const vectors = await embedTexts(env, deps, cfg, toEmbed);
  if (!rubricVec) {
    rubricVec = vectors[0];
    await db.update(schema.outreachTargets).set({ rubricEmbedding: JSON.stringify(rubricVec) }).where(eq(schema.outreachTargets.id, target.id));
  }
  const similarity = Math.round(cosine(rubricVec, vectors[vectors.length - 1]) * 1000) / 1000;
  if (similarity < cfg.min_similarity) {
    return record(null, `Not a likely match (similarity ${similarity}).`, { similarity, disqualified: 'low_similarity' });
  }

  // 3. Judgement.
  const { results, summary } = await judgeLead(env, deps, cfg, criteria, { pages, facts }, lead.id);
  const { score, disqualified, thin } = fitScore(criteria, results);
  if (disqualified) {
    const c = criteria.find((x) => x.id === disqualified);
    return record(null, `Fails a must: ${c?.text ?? disqualified}.`, { similarity, criteria: results, disqualified, score: 0 });
  }
  if (thin) {
    // Flagged, not disqualified. Criteria such as "owner-run" are things few websites
    // state, and excluding every lead the site was quiet about removed 4 of the 6
    // emailable leads in production. An unknown already counts half in the score, so a
    // mostly-unknown lead only clears min_fit if something real passed.
    return record(score, `Thin evidence — most criteria could not be checked. ${summary}`.trim(), { similarity, criteria: results, score });
  }
  return record(score, summary || `Fit ${score}.`, { similarity, criteria: results, score });
}
