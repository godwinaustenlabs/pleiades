import { useCallback, useEffect, useState } from 'react';
import { Plus, Wand2, CheckCircle2, Play, X, CalendarDays, Pencil } from 'lucide-react';
import { emailerApi, WEEKDAYS, type ScheduleRow, type Target } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import { card, btnGhost, btnPrimary, input, ErrorLine, Spinner } from './emailerUi';
import type { EmailerPerms } from './EmailerPanel';

/**
 * Targets: what the emailer looks for, and when.
 *
 * A target is a niche, places and free-text notes. The notes are compiled into a
 * rubric — a short checklist leads are judged against — which a person with the
 * config grant approves before anything runs on it. Changing the niche or notes
 * means compiling and approving again; the server enforces that, this shows it.
 */

const parseLocations = (s: string) => s.split(/[;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => {
  const [city, country] = x.split(',').map((y) => y.trim());
  return { city, country: (country ?? '').toUpperCase() };
});
const showLocations = (l: { city: string; country: string }[]) => l.map((x) => `${x.city}, ${x.country}`).join('; ');

type Form = {
  id?: string; name: string; niche: string; locations: string; notes: string; minRating: string; minReviews: string;
  excludeKeywords: string; offer: string; cta: string; discoverCount: string; minFit: string;
};
const blank: Form = { name: '', niche: '', locations: '', notes: '', minRating: '', minReviews: '', excludeKeywords: '', offer: '', cta: '', discoverCount: '40', minFit: '60' };

export default function EmailerTargets({ canEdit, canConfig }: EmailerPerms) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [schedule, setSchedule] = useState<ScheduleRow[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const fetchAll = useCallback(() => Promise.all([emailerApi<Target[]>('GET', '/targets'), emailerApi<ScheduleRow[]>('GET', '/schedule')]), []);
  const reload = useCallback(() => fetchAll().then(([t, s]) => { setTargets(t); setSchedule(s); }, (e) => setError(errorMessage(e))), [fetchAll]);
  useEffect(() => {
    let cancelled = false;
    fetchAll().then(([t, s]) => { if (!cancelled) { setTargets(t); setSchedule(s); } }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [fetchAll]);

  const act = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await fn(); await reload(); setError(null); if (done) setNotice(done); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  };

  const save = () => form && act('save', async () => {
    const body = {
      name: form.name, niche: form.niche, locations: parseLocations(form.locations), notes: form.notes || null,
      minRating: form.minRating ? Number(form.minRating) : null, minReviews: form.minReviews ? Number(form.minReviews) : null,
      excludeKeywords: form.excludeKeywords.split(',').map((x) => x.trim()).filter(Boolean),
      offer: form.offer || null, cta: form.cta || null, discoverCount: Number(form.discoverCount) || 40, minFit: Number(form.minFit) || 60,
    };
    if (form.id) await emailerApi('PATCH', `/targets/${form.id}`, body); else await emailerApi('POST', '/targets', body);
    setForm(null);
  }, 'Saved. Compile the rubric next, then approve it.');

  const edit = (t: Target) => setForm({
    id: t.id, name: t.name, niche: t.niche, locations: showLocations(t.locations), notes: t.notes ?? '', minRating: t.minRating?.toString() ?? '',
    minReviews: t.minReviews?.toString() ?? '', excludeKeywords: t.excludeKeywords.join(', '), offer: t.offer ?? '', cta: t.cta ?? '',
    discoverCount: String(t.discoverCount), minFit: String(t.minFit),
  });

  if (!targets) return error ? <ErrorLine error={error} /> : <Spinner />;
  const active = targets.filter((t) => t.isActive);
  const nameOf = (id: string) => targets.find((t) => t.id === id)?.name ?? id;
  const f = (k: keyof Form) => ({ value: form?.[k] ?? '', onChange: (e: { target: { value: string } }) => setForm((p) => (p ? { ...p, [k]: e.target.value } : p)) });

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      {notice && <div className="rounded-xl border border-success/30 bg-success/5 px-4 py-2 text-sm text-success">{notice}</div>}

      <div className="flex items-center gap-2">
        <h3 className="text-sm font-black">Targets</h3>
        {canEdit && !form && <button onClick={() => setForm({ ...blank })} className={`${btnPrimary} ml-auto`}><Plus className="h-3.5 w-3.5" /> New target</button>}
      </div>

      {form && (
        <div className={`${card} grid gap-3 p-4 md:grid-cols-2`}>
          <label className="text-xs font-bold">Name<input className={input} {...f('name')} placeholder="Dentists · Lahore" /></label>
          <label className="text-xs font-bold">Niche<input className={input} {...f('niche')} placeholder="private dental clinics" /></label>
          <label className="text-xs font-bold md:col-span-2">Locations — “City, CC” separated by ;<input className={input} {...f('locations')} placeholder="Lahore, PK; Karachi, PK" /></label>
          <label className="text-xs font-bold md:col-span-2">Notes — what makes a lead good or bad. These become the rubric.
            <textarea className={`${input} min-h-[90px]`} {...f('notes')} placeholder="Owner-run, not chains. Must offer implants or cosmetic work. Avoid hospitals." /></label>
          <label className="text-xs font-bold">Minimum Google rating<input className={input} type="number" step="0.1" {...f('minRating')} /></label>
          <label className="text-xs font-bold">Minimum reviews<input className={input} type="number" {...f('minReviews')} /></label>
          <label className="text-xs font-bold md:col-span-2">Exclude keywords (comma separated)<input className={input} {...f('excludeKeywords')} placeholder="franchise, hospital, government" /></label>
          <label className="text-xs font-bold">Offer<input className={input} {...f('offer')} placeholder="A patient recall system" /></label>
          <label className="text-xs font-bold">Call to action (may include one link)<input className={input} {...f('cta')} placeholder="A 15-minute call: https://cal.com/…" /></label>
          <label className="text-xs font-bold">Leads to find per run<input className={input} type="number" {...f('discoverCount')} /></label>
          <label className="text-xs font-bold">Minimum fit to email (0–100)<input className={input} type="number" {...f('minFit')} /></label>
          <div className="flex gap-2 md:col-span-2">
            <button onClick={save} disabled={busy === 'save' || !form.name || !form.niche || !form.locations} className={btnPrimary}>Save target</button>
            <button onClick={() => setForm(null)} className={btnGhost}>Cancel</button>
          </div>
        </div>
      )}

      {targets.length === 0 && !form && <p className={`${card} p-6 text-sm text-textSecondary`}>No targets yet. A target says what to look for — a niche, places and notes.</p>}

      {targets.map((t) => (
        <div key={t.id} className={`${card} p-4 ${t.isActive ? '' : 'opacity-60'}`}>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-black">{t.name}{!t.isActive && ' (switched off)'}</div>
              <div className="text-xs text-textSecondary">{t.niche} · {showLocations(t.locations)}{t.minRating ? ` · ${t.minRating}+ stars` : ''} · fit ≥ {t.minFit}</div>
              {t.notes && <p className="mt-1 whitespace-pre-wrap text-xs">{t.notes}</p>}
            </div>
            {canEdit && t.isActive && <>
              <button onClick={() => edit(t)} className={btnGhost}><Pencil className="h-3.5 w-3.5" /> Edit</button>
              <button onClick={() => act(`c${t.id}`, () => emailerApi('POST', `/targets/${t.id}/compile`), 'Rubric compiled. A person with Settings access approves it.')} disabled={busy === `c${t.id}`} className={btnGhost}>
                <Wand2 className="h-3.5 w-3.5" /> {busy === `c${t.id}` ? 'Compiling…' : t.rubric ? 'Recompile rubric' : 'Compile rubric'}
              </button>
              <button onClick={() => act(`r${t.id}`, () => emailerApi('POST', '/runs/discover', { targetId: t.id }), 'Discovery started — see Runs.')}
                disabled={t.rubricStatus !== 'approved' || busy === `r${t.id}`} title={t.rubricStatus !== 'approved' ? t.rubricStatus : 'Find leads now'} className={btnGhost}>
                <Play className="h-3.5 w-3.5" /> Find leads now
              </button>
              <button onClick={() => act(`s${t.id}`, () => emailerApi('POST', `/targets/${t.id}/rescore`), 'Every lead for this target will be judged again — see Runs.')}
                disabled={t.rubricStatus !== 'approved' || busy === `s${t.id}`} className={btnGhost} title="Judge this target's leads again">Re-score leads</button>
              <button onClick={() => confirm(`Switch off "${t.name}"? Its schedule entries are removed; its leads stay.`) && act(`d${t.id}`, () => emailerApi('DELETE', `/targets/${t.id}`))} className={btnGhost} aria-label="Switch off"><X className="h-3.5 w-3.5" /></button>
            </>}
          </div>
          <div className="mt-3 rounded-lg bg-surfaceAlt/60 p-3">
            <div className="mb-1 flex items-center gap-2 text-[11px] font-black uppercase tracking-widest text-textSecondary">
              Rubric
              <span className={`rounded px-1.5 py-0.5 normal-case tracking-normal ${t.rubricStatus === 'approved' ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'}`}>
                {t.rubricStatus === 'approved' ? 'approved' : t.rubricStatus}
              </span>
              {canConfig && t.rubric && t.rubricStatus !== 'approved' && !t.rubricStatus.includes('changed') && (
                <button onClick={() => act(`a${t.id}`, () => emailerApi('POST', `/targets/${t.id}/approve-rubric`), 'Rubric approved — it can run now.')} className={`${btnPrimary} ml-auto py-1`}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve rubric
                </button>
              )}
            </div>
            {t.rubric ? (
              <ul className="space-y-1 text-sm">
                {t.rubric.map((c) => (
                  <li key={c.id} className="flex gap-2">
                    <span className={`w-14 shrink-0 text-[10px] font-black uppercase ${c.weight === 'must' ? 'text-danger' : c.weight === 'strong' ? 'text-module' : 'text-textSecondary'}`}>{c.weight}</span>
                    <span>{c.text}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-textSecondary">Not compiled yet.</p>}
          </div>
        </div>
      ))}

      <ScheduleGrid targets={active} schedule={schedule} canConfig={canConfig} nameOf={nameOf} act={act} />
    </div>
  );
}

function ScheduleGrid({ targets, schedule, canConfig, nameOf, act }: {
  targets: Target[]; schedule: ScheduleRow[]; canConfig: boolean; nameOf: (id: string) => string;
  act: (key: string, fn: () => Promise<unknown>, done?: string) => Promise<void>;
}) {
  const [pick, setPick] = useState({ targetId: '', weekday: '1', onDate: '', dayNotes: '' });
  const dates = schedule.filter((s) => s.onDate).sort((a, b) => (a.onDate! < b.onDate! ? -1 : 1));
  return (
    <div className={card}>
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <CalendarDays className="h-4 w-4 text-module" /><span className="text-sm font-black">Schedule</span>
        <span className="ml-auto text-[11px] text-textSecondary">A date entry replaces that weekday's rotation for the day.</span>
      </div>
      <div className="grid grid-cols-2 gap-2 p-3 md:grid-cols-7">
        {WEEKDAYS.map((d, i) => (
          <div key={d} className="min-h-[70px] rounded-lg border border-border p-2">
            <div className="text-[10px] font-black uppercase text-textSecondary">{d}</div>
            {schedule.filter((s) => s.weekday === i + 1).map((s) => (
              <div key={s.id} className="mt-1 flex items-center justify-between gap-1 rounded bg-module/10 px-1.5 py-1 text-[11px] font-bold text-module">
                <span className="truncate">{nameOf(s.targetId)}</span>
                {canConfig && <button onClick={() => act(`s${s.id}`, () => emailerApi('DELETE', `/schedule/${s.id}`))} aria-label="Remove"><X className="h-3 w-3" /></button>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {dates.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {dates.map((s) => (
            <li key={s.id} className="flex items-center gap-2 px-4 py-2 text-sm">
              <span className="w-24 font-bold">{s.onDate}</span><span className="flex-1">{nameOf(s.targetId)}{s.dayNotes ? ` — ${s.dayNotes}` : ''}</span>
              {canConfig && <button onClick={() => act(`s${s.id}`, () => emailerApi('DELETE', `/schedule/${s.id}`))} aria-label="Remove"><X className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
      {canConfig && targets.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 border-t border-border p-3">
          <select className={`${input} w-auto`} value={pick.targetId} onChange={(e) => setPick({ ...pick, targetId: e.target.value })} aria-label="Target">
            <option value="">Choose a target…</option>
            {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select className={`${input} w-auto`} value={pick.weekday} onChange={(e) => setPick({ ...pick, weekday: e.target.value, onDate: '' })} aria-label="Weekday">
            {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>Every {d}</option>)}
            <option value="date">On a date…</option>
          </select>
          {pick.weekday === 'date' && <input type="date" className={`${input} w-auto`} value={pick.onDate} onChange={(e) => setPick({ ...pick, onDate: e.target.value })} />}
          {pick.weekday === 'date' && <input className={`${input} w-56`} placeholder="Notes for that day (optional)" value={pick.dayNotes} onChange={(e) => setPick({ ...pick, dayNotes: e.target.value })} />}
          <button disabled={!pick.targetId || (pick.weekday === 'date' && !pick.onDate)} className={btnPrimary}
            onClick={() => act('sched', () => emailerApi('POST', '/schedule', pick.weekday === 'date'
              ? { targetId: pick.targetId, onDate: pick.onDate, dayNotes: pick.dayNotes || null }
              : { targetId: pick.targetId, weekday: Number(pick.weekday) }), 'Scheduled.')}>
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>
      )}
    </div>
  );
}
