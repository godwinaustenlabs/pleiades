import { Agent } from 'agents';
import { generateText, stepCountIs } from 'ai';
import { Env } from '../../index';
import { outreachModel } from '../../outreach/io';
import { loadConfig } from '../../outreach/config';
import { localDate } from '../../time/clock';
import { buildOutreachTools, type ApiCaller } from './tools';

/**
 * The Acquisition AI emailer's chat, as an Agents-SDK Durable Object: one instance per
 * operator conversation, so turns serialise and history lives with the conversation
 * in the object's own SQLite (the Slack agent's pattern). The last ten messages are
 * replayed each turn.
 *
 * It drafts and explains. It cannot approve, change Settings or send — see tools.ts
 * for what is deliberately missing, and the system prompt for how it says so.
 */

const MAX_HISTORY = 10;

export interface OutreachTurn {
  actorUserId: string;
  operatorName: string;
  prompt: string;
  origin: string;
}

function systemPrompt(name: string, today: string, tz: string, summary: string) {
  return [
    `You are the Acquisition AI emailer's assistant inside Pleiades, helping ${name}. Today is ${today} (${tz}).`,
    'You help set up and run cold outreach: targets (niche, locations, notes), discovery of leads, campaigns, and explaining results.',
    'Rules you never break:',
    '- You cannot approve a campaign or a rubric, change Settings, or change the schedule. When one is needed, say exactly where a person does it: Acquisition → AI Emailer → Campaigns (approve), Targets (approve rubric), Schedule, or Settings.',
    '- You never reply to a lead and never send an email yourself. Sending happens only through approved campaigns, on schedule, in code.',
    '- Use tools for facts. Do not guess numbers, statuses or dates; read them.',
    '- Confirm with the user before marking a lead do-not-contact or pausing a campaign.',
    '- Keep answers short and concrete. Use plain lists, not tables.',
    '',
    `Current state: ${summary}`,
  ].join('\n');
}

export class OutreachAgent extends Agent<Env> {
  private ensureSchema() {
    this.sql`CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)`;
  }

  private record(role: 'user' | 'assistant' | 'error', content: string) {
    this.ensureSchema();
    this.sql`INSERT INTO turns (role, content, created_at) VALUES (${role}, ${content}, ${Date.now()})`;
  }

  private history() {
    this.ensureSchema();
    return this.sql<{ role: string; content: string }>`SELECT role, content FROM turns WHERE role IN ('user','assistant') ORDER BY id DESC LIMIT ${MAX_HISTORY}`
      .reverse().map((r) => ({ role: r.role as 'user' | 'assistant', content: r.content }));
  }

  private caller(turn: OutreachTurn): ApiCaller {
    return async (method, path, body) => {
      try {
        const init: RequestInit = {
          method,
          headers: { 'Content-Type': 'application/json', 'x-agent-actor': turn.actorUserId, 'x-agent-secret': this.env.AGENT_INTERNAL_SECRET },
          ...(body ? { body: JSON.stringify(body) } : {}),
        };
        const url = `${turn.origin}${path}`;
        const res = this.env.SELF ? await this.env.SELF.fetch(url, init) : await fetch(url, init);
        const text = await res.text();
        return res.ok ? text.slice(0, 12_000) : JSON.stringify({ success: false, status: res.status, error: text.slice(0, 500) });
      } catch (err) {
        return JSON.stringify({ success: false, error: err instanceof Error ? err.message : 'Request failed' });
      }
    };
  }

  async handleTurn(turn: OutreachTurn): Promise<{ reply: string }> {
    const history = this.history();
    this.record('user', turn.prompt);
    const cfg = await loadConfig(this.env);
    const summary = `emailer ${cfg.enabled ? 'ON' : 'OFF'}, ${cfg.dry_run ? 'test mode (drafts only)' : 'LIVE sending'}, daily limit ${cfg.daily_limit}.`;
    try {
      const result = await generateText({
        model: outreachModel(this.env, cfg.model_chat),
        system: systemPrompt(turn.operatorName, localDate(Date.now(), cfg.timezone), cfg.timezone, summary),
        messages: [...history, { role: 'user' as const, content: turn.prompt }],
        tools: buildOutreachTools(this.caller(turn)),
        providerOptions: { 'workers-ai': { reasoning_effort: 'low' } },
        stopWhen: stepCountIs(10),
        temperature: 0.2,
      });
      const reply = result.text?.trim() || result.reasoningText?.trim() || 'I could not produce an answer for that.';
      this.record('assistant', reply);
      return { reply };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.record('error', message);
      throw err;
    }
  }

  async onRequest(request: Request): Promise<Response> {
    if (request.method === 'GET') {
      return Response.json({ history: this.history() });
    }
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const turn = (await request.json()) as OutreachTurn;
    return Response.json(await this.handleTurn(turn));
  }
}

export const outreachKey = (userId: string, thread = 'default') => `outreach:${userId}:${thread}`;
