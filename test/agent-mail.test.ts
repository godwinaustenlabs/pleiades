import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { resetDatabase, reseed, tokenFor, type FixtureUser } from './helpers';
import { enqueue } from '../src/email/outbox';

/**
 * Mail the AI emailer sends is marked as such — and only the emailer can mark it.
 *
 * `email_messages.sent_by_agent` is what the ✦ AI badge in the mailbox reads. The
 * guarantee is about who can set it: `enqueue()`'s `agent` field, called by server
 * code, and nothing else. A person sending through the API can neither label their
 * own mail as the AI's nor make the AI's look like theirs, and editing an AI draft
 * keeps the mark while recording who changed it.
 *
 * The Outreach Tracker's AI counts are read from these rows, per day in the
 * company's zone, and are never written into the numbers people type in.
 */

async function req(user: FixtureUser, method: string, path: string, body?: unknown) {
  return SELF.fetch(`https://test.local/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await tokenFor(user)}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const data = async (res: Response) => ((await res.json()) as any).data;

async function agentSend(key: string, step = 0) {
  const result = await enqueue(env, {
    mailboxId: 'mbx_acq',
    to: [{ email: `prospect+${key}@example.com` }],
    subject: `Hello ${key}`,
    text: 'A short note.',
    idempotencyKey: `outreach:test:${key}:${step}`,
    actorUserId: 'u_mkt',
    agent: { name: 'outreach', ref: { campaignId: 'ocmp_test', contactId: `lead_${key}`, step } },
  });
  if ('error' in result) throw new Error(result.error);
  return result.messageId;
}

/** Marks a queued message as handed to the provider at `at`, as drainOne would. */
async function markSent(messageId: string, at: Date) {
  await env.DB.prepare("UPDATE email_delivery SET status = 'sent', sent_at = ? WHERE message_id = ?")
    .bind(Math.floor(at.getTime() / 1000), messageId).run();
}

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await reseed();
});

describe('the AI marker', () => {
  it('is set by enqueue when an agent sends, and shown in the mailbox list', async () => {
    const id = await agentSend('one');
    const row = await env.DB.prepare('SELECT sent_by_agent, agent_ref, created_by FROM email_messages WHERE message_id = ?')
      .bind(id).first<any>();
    expect(row.sent_by_agent).toBe('outreach');
    expect(JSON.parse(row.agent_ref).contactId).toBe('lead_one');
    // Whose authority it went under is still recorded, separately.
    expect(row.created_by).toBe('u_mkt');

    const list = await data(await req('mkt', 'GET', '/email/mailboxes/mbx_acq/messages?folder=sent'));
    expect(list.find((m: any) => m.id === id).sentByAgent).toBe('outreach');
  });

  it('cannot be claimed by a person sending through the API', async () => {
    const res = await req('mkt', 'POST', '/email/send', {
      mailboxId: 'mbx_acq', to: ['client@example.com'], subject: 'From me', text: 'Hi',
      sentByAgent: 'outreach', agent: { name: 'outreach', ref: {} }, agentRef: '{"step":0}',
    });
    expect(res.status).toBeLessThan(300);
    const row = await env.DB.prepare("SELECT sent_by_agent, agent_ref FROM email_messages WHERE subject = 'From me'").first<any>();
    expect(row.sent_by_agent).toBeNull();
    expect(row.agent_ref).toBeNull();
  });

  it('filters Sent by who wrote it, on the server', async () => {
    const ai = await agentSend('filter');
    await req('mkt', 'POST', '/email/send', { mailboxId: 'mbx_acq', to: ['c@example.com'], subject: 'Human', text: 'Hi' });

    const agentOnly = await data(await req('mkt', 'GET', '/email/mailboxes/mbx_acq/messages?folder=sent&origin=agent'));
    expect(agentOnly.map((m: any) => m.id)).toEqual([ai]);
    const humanOnly = await data(await req('mkt', 'GET', '/email/mailboxes/mbx_acq/messages?folder=sent&origin=human'));
    expect(humanOnly.every((m: any) => m.sentByAgent === null)).toBe(true);
    expect(humanOnly.some((m: any) => m.subject === 'Human')).toBe(true);

    expect((await req('mkt', 'GET', '/email/mailboxes/mbx_acq/messages?folder=sent&origin=robot')).status).toBe(400);
  });

  it('survives a person editing an AI draft, which records who edited it', async () => {
    await env.DB.prepare(
      `INSERT INTO email_messages (message_id, mailbox_id, direction, folder, from_address, to_addresses, subject, body_text,
         is_read, created_at, sent_by_agent, agent_ref)
       VALUES ('eml_aidraft', 'mbx_acq', 'outbound', 'drafts', 'sales@godwinausten.org', '[]', 'Draft', 'AI text',
         1, 0, 'outreach', '{"step":0,"contactId":"lead_x"}')`,
    ).run();

    const res = await req('mkt', 'PUT', '/email/drafts/eml_aidraft', {
      mailboxId: 'mbx_acq', to: 'p@example.com', subject: 'Draft', text: 'Edited by a person', sentByAgent: null,
    });
    expect(res.status).toBe(200);

    const row = await env.DB.prepare("SELECT sent_by_agent, agent_ref, body_text FROM email_messages WHERE message_id = 'eml_aidraft'").first<any>();
    expect(row.sent_by_agent).toBe('outreach');
    expect(row.body_text).toBe('Edited by a person');
    const ref = JSON.parse(row.agent_ref);
    expect(ref.editedBy).toBe('u_mkt');
    expect(ref.contactId).toBe('lead_x');

    const drafts = await data(await req('mkt', 'GET', '/email/mailboxes/mbx_acq/messages?folder=drafts'));
    expect(drafts.find((m: any) => m.id === 'eml_aidraft').agentEdited).toBe(true);
  });
});

describe('the Outreach Tracker\'s AI counts', () => {
  const counts = async (start: string, end: string) =>
    data(await req('ceo', 'GET', `/acquisition/outreach/agent?start_date=${start}&end_date=${end}`));

  it('counts first emails and follow-ups per day in the company zone', async () => {
    // 20:00 UTC on the 17th is 01:00 on the 18th in Karachi: it is the 18th's send.
    await markSent(await agentSend('a', 0), new Date('2026-10-17T20:00:00Z'));
    await markSent(await agentSend('b', 0), new Date('2026-10-18T06:00:00Z'));
    await markSent(await agentSend('c', 1), new Date('2026-10-18T07:00:00Z'));
    // 18:30 UTC on the 18th is 23:30 the same day in Karachi.
    await markSent(await agentSend('d', 2), new Date('2026-10-18T18:30:00Z'));
    await markSent(await agentSend('e', 0), new Date('2026-10-16T10:00:00Z'));

    const out = await counts('2026-10-17', '2026-10-18');
    expect(out.timezone).toBe('Asia/Karachi');
    expect(out.days).toEqual([{ date: '2026-10-18', emailsSent: 2, followupsSent: 2 }]);
  });

  it('does not count what was not handed over, or what a person sent', async () => {
    await agentSend('queued'); // never drained: still queued, so not sent
    const failed = await agentSend('failed');
    await env.DB.prepare("UPDATE email_delivery SET status = 'failed' WHERE message_id = ?").bind(failed).run();
    await markSent(await agentSend('sent'), new Date());
    // A person's send is drained through the console transport, so it IS sent — by a person.
    await req('mkt', 'POST', '/email/send', { mailboxId: 'mbx_acq', to: ['c@example.com'], subject: 'Mine', text: 'Hi' });

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const out = await counts(today, today);
    expect(out.days).toEqual([{ date: today, emailsSent: 1, followupsSent: 0 }]);
  });

  it('never touches the numbers people log by hand', async () => {
    await req('ceo', 'POST', '/acquisition/outreach', { date: '2026-10-18', emailsSent: 4 });
    await markSent(await agentSend('x'), new Date('2026-10-18T06:00:00Z'));
    const logged = await data(await req('ceo', 'GET', '/acquisition/outreach?date=2026-10-18'));
    expect(logged[0].emailsSent).toBe(4);
  });

  it('wants both dates, in order', async () => {
    expect((await req('ceo', 'GET', '/acquisition/outreach/agent?start_date=2026-10-18')).status).toBe(400);
    expect((await req('ceo', 'GET', '/acquisition/outreach/agent?start_date=2026-10-19&end_date=2026-10-18')).status).toBe(400);
  });
});
