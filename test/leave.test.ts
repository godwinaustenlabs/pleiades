import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { resetDatabase, reseed, tokenFor, type FixtureUser } from './helpers';

/**
 * Leave: requests, decisions and balances.
 *
 * The routes existed with no screen and accepted anything — any status string, a
 * request decided twice, a body that set its own approver — and approving changed
 * no balance. The properties pinned here:
 *
 *  - a request is validated and always starts Pending;
 *  - it is decided exactly once, Approved or Rejected;
 *  - approving PAID leave adds its days to that year's `total_used`, in the same
 *    write, and unpaid leave touches no balance;
 *  - the allowance is set separately and `total_used` cannot be typed in.
 */

async function req(user: FixtureUser, method: string, path: string, body?: unknown) {
  return SELF.fetch(`https://test.local/api/hr${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await tokenFor(user)}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const balance = (type: string, year = 2026) =>
  env.DB.prepare('SELECT total_accrued, total_used FROM leave_balances WHERE employee_id = ? AND leave_type = ? AND year = ?')
    .bind('emp_hold', type, year).first<any>();

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await reseed();
  await env.DB.prepare('DELETE FROM leave_requests').run();
  await env.DB.prepare('DELETE FROM leave_balances').run();
});

const request = (body: Record<string, unknown>) =>
  req('ceo', 'POST', '/leave-requests', { employeeId: 'emp_hold', leaveType: 'Annual', startDate: '2026-10-20', endDate: '2026-10-22', ...body });

describe('raising a request', () => {
  it('starts Pending whatever the body says, and reports its length', async () => {
    const res = await request({ status: 'Approved', approvedBy: 'emp_dual' });
    expect(res.status).toBe(201);
    const { id, days } = ((await res.json()) as any).data;
    expect(days).toBe(3);
    const row = await env.DB.prepare('SELECT status, approved_by FROM leave_requests WHERE id = ?').bind(id).first<any>();
    expect(row).toEqual({ status: 'Pending', approved_by: null });
  });

  it('refuses an unknown type, bad dates, an end before the start and an unknown employee', async () => {
    expect((await request({ leaveType: 'Holiday' })).status).toBe(400);
    expect((await request({ startDate: '20/10/2026' })).status).toBe(400);
    expect((await request({ startDate: '2026-10-22', endDate: '2026-10-20' })).status).toBe(400);
    expect((await request({ employeeId: 'emp_nobody' })).status).toBe(400);
  });
});

describe('deciding a request', () => {
  it('approving paid leave adds its days to that year\'s balance, once', async () => {
    const { id } = ((await (await request({})).json()) as any).data;
    expect((await req('ceo', 'PATCH', `/leave-requests/${id}/approve`, { status: 'Approved' })).status).toBe(200);
    expect(await balance('Annual')).toEqual({ total_accrued: 0, total_used: 3 });

    // Decided once: a second approval would count the days twice.
    expect((await req('ceo', 'PATCH', `/leave-requests/${id}/approve`, { status: 'Approved' })).status).toBe(409);
    expect((await req('ceo', 'PATCH', `/leave-requests/${id}/approve`, { status: 'Rejected' })).status).toBe(409);
    expect(await balance('Annual')).toEqual({ total_accrued: 0, total_used: 3 });
  });

  it('adds to an existing balance rather than replacing it', async () => {
    await req('ceo', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Sick', year: 2026, totalAccrued: 10 });
    const { id } = ((await (await request({ leaveType: 'Sick', startDate: '2026-03-02', endDate: '2026-03-03' })).json()) as any).data;
    await req('ceo', 'PATCH', `/leave-requests/${id}/approve`, { status: 'Approved' });
    expect(await balance('Sick')).toEqual({ total_accrued: 10, total_used: 2 });
  });

  it('rejecting, or approving unpaid leave, touches no balance', async () => {
    const a = ((await (await request({})).json()) as any).data.id;
    const b = ((await (await request({ leaveType: 'Unpaid' })).json()) as any).data.id;
    await req('ceo', 'PATCH', `/leave-requests/${a}/approve`, { status: 'Rejected' });
    await req('ceo', 'PATCH', `/leave-requests/${b}/approve`, { status: 'Approved' });
    expect(await balance('Annual')).toBeNull();
    expect(await balance('Unpaid')).toBeNull();
  });

  it('accepts only Approved or Rejected', async () => {
    const { id } = ((await (await request({})).json()) as any).data;
    expect((await req('ceo', 'PATCH', `/leave-requests/${id}/approve`, { status: 'Maybe' })).status).toBe(400);
    expect((await req('ceo', 'PATCH', '/leave-requests/lr_missing/approve', { status: 'Approved' })).status).toBe(404);
  });
});

describe('allowances', () => {
  it('sets the allowance and never the amount used', async () => {
    const r = await req('ceo', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Annual', year: 2026, totalAccrued: 14, totalUsed: 0 });
    expect(r.status).toBe(200);
    await req('ceo', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Annual', year: 2026, totalAccrued: 18 });
    expect(await balance('Annual')).toEqual({ total_accrued: 18, total_used: 0 });
    expect((await req('ceo', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Unpaid', year: 2026, totalAccrued: 5 })).status).toBe(400);
    expect((await req('ceo', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Annual', year: 2026, totalAccrued: -1 })).status).toBe(400);
  });

  it('needs HR employees access', async () => {
    expect((await req('none', 'GET', '/leave-requests')).status).toBe(403);
    expect((await req('none', 'PUT', '/leave-balances', { employeeId: 'emp_hold', leaveType: 'Annual', year: 2026, totalAccrued: 5 })).status).toBe(403);
  });
});
