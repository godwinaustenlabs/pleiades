import { useCallback, useEffect, useState } from 'react';
import { Folder, FolderPlus, Globe, Sparkles, Hand, Upload, Inbox, Pencil, Trash2, Loader2 } from 'lucide-react';
import { API, authHeaders } from '../lib/auth';
import { errorMessage } from '../lib/errors';

/**
 * The lead folders above Acquisition's Leads grid.
 *
 * A lead sits in at most one group, and `kind` says where a group's leads came
 * from, which is what keeps the AI emailer's lists apart from website sign-ups and
 * hand-entered ones. "Unsorted" is not a row: it is the leads in no group, which is
 * where a deleted group's leads go. The two system groups (Website leads, Manual)
 * cannot be renamed or deleted, because intake and manual creation file into them.
 */

export interface LeadGroup {
  id: string;
  name: string;
  kind: 'agent' | 'website' | 'manual' | 'import';
  description: string | null;
  isSystem: boolean;
  leadCount: number;
  /** JSON [{ key, label, type }]: the group's own columns, from imported files. */
  fields?: string | null;
}

/** `'all'` is every lead; `'unsorted'` the leads in no group; anything else a group id. */
export type GroupSelection = 'all' | 'unsorted' | string;

const KIND_ICON = { agent: Sparkles, website: Globe, manual: Hand, import: Upload } as const;

export default function LeadGroupsBar({
  selected, onSelect, onGroupsLoaded, canEdit, canDelete, refreshKey, onNewGroup, onImport,
}: {
  /** Opens the new-group dialog (name + optional spreadsheet). Without it, a name prompt. */
  onNewGroup?: () => void;
  /** Opens the import dialog for this group. */
  onImport?: (groupId: string) => void;
  selected: GroupSelection;
  onSelect: (g: GroupSelection) => void;
  /** So the lead form can offer the same list as a dropdown. */
  onGroupsLoaded?: (groups: LeadGroup[]) => void;
  canEdit: boolean;
  canDelete: boolean;
  /** Bumped by the page when leads change, so the counts follow. */
  refreshKey?: number;
}) {
  const [groups, setGroups] = useState<LeadGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Fetches the groups; state is set by the caller, in a callback. */
  const fetchGroups = useCallback(async (): Promise<LeadGroup[]> => {
    const res = await fetch(`${API}/acquisition/lead-groups`, { headers: authHeaders() });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Could not load lead groups');
    return json.data;
  }, []);

  const apply = useCallback((list: LeadGroup[]) => {
    setGroups(list);
    onGroupsLoaded?.(list);
    setError(null);
  }, [onGroupsLoaded]);

  const fail = useCallback((e: unknown) => {
    setError(errorMessage(e));
    setGroups((prev) => prev ?? []);
  }, []);

  const load = useCallback(() => fetchGroups().then(apply, fail), [fetchGroups, apply, fail]);

  useEffect(() => {
    let cancelled = false;
    fetchGroups().then((l) => { if (!cancelled) apply(l); }, (e) => { if (!cancelled) fail(e); });
    return () => { cancelled = true; };
  }, [fetchGroups, apply, fail, refreshKey]);

  const call = async (method: string, path: string, body?: unknown) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/acquisition/lead-groups${path}`, {
        method,
        headers: { ...authHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      await load();
      return json.data;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (onNewGroup) { onNewGroup(); return; }
    const name = prompt('Name the new lead group');
    if (!name?.trim()) return;
    const data = await call('POST', '', { name: name.trim(), kind: 'manual' });
    if (data?.id) onSelect(data.id);
  };

  const current = groups?.find((g) => g.id === selected) ?? null;
  const editable = current && !current.isSystem && current.id !== 'unsorted';

  const rename = async () => {
    if (!current) return;
    const name = prompt('Rename lead group', current.name);
    if (!name?.trim() || name.trim() === current.name) return;
    await call('PATCH', `/${current.id}`, { name: name.trim() });
  };

  const remove = async () => {
    if (!current) return;
    const n = current.leadCount;
    const ok = confirm(
      `Delete the group "${current.name}"?\n\n` +
      (n ? `Its ${n} lead${n === 1 ? '' : 's'} will move to Unsorted. No lead is deleted.` : 'It has no leads.'),
    );
    if (!ok) return;
    const data = await call('DELETE', `/${current.id}`);
    if (data) onSelect('all');
  };

  const total = groups?.reduce((a, g) => a + g.leadCount, 0) ?? 0;

  const chip = (id: GroupSelection, label: string, count: number, Icon: typeof Folder) => (
    <button
      key={id}
      onClick={() => onSelect(id)}
      aria-pressed={selected === id}
      className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[11px] font-bold transition-all ${
        selected === id ? 'bg-module/10 text-module' : 'text-textSecondary hover:bg-surfaceAlt'
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
      <span className="rounded bg-surfaceAlt px-1.5 py-0.5 text-[9px] font-black text-textSecondary">{count}</span>
    </button>
  );

  return (
    <div className="rounded-xl border border-border bg-surface p-2">
      <div className="scroll-x no-scrollbar flex items-center gap-1">
        {groups === null ? (
          <Loader2 className="m-2 h-4 w-4 animate-spin text-textSecondary" />
        ) : (
          <>
            {chip('all', 'All leads', total, Folder)}
            {groups.filter((g) => g.id !== 'unsorted').map((g) => chip(g.id, g.name, g.leadCount, KIND_ICON[g.kind] ?? Folder))}
            {groups.filter((g) => g.id === 'unsorted' && g.leadCount > 0).map((g) => chip(g.id, g.name, g.leadCount, Inbox))}
          </>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-2">
          {current && current.id !== 'unsorted' && current.id !== 'lgrp_website' && canEdit && onImport && (
            <button onClick={() => onImport(current.id)} disabled={busy} title="Import a spreadsheet into this group" className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold text-textSecondary hover:bg-surfaceAlt">
              <Upload className="h-3.5 w-3.5" /> Import
            </button>
          )}
          {editable && canEdit && (
            <button onClick={rename} disabled={busy} title="Rename group" className="rounded-lg p-1.5 text-textSecondary hover:bg-surfaceAlt">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {editable && canDelete && (
            <button onClick={remove} disabled={busy} title="Delete group (its leads move to Unsorted)" className="rounded-lg p-1.5 text-textSecondary hover:bg-surfaceAlt">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {canEdit && (
            <button
              onClick={create}
              disabled={busy}
              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-module hover:bg-module/10"
            >
              <FolderPlus className="h-3.5 w-3.5" /> New group
            </button>
          )}
        </span>
      </div>
      {current?.description && <p className="px-3 pt-1 text-[11px] text-textSecondary">{current.description}</p>}
      {error && <p className="px-3 pt-1 text-[11px] text-danger">{error}</p>}
    </div>
  );
}
