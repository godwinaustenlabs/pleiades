import { API, authHeaders } from './auth';

/**
 * The Acquisition AI emailer's client: one call shape for every view, and the types
 * they share. The server decides everything — what is allowed, what is live, what is
 * blocked — and the views render what it says.
 */

export const EMAILER = `${API}/acquisition/emailer`;

export async function emailerApi<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(`${EMAILER}${path}`, {
		method,
		headers: { ...authHeaders(), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json.success === false) throw new Error(json.error || `Request failed (${res.status})`);
	return json.data as T;
}

export interface EmailerStatus {
	enabled: boolean;
	dryRun: boolean;
	timezone: string;
	today: string;
	blockers: string[];
	usage: Record<string, { used: number; limit: number }>;
	campaigns: { id: string; name: string; status: string; pausedReason: string | null }[];
	runs: EmailerRun[];
	jobs: { queued: number; running: number; failed: number };
}

export interface EmailerRun {
	id: string;
	kind: 'discover' | 'send' | 'report';
	status: string;
	stats: Record<string, unknown> | null;
	error: string | null;
	startedAt: string;
	finishedAt: string | null;
	targetId: string | null;
	campaignId: string | null;
}

export interface Criterion { id: string; text: string; weight: 'must' | 'strong' | 'nice'; look_for?: string }

export interface Target {
	id: string;
	name: string;
	niche: string;
	locations: { city: string; country: string }[];
	notes: string | null;
	rubric: Criterion[] | null;
	rubricStatus: string;
	minRating: number | null;
	minReviews: number | null;
	excludeKeywords: string[];
	offer: string | null;
	cta: string | null;
	discoverCount: number;
	minFit: number;
	groupId: string | null;
	isActive: boolean;
}

export interface ScheduleRow { id: string; targetId: string; weekday: number | null; onDate: string | null; dayNotes: string | null }

export interface Campaign {
	id: string;
	name: string;
	groupId: string;
	targetId: string | null;
	mailboxId: string;
	status: 'draft' | 'pending_approval' | 'active' | 'paused' | 'completed';
	brief: string;
	dailyNewCap: number;
	followupDays: number[];
	minConfidence: number;
	live: boolean;
	approvalCurrent: boolean;
	approvedAt: string | null;
	pausedReason: string | null;
	stats: { contacted: number; replied: number; pendingFollowups: number; eligibleNow: number };
	/** Why the folder's new leads are not sendable, by the first rule each fails. */
	notEligible: Record<string, number>;
	warnings: string[];
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const when = (iso: string | number | null | undefined) =>
	iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
