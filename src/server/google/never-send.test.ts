import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gmailClient } from './gmail.js';
import { GoogleRefused, googleRequest } from './request.js';

// The one file allowed to spell Gmail's send endpoints: it states the rule (spec §4).
function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
	);
}

describe('the app can never send mail', () => {
	it('no file under src/ mentions a Gmail send endpoint or method', () => {
		const hits = walk('src')
			.filter(
				(f) => /\.(ts|tsx)$/.test(f) && f !== join('src', 'server', 'google', 'never-send.test.ts'),
			)
			.filter((f) =>
				/messages\/send|drafts\/send|messages\.send|drafts\.send/i.test(readFileSync(f, 'utf8')),
			);
		expect(hits).toEqual([]);
	});

	it('package.json has no Google SDK', () => {
		const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
		expect(
			Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) =>
				/googleapis|@googleapis|gmail/i.test(d),
			),
		).toEqual([]);
	});

	it.each([
		'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
		'https://gmail.googleapis.com/gmail/v1/users/me/drafts/send',
		'https://gmail.googleapis.com/gmail/v1/users/me/DRAFTS/SEND',
		'https://gmail.googleapis.com/gmail/v1/users/me/messages%2Fsend',
		'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send',
	])('refuses %s without fetching', async (url) => {
		const fetch = vi.fn();
		await expect(
			googleRequest({ fetch, token: async () => 't' })({ method: 'POST', url, body: {} }),
		).rejects.toBeInstanceOf(GoogleRefused);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['GET', 'PUT', 'DELETE'] as const)(
		'refuses %s on a draft or message named send',
		async (method) => {
			const fetch = vi.fn();
			const req = googleRequest({ fetch, token: async () => 't' });
			for (const url of [
				'https://gmail.googleapis.com/gmail/v1/users/me/drafts/send',
				'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
			]) {
				await expect(req({ method, url, body: {} })).rejects.toBeInstanceOf(GoogleRefused);
			}
			expect(fetch).not.toHaveBeenCalled();
		},
	);

	it('gmail client exposes no send function', () => {
		const g = gmailClient(async () => ({}));
		expect(Object.keys(g).filter((k) => /send/i.test(k) && k !== 'sendAs')).toEqual([]);
	});

	it('modify may only remove INBOX', async () => {
		const fetch = vi.fn();
		const req = googleRequest({ fetch, token: async () => 't' });
		const url = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc/modify';
		await expect(
			req({ method: 'POST', url, body: { removeLabelIds: ['UNREAD'] } }),
		).rejects.toBeInstanceOf(GoogleRefused);
		await expect(
			req({ method: 'POST', url, body: { removeLabelIds: ['INBOX'], addLabelIds: ['X'] } }),
		).rejects.toBeInstanceOf(GoogleRefused);
		expect(fetch).not.toHaveBeenCalled();
	});
});
