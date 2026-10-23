import { useCallback, useEffect, useState } from 'react';
import { Plus, CheckCircle2, Pause, Play, Eye, Send, Pencil } from 'lucide-react';
import { API, authHeaders } from '../lib/auth';
import { emailerApi, when, type Campaign, type Target } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import { card, btnGhost, btnPrimary, input, ErrorLine, Spinner } from './emailerUi';
import type { EmailerPerms } from './EmailerPanel';

/**
 * Campaigns: which folder is mailed, from which address, saying what.
 *
 * Nothing is sent until a person with the config grant approves a campaign, and the
 * approval covers exactly what was approved — editing the brief, folder, sender, caps
 * or follow-up days afterwards sends it back for approval. Previews write real sample
 * emails for real leads without sending or saving anything.
 */

interface Group { id: string; name: string; leadCount: number }
interface Sample { to?: string; company?: string; subject?: string; body?: string; error?: string }

const STATUS: Record<Campaign['status'], string> = {
  draft: 'bg-surfaceAlt text-textSecondary', pending_approval: 'bg-warning/15 text-warning', active: 'bg-success/15 text-success',
  paused: 'bg-danger/15 text-danger', completed: 'bg-info/15 text-info',
};

export default function EmailerCampaigns({ canEdit, canConfig }: EmailerPerms) {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [targets, setTargets] = useState<Target[]>([]);
  // `id` set means editing that campaign; absent means creating one.
  const [form, setForm] = useState<null | { id?: string; wasApproved?: boolean; name: string; groupId: string; targetId: string; brief: string; dailyNewCap: string; followupDays: string; minConfidence: string }>(null);
  const [previews, setPreviews] = useState<Record<string, Sample[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const fetchAll = useCallback(() => Promise.all([
    emailerApi<Campaign[]>('GET', '/campaigns'),
    fetch(`${API}/acquisition/lead-groups`, { headers: authHeaders() }).then((r) => r.json()).then((j) => (j.data ?? []) as Group[]),
    emailerApi<Target[]>('GET', '/targets'),
  ]), []);
  const apply = ([c, g, t]: [Campaign[], Group[], Target[]]) => { setCampaigns(c); setGroups(g.filter((x) => x.id !== 'unsorted')); setTargets(t); };
  const reload = useCallback(() => fetchAll().then(apply, (e) => setError(errorMessage(e))), [fetchAll]);
  useEffect(() => {
    let cancelled = false;
    fetchAll().then((d) => { if (!cancelled) apply(d); }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [fetchAll]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try { await fn(); await reload(); setError(null); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  };

  const save = () => form && act('create', async () => {
    const body = {
      name: form.name, groupId: form.groupId, targetId: form.targetId || null, brief: form.brief,
      dailyNewCap: Number(form.dailyNewCap) || 10, minConfidence: Number(form.minConfidence) || 70,
      followupDays: form.followupDays.split(',').map((x) => Number(x.trim())).filter((n) => n > 0),
    };
    if (form.id) await emailerApi('PATCH', `/campaigns/${form.id}`, body);
    else await emailerApi('POST', '/campaigns', body);
    setForm(null);
  });

  const edit = (c: Campaign) => setForm({
    id: c.id, wasApproved: c.status === 'active' || c.status === 'paused', name: c.name, groupId: c.groupId, targetId: c.targetId ?? '',
    brief: c.brief, dailyNewCap: String(c.dailyNewCap), followupDays: c.followupDays.join(', '), minConfidence: String(c.minConfidence),
  });

  const preview = async (id: string) => {
    setBusy(`p${id}`);
    try { const r = await emailerApi<{ samples: Sample[] }>('POST', `/campaigns/${id}/preview`, { count: 2 }); setPreviews((p) => ({ ...p, [id]: r.samples })); setError(null); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  };

  if (!campaigns) return error ? <ErrorLine error={error} /> : <Spinner />;
  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? id;

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-black">Campaigns</h3>
        {canEdit && !form && <button className={`${btnPrimary} ml-auto`} onClick={() => setForm({ name: '', groupId: groups[0]?.id ?? '', targetId: '', brief: '', dailyNewCap: '10', followupDays: '3, 7', minConfidence: '70' })}><Plus className="h-3.5 w-3.5" /> New campaign</button>}
      </div>

      {form && (
        <div className={`${card} grid gap-3 p-4 md:grid-cols-2`}>
          <div className="text-sm font-black md:col-span-2">{form.id ? `Edit "${form.name}"` : 'New campaign'}</div>
          {form.id && form.wasApproved && (
            <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs md:col-span-2">
              Changing the folder, target, brief, limits or follow-ups sends this campaign back for approval. Nothing is sent until it is approved again.
            </p>
          )}
          <label className="text-xs font-bold">Name<input className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="text-xs font-bold">Lead folder to email
            <select className={input} value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })}>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.leadCount})</option>)}
            </select>
          </label>
          <label className="text-xs font-bold">Target (for offer, call to action and fit)
            {/* Picking a target files the campaign against that target's folder, which is
                where its leads are — defaulting to the first folder in the list is how a
                production campaign ended up mailing an empty one. */}
            <select className={input} value={form.targetId} onChange={(e) => {
              const t = targets.find((x) => x.id === e.target.value);
              setForm({ ...form, targetId: e.target.value, groupId: t?.groupId ?? form.groupId });
            }}>
              <option value="">None</option>
              {targets.filter((t) => t.isActive).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-bold">New leads per day<input className={input} type="number" value={form.dailyNewCap} onChange={(e) => setForm({ ...form, dailyNewCap: e.target.value })} /></label>
          <label className="text-xs font-bold md:col-span-2">Brief — what we offer, to whom, the tone, the ask
            <textarea className={`${input} min-h-[100px]`} value={form.brief} onChange={(e) => setForm({ ...form, brief: e.target.value })}
              placeholder="We help owner-run dental clinics fill empty chairs with a simple patient-recall system. Friendly, brief, no hard sell. Ask for a 15-minute call." /></label>
          <label className="text-xs font-bold">Follow-up after (days, comma separated)<input className={input} value={form.followupDays} onChange={(e) => setForm({ ...form, followupDays: e.target.value })} /></label>
          <label className="text-xs font-bold">Minimum confidence (0–100)<input className={input} type="number" value={form.minConfidence} onChange={(e) => setForm({ ...form, minConfidence: e.target.value })} /></label>
          <div className="flex gap-2 md:col-span-2">
            <button className={btnPrimary} onClick={save} disabled={busy === 'create' || !form.name || !form.groupId || form.brief.length < 20}>{form.id ? 'Save changes' : 'Save as draft'}</button>
            <button className={btnGhost} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}

      {campaigns.length === 0 && !form && <p className={`${card} p-6 text-sm text-textSecondary`}>No campaigns yet. A campaign mails one lead folder, from one address, with one brief.</p>}

      {campaigns.map((c) => (
        <div key={c.id} className={`${card} p-4`}>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-black">{c.name}</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase ${STATUS[c.status]}`}>{c.status.replace('_', ' ')}</span>
                {c.live && <span className="flex items-center gap-1 text-[10px] font-black uppercase text-success"><Send className="h-3 w-3" /> live</span>}
              </div>
              <div className="text-xs text-textSecondary">
                {groupName(c.groupId)} · {c.dailyNewCap}/day · follow-ups after {c.followupDays.join(', ')} days · confidence ≥ {c.minConfidence}
                {c.approvedAt ? ` · approved ${when(c.approvedAt)}` : ''}
              </div>
              {c.pausedReason && <div className="mt-1 text-xs text-danger">Paused: {c.pausedReason}</div>}
              {c.warnings.map((w) => <div key={w} className="mt-1 text-xs font-bold text-warning">⚠ {w}</div>)}
              {c.status !== 'completed' && c.stats.eligibleNow === 0 && (
                <div className="mt-2 rounded-lg bg-warning/10 px-3 py-2 text-xs">
                  <b>Nothing in this folder can be emailed yet.</b>{' '}
                  {Object.keys(c.notEligible).length === 0 ? 'The folder has no new leads.' : Object.entries(c.notEligible).filter(([k]) => k !== 'eligible').map(([k, n]) => `${n} × ${k}`).join(' · ')}
                </div>
              )}
              <p className="mt-2 whitespace-pre-wrap text-sm">{c.brief}</p>
              <div className="mt-2 text-[11px] text-textSecondary">
                {c.stats.contacted} contacted · {c.stats.replied} replied · {c.stats.pendingFollowups} follow-ups pending · {c.stats.eligibleNow} eligible now
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {canEdit && c.status !== 'completed' && <button className={btnGhost} onClick={() => edit(c)}><Pencil className="h-3.5 w-3.5" /> Edit</button>}
              {canEdit && c.status !== 'completed' && <button className={btnGhost} disabled={busy === `p${c.id}`} onClick={() => preview(c.id)}><Eye className="h-3.5 w-3.5" /> {busy === `p${c.id}` ? 'Writing…' : 'Preview'}</button>}
              {canEdit && c.status === 'draft' && <button className={btnGhost} onClick={() => act(`s${c.id}`, () => emailerApi('POST', `/campaigns/${c.id}/submit`))}>Ask for approval</button>}
              {canConfig && (c.status === 'pending_approval' || c.status === 'draft') && (
                <button className={btnPrimary} onClick={() => confirm(`Approve "${c.name}"? The emailer will start mailing "${groupName(c.groupId)}" on schedule.`) && act(`a${c.id}`, () => emailerApi('POST', `/campaigns/${c.id}/approve`))}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                </button>
              )}
              {canEdit && c.status === 'active' && <button className={btnGhost} onClick={() => { const r = prompt('Why pause? (shown to everyone)', 'Paused by a person.'); if (r !== null) act(`x${c.id}`, () => emailerApi('POST', `/campaigns/${c.id}/pause`, { reason: r })); }}><Pause className="h-3.5 w-3.5" /> Pause</button>}
              {canConfig && c.status === 'paused' && <button className={btnGhost} onClick={() => act(`r${c.id}`, () => emailerApi('POST', `/campaigns/${c.id}/resume`))}><Play className="h-3.5 w-3.5" /> Resume</button>}
            </div>
          </div>
          {previews[c.id] && (
            <div className="mt-3 space-y-2">
              {previews[c.id].map((p, i) => (
                <div key={i} className="rounded-lg border border-border bg-surfaceAlt/50 p-3 text-sm">
                  <div className="text-[11px] text-textSecondary">To {p.to} · {p.company}</div>
                  {p.error ? <div className="text-danger">{p.error}</div> : <>
                    <div className="font-bold">{p.subject}</div>
                    <div className="mt-1 whitespace-pre-wrap">{p.body}</div>
                  </>}
                </div>
              ))}
              <p className="text-[11px] text-textSecondary">Samples only — nothing was sent or saved. The footer, sender and unsubscribe link are added at send time.</p>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
