import { tool } from 'ai';
import { z } from 'zod';

/**
 * The AI emailer chat agent's tools. Every one is a call to this Worker's own API as
 * the person chatting (ADR 0004), so it can do exactly what they could do in the app
 * and nothing more.
 *
 * What is deliberately NOT a tool: approving a campaign, approving a rubric, changing
 * Settings, changing the schedule. Those decide what runs unattended in the company's
 * name, and a person does them in the Settings and Campaigns views — the agent can
 * draft and propose, and says where to approve.
 */

export type ApiCaller = (method: string, path: string, body?: unknown) => Promise<string>;

const E = '/api/acquisition/emailer';

/** Keeps a tool result small: models do worse with a wall of JSON. */
function trimLeads(raw: string): string {
  try {
    const j = JSON.parse(raw);
    if (!Array.isArray(j.data)) return raw;
    return JSON.stringify({
      success: true,
      count: j.data.length,
      leads: j.data.slice(0, 40).map((l: any) => ({
        id: l.id, name: l.fullName, company: l.companyName, email: l.email, city: l.city, country: l.country,
        outreachStatus: l.outreachStatus, emailStatus: l.emailStatus, confidence: l.confidenceScore, fit: l.fitScore, fitSummary: l.fitSummary,
      })),
    });
  } catch {
    return raw;
  }
}

export function buildOutreachTools(callApi: ApiCaller) {
  return {
    get_status: tool({
      description: 'The emailer at a glance: on/off, test mode, what blocks live sending, today\'s budgets, campaigns, recent runs.',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', `${E}/status`),
    }),
    list_groups: tool({
      description: 'Lead folders with their lead counts. "unsorted" is leads in no folder.',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', '/api/acquisition/lead-groups'),
    }),
    search_leads: tool({
      description: 'Leads in a folder and/or with an outreach status (new, queued, contacted, follow_up_1, replied, interested, bounced, unsubscribed…).',
      inputSchema: z.object({ group: z.string().optional(), status: z.string().optional() }),
      execute: async ({ group, status }) => {
        const q = new URLSearchParams();
        if (group) q.set('group', group);
        if (status) q.set('status', status);
        return trimLeads(await callApi('GET', `/api/acquisition/contacts?${q}`));
      },
    }),
    explain_lead: tool({
      description: 'Why a lead has its scores: every piece of evidence and where it was seen, the fit verdict per criterion with quotes, and what was sent.',
      inputSchema: z.object({ contactId: z.string() }),
      execute: async ({ contactId }) => callApi('GET', `${E}/leads/${encodeURIComponent(contactId)}/insight`),
    }),
    mark_do_not_contact: tool({
      description: 'Stops the emailer ever contacting a lead. Confirm with the user first.',
      inputSchema: z.object({ contactId: z.string() }),
      execute: async ({ contactId }) => callApi('PATCH', `/api/acquisition/contacts/${encodeURIComponent(contactId)}`, { doNotContact: true, outreachStatus: 'do_not_contact' }),
    }),
    list_targets: tool({
      description: 'Targets (niche, locations, notes, filters, offer) and whether each rubric is compiled and approved.',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', `${E}/targets`),
    }),
    draft_target: tool({
      description: 'Creates a new target. Locations are city + two-letter country code. Notes describe what makes a good or bad lead. After creating, call compile_rubric; a person must then approve the rubric in Settings → Targets before it runs.',
      inputSchema: z.object({
        name: z.string(), niche: z.string(),
        locations: z.array(z.object({ city: z.string(), country: z.string().length(2) })).min(1),
        notes: z.string().optional(), offer: z.string().optional(), cta: z.string().optional(),
        minRating: z.number().optional(), minReviews: z.number().int().optional(),
        excludeKeywords: z.array(z.string()).optional(), discoverCount: z.number().int().optional(),
        groupId: z.string().optional().describe('folder to file leads in; a new agent folder is created if omitted'),
      }),
      execute: async (input) => callApi('POST', `${E}/targets`, input),
    }),
    update_target: tool({
      description: 'Changes a target. Changing the niche or notes means the rubric must be recompiled and approved again.',
      inputSchema: z.object({
        targetId: z.string(), niche: z.string().optional(), notes: z.string().optional(),
        locations: z.array(z.object({ city: z.string(), country: z.string().length(2) })).optional(),
        offer: z.string().optional(), cta: z.string().optional(), minRating: z.number().optional(),
        excludeKeywords: z.array(z.string()).optional(), discoverCount: z.number().int().optional(),
      }),
      execute: async ({ targetId, ...rest }) => callApi('PATCH', `${E}/targets/${encodeURIComponent(targetId)}`, rest),
    }),
    compile_rubric: tool({
      description: 'Turns a target\'s niche and notes into the checklist leads are judged against. It then waits for a person to approve it.',
      inputSchema: z.object({ targetId: z.string() }),
      execute: async ({ targetId }) => callApi('POST', `${E}/targets/${encodeURIComponent(targetId)}/compile`),
    }),
    get_schedule: tool({
      description: 'Which target runs on which weekday or date. (Changing it is done by a person in Settings.)',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', `${E}/schedule`),
    }),
    start_discovery: tool({
      description: 'Runs discovery for a target now (finds, reads and scores leads in the background). Only works once its rubric is approved.',
      inputSchema: z.object({ targetId: z.string() }),
      execute: async ({ targetId }) => callApi('POST', `${E}/runs/discover`, { targetId }),
    }),
    list_runs: tool({
      description: 'Recent discovery, send and report runs with their results.',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', `${E}/runs`),
    }),
    list_campaigns: tool({
      description: 'Campaigns with status, approval, and progress.',
      inputSchema: z.object({}),
      execute: async () => callApi('GET', `${E}/campaigns`),
    }),
    draft_campaign: tool({
      description: 'Creates a campaign as a draft for a folder. The brief says what we offer, to whom, the tone and the call to action. A person must approve it before anything is sent.',
      inputSchema: z.object({
        name: z.string(), groupId: z.string(), brief: z.string().min(20), targetId: z.string().optional(),
        dailyNewCap: z.number().int().optional(), followupDays: z.array(z.number().int()).optional(), minConfidence: z.number().int().optional(),
      }),
      execute: async (input) => callApi('POST', `${E}/campaigns`, input),
    }),
    preview_emails: tool({
      description: 'Writes up to three sample emails for real leads in a campaign\'s folder, without sending or saving them.',
      inputSchema: z.object({ campaignId: z.string(), count: z.number().int().min(1).max(3).default(2) }),
      execute: async ({ campaignId, count }) => callApi('POST', `${E}/campaigns/${encodeURIComponent(campaignId)}/preview`, { count }),
    }),
    submit_campaign: tool({
      description: 'Asks for a draft campaign to be approved. A person approves it in the Campaigns view.',
      inputSchema: z.object({ campaignId: z.string() }),
      execute: async ({ campaignId }) => callApi('POST', `${E}/campaigns/${encodeURIComponent(campaignId)}/submit`),
    }),
    pause_campaign: tool({
      description: 'Pauses a campaign at once: nothing more is sent until a person resumes it.',
      inputSchema: z.object({ campaignId: z.string(), reason: z.string() }),
      execute: async ({ campaignId, reason }) => callApi('POST', `${E}/campaigns/${encodeURIComponent(campaignId)}/pause`, { reason }),
    }),
  };
}
