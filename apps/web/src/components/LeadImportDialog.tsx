import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Loader2, Upload, X, Check, AlertTriangle } from 'lucide-react';
import { API, authHeaders } from '../lib/auth';
import { errorMessage } from '../lib/errors';
import {
  CORE_FIELDS, buildRows, groupFields, newFields, suggestMapping,
  type ColumnPlan, type GroupFieldDef, type CoreKey, type FieldType, type Target,
} from '../lib/leadImport';
import { SPREADSHEET_ACCEPT, readSpreadsheet, type Sheet } from '../lib/spreadsheet';
import type { LeadGroup } from './LeadGroupsBar';

/**
 * New group / import into a group, from a CSV, Excel, OpenDocument or Numbers file.
 *
 * The file is read here, in the browser; columns are matched to lead fields by the
 * rules in lib/leadImport.ts and every match is shown for the person to change before
 * anything is written. Columns that are not a built-in field become fields of the
 * group, and appear as columns of the grid when the group is open. Rows go to the
 * server 100 at a time; an address that is already a lead never becomes a second one.
 */

const BATCH = 100;
const TYPES: FieldType[] = ['text', 'number', 'date', 'url', 'email', 'phone'];

interface Result { created: number; updated: number; moved: number; skipped: number; invalidEmails: number; fieldsAdded: number }

export default function LeadImportDialog({
  groups, initialGroupId, initialFile, mode, onClose, onDone,
}: {
  groups: LeadGroup[];
  /** The group to import into; null to start on "new group". */
  initialGroupId: string | null;
  initialFile?: File | null;
  /** `new`: the New group button — a file is optional. `import`: a file is the point. */
  mode: 'new' | 'import';
  onClose: () => void;
  onDone: (groupId: string) => void;
}) {
  const real = groups.filter((g) => g.id !== 'unsorted');
  const [dest, setDest] = useState<'new' | string>(initialGroupId && real.some((g) => g.id === initialGroupId) ? initialGroupId : 'new');
  const [name, setName] = useState(initialFile ? initialFile.name.replace(/\.[^.]+$/, '') : '');
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [plans, setPlans] = useState<ColumnPlan[]>([]);
  const [onDuplicate, setOnDuplicate] = useState<'fill' | 'skip'>('fill');
  const [moveExisting, setMoveExisting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<(Result & { groupId: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const destGroup = real.find((g) => g.id === dest) ?? null;
  const existing = groupFields(destGroup);

  const plan = (s: Sheet, ex: GroupFieldDef[]) => setPlans(suggestMapping(s.headers, s.rows, ex));

  const pick = async (f: File | null) => {
    setError(null); setSheets(null); setPlans([]); setFile(f);
    if (!f) return;
    if (dest === 'new' && !name.trim()) setName(f.name.replace(/\.[^.]+$/, ''));
    setBusy(true);
    try {
      const s = await readSpreadsheet(f);
      setSheets(s); setSheetIdx(0); plan(s[0], existing);
    } catch (e) {
      setError(errorMessage(e, 'Could not read that file.'));
    } finally { setBusy(false); }
  };

  // A file handed in by the grid's import button is read once, on open.
  const started = useRef(false);
  useEffect(() => {
    if (initialFile && !started.current) { started.current = true; void pick(initialFile); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const sheet = sheets?.[sheetIdx] ?? null;
  const rows = useMemo(() => (sheet ? buildRows(sheet.rows, plans) : []), [sheet, plans]);
  const withEmail = rows.filter((r) => r.core.email).length;
  const usedCore = new Map<CoreKey, number>();
  plans.forEach((p) => { if (p.target.kind === 'core') usedCore.set(p.target.key, (usedCore.get(p.target.key) ?? 0) + 1); });

  const setTarget = (i: number, t: Target) => setPlans((ps) => ps.map((p) => (p.index === i ? { ...p, target: t, reason: 'Chosen by you' } : p)));
  const choose = (p: ColumnPlan, value: string) => {
    if (value === 'skip') return setTarget(p.index, { kind: 'skip' });
    if (value === 'custom') {
      const label = p.header.trim() || `Column ${p.index + 1}`;
      const prior = existing.find((f) => f.label.toLowerCase() === label.toLowerCase());
      if (prior) return setTarget(p.index, { kind: 'custom', ...prior });
      const taken = new Set([...existing.map((f) => f.key), ...plans.filter((q) => q.target.kind === 'custom').map((q) => (q.target as { key: string }).key)]);
      let key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'field';
      if (!/^[a-z]/.test(key)) key = `f_${key}`;
      const base = key;
      for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
      return setTarget(p.index, { kind: 'custom', key, label, type: 'text' });
    }
    if (value.startsWith('existing:')) {
      const f = existing.find((x) => x.key === value.slice(9));
      if (f) setTarget(p.index, { kind: 'custom', ...f });
      return;
    }
    setTarget(p.index, { kind: 'core', key: value as CoreKey });
  };

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${API}/acquisition/lead-groups${path}`, {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    return json.data;
  };

  const run = async () => {
    setError(null);
    if (dest === 'new' && !name.trim()) { setError('Name the new group.'); return; }
    if (mode === 'import' && !sheet) { setError('Choose a file.'); return; }
    if (sheet && rows.length === 0) { setError('No column is being imported — map at least one.'); return; }
    if (usedCore.size && [...usedCore.values()].some((n) => n > 1)) { setError('Two columns are mapped to the same field. Pick one, or make the other its own field.'); return; }
    setBusy(true);
    let groupId = dest;
    try {
      if (dest === 'new') {
        const g = await post('', { name: name.trim(), kind: sheet ? 'import' : 'manual' });
        groupId = g.id;
      }
      if (!sheet) { onDone(groupId); return; }
      const fields = newFields(plans, existing);
      const total: Result = { created: 0, updated: 0, moved: 0, skipped: 0, invalidEmails: 0, fieldsAdded: 0 };
      setProgress({ done: 0, total: rows.length });
      for (let i = 0; i < rows.length; i += BATCH) {
        const r: Result = await post(`/${groupId}/import`, {
          // Field definitions travel with the first batch; later ones find them on the group.
          fields: i === 0 ? fields : [], rows: rows.slice(i, i + BATCH), onDuplicate, moveExisting, fileName: file?.name,
        });
        (Object.keys(total) as (keyof Result)[]).forEach((k) => { total[k] += r[k] ?? 0; });
        setProgress({ done: Math.min(i + BATCH, rows.length), total: rows.length });
      }
      setResult({ ...total, groupId });
    } catch (e) {
      // The group exists once created, whatever happened after: point a retry at it
      // rather than creating a second one, and say so.
      const made = dest === 'new' && groupId !== 'new';
      setError(`${errorMessage(e)}${made ? ' The group was created; rows imported before this error are in it, and trying again imports into it.' : ''}`);
      if (made) setDest(groupId);
    } finally { setBusy(false); }
  };

  const valueOf = (t: Target) => (t.kind === 'skip' ? 'skip' : t.kind === 'core' ? t.key
    : existing.some((f) => f.key === t.key) ? `existing:${t.key}` : 'custom');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={busy ? undefined : onClose}>
      <div className="sheet max-h-[90dvh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-border bg-background p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-module" />
          <h2 className="flex-1 text-base font-black">{mode === 'new' ? 'New lead group' : 'Import leads'}</h2>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="rounded-lg p-1.5 hover:bg-surfaceAlt"><X className="h-4 w-4" /></button>
        </div>

        {result ? (
          <div className="space-y-4 text-sm">
            <div className="flex items-center gap-2 font-bold text-success"><Check className="h-4 w-4" /> Import finished</div>
            <ul className="space-y-1 text-textSecondary">
              <li><b className="text-textPrimary">{result.created}</b> new lead{result.created === 1 ? '' : 's'} added to the group</li>
              {result.updated > 0 && <li><b className="text-textPrimary">{result.updated}</b> existing lead{result.updated === 1 ? '' : 's'} {onDuplicate === 'fill' ? 'had blank fields filled in' : 'updated'}{result.moved ? `, ${result.moved} moved into this group` : moveExisting ? '' : ' (they stay in their own group)'}</li>}
              {result.skipped > 0 && <li><b className="text-textPrimary">{result.skipped}</b> row{result.skipped === 1 ? '' : 's'} skipped (repeats in the file, or nothing new)</li>}
              {result.invalidEmails > 0 && <li className="text-warning"><b>{result.invalidEmails}</b> email value{result.invalidEmails === 1 ? ' was' : 's were'} not a valid address and left out</li>}
              {result.fieldsAdded > 0 && <li><b className="text-textPrimary">{result.fieldsAdded}</b> new column{result.fieldsAdded === 1 ? '' : 's'} added to the group</li>}
            </ul>
            <div className="flex justify-end"><button onClick={() => onDone(result.groupId)} className="rounded-lg bg-module px-4 py-2 text-xs font-bold text-white">Open the group</button></div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-textSecondary">Into</span>
                <select value={dest} disabled={busy} onChange={(e) => { setDest(e.target.value); if (sheet) plan(sheet, groupFields(real.find((g) => g.id === e.target.value))); }}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2">
                  <option value="new">A new group…</option>
                  {real.filter((g) => g.id !== 'lgrp_website').map((g) => <option key={g.id} value={g.id}>{g.name} ({g.leadCount})</option>)}
                </select>
              </label>
              {dest === 'new' && (
                <label className="block">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-textSecondary">Group name</span>
                  <input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. London dentists (Oct)"
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2" />
                </label>
              )}
            </div>

            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-border bg-surface p-4 hover:border-module">
              <Upload className="h-5 w-5 text-module" />
              <span className="flex-1">
                <span className="block font-bold">{file ? file.name : mode === 'new' ? 'Attach a spreadsheet (optional)' : 'Choose a spreadsheet'}</span>
                <span className="text-[11px] text-textSecondary">CSV, Excel (.xlsx, .xls), OpenDocument (.ods) or Apple Numbers (.numbers). Read in your browser; nothing is uploaded until you import.</span>
              </span>
              <input type="file" accept={SPREADSHEET_ACCEPT} className="hidden" disabled={busy} onChange={(e) => pick(e.target.files?.[0] ?? null)} />
            </label>

            {sheets && sheets.length > 1 && (
              <label className="block">
                <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-textSecondary">Sheet</span>
                <select value={sheetIdx} onChange={(e) => { const i = Number(e.target.value); setSheetIdx(i); plan(sheets[i], existing); }}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2">
                  {sheets.map((s, i) => <option key={s.name} value={i}>{s.name} — {s.rows.length} rows</option>)}
                </select>
              </label>
            )}

            {sheet && (
              <>
                <p className="text-[11px] text-textSecondary">
                  <b className="text-textPrimary">{sheet.rows.length}</b> rows, <b className="text-textPrimary">{withEmail}</b> with an email address.
                  Each column below is matched to a lead field by its header or its values — change any you disagree with.
                  Columns that are not a standard field become columns of this group.
                </p>
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-surfaceAlt text-[10px] uppercase tracking-wide text-textSecondary">
                      <tr><th className="p-2">Column in file</th><th className="p-2">Sample</th><th className="p-2">Import as</th><th className="p-2">Type</th></tr>
                    </thead>
                    <tbody>
                      {plans.map((p) => {
                        const dup = p.target.kind === 'core' && (usedCore.get(p.target.key) ?? 0) > 1;
                        return (
                          <tr key={p.index} className="border-t border-border align-top">
                            <td className="p-2 font-bold">{p.header}<div className="font-normal text-[10px] text-textSecondary">{p.reason}</div></td>
                            <td className="max-w-[14rem] p-2 text-textSecondary"><div className="truncate">{p.samples.join(' · ') || '—'}</div></td>
                            <td className="p-2">
                              <select value={valueOf(p.target)} disabled={busy} onChange={(e) => choose(p, e.target.value)}
                                className={`w-full rounded-lg border bg-surface px-2 py-1.5 ${dup ? 'border-danger' : 'border-border'}`}>
                                <option value="skip">Don't import</option>
                                <optgroup label="Lead fields">
                                  {CORE_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                                </optgroup>
                                {existing.length > 0 && (
                                  <optgroup label="This group's fields">
                                    {existing.map((f) => <option key={f.key} value={`existing:${f.key}`}>{f.label}</option>)}
                                  </optgroup>
                                )}
                                <option value="custom">New group field: “{p.header}”</option>
                              </select>
                              {dup && <div className="mt-1 text-[10px] text-danger">Another column is already this field.</div>}
                            </td>
                            <td className="p-2">
                              {p.target.kind === 'custom' && !existing.some((f) => f.key === (p.target as { key: string }).key) ? (
                                <select value={p.target.type} disabled={busy}
                                  onChange={(e) => setTarget(p.index, { ...(p.target as Extract<Target, { kind: 'custom' }>), type: e.target.value as FieldType })}
                                  className="rounded-lg border border-border bg-surface px-2 py-1.5">
                                  {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                                </select>
                              ) : <span className="text-textSecondary">{p.target.kind === 'custom' ? p.target.type : '—'}</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <fieldset className="space-y-1.5 rounded-xl border border-border p-3 text-xs">
                  <legend className="px-1 text-[11px] font-bold uppercase tracking-wide text-textSecondary">When an email is already a lead</legend>
                  <label className="flex items-center gap-2"><input type="radio" checked={onDuplicate === 'fill'} onChange={() => setOnDuplicate('fill')} /> Fill in its blank fields from the file (never overwrite)</label>
                  <label className="flex items-center gap-2"><input type="radio" checked={onDuplicate === 'skip'} onChange={() => setOnDuplicate('skip')} /> Leave it alone</label>
                  <label className="flex items-center gap-2 pt-1"><input type="checkbox" checked={moveExisting} onChange={(e) => setMoveExisting(e.target.checked)} /> Also move it into this group <span className="text-textSecondary">(takes it out of its current group, e.g. an AI emailer folder)</span></label>
                </fieldset>
              </>
            )}

            {error && <p className="flex items-start gap-1.5 text-xs text-danger"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}
            {progress && busy && (
              <div className="h-1.5 overflow-hidden rounded bg-surfaceAlt"><div className="h-full bg-module transition-all" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /></div>
            )}

            <div className="flex justify-end gap-2">
              <button onClick={onClose} disabled={busy} className="rounded-lg px-4 py-2 text-xs font-bold text-textSecondary hover:bg-surfaceAlt">Cancel</button>
              <button onClick={run} disabled={busy || (mode === 'import' && !sheet)} className="flex items-center gap-1.5 rounded-lg bg-module px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {sheet ? `Import ${rows.length} row${rows.length === 1 ? '' : 's'}` : 'Create group'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
