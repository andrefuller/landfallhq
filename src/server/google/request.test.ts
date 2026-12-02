import { describe, expect, it, vi } from 'vitest';
import {
	allowed,
	GoogleAuthError,
	GoogleHttpError,
	GoogleRefused,
	type GoogleReq,
	googleRequest,
} from './request.js';

const G = 'https://gmail.googleapis.com/gmail/v1/users/me';
const C = 'https://www.googleapis.com/calendar/v3/calendars';

describe('allowed', () => {
	it.each<GoogleReq>([
		{ method: 'GET', url: `${G}/profile` },
		{ method: 'GET', url: `${G}/messages?q=from%3Ax&pageToken=p` },
		{ method: 'GET', url: `${G}/messages/18c2a_b-9?format=full` },
		{ method: 'GET', url: `${G}/history?startHistoryId=5` },
		{ method: 'GET', url: `${G}/labels` },
		{ method: 'GET', url: `${G}/settings/sendAs` },
		{ method: 'POST', url: `${G}/messages/abc/modify`, body: { removeLabelIds: ['INBOX'] } },
		{ method: 'GET', url: `${G}/drafts` },
		{ method: 'POST', url: `${G}/drafts`, body: { message: { raw: 'x' } } },
		{ method: 'GET', url: `${G}/drafts/r123` },
		{ method: 'PUT', url: `${G}/drafts/r123`, body: {} },
		{ method: 'DELETE', url: `${G}/drafts/r123` },
		{ method: 'GET', url: `${C}/primary/events?syncToken=s` },
		{ method: 'POST', url: `${C}/primary/events`, body: {} },
		{ method: 'GET', url: `${C}/a%40group.calendar.google.com/events/ev1` },
		{ method: 'PATCH', url: `${C}/primary/events/ev1`, body: {} },
		{ method: 'DELETE', url: `${C}/primary/events/ev1` },
		{ method: 'POST', url: 'https://oauth2.googleapis.com/token', form: { a: 'b' } },
		{ method: 'POST', url: 'https://oauth2.googleapis.com/revoke', form: { token: 't' } },
	])('allows $method $url', (r) => {
		expect(allowed(r)).toBe(true);
	});

	it.each<GoogleReq>([
		{ method: 'DELETE', url: `${G}/messages/abc` },
		{ method: 'POST', url: `${G}/messages` },
		{ method: 'POST', url: `${G}/messages/abc/trash` },
		{ method: 'POST', url: `${G}/messages/abc/modify`, body: { addLabelIds: ['INBOX'] } },
		{ method: 'POST', url: `${G}/messages/abc/modify` },
		{ method: 'PATCH', url: `${G}/drafts/r1` },
		{ method: 'GET', url: `${G}/drafts/a%2Fb` },
		{ method: 'GET', url: `${G}/messages/%E0%A4%A` },
		{ method: 'GET', url: 'http://gmail.googleapis.com/gmail/v1/users/me/profile' },
		{ method: 'GET', url: 'https://gmail.googleapis.com:444/gmail/v1/users/me/profile' },
		{ method: 'GET', url: 'https://u:p@gmail.googleapis.com/gmail/v1/users/me/profile' },
		{ method: 'GET', url: 'https://evil.example/gmail/v1/users/me/profile' },
		{ method: 'GET', url: `${G}/profile/../settings/forwardingAddresses` },
		{ method: 'GET', url: 'https://gmail.googleapis.com/gmail/v1/users/other@x.com/profile' },
		{ method: 'PUT', url: `${C}/primary/events/ev1`, body: {} },
		{ method: 'DELETE', url: `${C}/primary` },
		{ method: 'GET', url: 'https://oauth2.googleapis.com/token' },
		{ method: 'GET', url: 'not a url' },
	])('refuses $method $url', (r) => {
		expect(allowed(r)).toBe(false);
	});
});

function fakeFetch(status: number, body: string) {
	return vi.fn(
		async (_url: string | URL | Request, _init?: RequestInit) =>
			new Response(body || null, { status }),
	);
}

describe('Calendar never emails attendees', () => {
	const ev = `${C}/primary/events`;
	it.each<GoogleReq>([
		{ method: 'POST', url: `${ev}?sendUpdates=all`, body: { attendees: [{ email: 'k@x.com' }] } },
		{ method: 'POST', url: `${ev}?sendUpdates=externalOnly`, body: {} },
		{ method: 'PATCH', url: `${ev}/ev1?sendUpdates=all`, body: {} },
		{ method: 'PATCH', url: `${ev}/ev1?sendUpdates=externalOnly`, body: {} },
		{ method: 'DELETE', url: `${ev}/ev1?sendUpdates=all` },
		{ method: 'DELETE', url: `${ev}/ev1?sendUpdates=externalOnly` },
		{ method: 'POST', url: `${ev}?sendNotifications=true`, body: {} },
		{ method: 'PATCH', url: `${ev}/ev1?sendNotifications=1`, body: {} },
		{ method: 'DELETE', url: `${ev}/ev1?sendUpdates=none&sendUpdates=all` },
		{ method: 'POST', url: `${ev}?send%55pdates=all`, body: {} },
		{ method: 'POST', url: `${ev}?sendNotifications=%74rue`, body: {} },
	])('refuses $method $url without fetching', async (r) => {
		expect(allowed(r)).toBe(false);
		const fetch = vi.fn();
		await expect(googleRequest({ fetch, token: async () => 't' })(r)).rejects.toBeInstanceOf(
			GoogleRefused,
		);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each<GoogleReq>([
		{ method: 'POST', url: `${ev}?sendUpdates=none`, body: {} },
		{ method: 'DELETE', url: `${ev}/ev1?sendNotifications=false` },
		// Google matches parameter names case-sensitively, so this one is ignored there.
		{ method: 'PATCH', url: `${ev}/ev1?SendUpdates=all`, body: {} },
	])('allows $method $url', (r) => {
		expect(allowed(r)).toBe(true);
	});
});

describe('googleRequest', () => {
	it('sends JSON with a bearer token and parses the reply', async () => {
		const fetch = fakeFetch(200, '{"ok":1}');
		const out = await googleRequest({ fetch, token: async () => 'tok' })({
			method: 'POST',
			url: `${G}/drafts`,
			body: { message: { raw: 'x' } },
		});
		expect(out).toEqual({ ok: 1 });
		const [url, init] = fetch.mock.calls[0] ?? [];
		expect(url).toBe(`${G}/drafts`);
		expect(init?.method).toBe('POST');
		const h = new Headers(init?.headers);
		expect(h.get('authorization')).toBe('Bearer tok');
		expect(h.get('content-type')).toBe('application/json');
		expect(init?.body).toBe('{"message":{"raw":"x"}}');
		// Every call carries a timeout, so a stalled socket can't hold a sync for minutes.
		expect(init?.signal).toBeInstanceOf(AbortSignal);
	});

	it('sends OAuth forms url-encoded without a token', async () => {
		const fetch = fakeFetch(200, '{"access_token":"a"}');
		const token = vi.fn(async () => 'tok');
		await googleRequest({ fetch, token })({
			method: 'POST',
			url: 'https://oauth2.googleapis.com/token',
			form: { grant_type: 'refresh_token', refresh_token: 'r&x' },
		});
		const init = fetch.mock.calls[0]?.[1];
		const h = new Headers(init?.headers);
		expect(h.get('authorization')).toBeNull();
		expect(h.get('content-type')).toBe('application/x-www-form-urlencoded');
		expect(String(init?.body)).toBe('grant_type=refresh_token&refresh_token=r%26x');
		expect(token).not.toHaveBeenCalled();
	});

	it('returns undefined for an empty reply', async () => {
		const fetch = fakeFetch(204, '');
		const out = await googleRequest({ fetch, token: async () => 't' })({
			method: 'DELETE',
			url: `${G}/drafts/r1`,
		});
		expect(out).toBeUndefined();
	});

	it('throws GoogleAuthError on 401', async () => {
		const fetch = fakeFetch(401, '{"error":"unauthorized"}');
		await expect(
			googleRequest({ fetch, token: async () => 't' })({ method: 'GET', url: `${G}/profile` }),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it('throws GoogleAuthError on invalid_grant', async () => {
		const fetch = fakeFetch(
			400,
			'{"error":"invalid_grant","error_description":"Token has been expired or revoked."}',
		);
		await expect(
			googleRequest({ fetch, token: async () => 't' })({
				method: 'POST',
				url: 'https://oauth2.googleapis.com/token',
				form: { grant_type: 'refresh_token' },
			}),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it('reports other failures by status only, never the body', async () => {
		const fetch = fakeFetch(500, 'Dear Renée, your private mail');
		const err = await googleRequest({ fetch, token: async () => 't' })({
			method: 'GET',
			url: `${G}/messages/abc`,
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(GoogleHttpError);
		expect((err as GoogleHttpError).status).toBe(500);
		expect((err as Error).message).toBe('google 500');
	});

	it('serialises a modify body once: what was checked is what is sent', async () => {
		const fetch = fakeFetch(200, '{}');
		let calls = 0;
		// A body whose JSON changes between reads.
		const body = {
			toJSON: () => (calls++ === 0 ? { removeLabelIds: ['INBOX'] } : { addLabelIds: ['TRASH'] }),
		};
		await googleRequest({ fetch, token: async () => 't' })({
			method: 'POST',
			url: `${G}/messages/abc/modify`,
			body,
		}).catch(() => {});
		const sent = fetch.mock.calls[0]?.[1]?.body;
		if (sent !== undefined) expect(sent).toBe('{"removeLabelIds":["INBOX"]}');
		expect(calls).toBe(1);
	});

	it('refuses before asking for a token', async () => {
		const token = vi.fn(async () => 't');
		const fetch = vi.fn();
		await expect(
			googleRequest({ fetch, token })({ method: 'DELETE', url: `${G}/messages/abc` }),
		).rejects.toBeInstanceOf(GoogleRefused);
		expect(token).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});
});
