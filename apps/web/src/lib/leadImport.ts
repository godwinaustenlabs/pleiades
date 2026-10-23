/**
 * Which spreadsheet column is which lead field — decided by rules, not a model.
 *
 * A column maps to a built-in lead field when its HEADER is a known name for that
 * field (the synonym lists below, compared after normalising case, spacing and
 * punctuation), or failing that when its VALUES are unmistakable (four in five are
 * email addresses, URLs, LinkedIn profiles, phone numbers). Everything else becomes
 * a field of the group, typed from its values. The person sees every decision in the
 * import dialog and can change any of them before a row is written.
 *
 * Rules rather than AI because the answer must be the same every time for the same
 * file, cost nothing, and never invent a mapping; a header the rules do not know
 * becomes its own column, which is wrong in the harmless direction.
 *
 * The keys here must equal IMPORTABLE_LEAD_FIELDS in src/leads/import.ts, which is
 * what the server will accept; test/lead-import.test.ts pins the two together.
 */

export type CoreKey =
	| 'fullName' | 'firstName' | 'lastName' | 'jobTitle' | 'companyName' | 'email' | 'phone' | 'phoneSecondary'
	| 'whatsapp' | 'website' | 'linkedinUrl' | 'industry' | 'companySize' | 'address' | 'city' | 'country'
	| 'timezone' | 'leadSource' | 'pipelineStage' | 'contactOwner' | 'leadScore' | 'googleRating'
	| 'googleReviewCount' | 'googleMapsUrl' | 'notes';

export type FieldType = 'text' | 'number' | 'date' | 'url' | 'email' | 'phone';

export const CORE_FIELDS: { key: CoreKey; label: string; synonyms: string[] }[] = [
	{ key: 'fullName', label: 'Full name', synonyms: ['name', 'full name', 'fullname', 'contact name', 'contact person', 'person', 'lead name', 'customer name', 'client name', 'owner name', 'decision maker', 'your name'] },
	{ key: 'firstName', label: 'First name', synonyms: ['first name', 'firstname', 'first', 'given name', 'forename', 'fname'] },
	{ key: 'lastName', label: 'Last name', synonyms: ['last name', 'lastname', 'last', 'surname', 'family name', 'lname'] },
	{ key: 'jobTitle', label: 'Job title', synonyms: ['job title', 'position', 'role', 'designation', 'job', 'job role', 'occupation'] },
	{ key: 'companyName', label: 'Company', synonyms: ['company', 'company name', 'business', 'business name', 'organisation', 'organization', 'org', 'firm', 'account name', 'brand', 'practice', 'clinic', 'clinic name', 'store', 'shop', 'place name', 'title of business'] },
	{ key: 'email', label: 'Email', synonyms: ['email', 'e mail', 'email address', 'e mail address', 'mail', 'work email', 'business email', 'contact email', 'primary email', 'emails'] },
	{ key: 'phone', label: 'Phone', synonyms: ['phone', 'phone number', 'telephone', 'tel', 'mobile', 'mobile number', 'cell', 'cell phone', 'contact number', 'phone no', 'ph', 'landline', 'primary phone', 'international phone number', 'phone 1'] },
	{ key: 'phoneSecondary', label: 'Second phone', synonyms: ['phone 2', 'second phone', 'secondary phone', 'other phone', 'alternate phone', 'alt phone', 'phone2', 'mobile 2'] },
	{ key: 'whatsapp', label: 'WhatsApp', synonyms: ['whatsapp', 'whats app', 'whatsapp number', 'wa', 'wa number'] },
	{ key: 'website', label: 'Website', synonyms: ['website', 'web site', 'site', 'url', 'web', 'homepage', 'home page', 'domain', 'website url', 'company website', 'web address'] },
	{ key: 'linkedinUrl', label: 'LinkedIn', synonyms: ['linkedin', 'linkedin url', 'linkedin profile', 'linked in', 'li url', 'person linkedin url'] },
	{ key: 'industry', label: 'Industry', synonyms: ['industry', 'sector', 'category', 'niche', 'vertical', 'business type', 'type of business', 'main category'] },
	{ key: 'companySize', label: 'Company size', synonyms: ['company size', 'size', 'employees', 'employee count', 'headcount', 'number of employees', 'staff', 'team size'] },
	{ key: 'address', label: 'Address', synonyms: ['address', 'street', 'street address', 'full address', 'location', 'address line 1', 'postal address', 'formatted address'] },
	{ key: 'city', label: 'City', synonyms: ['city', 'town', 'locality', 'city town'] },
	{ key: 'country', label: 'Country', synonyms: ['country', 'country code', 'nation', 'country region'] },
	{ key: 'timezone', label: 'Timezone', synonyms: ['timezone', 'time zone', 'tz'] },
	{ key: 'leadSource', label: 'Lead source', synonyms: ['source', 'lead source', 'origin', 'channel', 'how did you hear', 'referral source'] },
	{ key: 'pipelineStage', label: 'Pipeline stage', synonyms: ['stage', 'pipeline stage', 'deal stage', 'lead status'] },
	{ key: 'contactOwner', label: 'Owner', synonyms: ['owner', 'contact owner', 'lead owner', 'account owner', 'assigned to', 'sales rep', 'rep'] },
	{ key: 'leadScore', label: 'Lead score', synonyms: ['lead score', 'score'] },
	{ key: 'googleRating', label: 'Google rating', synonyms: ['rating', 'google rating', 'stars', 'review rating', 'average rating', 'totalscore', 'total score'] },
	{ key: 'googleReviewCount', label: 'Review count', synonyms: ['reviews', 'review count', 'reviews count', 'number of reviews', 'user ratings total', 'total reviews', 'reviewscount'] },
	{ key: 'googleMapsUrl', label: 'Google Maps link', synonyms: ['google maps', 'google maps url', 'maps url', 'maps link', 'map link', 'place url', 'gmaps'] },
	{ key: 'notes', label: 'Notes', synonyms: ['notes', 'note', 'comments', 'comment', 'remarks', 'description', 'details', 'additional info', 'memo'] },
];

/** Lower case, accents off, everything but letters and digits to single spaces. */
export function normHeader(h: string): string {
	return h
		.normalize('NFKD').replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

const SYNONYMS = new Map<string, CoreKey>();
for (const f of CORE_FIELDS) {
	SYNONYMS.set(normHeader(f.key.replace(/([A-Z])/g, ' $1')), f.key);
	for (const s of f.synonyms) SYNONYMS.set(normHeader(s), f.key);
}

/** Words that qualify a field name without changing what it is. */
const QUALIFIERS = new Set([
	'1', 'full', 'main', 'primary', 'line', 'number', 'no', 'num', 'url', 'link', 'address', 'official',
	'work', 'business', 'company', 'contact', 'personal', 'current', 'office', 'direct', 'the', 'of', 's',
]);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URLISH = /^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
const NUMBER = /^-?[\d,]*\.?\d+$/;
const DATEISH = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})([ T]\d{1,2}:\d{2}.*)?$/;

/** The share of non-empty values passing `test`, over at most 200 of them. */
function share(values: string[], test: (v: string) => boolean): number {
	const sample = values.filter(Boolean).slice(0, 200);
	if (sample.length === 0) return 0;
	return sample.filter(test).length / sample.length;
}

export function inferType(values: string[]): FieldType {
	const t = (re: RegExp) => share(values, (v) => re.test(v.trim()));
	if (t(EMAIL) >= 0.8) return 'email';
	if (t(DATEISH) >= 0.8) return 'date';
	if (t(NUMBER) >= 0.9) return 'number';
	if (t(URLISH) >= 0.8) return 'url';
	if (t(PHONE) >= 0.8 && share(values, (v) => v.replace(/\D/g, '').length >= 7) >= 0.8) return 'phone';
	return 'text';
}

/** A field key from a header: `Clinic Type (main)` → `clinic_type_main`. */
export function slugKey(header: string, taken: Set<string>): string {
	let base = normHeader(header).replace(/ /g, '_').slice(0, 36) || 'field';
	if (!/^[a-z]/.test(base)) base = `f_${base}`.slice(0, 36);
	let key = base;
	for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
	taken.add(key);
	return key;
}

export type Target =
	| { kind: 'core'; key: CoreKey }
	| { kind: 'custom'; key: string; label: string; type: FieldType }
	| { kind: 'skip' };

export interface ColumnPlan {
	index: number;
	header: string;
	target: Target;
	/** Why: shown beside the choice so a person can tell a guess from a match. */
	reason: string;
	samples: string[];
}

/**
 * The proposed mapping. Each built-in field takes at most one column (the first that
 * claims it); a second "Phone" becomes Second phone if that is free, else its own
 * field. `existing` are the group's fields already, reused by key or label.
 */
export function suggestMapping(
	headers: string[], rows: string[][], existing: { key: string; label: string; type: FieldType }[] = [],
): ColumnPlan[] {
	const used = new Set<CoreKey>();
	const taken = new Set(existing.map((f) => f.key));
	const byLabel = new Map(existing.map((f) => [normHeader(f.label), f]));
	const col = (i: number) => rows.map((r) => String(r[i] ?? '').trim());
	const plans: ColumnPlan[] = headers.map((h, index) => ({
		index, header: h || `Column ${index + 1}`, target: { kind: 'skip' }, reason: '', samples: col(index).filter(Boolean).slice(0, 3),
	}));

	// 1. Headers that name a built-in field.
	for (const p of plans) {
		const values = col(p.index);
		if (!values.some(Boolean)) { p.reason = 'Empty column'; continue; }
		let key = SYNONYMS.get(normHeader(p.header));
		if (key === 'phone' && used.has('phone') && !used.has('phoneSecondary')) key = 'phoneSecondary';
		// "Website" holding LinkedIn profiles is a LinkedIn column.
		if (key === 'website' && share(values, (v) => /linkedin\.com\//i.test(v)) >= 0.8) key = 'linkedinUrl';
		if (key && !used.has(key)) {
			used.add(key);
			p.target = { kind: 'core', key };
			p.reason = 'Header match';
		}
	}

	// 1b. A column the group already has, by label: an import into an existing group
	// keeps filling the same field rather than starting a second one.
	for (const p of plans) {
		if (p.target.kind !== 'skip' || p.reason === 'Empty column') continue;
		const prior = byLabel.get(normHeader(p.header));
		if (prior) { p.target = { kind: 'custom', key: prior.key, label: prior.label, type: prior.type }; p.reason = 'Existing group field'; }
	}

	// 1c. A field's name plus qualifiers only ("Address, full", "Email 1", "Work phone
	// number") — and only when exactly one field fits. "Clinic type" is not a company.
	for (const p of plans) {
		if (p.target.kind !== 'skip' || p.reason === 'Empty column') continue;
		const h = normHeader(p.header);
		const hits = new Set<CoreKey>();
		for (const [syn, key] of SYNONYMS) {
			if (syn.length < 4 || used.has(key)) continue;
			const rest = h.startsWith(`${syn} `) ? h.slice(syn.length + 1) : h.endsWith(` ${syn}`) ? h.slice(0, -syn.length - 1) : null;
			if (rest !== null && rest.split(' ').every((w) => QUALIFIERS.has(w))) hits.add(key);
		}
		if (hits.size === 1) {
			const [key] = hits;
			used.add(key);
			p.target = { kind: 'core', key };
			p.reason = 'Header names the field';
		}
	}

	// 2. Columns whose values are unmistakable, for fields still free.
	for (const p of plans) {
		if (p.target.kind !== 'skip' || p.reason === 'Empty column') continue;
		const values = col(p.index);
		const tryKey = (key: CoreKey, ok: boolean, why: string) => {
			if (ok && !used.has(key) && p.target.kind === 'skip') { used.add(key); p.target = { kind: 'core', key }; p.reason = why; }
		};
		tryKey('email', share(values, (v) => EMAIL.test(v)) >= 0.8, 'Values are email addresses');
		tryKey('linkedinUrl', share(values, (v) => /linkedin\.com\//i.test(v)) >= 0.8, 'Values are LinkedIn links');
		tryKey('googleMapsUrl', share(values, (v) => /(google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(v)) >= 0.8, 'Values are Google Maps links');
		tryKey('website', share(values, (v) => URLISH.test(v)) >= 0.8, 'Values are web addresses');
		tryKey('phone', inferType(values) === 'phone', 'Values are phone numbers');
	}

	// 3. Everything else is a field of the group.
	for (const p of plans) {
		if (p.target.kind !== 'skip' || p.reason === 'Empty column') continue;
		const label = p.header.replace(/\s+/g, ' ').trim().slice(0, 80) || `Column ${p.index + 1}`;
		p.target = { kind: 'custom', key: slugKey(label, taken), label, type: inferType(col(p.index)) };
		p.reason = 'New field for this group';
	}
	return plans;
}

export interface ImportRow { core: Partial<Record<CoreKey, string>>; custom: Record<string, string> }

/** The rows as the server takes them. A built-in field claimed twice keeps the first non-empty value. */
export function buildRows(rows: string[][], plans: ColumnPlan[]): ImportRow[] {
	return rows.map((r) => {
		const out: ImportRow = { core: {}, custom: {} };
		for (const p of plans) {
			const v = String(r[p.index] ?? '').trim();
			if (!v) continue;
			if (p.target.kind === 'core' && !out.core[p.target.key]) out.core[p.target.key] = v;
			else if (p.target.kind === 'custom') out.custom[p.target.key] = v;
		}
		return out;
	}).filter((r) => Object.keys(r.core).length || Object.keys(r.custom).length);
}

/** New field definitions this plan adds, given the group's existing ones. */
export function newFields(plans: ColumnPlan[], existing: { key: string }[]): { key: string; label: string; type: FieldType }[] {
	const have = new Set(existing.map((f) => f.key));
	const out: { key: string; label: string; type: FieldType }[] = [];
	for (const p of plans) {
		if (p.target.kind !== 'custom' || have.has(p.target.key)) continue;
		have.add(p.target.key);
		out.push({ key: p.target.key, label: p.target.label, type: p.target.type });
	}
	return out;
}

/**
 * The header row: the first of the first ten rows with at least two filled cells
 * and nothing that looks like data (an email or a long number). Title rows and blank
 * lines above a table are common in exported sheets.
 */
export function findHeaderRow(grid: string[][]): number {
	for (let i = 0; i < Math.min(grid.length, 10); i++) {
		const cells = grid[i].map((c) => String(c ?? '').trim()).filter(Boolean);
		if (cells.length >= 2 && !cells.some((c) => EMAIL.test(c) || /^\+?\d[\d\s-]{6,}$/.test(c))) return i;
	}
	return 0;
}

export interface GroupFieldDef { key: string; label: string; type: FieldType }

/** A group's own fields, from `lead_groups.fields`. */
export function groupFields(g: { fields?: string | null } | null | undefined): GroupFieldDef[] {
	if (!g?.fields) return [];
	try {
		const v = JSON.parse(g.fields);
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
}
