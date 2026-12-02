import type { AiProvider } from '../../shared/ai';
import type { ApiErrorCode } from '../../shared/api';

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: ApiErrorCode | 'unknown',
		readonly retryAfterSec?: number,
		readonly body?: { error?: string; message?: string; provider?: AiProvider },
	) {
		super(code);
	}
}

/** Fired when a call is refused because the session ran out; RequireAuth sends the page to login. */
export const SESSION_EXPIRED = 'lf:session-expired';

/**
 * How long a read waits before giving up on a stalled connection. Writes get no limit: many run
 * the AI, an import or a sync and can legitimately take minutes.
 */
const READ_TIMEOUT_MS = 30_000;

let writes = 0;
/** How many writes (POST, PUT, PATCH, DELETE) have been sent: a cache of a read is stale once it moves. */
export const writeCount = () => writes;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
	// Counted before and after: a read that starts while a write is in flight isn't trusted either.
	if (method !== 'GET') writes++;
	try {
		return await send<T>(method, path, body);
	} finally {
		if (method !== 'GET') writes++;
	}
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(path, {
		method,
		credentials: 'same-origin',
		headers: body === undefined ? undefined : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: method === 'GET' ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined,
	}).catch((e: unknown) => {
		if (e instanceof DOMException && e.name === 'TimeoutError')
			throw new Error('The server took too long to answer.');
		throw e;
	});
	const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
	if (!res.ok) {
		if (res.status === 401 && data?.error === 'unauthenticated' && !path.startsWith('/api/auth/'))
			window.dispatchEvent(new Event(SESSION_EXPIRED));
		const retry = Number(res.headers.get('retry-after'));
		throw new ApiError(res.status, data?.error ?? 'unknown', retry > 0 ? retry : undefined, data);
	}
	return data as T;
}

export const api = {
	get: <T>(path: string) => request<T>('GET', path),
	send: <T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) =>
		request<T>(method, path, body),
};
