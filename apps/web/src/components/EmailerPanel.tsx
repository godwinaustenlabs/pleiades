import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles, Send, Loader2, Play, Power, FlaskConical, Target as TargetIcon, Megaphone, Activity, Settings2, MessageSquare } from 'lucide-react';
import { emailerApi, when, type EmailerStatus } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import EmailerTargets from './EmailerTargets';
import EmailerCampaigns from './EmailerCampaigns';
import EmailerRuns from './EmailerRuns';
import EmailerSettings from './EmailerSettings';
import { card, btnGhost, btnPrimary, input, ErrorLine, Spinner } from './emailerUi';

/**
 * Acquisition → AI Emailer.
 *
 * Six views over one server: Overview (state, what blocks live sending, today's
 * budgets), Chat (the assistant — it drafts and explains, it cannot approve or send),
 * Targets (niche, places, notes → rubric, and the week's schedule), Campaigns
 * (drafts, approval, pause), Runs (what the background work did) and Settings.
 * Who may do what is decided by the server; buttons a person cannot use are hidden.
 */

type View = 'overview' | 'chat' | 'targets' | 'campaigns' | 'runs' | 'settings';

export interface EmailerPerms {
  canEdit: boolean;
  canConfigView: boolean;
  canConfig: boolean;
}

export default function EmailerPanel(perms: EmailerPerms) {
  const [view, setView] = useState<View>('overview');
  const views: { id: View; label: string; icon: typeof Sparkles; show: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: Activity, show: true },
    { id: 'chat', label: 'Chat', icon: MessageSquare, show: perms.canEdit },
    { id: 'targets', label: 'Targets', icon: TargetIcon, show: true },
    { id: 'campaigns', label: 'Campaigns', icon: Megaphone, show: true },
    { id: 'runs', label: 'Runs', icon: Play, show: true },
    { id: 'settings', label: 'Settings', icon: Settings2, show: perms.canConfigView },
  ];
  return (
    <div className="space-y-4">
      <div className="scroll-x no-scrollbar flex gap-1 rounded-xl border border-border bg-surface p-1.5">
        {views.filter((v) => v.show).map((v) => (
          <button key={v.id} onClick={() => setView(v.id)} aria-pressed={view === v.id}
            className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[11px] font-bold transition-all ${view === v.id ? 'bg-module/10 text-module' : 'text-textSecondary hover:bg-surfaceAlt'}`}>
            <v.icon className="h-3.5 w-3.5" /> {v.label}
          </button>
        ))}
      </div>
      {view === 'overview' && <Overview {...perms} onOpen={setView} />}
      {view === 'chat' && <Chat />}
      {view === 'targets' && <EmailerTargets {...perms} />}
      {view === 'campaigns' && <EmailerCampaigns {...perms} />}
      {view === 'runs' && <EmailerRuns />}
      {view === 'settings' && <EmailerSettings {...perms} />}
    </div>
  );
}

function Overview({ canConfig, onOpen }: EmailerPerms & { onOpen: (v: View) => void }) {
  const [status, setStatus] = useState<EmailerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchStatus = useCallback(() => emailerApi<EmailerStatus>('GET', '/status'), []);
  useEffect(() => {
    let cancelled = false;
    fetchStatus().then((s) => { if (!cancelled) setStatus(s); }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [fetchStatus]);

  const tick = async () => {
    setBusy(true);
    try { await emailerApi('POST', '/tick'); setStatus(await fetchStatus()); setError(null); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  if (!status) return error ? <ErrorLine error={error} /> : <Spinner />;
  const mode = !status.enabled ? { label: 'Switched off', tone: 'text-textSecondary', icon: Power }
    : status.dryRun ? { label: 'Test mode — drafts only, nothing is sent', tone: 'text-warning', icon: FlaskConical }
      : { label: 'Live — sending on schedule', tone: 'text-success', icon: Send };

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      <div className={`${card} flex flex-wrap items-center gap-3 p-4`}>
        <mode.icon className={`h-5 w-5 ${mode.tone}`} />
        <div className="min-w-0 flex-1">
          <div className={`text-sm font-black ${mode.tone}`}>{mode.label}</div>
          <div className="text-[11px] text-textSecondary">Today is {status.today} ({status.timezone}). Jobs: {status.jobs.queued} queued, {status.jobs.running} running, {status.jobs.failed} failed.</div>
        </div>
        {canConfig && <button onClick={tick} disabled={busy} className={btnGhost}><Play className="h-3.5 w-3.5" /> Run a tick now</button>}
        {canConfig && <button onClick={() => onOpen('settings')} className={btnGhost}><Settings2 className="h-3.5 w-3.5" /> Settings</button>}
      </div>

      {status.blockers.length > 0 && (
        <div className={`${card} border-warning/40 p-4`}>
          <div className="mb-1 text-xs font-black uppercase tracking-widest text-warning">Before live sending</div>
          <ul className="list-disc space-y-0.5 pl-5 text-sm">{status.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {Object.entries(status.usage).map(([k, u]) => (
          <div key={k} className={`${card} p-3`}>
            <div className="text-[10px] font-black uppercase tracking-widest text-textSecondary">{k}</div>
            <div className="text-lg font-black">{u.used}<span className="text-xs font-bold text-textSecondary"> / {u.limit}</span></div>
            <div className="mt-1 h-1 rounded bg-surfaceAlt"><div className={`h-1 rounded ${u.used >= u.limit ? 'bg-danger' : 'bg-module'}`} style={{ width: `${Math.min(100, u.limit ? (u.used / u.limit) * 100 : 0)}%` }} /></div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className={card}>
          <div className="border-b border-border px-4 py-3 text-sm font-black">Campaigns</div>
          {status.campaigns.length === 0 ? <p className="px-4 py-6 text-xs text-textSecondary">None yet. Create one under Campaigns.</p> : (
            <ul className="divide-y divide-border">
              {status.campaigns.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span className="truncate font-bold">{c.name}</span>
                  <span className="shrink-0 text-[11px] text-textSecondary">{c.status.replace('_', ' ')}{c.pausedReason ? ` — ${c.pausedReason}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className={card}>
          <div className="border-b border-border px-4 py-3 text-sm font-black">Recent runs</div>
          {status.runs.length === 0 ? <p className="px-4 py-6 text-xs text-textSecondary">Nothing has run yet.</p> : (
            <ul className="divide-y divide-border">
              {status.runs.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span className="font-bold capitalize">{r.kind}</span>
                  <span className="truncate text-[11px] text-textSecondary">{r.status}{r.error ? ` — ${r.error}` : ''} · {when(r.startedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Chat() {
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; content: string }[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    emailerApi<{ history: { role: 'user' | 'assistant'; content: string }[] }>('GET', '/chat').then(
      (d) => { if (!cancelled) setMessages(d.history ?? []); },
      () => { if (!cancelled) setMessages([]); },
    );
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages, busy]);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    setMessages((m) => [...(m ?? []), { role: 'user', content: text }]);
    setBusy(true);
    try {
      const r = await emailerApi<{ reply: string }>('POST', '/chat', { message: text });
      setMessages((m) => [...(m ?? []), { role: 'assistant', content: r.reply }]);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${card} flex h-[65dvh] flex-col`}>
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <Sparkles className="h-4 w-4 text-module" />
        <span className="text-sm font-black">Assistant</span>
        <span className="ml-auto text-[11px] text-textSecondary">Drafts and explains. It cannot approve, change settings or send.</span>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages === null ? <Spinner /> : messages.length === 0 ? (
          <p className="text-sm text-textSecondary">Try: “Set up a target for private dental clinics in Lahore and Karachi, owner-run only, 4+ stars” or “Why was Smile Dental scored 45?”</p>
        ) : messages.map((m, i) => (
          <div key={i} className={`max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${m.role === 'user' ? 'ml-auto bg-module/10' : 'bg-surfaceAlt'}`}>{m.content}</div>
        ))}
        {busy && <div className="flex items-center gap-2 text-xs text-textSecondary"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Working…</div>}
        <div ref={end} />
      </div>
      <ErrorLine error={error} />
      <div className="flex gap-2 border-t border-border p-3">
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder="Ask the emailer…" className={`${input} resize-none`}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button onClick={send} disabled={busy || !draft.trim()} className={btnPrimary} aria-label="Send"><Send className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
