import { strFromU8, unzipSync } from 'fflate';
import type { FactDraft } from '../../shared/api.js';

const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 200;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

type Row = Record<string, string>;
type Entry = { key: string; parentKey: string | null; draft: FactDraft };

/**
 * RFC 4180 CSV (quoted fields, "" escapes, CRLF) to rows keyed by the header. Lines before the
 * header are skipped: the header is the first row containing `firstColumn` (or row 0 without it).
 */
export function parseCsv(text: string, firstColumn?: string): Row[] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	const src = text.replace(/^﻿/, '');
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quoted) {
			if (ch !== '"') field += ch;
			else if (src[i + 1] === '"') {
				field += '"';
				i++;
			} else quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === ',') {
			row.push(field);
			field = '';
		} else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && src[i + 1] === '\n') i++;
			row.push(field);
			field = '';
			rows.push(row);
			row = [];
		} else field += ch;
	}
	if (field !== '' || row.length > 0) {
		row.push(field);
		rows.push(row);
	}
	const at = firstColumn === undefined ? 0 : rows.findIndex((r) => r.includes(firstColumn));
	const header = rows[at];
	if (!header) return [];
	return rows
		.slice(at + 1)
		.filter((r) => r.some((v) => v.trim() !== ''))
		.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])));
}

/** "Jun 2021" -> year+month, "2021" -> year, anything else -> nothing. */
function parseDate(s: string | undefined): { year?: number; month?: number } {
	const t = (s ?? '').trim();
	const m = /^(?:([A-Za-z]{3}) )?(\d{4})$/.exec(t);
	if (!m) return {};
	const year = Number(m[2]);
	if (year < 1950 || year > 2100) return {};
	if (m[1] === undefined) return { year };
	const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
	return month > 0 ? { year, month } : {};
}

const clean = (s: string | undefined, max: number) => s?.trim().slice(0, max) || undefined;

const readers: Record<string, (rows: Row[], out: Entry[]) => void> = {
	'Positions.csv'(rows, out) {
		rows.forEach((r, i) => {
			const company = clean(r['Company Name'], 500);
			const title = clean(r.Title, 500);
			if (!company && !title) return;
			const start = parseDate(r['Started On']);
			const end = parseDate(r['Finished On']);
			const draft: FactDraft = { kind: 'role', company, title };
			if (start.year) draft.startYear = start.year;
			if (start.month) draft.startMonth = start.month;
			if (end.year) draft.endYear = end.year;
			if (end.month) draft.endMonth = end.month;
			if (!(r['Finished On'] ?? '').trim()) draft.isCurrent = true;
			out.push({ key: `r${i}`, parentKey: null, draft });
			let j = 0;
			for (const line of (r.Description ?? '').split(/\r?\n/)) {
				const text = clean(line.replace(/^\s*[-*•]\s*/, ''), 5000);
				if (text)
					out.push({ key: `r${i}.b${j++}`, parentKey: `r${i}`, draft: { kind: 'bullet', text } });
			}
		});
	},
	'Skills.csv'(rows, out) {
		rows.forEach((r, i) => {
			const text = clean(r.Name, 5000);
			if (text) out.push({ key: `s${i}`, parentKey: null, draft: { kind: 'skill', text } });
		});
	},
	'Education.csv'(rows, out) {
		rows.forEach((r, i) => {
			const company = clean(r['School Name'], 500);
			if (!company) return;
			const draft: FactDraft = {
				kind: 'education',
				company,
				title: clean(r['Degree Name'], 500),
				text: clean(r.Notes, 5000),
			};
			const end = parseDate(r['End Date']);
			if (end.year) draft.endYear = end.year;
			out.push({ key: `e${i}`, parentKey: null, draft });
		});
	},
	'Projects.csv'(rows, out) {
		rows.forEach((r, i) => {
			const title = clean(r.Title, 500);
			if (!title) return;
			out.push({
				key: `p${i}`,
				parentKey: null,
				draft: { kind: 'project', title, text: clean(r.Description, 5000) },
			});
		});
	},
	// Headline and summary come only from the PDF or the user (spec 5.4).
	'Profile.csv'() {},
};

const firstColumn: Record<string, string> = {
	'Positions.csv': 'Company Name',
	'Skills.csv': 'Name',
	'Education.csv': 'School Name',
	'Projects.csv': 'Title',
	'Profile.csv': 'First Name',
};

const basename = (name: string) => name.slice(name.lastIndexOf('/') + 1);

/**
 * Import drafts from a LinkedIn data export ZIP; no AI. Null when the bytes are not a ZIP, an
 * entry is over 2 MB (declared or actual), there are more than 200 entries, or none of the known
 * CSVs is present. Only the known CSV names are inflated; other entries are never read.
 */
export function readLinkedInZip(bytes: Uint8Array): Entry[] | null {
	let count = 0;
	let tooBig = false;
	let files: Record<string, Uint8Array>;
	try {
		files = unzipSync(bytes, {
			filter(f) {
				if (++count > MAX_ENTRIES) return false;
				if (
					f.name.includes('..') ||
					f.name.startsWith('/') ||
					!Object.hasOwn(readers, basename(f.name))
				)
					return false;
				if (f.originalSize > MAX_ENTRY_BYTES) {
					tooBig = true;
					return false;
				}
				return true;
			},
		});
	} catch {
		return null;
	}
	if (count > MAX_ENTRIES || tooBig) return null;
	const names = Object.keys(files);
	if (names.length === 0) return null;
	const out: Entry[] = [];
	const seen = new Set<string>();
	for (const name of names.sort()) {
		const data = files[name];
		if (!data || data.length > MAX_ENTRY_BYTES) return null;
		const file = basename(name);
		if (seen.has(file)) continue; // keys must stay unique: first copy wins
		seen.add(file);
		readers[file]?.(parseCsv(strFromU8(data), firstColumn[file]), out);
	}
	return out;
}
