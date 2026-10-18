import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, X, Plus, Loader2, AlertCircle } from 'lucide-react';
import { API, authHeaders } from '../lib/auth';
import { errorMessage } from '../lib/errors';

/**
 * HR's leave screen: requests (raise, approve, reject) and the year's balances.
 *
 * The API existed with no screen, so the HR dashboard's leave tiles always read
 * zero. The rules live on the server and this only renders them: a request starts
 * Pending and is decided once, approving paid leave adds its days to that year's
 * balance, and `used` is never typed in — it is the sum of approved requests.
 */

interface Employee { id: string; name: string }
interface LeaveRequest {
  id: string; employeeId: string; leaveType: string; startDate: string; endDate: string;
  status: 'Pending' | 'Approved' | 'Rejected'; reason: string | null;
}
interface LeaveBalance {
  id: string; employeeId: string; leaveType: string; totalAccrued: number | null; totalUsed: number | null; year: number;
}

const TYPES = ['Annual', 'Sick', 'Casual', 'Unpaid'] as const;
const PAID = ['Annual', 'Sick', 'Casual'] as const;

const days = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

const inputCls = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-module/50 focus:outline-none';

export default function LeaveTab({ employees, canEdit, onChanged }: {
  employees: Employee[];
  canEdit: boolean;
  /** So the HR dashboard's leave tiles follow. */
  onChanged?: () => void;
}) {
  const [requests, setRequests] = useState<LeaveRequest[] | null>(null);
  const [balances, setBalances] = useState<LeaveBalance[]>([]);
  const [year, setYear] = useState(new Date().getFullYear());
  const [filter, setFilter] = useState<'Pending' | 'all'>('Pending');
  const [form, setForm] = useState<null | { employeeId: string; leaveType: string; startDate: string; endDate: string; reason: string }>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nameOf = useMemo(() => new Map(employees.map((e) => [e.id, e.name])), [employees]);

  const fetchAll = useCallback(async (y: number) => {
    const [r, b] = await Promise.all([
      fetch(`${API}/hr/leave-requests`, { headers: authHeaders() }).then((x) => x.json()),
      fetch(`${API}/hr/leave-balances?year=${y}`, { headers: authHeaders() }).then((x) => x.json()),
    ]);
    if (!r.success) throw new Error(r.error || 'Could not load leave requests');
    return { requests: r.data as LeaveRequest[], balances: (b.data ?? []) as LeaveBalance[] };
  }, []);

  const reload = useCallback(() => fetchAll(year).then((d) => {
    setRequests(d.requests); setBalances(d.balances); setError(null);
  }, (e) => { setError(errorMessage(e)); setRequests((p) => p ?? []); }), [fetchAll, year]);

  useEffect(() => {
    let cancelled = false;
    fetchAll(year).then(
      (d) => { if (!cancelled) { setRequests(d.requests); setBalances(d.balances); setError(null); } },
      (e) => { if (!cancelled) { setError(errorMessage(e)); setRequests((p) => p ?? []); } },
    );
    return () => { cancelled = true; };
  }, [fetchAll, year]);

  const send = async (method: string, path: string, body: unknown) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/hr${path}`, {
        method, headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      await reload();
      onChanged?.();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!form) return;
    if (await send('POST', '/leave-requests', form)) setForm(null);
  };

  const setAllowance = async (employeeId: string, leaveType: string, current: number) => {
    const v = prompt(`${nameOf.get(employeeId) ?? 'Employee'} — ${leaveType} allowance for ${year} (days)`, String(current));
    if (v === null || v.trim() === '') return;
    await send('PUT', '/leave-balances', { employeeId, leaveType, year, totalAccrued: Number(v) });
  };

  const shown = (requests ?? []).filter((r) => filter === 'all' || r.status === filter);
  const balanceOf = (employeeId: string, type: string) =>
    balances.find((b) => b.employeeId === employeeId && b.leaveType === type);

  const badge = (s: LeaveRequest['status']) => (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase ${
      s === 'Approved' ? 'bg-success/15 text-success' : s === 'Rejected' ? 'bg-danger/15 text-danger' : 'bg-warning/15 text-warning'
    }`}>{s}</span>
  );

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3 text-sm text-danger">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}

      <section className="rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <CalendarDays className="h-4 w-4 text-module" />
          <h3 className="text-sm font-black">Leave requests</h3>
          <div className="ml-auto flex items-center gap-1">
            {(['Pending', 'all'] as const).map((f) => (
              <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f}
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${filter === f ? 'bg-module/10 text-module' : 'text-textSecondary hover:bg-surfaceAlt'}`}>
                {f === 'all' ? 'All' : 'Pending'}
              </button>
            ))}
            {canEdit && (
              <button onClick={() => setForm({ employeeId: employees[0]?.id ?? '', leaveType: 'Annual', startDate: '', endDate: '', reason: '' })}
                className="ml-2 flex items-center gap-1 rounded-lg bg-module px-3 py-1.5 text-[11px] font-black text-onScrim">
                <Plus className="h-3.5 w-3.5" /> New request
              </button>
            )}
          </div>
        </div>

        {form && (
          <div className="grid gap-3 border-b border-border bg-surfaceAlt/40 p-4 md:grid-cols-5">
            <select className={inputCls} value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} aria-label="Employee">
              {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
            <select className={inputCls} value={form.leaveType} onChange={(e) => setForm({ ...form, leaveType: e.target.value })} aria-label="Leave type">
              {TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
            <input type="date" className={inputCls} value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} aria-label="First day" />
            <input type="date" className={inputCls} value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} aria-label="Last day" />
            <input className={inputCls} placeholder="Reason (optional)" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            <div className="flex items-center gap-2 md:col-span-5">
              <button onClick={submit} disabled={busy || !form.employeeId || !form.startDate || !form.endDate}
                className="rounded-lg bg-module px-4 py-2 text-xs font-black text-onScrim disabled:opacity-50">Save request</button>
              <button onClick={() => setForm(null)} className="rounded-lg px-3 py-2 text-xs font-bold text-textSecondary hover:bg-surfaceAlt">Cancel</button>
              {form.startDate && form.endDate && form.endDate >= form.startDate && (
                <span className="text-xs text-textSecondary">{days(form.startDate, form.endDate)} day(s), weekends included</span>
              )}
            </div>
          </div>
        )}

        {requests === null ? (
          <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-textSecondary" /></div>
        ) : shown.length === 0 ? (
          <p className="px-4 py-10 text-center text-xs text-textSecondary">{filter === 'Pending' ? 'No requests waiting for a decision.' : 'No leave requests yet.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-[10px] uppercase tracking-widest text-textSecondary">
                <tr className="border-b border-border">
                  <th className="px-4 py-2">Employee</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Dates</th>
                  <th className="px-4 py-2">Days</th><th className="px-4 py-2">Reason</th><th className="px-4 py-2">Status</th><th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-2 font-bold">{nameOf.get(r.employeeId) ?? r.employeeId}</td>
                    <td className="px-4 py-2">{r.leaveType}</td>
                    <td className="px-4 py-2 whitespace-nowrap">{r.startDate} → {r.endDate}</td>
                    <td className="px-4 py-2">{days(r.startDate, r.endDate)}</td>
                    <td className="px-4 py-2 text-textSecondary">{r.reason || '—'}</td>
                    <td className="px-4 py-2">{badge(r.status)}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {canEdit && r.status === 'Pending' && (
                        <>
                          <button title="Approve" disabled={busy} onClick={() => send('PATCH', `/leave-requests/${r.id}/approve`, { status: 'Approved' })}
                            className="rounded-lg p-1.5 text-success hover:bg-success/10"><Check className="h-4 w-4" /></button>
                          <button title="Reject" disabled={busy} onClick={() => send('PATCH', `/leave-requests/${r.id}/approve`, { status: 'Rejected' })}
                            className="rounded-lg p-1.5 text-danger hover:bg-danger/10"><X className="h-4 w-4" /></button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h3 className="text-sm font-black">Balances</h3>
          <select className="ml-auto rounded-lg border border-border bg-surface px-2 py-1 text-xs" value={year}
            onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {[year - 1, year, year + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <p className="px-4 pt-3 text-[11px] text-textSecondary">
          Allowance is set here{canEdit ? ' (click a number to change it)' : ''}. Used is the sum of approved paid leave in that year. Unpaid leave uses no allowance.
        </p>
        <div className="overflow-x-auto p-2">
          <table className="w-full text-left text-sm">
            <thead className="text-[10px] uppercase tracking-widest text-textSecondary">
              <tr><th className="px-3 py-2">Employee</th>{PAID.map((t) => <th key={t} className="px-3 py-2">{t} · used / allowance</th>)}</tr>
            </thead>
            <tbody>
              {employees.map((e) => (
                <tr key={e.id} className="border-t border-border">
                  <td className="px-3 py-2 font-bold">{e.name}</td>
                  {PAID.map((t) => {
                    const b = balanceOf(e.id, t);
                    const used = b?.totalUsed ?? 0;
                    const accrued = b?.totalAccrued ?? 0;
                    const over = used > accrued;
                    return (
                      <td key={t} className="px-3 py-2">
                        <span className={over ? 'font-bold text-danger' : ''}>{used}</span>
                        {' / '}
                        {canEdit ? (
                          <button onClick={() => setAllowance(e.id, t, accrued)} className="underline decoration-dotted underline-offset-2 hover:text-module">{accrued}</button>
                        ) : accrued}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
