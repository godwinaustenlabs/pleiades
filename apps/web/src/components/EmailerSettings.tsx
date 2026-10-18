import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Save, ShieldCheck, ShieldAlert, Key, History, Lock, RotateCcw, HelpCircle } from 'lucide-react';
import { emailerApi, WEEKDAYS, when } from '../lib/emailer';
import { errorMessage } from '../lib/errors';
import { card, btnGhost, btnPrimary, input, ErrorLine, Spinner } from './emailerUi';
import type { EmailerPerms } from './EmailerPanel';

/**
 * Every setting the emailer has, grouped as the plan lists them. Values are validated
 * by the server on save (a patch with one bad value saves none of it); the safety
 * floors are shown, locked. Provider keys are write-only — the page only ever sees
 * "set · last four". The sender health card runs live checks on the sender's domain.
 */

/** The settings as the server returns them (src/outreach/config.ts is the source of truth). */
interface Cfg {
  [key: string]: unknown;
  enabled: boolean; dry_run: boolean; actor_user_id: string | null; timezone: string;
  sender_mailbox_id: string | null; sender_name: string | null; signature: string | null;
  daily_limit: number; followups_count_toward_limit: boolean; daily_followup_limit: number;
  followup_count: number; followup_days: number[]; business_days_only: boolean; send_days: number[];
  send_window: { start: string; end: string }; send_gap_minutes: { min: number; max: number };
  warmup: { enabled: boolean; start: number; step: number }; transactional_reserve: number;
  postal_address: string | null; disclose_ai: boolean; allowed_countries: string[];
  discovery_timing: string; discovery_time: string; search_provider: string; verifier: string; report_time: string;
}
interface ConfigResponse {
  config: Cfg; defaults: Cfg;
  floors: { hardCeiling: number; maxBouncePausePct: number; maxEmailsPerLead: number };
  modelOptions: { chat: string[]; text: string[]; embed: string[] };
  providerKeys: { provider: string; set: boolean; source: string | null; last4: string | null; setAt: string | null }[];
  mailboxes: { id: string; address: string; displayName: string | null; isActive: boolean }[];
  blockers: string[];
  countryNotes: Record<string, string>;
}
interface Health { sender: string | null; checks: { id: string; label: string; ok: boolean | null; detail: string }[]; allGreen?: boolean }

const PROVIDER_LABEL: Record<string, string> = {
  tavily: 'Tavily (web search)', brave: 'Brave (web search)', serper: 'Serper (web search)',
  google_places: 'Google Places (Maps)', reoon: 'Reoon (email check)', zerobounce: 'ZeroBounce (email check)',
};

/** Module-level, not inside the component: defined there, every keystroke would remount the inputs and lose focus. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return <div className={card}><div className="border-b border-border px-4 py-3 text-sm font-black">{title}</div><div className="grid gap-3 p-4 md:grid-cols-2">{children}</div></div>;
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`block text-xs font-bold ${wide ? 'md:col-span-2' : ''}`}><span className="mb-1 block">{label}</span>{children}</label>;
}

export default function EmailerSettings({ canConfig }: EmailerPerms) {
  const [data, setData] = useState<ConfigResponse | null>(null);
  const [draft, setDraft] = useState<Cfg>({} as Cfg);
  const [people, setPeople] = useState<{ id: string; name: string | null; email: string }[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [history, setHistory] = useState<{ id: string; key: string; oldValue: string | null; newValue: string; changedAt: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const fetchAll = useCallback(() => Promise.all([
    emailerApi<ConfigResponse>('GET', '/config'),
    emailerApi<typeof people>('GET', '/people').catch(() => []),
    emailerApi<typeof history>('GET', '/config/history').catch(() => []),
  ]), []);
  const apply = useCallback(([d, p, h]: [ConfigResponse, typeof people, typeof history]) => { setData(d); setDraft(d.config); setPeople(p); setHistory(h); }, []);
  const reload = useCallback(() => fetchAll().then(apply, (e) => setError(errorMessage(e))), [fetchAll, apply]);
  useEffect(() => {
    let cancelled = false;
    fetchAll().then((d) => { if (!cancelled) apply(d); }, (e) => { if (!cancelled) setError(errorMessage(e)); });
    emailerApi<Health>('GET', '/health').then((h) => { if (!cancelled) setHealth(h); }, () => { /* shown as unknown */ });
    return () => { cancelled = true; };
  }, [fetchAll, apply]);

  const changed = useMemo(() => {
    if (!data) return {};
    return Object.fromEntries(Object.entries(draft).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(data.config[k])));
  }, [draft, data]);

  const save = async () => {
    setBusy(true);
    try { await emailerApi('PATCH', '/config', changed); await reload(); setError(null); setSaved(true); setTimeout(() => setSaved(false), 2500); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  const setKey = async (provider: string) => {
    const key = prompt(`Paste the ${PROVIDER_LABEL[provider]} API key. It is stored encrypted and never shown again.`);
    if (!key) return;
    try { await emailerApi('PUT', `/keys/${provider}`, { key }); await reload(); } catch (e) { setError(errorMessage(e)); }
  };

  if (!data) return error ? <ErrorLine error={error} /> : <Spinner />;
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  const dis = !canConfig;
  const num = (k: string, props: Record<string, unknown> = {}) => (
    <input type="number" className={input} disabled={dis} value={(draft[k] as number | null) ?? ''} onChange={(e) => set(k, e.target.value === '' ? null : Number(e.target.value))} {...props} />
  );
  const text = (k: string, placeholder = '') => (
    <input className={input} disabled={dis} value={(draft[k] as string | null) ?? ''} placeholder={placeholder} onChange={(e) => set(k, e.target.value || null)} />
  );
  const check = (k: string, label: string) => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={dis} checked={!!draft[k]} onChange={(e) => set(k, e.target.checked)} /> {label}</label>
  );
  const list = (k: string, placeholder: string, upper = false) => (
    <input className={input} disabled={dis} placeholder={placeholder} value={((draft[k] as string[] | undefined) ?? []).join(', ')}
      onChange={(e) => set(k, e.target.value.split(',').map((x) => (upper ? x.trim().toUpperCase() : x.trim())).filter(Boolean))} />
  );
  const model = (k: string, options: string[]) => (
    <div className="flex gap-2">
      <select className={input} disabled={dis} value={options.includes(String(draft[k])) ? String(draft[k]) : 'custom'} onChange={(e) => e.target.value !== 'custom' && set(k, e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
        <option value="custom">Custom…</option>
      </select>
      {!options.includes(String(draft[k])) && <input className={input} disabled={dis} value={String(draft[k] ?? '')} onChange={(e) => set(k, e.target.value)} placeholder="@cf/vendor/model" />}
    </div>
  );

  return (
    <div className="space-y-4 pb-20">
      <ErrorLine error={error} />
      {!canConfig && <div className={`${card} p-3 text-xs text-textSecondary`}>You can see these settings but not change them (that needs acquisition / emailer_config edit).</div>}

      {data.blockers.length > 0 && (
        <div className={`${card} border-warning/40 p-4 text-sm`}>
          <div className="mb-1 text-xs font-black uppercase tracking-widest text-warning">Live sending needs</div>
          <ul className="list-disc pl-5">{data.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}

      <Section title="General">
        {check('enabled', 'Emailer on (the kill switch — off stops everything at once)')}
        {check('dry_run', 'Test mode: write AI-marked drafts, send nothing')}
        <Field label="Runs as (whose permissions background work uses — needs emailer edit)">
          <select className={input} disabled={dis} value={draft.actor_user_id ?? ''} onChange={(e) => set('actor_user_id', e.target.value || null)}>
            <option value="">Nobody — nothing runs</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}
          </select>
        </Field>
        <Field label="Timezone">{text('timezone', 'Asia/Karachi')}</Field>
      </Section>

      <Section title="Sending">
        <Field label="Sender address (an Acquisition mailbox)">
          <select className={input} disabled={dis} value={draft.sender_mailbox_id ?? ''} onChange={(e) => set('sender_mailbox_id', e.target.value || null)}>
            <option value="">Not chosen</option>
            {data.mailboxes.filter((m) => m.isActive).map((m) => <option key={m.id} value={m.id}>{m.address}{m.displayName ? ` (${m.displayName})` : ''}</option>)}
          </select>
        </Field>
        <Field label="Sender name">{text('sender_name', 'Sara from Godwin Austen Labs')}</Field>
        <Field label="Signature" wide>
          <textarea className={`${input} min-h-[60px]`} disabled={dis} value={draft.signature ?? ''} onChange={(e) => set('signature', e.target.value || null)} />
        </Field>
        <Field label={`Daily email limit (max ${data.floors.hardCeiling})`}>{num('daily_limit', { min: 1, max: data.floors.hardCeiling })}</Field>
        <div className="space-y-2 pt-5">{check('followups_count_toward_limit', 'Follow-ups count toward the daily limit')}</div>
        {!draft.followups_count_toward_limit && <Field label="Daily follow-up limit">{num('daily_followup_limit', { min: 0 })}</Field>}
        <Field label={`Number of follow-ups (max ${data.floors.maxEmailsPerLead - 1})`}>{num('followup_count', { min: 0, max: data.floors.maxEmailsPerLead - 1 })}</Field>
        <Field label="Days between touches (comma separated)">
          <input className={input} disabled={dis} value={(draft.followup_days ?? []).join(', ')} onChange={(e) => set('followup_days', e.target.value.split(',').map((x) => Number(x.trim())).filter((n) => n > 0))} />
        </Field>
        <div className="pt-5">{check('business_days_only', 'Count business days only')}</div>
        <Field label="Send days" wide>
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((d, i) => {
              const on = (draft.send_days ?? []).includes(i + 1);
              return <button key={d} type="button" disabled={dis} onClick={() => set('send_days', on ? draft.send_days.filter((x: number) => x !== i + 1) : [...draft.send_days, i + 1].sort())}
                className={`rounded-full px-3 py-1 text-[11px] font-bold ${on ? 'bg-module/15 text-module' : 'bg-surfaceAlt text-textSecondary'}`}>{d}</button>;
            })}
          </div>
        </Field>
        <Field label="Send window">
          <div className="flex items-center gap-2">
            <input type="time" className={input} disabled={dis} value={draft.send_window?.start ?? ''} onChange={(e) => set('send_window', { ...draft.send_window, start: e.target.value })} />
            <span>to</span>
            <input type="time" className={input} disabled={dis} value={draft.send_window?.end ?? ''} onChange={(e) => set('send_window', { ...draft.send_window, end: e.target.value })} />
          </div>
        </Field>
        <Field label="Gap between sends (minutes)">
          <div className="flex items-center gap-2">
            <input type="number" className={input} disabled={dis} value={draft.send_gap_minutes?.min ?? ''} onChange={(e) => set('send_gap_minutes', { ...draft.send_gap_minutes, min: Number(e.target.value) })} />
            <span>to</span>
            <input type="number" className={input} disabled={dis} value={draft.send_gap_minutes?.max ?? ''} onChange={(e) => set('send_gap_minutes', { ...draft.send_gap_minutes, max: Number(e.target.value) })} />
          </div>
        </Field>
        <Field label="Warm-up for a new sender">
          <div className="flex items-center gap-2">
            <input type="checkbox" disabled={dis} checked={!!draft.warmup?.enabled} onChange={(e) => set('warmup', { ...draft.warmup, enabled: e.target.checked })} />
            <span className="text-[11px]">start</span><input type="number" className={input} disabled={dis} value={draft.warmup?.start ?? ''} onChange={(e) => set('warmup', { ...draft.warmup, start: Number(e.target.value) })} />
            <span className="text-[11px]">+/day</span><input type="number" className={input} disabled={dis} value={draft.warmup?.step ?? ''} onChange={(e) => set('warmup', { ...draft.warmup, step: Number(e.target.value) })} />
          </div>
        </Field>
        <Field label="Reserved for password resets and notifications (of Resend's 90/day)">{num('transactional_reserve', { min: 0, max: 90 })}</Field>
        <Field label="Company postal address (in every footer — required to send)" wide>{text('postal_address', 'Godwin Austen Labs, …, Lahore, Pakistan')}</Field>
        {check('disclose_ai', 'Add a line saying the email was drafted with AI')}
      </Section>

      <Section title="Targeting and quality">
        <Field label="Countries that may be emailed (two-letter codes)" wide>{list('allowed_countries', 'PK, AE, GB', true)}</Field>
        {(draft.allowed_countries ?? []).filter((cc: string) => data.countryNotes[cc]).map((cc: string) => (
          <p key={cc} className="flex gap-1.5 text-[11px] text-textSecondary md:col-span-2"><HelpCircle className="mt-0.5 h-3 w-3 shrink-0" /> {data.countryNotes[cc]}</p>
        ))}
        <Field label="When to find each day's leads">
          <div className="flex gap-2">
            <select className={input} disabled={dis} value={draft.discovery_timing} onChange={(e) => set('discovery_timing', e.target.value)}>
              <option value="evening_before">The evening before</option><option value="same_morning">The same day</option>
            </select>
            <input type="time" className={input} disabled={dis} value={draft.discovery_time ?? ''} onChange={(e) => set('discovery_time', e.target.value)} />
          </div>
        </Field>
        <Field label="Minimum confidence (default for campaigns)">{num('min_confidence', { min: 0, max: 100 })}</Field>
        <Field label="Minimum fit (when a target sets none)">{num('min_fit', { min: 0, max: 100 })}</Field>
        <Field label="Similarity below which a lead is not judged (0–1)">{num('min_similarity', { min: 0, max: 1, step: 0.05 })}</Field>
        <div className="space-y-2">
          {check('use_places', 'Search Google Maps')}
          {check('use_search', 'Search the web')}
          {check('send_to_role_addresses', 'Email role addresses such as info@')}
          {check('send_to_likely_valid', 'Email addresses that pass the built-in checks (no paid check)')}
        </div>
      </Section>

      <Section title="AI models (Workers AI)">
        <Field label="Chat assistant">{model('model_chat', data.modelOptions.chat)}</Field>
        <Field label="Reading websites">{model('model_extract', data.modelOptions.text)}</Field>
        <Field label="Judging fit">{model('model_judge', data.modelOptions.text)}</Field>
        <Field label="Writing emails">{model('model_write', data.modelOptions.text)}</Field>
        <Field label="Sorting replies">{model('model_classify', data.modelOptions.text)}</Field>
        <Field label="Embeddings">{model('model_embed', data.modelOptions.embed)}</Field>
        <Field label="Daily neuron budget (Workers AI free allowance is 10,000, shared)">{num('neuron_budget', { min: 0 })}</Field>
      </Section>

      <Section title="Data sources and daily limits">
        <Field label="Web search provider">
          <select className={input} disabled={dis} value={draft.search_provider} onChange={(e) => set('search_provider', e.target.value)}>
            <option value="tavily">Tavily (free, 1,000/month)</option><option value="brave">Brave</option><option value="serper">Serper</option><option value="none">None</option>
          </select>
        </Field>
        <Field label="Email checking">
          <select className={input} disabled={dis} value={draft.verifier} onChange={(e) => set('verifier', e.target.value)}>
            <option value="none">Built-in checks only (free)</option><option value="reoon">Reoon (600 free/month)</option><option value="zerobounce">ZeroBounce (100 free/month)</option>
          </select>
        </Field>
        <Field label="Google Maps searches per day">{num('places_daily_limit', { min: 0 })}</Field>
        <Field label="Web searches per day">{num('search_daily_limit', { min: 0 })}</Field>
        <Field label="Email checks per day">{num('verify_daily_limit', { min: 0 })}</Field>
        <Field label="Page extractions per day (JavaScript sites)">{num('extract_daily_limit', { min: 0 })}</Field>
        <Field label="Jobs run at once">{num('concurrency', { min: 1, max: 10 })}</Field>
        <div className="space-y-1 md:col-span-2">
          <div className="text-xs font-bold">API keys</div>
          {data.providerKeys.map((k) => (
            <div key={k.provider} className="flex items-center gap-2 text-sm">
              <Key className="h-3.5 w-3.5 text-textSecondary" />
              <span className="w-56">{PROVIDER_LABEL[k.provider]}</span>
              <span className={k.set ? 'text-success' : 'text-textSecondary'}>{k.set ? `set ✓ ··${k.last4}${k.source === 'worker_secret' ? ' (Worker secret)' : ''}` : 'not set'}</span>
              {canConfig && <button className={`${btnGhost} ml-auto py-1`} onClick={() => setKey(k.provider)}>{k.set ? 'Replace' : 'Set'}</button>}
              {canConfig && k.source === 'settings' && <button className={`${btnGhost} py-1`} onClick={() => emailerApi('DELETE', `/keys/${k.provider}`).then(reload, (e) => setError(errorMessage(e)))}>Clear</button>}
            </div>
          ))}
        </div>
      </Section>

      <Section title="People">
        <Field label="Daily report goes to (emails, comma separated)" wide>{list('report_recipients', 'you@godwinausten.org')}</Field>
        <Field label="Report time">
          <input type="time" className={input} disabled={dis} value={draft.report_time ?? ''} onChange={(e) => set('report_time', e.target.value)} />
        </Field>
        <Field label="Replies are reported at once to (emails, comma separated)" wide>{list('reply_alert_recipients', 'sales-lead@godwinausten.org')}</Field>
      </Section>

      <Section title="Safety">
        <Field label={`Auto-pause when the 7-day bounce rate exceeds (%, max ${data.floors.maxBouncePausePct})`}>{num('bounce_pause_pct', { min: 0.5, max: data.floors.maxBouncePausePct, step: 0.5 })}</Field>
        <div className="space-y-1 text-xs text-textSecondary">
          {['A spam complaint always pauses the campaign', 'Every email carries the postal address and an unsubscribe link', 'A campaign is never sent without a person approving it', `No more than ${data.floors.hardCeiling} emails a day, ${data.floors.maxEmailsPerLead} per lead`].map((t) => (
            <div key={t} className="flex items-center gap-1.5"><Lock className="h-3 w-3" /> {t}</div>
          ))}
        </div>
      </Section>

      <div className={card}>
        <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-black">
          {health?.allGreen ? <ShieldCheck className="h-4 w-4 text-success" /> : <ShieldAlert className="h-4 w-4 text-warning" />} Sender health
          <span className="ml-auto text-[11px] font-normal text-textSecondary">{health?.sender ?? 'Choose a sender address'}</span>
        </div>
        {health?.checks?.length ? (
          <ul className="divide-y divide-border">
            {health.checks.map((ch) => (
              <li key={ch.id} className="flex gap-2 px-4 py-2 text-sm">
                <span className={ch.ok === true ? 'text-success' : ch.ok === false ? 'text-danger' : 'text-textSecondary'}>{ch.ok === true ? '●' : ch.ok === false ? '●' : '○'}</span>
                <span className="w-72 font-bold">{ch.label}</span><span className="text-textSecondary">{ch.detail}</span>
              </li>
            ))}
          </ul>
        ) : <p className="px-4 py-4 text-xs text-textSecondary">{health ? 'No sender chosen yet.' : 'Checking…'}</p>}
      </div>

      {history.length > 0 && (
        <div className={card}>
          <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-black"><History className="h-4 w-4" /> Recent changes</div>
          <ul className="divide-y divide-border">
            {history.slice(0, 15).map((h) => (
              <li key={h.id} className="flex items-center gap-2 px-4 py-2 text-xs">
                <span className="w-40 font-bold">{h.key}</span>
                <span className="flex-1 truncate text-textSecondary">{h.oldValue ?? '(default)'} → {h.newValue}</span>
                <span className="text-textSecondary">{when(h.changedAt)}</span>
                {canConfig && <button className={`${btnGhost} py-1`} onClick={() => emailerApi('POST', `/config/revert/${h.id}`).then(reload, (e) => setError(errorMessage(e)))}><RotateCcw className="h-3 w-3" /> Revert</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {canConfig && Object.keys(changed).length > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-20 mx-auto flex w-fit items-center gap-3 rounded-full border border-border bg-surface px-4 py-2 shadow-lg">
          <span className="text-xs">{Object.keys(changed).length} unsaved change(s)</span>
          <button className={btnGhost} onClick={() => setDraft(data.config)}>Discard</button>
          <button className={btnPrimary} onClick={save} disabled={busy}><Save className="h-3.5 w-3.5" /> Save</button>
        </div>
      )}
      {saved && <div className="fixed bottom-4 right-4 z-20 rounded-lg bg-success px-3 py-2 text-xs font-bold text-white">Saved</div>}
    </div>
  );
}
