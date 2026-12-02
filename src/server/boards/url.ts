import type { BoardKind } from '../../shared/matches.js';

const SLUG = /^[a-z0-9][a-z0-9_-]*$/;

/** Reads a careers-page or API address for a Greenhouse, Lever or Ashby board; null for anything else. */
export function parseBoardUrl(input: string): { kind: BoardKind; slug: string } | null {
	let text = input.trim();
	if (!text) return null;
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
	let u: URL;
	try {
		u = new URL(text);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
	const parts = u.pathname.split('/').filter(Boolean);
	let kind: BoardKind;
	let slug: string | undefined;
	switch (u.hostname.toLowerCase()) {
		case 'boards.greenhouse.io':
		case 'job-boards.greenhouse.io':
			[kind, slug] = ['greenhouse', parts[0]];
			break;
		case 'boards-api.greenhouse.io':
			[kind, slug] = [
				'greenhouse',
				parts[0] === 'v1' && parts[1] === 'boards' ? parts[2] : undefined,
			];
			break;
		case 'jobs.lever.co':
			[kind, slug] = ['lever', parts[0]];
			break;
		case 'api.lever.co':
			[kind, slug] = ['lever', parts[0] === 'v0' && parts[1] === 'postings' ? parts[2] : undefined];
			break;
		case 'jobs.ashbyhq.com':
			[kind, slug] = ['ashby', parts[0]];
			break;
		case 'api.ashbyhq.com':
			[kind, slug] = [
				'ashby',
				parts[0] === 'posting-api' && parts[1] === 'job-board' ? parts[2] : undefined,
			];
			break;
		default:
			return null;
	}
	slug = slug?.toLowerCase();
	return slug && SLUG.test(slug) ? { kind, slug } : null;
}

export function feedUrl(kind: BoardKind, slug: string): string {
	const s = encodeURIComponent(slug);
	if (kind === 'greenhouse')
		return `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`;
	if (kind === 'lever') return `https://api.lever.co/v0/postings/${s}?mode=json`;
	return `https://api.ashbyhq.com/posting-api/job-board/${s}?includeCompensation=true`;
}

export { SLUG as BOARD_SLUG };
