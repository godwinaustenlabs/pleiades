import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { emailerApi, when, type EmailerRun } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import { card, btnGhost, ErrorLine, Spinner } from './emailerUi';

/**
 * What the background work did: each discovery, send day and report, with its
 * numbers, and — opened — every job in it with its result or the reason it failed.
 * A job that failed always says why.
 */

interface Job { id: string; kind: string; status: string; attempts: number; error: string | null; result: unknown; updatedAt: string }

export default function EmailerRuns() {
  const [runs, setRuns] = useState<EmailerRun[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const retry = async () => {
    try { const r = await emailerApi<{ retried: number }>('POST', '/jobs/retry-failed'); setNotice(`${r.retried} failed job(s) queued again.`); await reload(); } catch (e) { setError(errorMessage(e)); }
  };

  const fetchRuns = useCallback(() => emailerApi<EmailerRun[]>('GET', '/runs'), []);
  const reload = () => fetchRuns().then(setRuns, (e) => setError(errorMessage(e)));
  useEffect(() => {
    let cancelled = false;
    fetchRuns().then((r) => { if (!cancelled) setRuns(r); }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [fetchRuns]);

  const toggle = async (id: string) => {
    if (open === id) { setOpen(null); return; }
    setOpen(id); setJobs(null);
    try { setJobs(await emailerApi<Job[]>('GET', `/runs/${id}/jobs`)); } catch (e) { setError(errorMessage(e)); }
  };

  if (!runs) return error ? <ErrorLine error={error} /> : <Spinner />;
  return (
    <div className="space-y-3">
      <ErrorLine error={error} />
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-black">Runs</h3>
        <button onClick={retry} className={`${btnGhost} ml-auto`} title="Queue every failed job again with fresh attempts">Retry failed jobs</button>
        <button onClick={reload} className={btnGhost}><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
      </div>
      {notice && <div className="rounded-xl border border-success/30 bg-success/5 px-4 py-2 text-sm text-success">{notice}</div>}
      {runs.length === 0 && <p className={`${card} p-6 text-sm text-textSecondary`}>Nothing has run yet.</p>}
      <div className={`${card} divide-y divide-border`}>
        {runs.map((r) => (
          <div key={r.id}>
            <button onClick={() => toggle(r.id)} className="flex w-full items-start gap-2 px-4 py-3 text-left hover:bg-surfaceAlt">
              {open === r.id ? <ChevronDown className="mt-0.5 h-4 w-4" /> : <ChevronRight className="mt-0.5 h-4 w-4" />}
              <div className="min-w-0 flex-1">
                <div className="text-sm"><span className="font-black capitalize">{r.kind}</span> · <span className={r.status === 'failed' ? 'text-danger' : r.status === 'skipped' ? 'text-warning' : ''}>{r.status}</span></div>
                <div className="text-[11px] text-textSecondary">{when(r.startedAt)}{r.error ? ` — ${r.error}` : ''}</div>
                {r.stats && <div className="mt-1 break-words font-mono text-[10px] text-textSecondary">{JSON.stringify(r.stats)}</div>}
              </div>
            </button>
            {open === r.id && (
              <div className="bg-surfaceAlt/40 px-4 py-2">
                {jobs === null ? <Spinner /> : jobs.length === 0 ? <p className="py-2 text-xs text-textSecondary">No jobs.</p> : (
                  <table className="w-full text-left text-xs">
                    <thead className="text-[10px] uppercase text-textSecondary"><tr><th className="py-1">Job</th><th>Status</th><th>Tries</th><th>Result</th></tr></thead>
                    <tbody>
                      {jobs.map((j) => (
                        <tr key={j.id} className="border-t border-border align-top">
                          <td className="py-1 font-bold">{j.kind}</td>
                          <td className={j.status === 'failed' ? 'text-danger' : ''}>{j.status}</td>
                          <td>{j.attempts}</td>
                          <td className="break-words">{j.error ?? (j.result ? JSON.stringify(j.result).slice(0, 200) : '—')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
