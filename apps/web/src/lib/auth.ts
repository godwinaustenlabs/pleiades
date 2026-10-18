/**
 * Shared client-side auth/session helpers.
 *
 * These were previously copy-pasted into ~20 page and component files, which
 * meant the storage keys and the Authorization header shape were defined in
 * twenty places.
 */

export const API = '/api';

/** Staff bearer token. */
export const token = () => localStorage.getItem('ga_token') || '';

/** Client-portal bearer token (separate auth world — see src/routes/portal.ts). */
export const clientToken = () => localStorage.getItem('ga_client_token') || '';

/**
 * Ends the staff session on this device.
 *
 * One definition for every page's sign-out. They used to differ: most called
 * `localStorage.clear()`, which also threw away the theme and any client-portal
 * session in the same browser, while Ops removed the token alone and left the
 * signed-out person's profile behind in `ga_user`. The session is stateless on
 * the server — nothing is revoked there; deactivation is what cuts somebody off —
 * so this is the whole of signing out.
 */
export function signOut(): void {
	for (const key of ['ga_token', 'ga_user', 'ga_time_missed_dismissed']) {
		try { localStorage.removeItem(key); } catch { /* storage unavailable: nothing to clear */ }
	}
}

export interface CurrentUser {
	id?: string;
	email?: string;
	username?: string;
	name?: string;
	/** Job title, for display only. It grants nothing — see usePermissions. */
	title?: string;
	employeeId?: string | null;
	/**
	 * The employee record's photo, as stored: an absolute URL, an
	 * `/api/assets/download/...` path, or a bare R2 key. Resolve it with
	 * `lib/avatar.ts` rather than interpolating it into a `src` directly.
	 */
	profilePhoto?: string | null;
	isSuperadmin?: boolean;
}

export const currentUser = (): CurrentUser => {
	try {
		return JSON.parse(localStorage.getItem('ga_user') || '{}');
	} catch {
		return {};
	}
};

export const authHeaders = (): Record<string, string> => ({
	Authorization: `Bearer ${token()}`,
});

/** One feature grant, as returned by /api/permissions/me. */
export interface Grant {
	appName: string;
	feature: string;
	canView: boolean;
	canEdit: boolean;
	canDelete: boolean;
}

export type PermissionLevel = 'view' | 'edit' | 'delete';

/**
 * Effective grants for the signed-in user: the features granted to them
 * individually. The client never computes access itself.
 */
export async function fetchGrants(): Promise<Grant[]> {
	const res = await fetch(`${API}/permissions/me`, { headers: authHeaders() });
	if (!res.ok) return [];
	const body = await res.json();
	return (body?.data as Grant[]) || [];
}

/** Whether `grants` satisfy app/feature at `level`. delete → edit → view. */
export function grantsAllow(
	grants: Grant[],
	appName: string,
	feature: string,
	level: PermissionLevel = 'view',
): boolean {
	const g = grants.find((x) => x.appName === appName && x.feature === feature);
	if (!g) return false;
	if (level === 'view') return g.canView || g.canEdit || g.canDelete;
	if (level === 'edit') return g.canEdit || g.canDelete;
	return g.canDelete;
}
