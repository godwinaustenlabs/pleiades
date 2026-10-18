import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { resetDatabase, reseed, tokenFor, type FixtureUser } from './helpers';

/**
 * Lead groups (folders) and the wider lead record — migration 0057, milestone 1 of
 * the Acquisition AI emailer (docs/acquisition-emailer-plan.md).
 *
 * The properties worth pinning:
 *
 *  - **A folder is how a lead is filed, not what it is.** Deleting a group releases
 *    its leads to Unsorted; it never deletes one.
 *  - **The two system groups are fixed.** Intake files into Website leads by id and
 *    hand-entered leads default to Manual, so neither can be renamed or deleted.
 *  - **One lead per address, whatever its case**, on every path that writes one:
 *    create, update and the website's intake.
 *  - **`lead_groups` is its own grant**, so filing can be granted apart from leads.
 */

async function req(user: FixtureUser, method: string, path: string, body?: unknown) {
  return SELF.fetch(`https://test.local/api/acquisition${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await tokenFor(user)}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const data = async (res: Response) => ((await res.json()) as any).data;
const lead = async (id: string) =>
  env.DB.prepare('SELECT * FROM contacts_leads WHERE contact_id = ?').bind(id).first<any>();

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await reseed();
});

describe('listing groups', () => {
  it('lists the system groups, then Unsorted, with counts that cover every lead', async () => {
    await req('mkt', 'POST', '/contacts', { fullName: 'A', email: 'a@one.co' });
    await req('mkt', 'POST', '/contacts', { fullName: 'B', email: 'b@two.co', groupId: 'unsorted' });

    const res = await req('mkt', 'GET', '/lead-groups');
    expect(res.status).toBe(200);
    const groups = await data(res);
    const byId = Object.fromEntries(groups.map((g: any) => [g.id, g]));

    expect(byId.lgrp_website.isSystem).toBe(true);
    expect(byId.lgrp_manual.leadCount).toBe(1);
    expect(byId.unsorted.leadCount).toBe(1);
    expect(groups[groups.length - 1].id).toBe('unsorted');
    expect(groups.reduce((a: number, g: any) => a + g.leadCount, 0)).toBe(2);
  });
});

describe('creating, renaming and deleting a group', () => {
  it('creates a group with an allowlisted body', async () => {
    const res = await req('mkt', 'POST', '/lead-groups', { name: '  Dentists   Lahore ', kind: 'agent', isSystem: true });
    expect(res.status).toBe(201);
    const { id } = await data(res);
    const row = await env.DB.prepare('SELECT * FROM lead_groups WHERE group_id = ?').bind(id).first<any>();
    expect(row.name).toBe('Dentists Lahore');
    expect(row.kind).toBe('agent');
    // Not the caller's to set: a self-declared system group could never be deleted.
    expect(row.is_system).toBe(0);
    expect(row.created_by).toBe('u_mkt');
  });

  it('refuses the reserved website kind, the name Unsorted, and a duplicate name in any case', async () => {
    expect((await req('mkt', 'POST', '/lead-groups', { name: 'Mine', kind: 'website' })).status).toBe(400);
    expect((await req('mkt', 'POST', '/lead-groups', { name: 'unsorted' })).status).toBe(400);
    expect((await req('mkt', 'POST', '/lead-groups', { name: 'website LEADS' })).status).toBe(409);
  });

  it('cannot rename or delete a system group', async () => {
    expect((await req('mkt', 'PATCH', '/lead-groups/lgrp_website', { name: 'Site' })).status).toBe(400);
    expect((await req('mkt', 'DELETE', '/lead-groups/lgrp_manual')).status).toBe(400);
    const row = await env.DB.prepare("SELECT name FROM lead_groups WHERE group_id = 'lgrp_website'").first<any>();
    expect(row.name).toBe('Website leads');
  });

  it('renames a group it may edit', async () => {
    const { id } = await data(await req('mkt', 'POST', '/lead-groups', { name: 'Gyms' }));
    expect((await req('mkt', 'PATCH', `/lead-groups/${id}`, { name: 'Gyms DHA' })).status).toBe(200);
    const row = await env.DB.prepare('SELECT name FROM lead_groups WHERE group_id = ?').bind(id).first<any>();
    expect(row.name).toBe('Gyms DHA');
  });

  it('deleting a group releases its leads to Unsorted and deletes none of them', async () => {
    const { id: groupId } = await data(await req('mkt', 'POST', '/lead-groups', { name: 'Law firms' }));
    const { id: leadId } = await data(await req('mkt', 'POST', '/contacts', { fullName: 'Firm', email: 'x@firm.pk', groupId }));

    const res = await req('mkt', 'DELETE', `/lead-groups/${groupId}`);
    expect(res.status).toBe(200);
    expect((await data(res)).releasedLeads).toBe(1);

    const row = await lead(leadId);
    expect(row).not.toBeNull();
    expect(row.group_id).toBeNull();
    expect(await env.DB.prepare('SELECT 1 FROM lead_groups WHERE group_id = ?').bind(groupId).first()).toBeNull();
  });
});

describe('filing leads', () => {
  it('a lead typed in with no group goes under Manual, never silently nowhere', async () => {
    const { id } = await data(await req('mkt', 'POST', '/contacts', { fullName: 'N', email: 'n@co.pk' }));
    expect((await lead(id)).group_id).toBe('lgrp_manual');
  });

  it('refuses a group that does not exist', async () => {
    expect((await req('mkt', 'POST', '/contacts', { fullName: 'N', groupId: 'lgrp_nope' })).status).toBe(400);
  });

  it('filters the lead list by group, including Unsorted', async () => {
    const { id: g } = await data(await req('mkt', 'POST', '/lead-groups', { name: 'Clinics' }));
    await req('mkt', 'POST', '/contacts', { fullName: 'In', email: 'in@c.pk', groupId: g });
    await req('mkt', 'POST', '/contacts', { fullName: 'Out', email: 'out@c.pk', groupId: 'unsorted' });
    await req('mkt', 'POST', '/contacts', { fullName: 'Manual', email: 'm@c.pk' });

    expect((await data(await req('mkt', 'GET', `/contacts?group=${g}`))).map((r: any) => r.fullName)).toEqual(['In']);
    expect((await data(await req('mkt', 'GET', '/contacts?group=unsorted'))).map((r: any) => r.fullName)).toEqual(['Out']);
    expect(await data(await req('mkt', 'GET', '/contacts'))).toHaveLength(3);
  });

  it('moves leads between groups, and out of every group', async () => {
    const { id: g } = await data(await req('mkt', 'POST', '/lead-groups', { name: 'Batch' }));
    const a = (await data(await req('mkt', 'POST', '/contacts', { fullName: 'A', email: 'a@b.pk' }))).id;
    const b = (await data(await req('mkt', 'POST', '/contacts', { fullName: 'B', email: 'b@b.pk' }))).id;

    const moved = await req('mkt', 'POST', `/lead-groups/${g}/leads`, { contactIds: [a, b, a] });
    expect(moved.status).toBe(200);
    expect((await data(moved)).moved).toBe(2);
    expect((await lead(a)).group_id).toBe(g);

    await req('mkt', 'POST', '/lead-groups/unsorted/leads', { contactIds: [b] });
    expect((await lead(b)).group_id).toBeNull();
  });

  it('keeps the new fields and turns form dates into timestamps', async () => {
    const { id } = await data(await req('mkt', 'POST', '/contacts', { fullName: 'W', email: 'w@w.pk' }));
    const fresh = await lead(id);
    expect(fresh.outreach_status).toBe('new');
    expect(fresh.email_status).toBe('unverified');
    expect(fresh.touch_count).toBe(0);

    const res = await req('mkt', 'PATCH', `/contacts/${id}`, {
      whatsapp: '+923001234567', city: 'Lahore', outreachStatus: 'contacted', nextFollowupAt: '2026-10-21T05:00:00.000Z',
    });
    expect(res.status).toBe(200);
    const row = await lead(id);
    expect(row.whatsapp).toBe('+923001234567');
    expect(row.outreach_status).toBe('contacted');
    expect(row.next_followup_at).toBe(Date.parse('2026-10-21T05:00:00.000Z') / 1000);
    expect(row.updated_at).toBeGreaterThan(0);

    expect((await req('mkt', 'PATCH', `/contacts/${id}`, { repliedAt: 'not a date' })).status).toBe(400);
  });
});

describe('one lead per address', () => {
  it('refuses a second lead with the same email in another case, naming the first', async () => {
    const first = await data(await req('mkt', 'POST', '/contacts', { fullName: 'Owner', email: 'Owner@Acme.co' }));
    expect((await lead(first.id)).email).toBe('owner@acme.co');

    const res = await req('mkt', 'POST', '/contacts', { fullName: 'Again', email: 'OWNER@acme.co ' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toContain(first.id);
  });

  it('refuses an update that would take another lead\'s address, and allows keeping your own', async () => {
    const a = (await data(await req('mkt', 'POST', '/contacts', { fullName: 'A', email: 'a@x.co' }))).id;
    const b = (await data(await req('mkt', 'POST', '/contacts', { fullName: 'B', email: 'b@x.co' }))).id;
    expect((await req('mkt', 'PATCH', `/contacts/${b}`, { email: 'A@x.co' })).status).toBe(409);
    expect((await req('mkt', 'PATCH', `/contacts/${a}`, { email: 'A@X.CO', fullName: 'A2' })).status).toBe(200);
  });

  it('the database refuses a duplicate even if a route forgets to check', async () => {
    await env.DB.prepare("INSERT INTO contacts_leads (contact_id, full_name, email, created_at) VALUES ('l1','x','dup@x.co',0)").run();
    await expect(
      env.DB.prepare("INSERT INTO contacts_leads (contact_id, full_name, email, created_at) VALUES ('l2','y','DUP@x.co',0)").run(),
    ).rejects.toThrow(/UNIQUE/);
  });
});

describe('website intake', () => {
  const intake = (body: unknown) => req('ceo', 'POST', '/contacts/intake', body);

  it('files a captured lead under Website leads', async () => {
    const { id } = await data(await intake({ email: 'visitor@site.co' }));
    expect((await lead(id)).group_id).toBe('lgrp_website');
  });

  it('recognises a lead typed in by hand in another case instead of failing the unique index', async () => {
    await env.DB.prepare(
      "INSERT INTO contacts_leads (contact_id, full_name, email, group_id, created_at) VALUES ('l_hand','Hand','Visitor@Site.co','lgrp_manual',0)",
    ).run();
    const res = await intake({ email: 'visitor@site.co' });
    expect(res.status).toBe(200);
    expect((await data(res)).id).toBe('l_hand');
  });
});

describe('who may file leads', () => {
  it('needs acquisition/lead_groups, which having another acquisition grant does not give', async () => {
    // tasksOnly reaches the Acquisition app through its tasks grant, and nothing else.
    expect((await req('tasksOnly', 'GET', '/lead-groups')).status).toBe(403);
    expect((await req('tasksOnly', 'POST', '/lead-groups', { name: 'X' })).status).toBe(403);
    expect((await req('none', 'GET', '/lead-groups')).status).toBe(403);
  });
});
