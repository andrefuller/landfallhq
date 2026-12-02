import { pageText } from '../net/html.js';

/** A JSON-LD block bigger than this is skipped (a posting is a few KB). */
const MAX_BLOCK = 500_000;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) =>
	typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

/** The `<script type="application/ld+json">` blocks, found with indexOf so a hostile page stays linear. */
function jsonLdBlocks(html: string): string[] {
	const lower = html.toLowerCase();
	const out: string[] = [];
	let at = 0;
	for (;;) {
		const open = lower.indexOf('<script', at);
		if (open === -1) return out;
		const gt = lower.indexOf('>', open);
		if (gt === -1) return out;
		const close = lower.indexOf('</script', gt);
		if (close === -1) return out;
		if (
			/type\s*=\s*["']?application\/ld\+json/.test(lower.slice(open, gt)) &&
			close - gt <= MAX_BLOCK
		)
			out.push(html.slice(gt + 1, close));
		at = close + 8;
	}
}

const isPosting = (o: Obj) => list(o['@type']).some((t) => t === 'JobPosting');

/** Every JobPosting object in a parsed block: at the top, in an array, or in an `@graph`. */
function postings(v: unknown): Obj[] {
	if (Array.isArray(v)) return v.flatMap(postings);
	if (!isObj(v)) return [];
	if (isPosting(v)) return [v];
	return postings(v['@graph']);
}

function place(p: unknown): string {
	if (!isObj(p)) return str(p);
	const a = isObj(p.address) ? p.address : null;
	if (!a) return str(p.name);
	const country = isObj(a.addressCountry) ? str(a.addressCountry.name) : str(a.addressCountry);
	return [str(a.addressLocality), str(a.addressRegion), country].filter(Boolean).join(', ');
}

function salary(s: unknown): string {
	if (!isObj(s)) return str(s);
	const v = isObj(s.value) ? s.value : null;
	const amount = v
		? [str(v.minValue), str(v.maxValue)].filter(Boolean).join('–') || str(v.value)
		: str(s.value);
	const unit = v ? str(v.unitText) : str(s.unitText);
	return [str(s.currency), amount, unit && `per ${unit.toLowerCase()}`].filter(Boolean).join(' ');
}

/** HTML, possibly entity-escaped once more (some sites do), as plain text. */
function plain(html: string): string {
	const once = pageText(html);
	return /<[a-z/!]/i.test(once) ? pageText(once) : once;
}

/** An address without its query, fragment or trailing slash, for comparing a posting's `url`. */
function sameAddress(a: string): string {
	try {
		const u = new URL(a);
		return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
	} catch {
		return '';
	}
}

/**
 * The page's own posting: the only one it states (the same one stated twice counts once), else
 * the one whose `url` is the page's address. A list of jobs with none for this address has none.
 */
function pick(found: Obj[], pageUrl: string | undefined): Obj | undefined {
	const distinct = [...new Map(found.map((p) => [JSON.stringify(p), p])).values()];
	if (distinct.length <= 1) return distinct[0];
	const here = pageUrl ? sameAddress(pageUrl) : '';
	return here ? distinct.find((p) => sameAddress(str(p.url)) === here) : undefined;
}

/**
 * The job posting a page states for search engines (schema.org JobPosting in JSON-LD), as plain
 * text for the extractor. Pages built by JavaScript (Ashby, for one) carry it even when their
 * visible text is empty. '' when the page has none, or several and none for `pageUrl`.
 */
export function postingData(html: string, pageUrl?: string): string {
	const found: Obj[] = [];
	for (const block of jsonLdBlocks(html)) {
		try {
			found.push(...postings(JSON.parse(block)));
		} catch {
			// a broken block is skipped; the others may still hold the posting
		}
	}
	const p = pick(found, pageUrl);
	if (!p) return '';
	const org = list(p.hiringOrganization).find(isObj);
	const remote = list(p.jobLocationType).some((t) => t === 'TELECOMMUTE');
	const where = [...list(p.jobLocation).map(place), remote ? 'Remote' : ''].filter(Boolean);
	const lines: [string, string][] = [
		['Title', str(p.title)],
		['Company', org ? str(org.name) : ''],
		['Company website', org ? str(list(org.sameAs)[0]) || str(org.url) : ''],
		['Location', [...new Set(where)].join('; ')],
		['Employment type', list(p.employmentType).map(str).filter(Boolean).join(', ')],
		['Salary', salary(p.baseSalary)],
		['Date posted', str(p.datePosted)],
		['Apply by', str(p.validThrough)],
	];
	const head = lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
	const description = typeof p.description === 'string' ? plain(p.description) : '';
	return [...head, ...(description ? ['', description] : [])].join('\n').trim();
}
