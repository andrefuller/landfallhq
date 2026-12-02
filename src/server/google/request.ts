/**
 * The only code that calls Google. Every request is checked against a fixed allowlist
 * before any token is read or any byte leaves the machine, so nothing can send mail
 * even if a caller asks (spec §4, layer 2).
 */

export type GoogleReq = {
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	url: string;
	body?: unknown;
	form?: Record<string, string>;
};

export class GoogleRefused extends Error {
	constructor(r: GoogleReq) {
		super(`google request refused: ${r.method}`);
		this.name = 'GoogleRefused';
	}
}

/** Google no longer accepts our grant: a 401, or `invalid_grant` from the token endpoint. */
export class GoogleAuthError extends Error {
	constructor() {
		super('google auth');
		this.name = 'GoogleAuthError';
	}
}

/** Any other non-2xx reply. The body is never kept: it may hold mail. */
/** One Google call, reply included. */
export const TIMEOUT_MS = 60_000;

export class GoogleHttpError extends Error {
	constructor(readonly status: number) {
		super(`google ${status}`);
		this.name = 'GoogleHttpError';
	}
}

/** What the Gmail and Calendar clients call: googleRequest(), or a fake in tests. */
export type Http = (r: GoogleReq) => Promise<unknown>;

export function isStatus(e: unknown, ...statuses: number[]): boolean {
	return e instanceof GoogleHttpError && statuses.includes(e.status);
}

const ID = '[a-z0-9_@.%-]+';
/** Calendar IDs may hold `#` (holiday calendars); it arrives encoded as %23. */
const CAL_ID = '[a-z0-9_@.%#-]+';
const GMAIL = String.raw`gmail\.googleapis\.com/gmail/v1/users/me`;
const CAL = String.raw`www\.googleapis\.com/calendar/v3/calendars/${CAL_ID}/events`;
const OAUTH = 'oauth2.googleapis.com';

// Matched against `host + path` after decodeURIComponent and lowercasing.
const RULES: [GoogleReq['method'][], RegExp][] = [
	[['GET'], re(`${GMAIL}/profile`)],
	[['GET'], re(`${GMAIL}/messages(/${ID})?`)],
	[['GET'], re(`${GMAIL}/history`)],
	[['GET'], re(`${GMAIL}/labels`)],
	[['GET'], re(`${GMAIL}/settings/sendas`)],
	[['POST'], re(`${GMAIL}/messages/${ID}/modify`)],
	[['GET', 'POST'], re(`${GMAIL}/drafts`)],
	[['GET', 'PUT', 'DELETE'], re(`${GMAIL}/drafts/${ID}`)],
	[['GET', 'POST'], re(CAL)],
	[['GET', 'PATCH', 'DELETE'], re(`${CAL}/${ID}`)],
	[['POST'], re(String.raw`oauth2\.googleapis\.com/(token|revoke)`)],
];

function re(pattern: string): RegExp {
	return new RegExp(`^${pattern}$`);
}

const MODIFY = /\/messages\/[^/]+\/modify$/;

/** A Gmail or Calendar body serialised once, so what is checked is what is sent. */
const jsonOf = (r: GoogleReq) => (r.body === undefined ? undefined : JSON.stringify(r.body));

export function allowed(r: GoogleReq, json = jsonOf(r)): boolean {
	let u: URL;
	let path: string;
	try {
		u = new URL(r.url);
		path = decodeURIComponent(u.pathname).toLowerCase();
	} catch {
		return false;
	}
	if (u.protocol !== 'https:' || u.port !== '' || u.username !== '' || u.password !== '') {
		return false;
	}
	// A segment called `send` is never an id, whatever the method.
	if (path.split('/').includes('send')) return false;
	// Calendar emails attendees when asked to; we never ask. searchParams are already decoded.
	const q = u.searchParams;
	if (q.getAll('sendUpdates').some((v) => v !== 'none')) return false;
	if (q.getAll('sendNotifications').some((v) => v !== 'false')) return false;
	const target = `${u.hostname}${path}`;
	if (!RULES.some(([methods, rx]) => methods.includes(r.method) && rx.test(target))) return false;
	if (MODIFY.test(path)) {
		return json === JSON.stringify({ removeLabelIds: ['INBOX'] });
	}
	return true;
}

export function googleRequest(deps: {
	fetch: typeof fetch;
	token: () => Promise<string>;
}): (r: GoogleReq) => Promise<unknown> {
	return async (r) => {
		const json = jsonOf(r);
		if (!allowed(r, json)) throw new GoogleRefused(r);
		const headers: Record<string, string> = { accept: 'application/json' };
		let body: string | undefined;
		if (new URL(r.url).hostname === OAUTH) {
			if (r.form) {
				headers['content-type'] = 'application/x-www-form-urlencoded';
				body = new URLSearchParams(r.form).toString();
			}
		} else {
			headers.authorization = `Bearer ${await deps.token()}`;
			if (json !== undefined) {
				headers['content-type'] = 'application/json';
				body = json;
			}
		}
		const res = await deps.fetch(r.url, {
			method: r.method,
			headers,
			body,
			redirect: 'error',
			// A stalled socket otherwise holds that sync for minutes. Long enough for a draft with
			// a resume attached.
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const text = await res.text();
		if (res.status === 401 || (!res.ok && text.includes('invalid_grant'))) {
			throw new GoogleAuthError();
		}
		if (!res.ok) throw new GoogleHttpError(res.status);
		if (!text) return undefined;
		try {
			return JSON.parse(text);
		} catch {
			// V8's parse error quotes the text, which may be mail.
			throw new Error('google reply is not JSON');
		}
	};
}
