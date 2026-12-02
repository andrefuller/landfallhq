import type { BoardKind } from '../../shared/matches.js';
import type { Deps } from '../http/context.js';
import { BOARD_SLUG, feedUrl } from './url.js';

export class BoardFeedError extends Error {
	constructor(public code: string) {
		super(code);
		this.name = 'BoardFeedError';
	}
}

const HOSTS = new Set(['boards-api.greenhouse.io', 'api.lever.co', 'api.ashbyhq.com']);
// OpenAI's Ashby feed with descriptions was 14.4 MB (Nov 2026); compose.yaml's mem_limit allows for parsing this much.
const MAX_BYTES = 24 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

/** Throws unless `url` is https on one of the three board API hosts. */
export function assertBoardHost(url: string): void {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		throw new BoardFeedError('bad_host');
	}
	if (u.protocol !== 'https:' || u.username || u.password || u.port || !HOSTS.has(u.hostname))
		throw new BoardFeedError('bad_host');
}

const isTimeout = (e: unknown) =>
	e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');

async function readCapped(res: Response): Promise<string> {
	const len = Number(res.headers.get('content-length'));
	if (len > MAX_BYTES) throw new BoardFeedError('too_big');
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_BYTES) {
			await reader.cancel().catch(() => {});
			throw new BoardFeedError('too_big');
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** Fetches one board's feed and returns its parsed JSON. Only ever throws BoardFeedError. */
export async function fetchBoard(deps: Deps, kind: BoardKind, slug: string): Promise<unknown> {
	if (!BOARD_SLUG.test(slug)) throw new BoardFeedError('bad_slug');
	return getJson(deps, feedUrl(kind, slug));
}

/** A Greenhouse board's own record (its company name), under the same rules as fetchBoard. */
export async function fetchBoardMeta(
	deps: Deps,
	_kind: 'greenhouse',
	slug: string,
): Promise<unknown> {
	if (!BOARD_SLUG.test(slug)) throw new BoardFeedError('bad_slug');
	return getJson(deps, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`);
}

async function getJson(deps: Deps, url: string): Promise<unknown> {
	assertBoardHost(url);
	try {
		const res = await (deps.boardFetch ?? fetch)(url, {
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { 'user-agent': 'landfallhq', accept: 'application/json' },
		});
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new BoardFeedError(`http_${res.status}`);
		}
		if (!/^application\/(.+\+)?json/i.test(res.headers.get('content-type') ?? '')) {
			await res.body?.cancel().catch(() => {});
			throw new BoardFeedError('not_json');
		}
		const text = await readCapped(res);
		try {
			return JSON.parse(text);
		} catch {
			throw new BoardFeedError('not_json');
		}
	} catch (e) {
		if (e instanceof BoardFeedError) throw e;
		throw new BoardFeedError(isTimeout(e) ? 'timeout' : 'network');
	}
}
