import { findHeaderRow } from './leadImport';

/**
 * Reads a spreadsheet in the browser: CSV/TSV, Excel (xlsx, xlsm, xls), OpenDocument
 * (ods) and Apple Numbers (numbers), all through SheetJS — loaded on demand, since it
 * is the largest thing in the bundle and only the import dialog needs it.
 *
 * In the browser and not the Worker: a workbook is a zip of XML (or, for Numbers,
 * protobuf), and unpacking one is far more than the Free plan's 10ms of CPU.
 * Cells are read as the text the sheet DISPLAYS (`raw: false`) — a phone number
 * stored as a number keeps its formatting, and a date reads as it does on screen.
 */

export const SPREADSHEET_ACCEPT = '.csv,.tsv,.txt,.xlsx,.xlsm,.xls,.ods,.numbers';
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_ROWS = 20000;

export interface Sheet { name: string; headers: string[]; rows: string[][] }

interface Cell { t?: string; v?: unknown; w?: string }

/**
 * One cell as text. Mostly what the sheet displays, with two exceptions where the
 * display loses data: a long number in General format shows as `4.47701E+11` — a
 * phone number with its digits gone — so the value is used; and a date is written
 * `YYYY-MM-DD` rather than in whatever locale the file was saved in.
 */
export function cellText(c: Cell | undefined): string {
	if (!c || c.v === undefined || c.v === null) return '';
	if (c.t === 'd' && c.v instanceof Date && !Number.isNaN(c.v.getTime())) {
		// SheetJS reads a cell's wall-clock date as that instant in UTC; read it back in UTC,
		// or every date shifts by the browser's offset.
		const d = c.v;
		const two = (n: number) => String(n).padStart(2, '0');
		const day = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
		return d.getUTCHours() || d.getUTCMinutes() ? `${day} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}` : day;
	}
	if (c.t === 'n' && typeof c.v === 'number' && (!c.w || /e[+-]/i.test(c.w))) {
		return Number.isInteger(c.v) ? c.v.toFixed(0) : String(c.v);
	}
	return String(c.w ?? c.v).trim();
}

function toGrid(ws: { '!data'?: (Cell | undefined)[][] } & Record<string, unknown>, range: { s: { r: number; c: number }; e: { r: number; c: number } }): string[][] {
	const data = ws['!data'] ?? [];
	const grid: string[][] = [];
	for (let r = range.s.r; r <= range.e.r; r++) {
		const row: string[] = [];
		for (let c = range.s.c; c <= range.e.c; c++) row.push(cellText(data[r]?.[c]));
		while (row.length && !row[row.length - 1]) row.pop();
		if (row.length) grid.push(row);
	}
	return grid;
}

export async function readSpreadsheet(file: File): Promise<Sheet[]> {
	if (file.size > MAX_FILE_BYTES) throw new Error('That file is over 15 MB. Split it, or save it as CSV.');
	const XLSX = await import('xlsx');
	const buf = await file.arrayBuffer();
	const wb = XLSX.read(buf, { type: 'array', cellDates: true, dense: true });
	const sheets: Sheet[] = [];
	for (const name of wb.SheetNames) {
		const ws = wb.Sheets[name];
		const grid = toGrid(ws, XLSX.utils.decode_range(ws['!ref'] ?? 'A1'));
		if (grid.length === 0) continue;
		const h = findHeaderRow(grid);
		const width = Math.max(...grid.slice(h, h + 200).map((r) => r.length));
		const headers = Array.from({ length: width }, (_, i) => String(grid[h][i] ?? '').trim());
		const rows = grid.slice(h + 1).filter((r) => r.some((c) => c.trim()));
		if (rows.length > MAX_ROWS) throw new Error(`"${name}" has ${rows.length} rows; import at most ${MAX_ROWS} at a time.`);
		sheets.push({ name, headers, rows });
	}
	if (sheets.length === 0) throw new Error('No rows found in that file.');
	return sheets;
}
