import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { resetDatabase, reseed, tokenFor, type FixtureUser } from './helpers';
import { IMPORTABLE_LEAD_FIELDS } from '../src/leads/import';
import {
	CORE_FIELDS, buildRows, findHeaderRow, inferType, newFields, normHeader, suggestMapping,
} from '../apps/web/src/lib/leadImport';
import { cellText } from '../apps/web/src/lib/spreadsheet';

/**
 * Spreadsheet import into a lead group (migration 0060, src/leads/import.ts and
 * apps/web/src/lib/leadImport.ts).
 *
 *  - **Column matching is deterministic**: a known header maps to its lead field, a
 *    column of unmistakable values maps by its values, and everything else becomes a
 *    field of the group. Same file, same answer.
 *  - **The server allowlists what a row may write.** A file cannot set outreach state,
 *    a fit score or do-not-contact by naming a column after it.
 *  - **One lead per address.** An existing lead is filled in (blanks only) and stays
 *    in its own group unless the person asked to move it.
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
const byEmail = (email: string) => env.DB.prepare('SELECT * FROM contacts_leads WHERE lower(email) = ?').bind(email).first<any>();
const newGroup = async (name: string) => (await data(await req('mkt', 'POST', '/lead-groups', { name, kind: 'import' }))).id as string;

beforeAll(async () => { await resetDatabase(); });
beforeEach(async () => { await reseed(); });

describe('column matching (client rules)', () => {
	it('uses the same keys the server accepts', () => {
		expect(CORE_FIELDS.map((f) => f.key).sort()).toEqual([...IMPORTABLE_LEAD_FIELDS].sort());
	});

	it('maps known headers, sniffs unlabelled columns, and keeps the rest as group fields', () => {
		const headers = ['Business Name', 'E-mail Address', 'Tel.', 'Col4', 'Clinic Type', 'Beds', 'Mobile', ''];
		const rows = [
			['Smile Co', 'Hi@Smile.co', '+44 20 7946 0000', 'https://smile.co', 'Dental', '4', '07700 900000', ''],
			['Bright', 'info@bright.uk', '020 7946 0001', 'bright.uk', 'Ortho', '2', '07700 900001', ''],
		];
		const plans = suggestMapping(headers, rows);
		const t = plans.map((p) => p.target);
		expect(t[0]).toEqual({ kind: 'core', key: 'companyName' });
		expect(t[1]).toEqual({ kind: 'core', key: 'email' });
		expect(t[2]).toEqual({ kind: 'core', key: 'phone' });
		expect(t[3]).toEqual({ kind: 'core', key: 'website' });         // by its values
		expect(t[4]).toMatchObject({ kind: 'custom', key: 'clinic_type', type: 'text' });
		expect(t[5]).toMatchObject({ kind: 'custom', key: 'beds', type: 'number' });
		expect(t[6]).toEqual({ kind: 'core', key: 'phoneSecondary' });  // a second phone column
		expect(t[7]).toEqual({ kind: 'skip' });                          // empty
	});

	it('reuses a group field by label instead of adding a duplicate', () => {
		const plans = suggestMapping(['Clinic type'], [['Dental']], [{ key: 'clinic_type', label: 'Clinic Type', type: 'text' }]);
		expect(plans[0].target).toMatchObject({ kind: 'custom', key: 'clinic_type' });
		expect(newFields(plans, [{ key: 'clinic_type' }])).toEqual([]);
	});

	it('does not let two columns claim one field', () => {
		const plans = suggestMapping(['Email', 'Work email'], [['a@b.co', 'c@d.co']]);
		expect(plans[0].target).toEqual({ kind: 'core', key: 'email' });
		expect(plans[1].target.kind).toBe('custom');
	});

	it('types values and finds the header under a title row', () => {
		expect(inferType(['2026-01-02', '2025-12-31'])).toBe('date');
		expect(inferType(['1,200', '3.5'])).toBe('number');
		expect(inferType(['hello', 'world'])).toBe('text');
		expect(findHeaderRow([['Leads export Oct'], [], ['Name', 'Email'], ['A', 'a@b.co']])).toBe(2);
		expect(normHeader('  E-Mail_Address ')).toBe('e mail address');
	});

	it('matches a header that starts or ends with a field name, only when one field fits', () => {
		const plans = suggestMapping(['Address, full', 'Email 1', 'Owner phone email'], [['1 High St', 'a@b.co', 'x']]);
		expect(plans[0].target).toEqual({ kind: 'core', key: 'address' });
		expect(plans[1].target).toEqual({ kind: 'core', key: 'email' });
		expect(plans[2].target.kind).toBe('custom'); // phone and email both fit: not guessed
	});

	it('reads a cell without losing digits or shifting dates', () => {
		expect(cellText({ t: 'n', v: 447700900000, w: '4.47701E+11' })).toBe('447700900000');
		expect(cellText({ t: 'n', v: 7700900000, w: '07700 900000' })).toBe('07700 900000');
		expect(cellText({ t: 'n', v: 4.5, w: '4.5' })).toBe('4.5');
		expect(cellText({ t: 'd', v: new Date(Date.UTC(2026, 0, 2)) })).toBe('2026-01-02');
		expect(cellText({ t: 'd', v: new Date(Date.UTC(2026, 0, 3, 14, 30)) })).toBe('2026-01-03 14:30');
		expect(cellText(undefined)).toBe('');
	});

	it('builds rows and drops ones with nothing mapped', () => {
		const plans = suggestMapping(['Name', 'Email', 'Ignore me'], [['A', 'a@b.co', 'x'], ['', '', 'y']]);
		plans[2].target = { kind: 'skip' };
		expect(buildRows([['A', 'a@b.co', 'x'], ['', '', 'y']], plans)).toEqual([{ core: { fullName: 'A', email: 'a@b.co' }, custom: {} }]);
	});
});

describe('POST /lead-groups/:id/import', () => {
	it('creates leads in the group with the group’s new fields', async () => {
		const g = await newGroup('UK dentists');
		const res = await req('mkt', 'POST', `/lead-groups/${g}/import`, {
			fields: [{ key: 'clinic_type', label: 'Clinic type', type: 'text' }, { key: 'beds', label: 'Beds', type: 'number' }],
			rows: [
				{ core: { companyName: 'Smile Co', email: 'Hi@Smile.co', website: 'https://www.smile.co/about', leadScore: '72' }, custom: { clinic_type: 'Dental', beds: '4' } },
				{ core: { firstName: 'Ann', lastName: 'Lee', phone: '0207' }, custom: {} },
			],
		});
		expect(res.status).toBe(200);
		expect(await data(res)).toMatchObject({ created: 2, updated: 0, fieldsAdded: 2 });

		const lead = await byEmail('hi@smile.co');
		expect(lead).toMatchObject({ group_id: g, full_name: 'Smile Co', domain: 'smile.co', lead_score: 72, source_type: 'import', lead_source: 'import' });
		expect(JSON.parse(lead.custom_fields)).toEqual({ clinic_type: 'Dental', beds: '4' });
		const ann = await env.DB.prepare("SELECT full_name FROM contacts_leads WHERE first_name = 'Ann'").first<any>();
		expect(ann.full_name).toBe('Ann Lee');
		const group = await env.DB.prepare('SELECT fields FROM lead_groups WHERE group_id = ?').bind(g).first<any>();
		expect(JSON.parse(group.fields).map((f: any) => f.key)).toEqual(['clinic_type', 'beds']);
	});

	it('refuses columns an import may not set, and custom keys the group does not have', async () => {
		const g = await newGroup('Sneaky');
		for (const core of [{ outreachStatus: 'replied' }, { fitScore: 99 }, { doNotContact: false }, { groupId: 'lgrp_manual' }, { id: 'lead_x' }]) {
			const res = await req('mkt', 'POST', `/lead-groups/${g}/import`, { rows: [{ core: { email: 'a@b.co', ...core } }] });
			expect(res.status).toBe(400);
		}
		expect((await req('mkt', 'POST', `/lead-groups/${g}/import`, { rows: [{ core: {}, custom: { undeclared: 'x' } }] })).status).toBe(400);
		expect((await req('mkt', 'POST', `/lead-groups/${g}/import`, { fields: [{ key: 'email', label: 'Email' }], rows: [] })).status).toBe(400);
		expect((await req('mkt', 'POST', `/lead-groups/${g}/import`, { fields: [{ key: 'Bad Key' }], rows: [] })).status).toBe(400);
		expect(await byEmail('a@b.co')).toBeNull();
	});

	it('fills an existing lead’s blanks, never overwrites, and leaves it in its group', async () => {
		const g = await newGroup('Second list');
		await req('mkt', 'POST', '/contacts', { fullName: 'Kept Name', email: 'dup@co.uk', city: 'Leeds' });
		const res = await req('mkt', 'POST', `/lead-groups/${g}/import`, {
			fields: [{ key: 'tier', label: 'Tier', type: 'text' }],
			rows: [{ core: { fullName: 'File Name', email: 'DUP@co.uk', city: 'York', phone: '0113' }, custom: { tier: 'A' } }],
		});
		expect(await data(res)).toMatchObject({ created: 0, updated: 1, moved: 0 });
		const lead = await byEmail('dup@co.uk');
		expect(lead).toMatchObject({ full_name: 'Kept Name', city: 'Leeds', phone: '0113', group_id: 'lgrp_manual' });
		expect(JSON.parse(lead.custom_fields)).toEqual({ tier: 'A' });
		expect((await env.DB.prepare("SELECT count(*) n FROM contacts_leads WHERE lower(email) = 'dup@co.uk'").first<any>()).n).toBe(1);
	});

	it('moves an existing lead only when asked, and skip leaves it untouched', async () => {
		const g = await newGroup('Movers');
		await req('mkt', 'POST', '/contacts', { fullName: 'M', email: 'm@co.uk' });
		const skip = await data(await req('mkt', 'POST', `/lead-groups/${g}/import`, { rows: [{ core: { email: 'm@co.uk', city: 'Hull' } }], onDuplicate: 'skip' }));
		expect(skip).toMatchObject({ updated: 0, skipped: 1 });
		expect((await byEmail('m@co.uk')).city).toBeNull();
		const move = await data(await req('mkt', 'POST', `/lead-groups/${g}/import`, { rows: [{ core: { email: 'm@co.uk' } }], onDuplicate: 'skip', moveExisting: true }));
		expect(move).toMatchObject({ updated: 1, moved: 1 });
		expect((await byEmail('m@co.uk')).group_id).toBe(g);
	});

	it('merges repeats inside the file and keeps a bad email out of the email column', async () => {
		const g = await newGroup('Messy');
		const res = await data(await req('mkt', 'POST', `/lead-groups/${g}/import`, {
			rows: [
				{ core: { email: 'Owner <same@co.uk>', fullName: 'Same' } },
				{ core: { email: 'same@co.uk', city: 'Bath' } },
				{ core: { email: 'not an email', fullName: 'Bad' } },
			],
		}));
		expect(res).toMatchObject({ created: 2, skipped: 1, invalidEmails: 1 });
		expect(await byEmail('same@co.uk')).toMatchObject({ full_name: 'Same', city: 'Bath' });
		expect((await env.DB.prepare("SELECT email FROM contacts_leads WHERE full_name = 'Bad'").first<any>()).email).toBeNull();
	});

	it('bounds a batch, and refuses Unsorted and unknown groups', async () => {
		const g = await newGroup('Big');
		const rows = Array.from({ length: 101 }, (_, i) => ({ core: { email: `p${i}@co.uk` } }));
		expect((await req('mkt', 'POST', `/lead-groups/${g}/import`, { rows })).status).toBe(400);
		expect((await req('mkt', 'POST', '/lead-groups/unsorted/import', { rows: [] })).status).toBe(400);
		expect((await req('mkt', 'POST', '/lead-groups/lgrp_nope/import', { rows: [] })).status).toBe(404);
	});

	it('needs lead_groups edit', async () => {
		const g = await newGroup('Gated');
		expect((await req('tasksOnly', 'POST', `/lead-groups/${g}/import`, { rows: [] })).status).toBe(403);
	});
});

describe('editing a group field by hand', () => {
	it('folds cf_ keys into custom_fields for the lead’s own group only', async () => {
		const g = await newGroup('Editable');
		await req('mkt', 'POST', `/lead-groups/${g}/import`, {
			fields: [{ key: 'tier', label: 'Tier', type: 'text' }],
			rows: [{ core: { email: 'e@co.uk' }, custom: { tier: 'B' } }],
		});
		const lead = await byEmail('e@co.uk');
		expect((await req('mkt', 'PATCH', `/contacts/${lead.contact_id}`, { cf_tier: 'A', cf_other: 'x', customFields: '{"evil":1}' })).status).toBe(200);
		expect(JSON.parse((await byEmail('e@co.uk')).custom_fields)).toEqual({ tier: 'A' });
		await req('mkt', 'PATCH', `/contacts/${lead.contact_id}`, { cf_tier: '' });
		expect((await byEmail('e@co.uk')).custom_fields).toBeNull();
	});
});
