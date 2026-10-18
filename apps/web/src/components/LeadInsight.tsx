import { useEffect, useState } from 'react';
import { X, Sparkles, ExternalLink } from 'lucide-react';
import { emailerApi, when } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import { card, ErrorLine, Spinner } from './emailerUi';

/**
 * "Why does this lead score what it does?" — every piece of evidence and where it was
 * seen, the fit verdict per criterion with the quote it rests on, and what the emailer
 * has sent. Opened from a lead in Leads & Contacts.
 */

interface Insight {
  lead: {
    fullName: string; companyName: string | null; confidenceScore: number | null; fitScore: number | null;
    emailStatus: string | null; enrichment: { summary?: string } | null;
  };
  evidence: { id: string; field: string; value: string; sourceType: string; sourceUrl: string | null }[];
  pages: { url: string; fetchedAt: string }[];
  fit: null | { score: number | null; summary: string | null; similarity: number | null; disqualified: string | null;
    criteria: { id: string; text?: string; weight?: string; verdict: string; quote: string | null; url: string | null }[] };
  target: { id: string; name: string } | null;
  sends: { id: string; step: number; status: string; skipReason: string | null; scheduledFor: string }[];
}

const VERDICT = { pass: 'text-success', fail: 'text-danger', unknown: 'text-textSecondary' } as Record<string, string>;

export default function LeadInsight({ contactId, onClose }: { contactId: string; onClose: () => void }) {
  const [data, setData] = useState<Insight | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    emailerApi<Insight>('GET', `/leads/${encodeURIComponent(contactId)}/insight`)
      .then((d) => { if (!cancelled) setData(d); }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [contactId]);

  const l = data?.lead;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="sheet max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-background p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-module" />
          <h2 className="flex-1 text-base font-black">{l ? (l.companyName ?? l.fullName) : 'Lead'}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 hover:bg-surfaceAlt"><X className="h-4 w-4" /></button>
        </div>
        {error ? <ErrorLine error={error} /> : !data || !l ? <Spinner /> : (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-3 gap-2">
              <Stat label="Confidence" value={l.confidenceScore ?? '—'} />
              <Stat label="Fit" value={l.fitScore ?? '—'} />
              <Stat label="Email check" value={String(l.emailStatus ?? '—').replace('_', ' ')} />
            </div>
            {l.enrichment?.summary && <p>{l.enrichment.summary}</p>}

            {data.fit && (
              <div className={`${card} p-3`}>
                <div className="mb-1 text-xs font-black uppercase tracking-widest text-textSecondary">Fit{data.target ? ` — ${data.target.name}` : ''}</div>
                {data.fit.summary && <p className="mb-2">{data.fit.summary}</p>}
                <ul className="space-y-1.5">
                  {data.fit.criteria.map((c) => (
                    <li key={c.id}>
                      <span className={`font-bold ${VERDICT[c.verdict] ?? ''}`}>{c.verdict}</span> · {c.text ?? c.id}
                      {c.weight && <span className="text-[10px] uppercase text-textSecondary"> ({c.weight})</span>}
                      {c.quote && <div className="ml-3 border-l-2 border-border pl-2 text-xs italic text-textSecondary">“{c.quote}”</div>}
                    </li>
                  ))}
                </ul>
                {data.fit.similarity != null && <div className="mt-2 text-[11px] text-textSecondary">Similarity to the rubric: {data.fit.similarity}</div>}
              </div>
            )}

            <div className={`${card} p-3`}>
              <div className="mb-1 text-xs font-black uppercase tracking-widest text-textSecondary">Evidence</div>
              {data.evidence.length === 0 ? <p className="text-xs text-textSecondary">None recorded.</p> : (
                <ul className="space-y-1">
                  {data.evidence.map((e) => (
                    <li key={e.id} className="flex flex-wrap gap-1.5">
                      <span className="w-20 shrink-0 text-xs font-bold">{e.field}</span>
                      <span className="break-all">{e.value}</span>
                      <span className="text-[11px] text-textSecondary">— {e.sourceType}</span>
                      {e.sourceUrl && <a href={e.sourceUrl} target="_blank" rel="noreferrer noopener" className="text-module"><ExternalLink className="inline h-3 w-3" /></a>}
                    </li>
                  ))}
                </ul>
              )}
              {data.pages.length > 0 && <div className="mt-2 text-[11px] text-textSecondary">Pages read: {data.pages.map((p) => p.url).join(', ')}</div>}
            </div>

            <div className={`${card} p-3`}>
              <div className="mb-1 text-xs font-black uppercase tracking-widest text-textSecondary">Emails</div>
              {data.sends.length === 0 ? <p className="text-xs text-textSecondary">The emailer has not written to this lead.</p> : (
                <ul className="space-y-1">
                  {data.sends.map((s) => (
                    <li key={s.id}>{s.step === 0 ? 'First email' : `Follow-up ${s.step}`} · <b>{s.status}</b> · {when(s.scheduledFor)}{s.skipReason ? ` — ${s.skipReason}` : ''}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className={`${card} p-3 text-center`}>
      <div className="text-[10px] font-black uppercase tracking-widest text-textSecondary">{label}</div>
      <div className="text-lg font-black capitalize">{value}</div>
    </div>
  );
}
