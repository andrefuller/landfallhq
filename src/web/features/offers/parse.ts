/** Above this an entry is a typo; the server would refuse it too. */
const MAX_DOLLARS = 1e10;

/** What a typed money amount means: a whole-dollar number, empty (null) or not understood. */
export function parseDollars(s: string): number | null | 'invalid' {
	const t = s.trim().replace(/^\$/, '').replace(/,/g, '').trim();
	if (t === '') return s.trim() === '' ? null : 'invalid';
	const m = /^(\d+(?:\.\d+)?|\.\d+)\s*([km])?$/i.exec(t);
	if (!m) return 'invalid';
	const scale = { k: 1e3, m: 1e6 }[(m[2] ?? '').toLowerCase() as 'k' | 'm'] ?? 1;
	const n = Math.round(Number(m[1]) * scale);
	return n > MAX_DOLLARS ? 'invalid' : n;
}

/** A typed percent from 0 to 100, with or without the % sign. */
export function parsePercent(s: string): number | null | 'invalid' {
	const t = s.trim().replace(/%$/, '').trim();
	if (t === '') return s.trim() === '' ? null : 'invalid';
	if (!/^(\d+(?:\.\d+)?|\.\d+)$/.test(t)) return 'invalid';
	const n = Number(t);
	return n > 100 ? 'invalid' : n;
}
