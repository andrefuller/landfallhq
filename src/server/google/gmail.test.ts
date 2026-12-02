import { describe, expect, it } from 'vitest';
import { fakeHttp } from '../test/fake-google.js';
import { gmailClient, parseAddressList } from './gmail.js';
import { GoogleHttpError } from './request.js';

const G = 'https://gmail.googleapis.com/gmail/v1/users/me';
const b64 = (s: string) => Buffer.from(s).toString('base64url');

describe('gmailClient', () => {
	it('profile', async () => {
		const { http, reqs } = fakeHttp(() => ({ emailAddress: 'a@b.com', historyId: '42' }));
		expect(await gmailClient(http).profile()).toEqual({ email: 'a@b.com', historyId: '42' });
		expect(reqs).toEqual([{ method: 'GET', url: `${G}/profile` }]);
	});

	it('list passes the query and page token', async () => {
		const { http, reqs } = fakeHttp(() => ({
			messages: [{ id: 'm1', threadId: 't1' }],
			nextPageToken: 'n',
		}));
		const out = await gmailClient(http).list('from:x newer_than:1d', 'p1');
		expect(out).toEqual({ ids: [{ id: 'm1', threadId: 't1' }], next: 'n' });
		const u = new URL(reqs[0]?.url ?? '');
		expect(u.pathname).toBe('/gmail/v1/users/me/messages');
		expect(u.searchParams.get('q')).toBe('from:x newer_than:1d');
		expect(u.searchParams.get('pageToken')).toBe('p1');
	});

	it('list of nothing is empty', async () => {
		const { http } = fakeHttp(() => ({ resultSizeEstimate: 0 }));
		expect(await gmailClient(http).list('x')).toEqual({ ids: [], estimate: 0 });
	});

	it("list passes on Gmail's result size estimate", async () => {
		const { http } = fakeHttp(() => ({
			messages: [{ id: 'm1', threadId: 't1' }],
			resultSizeEstimate: 340,
		}));
		expect(await gmailClient(http).list('in:sent')).toEqual({
			ids: [{ id: 'm1', threadId: 't1' }],
			estimate: 340,
		});
	});

	it('get maps a message', async () => {
		const { http, reqs } = fakeHttp(() => ({
			id: 'm1',
			threadId: 't1',
			historyId: '9',
			internalDate: '1762700000000',
			labelIds: ['INBOX', 'UNREAD'],
			payload: {
				mimeType: 'multipart/alternative',
				headers: [
					{ name: 'From', value: '"Kim Lee" <kim@acme.com>' },
					{ name: 'To', value: 'Renee <a@b.com>, c@d.com' },
					{ name: 'Subject', value: 'Next steps' },
					{ name: 'Message-ID', value: '<abc@mail.gmail.com>' },
					{ name: 'List-Unsubscribe', value: '<https://acme.com/u>' },
				],
				parts: [
					{ mimeType: 'text/plain', body: { data: b64('Hello there') } },
					{ mimeType: 'text/html', body: { data: b64('<p>Hello there</p>') } },
				],
			},
		}));
		expect(await gmailClient(http).get('m1')).toEqual({
			id: 'm1',
			threadId: 't1',
			historyId: '9',
			from: { name: 'Kim Lee', email: 'kim@acme.com' },
			to: ['a@b.com', 'c@d.com'],
			subject: 'Next steps',
			date: 1762700000000,
			labels: ['INBOX', 'UNREAD'],
			text: 'Hello there',
			messageIdHeader: '<abc@mail.gmail.com>',
			headers: {
				from: '"Kim Lee" <kim@acme.com>',
				to: 'Renee <a@b.com>, c@d.com',
				subject: 'Next steps',
				'message-id': '<abc@mail.gmail.com>',
				'list-unsubscribe': '<https://acme.com/u>',
			},
			attachments: [],
		});
		expect(reqs[0]).toEqual({ method: 'GET', url: `${G}/messages/m1?format=full` });
	});

	it('history collects added message ids across pages', async () => {
		const { http, reqs } = fakeHttp((r) =>
			r.url.includes('pageToken')
				? { history: [{ messagesAdded: [{ message: { id: 'm3' } }] }], historyId: '20' }
				: {
						history: [
							{ messagesAdded: [{ message: { id: 'm1' } }, { message: { id: 'm2' } }] },
							{ messagesAdded: [{ message: { id: 'm1' } }] },
						],
						nextPageToken: 'n',
						historyId: '20',
					},
		);
		expect(await gmailClient(http).history('10')).toEqual({
			added: ['m1', 'm2', 'm3'],
			historyId: '20',
		});
		expect(new URL(reqs[0]?.url ?? '').searchParams.get('startHistoryId')).toBe('10');
		expect(reqs).toHaveLength(2);
	});

	it('history returns expired on 404', async () => {
		const { http } = fakeHttp(() => new GoogleHttpError(404));
		expect(await gmailClient(http).history('1')).toBe('expired');
	});

	it('history rethrows other errors', async () => {
		const { http } = fakeHttp(() => new GoogleHttpError(500));
		await expect(gmailClient(http).history('1')).rejects.toThrow('google 500');
	});

	it('archive posts exactly removeLabelIds INBOX', async () => {
		const { http, reqs } = fakeHttp();
		await gmailClient(http).archive('m1');
		expect(reqs).toEqual([
			{ method: 'POST', url: `${G}/messages/m1/modify`, body: { removeLabelIds: ['INBOX'] } },
		]);
	});

	it('createDraft sends the raw message in the thread', async () => {
		const { http, reqs } = fakeHttp(() => ({ id: 'r1', message: { id: 'm9', threadId: 't1' } }));
		const out = await gmailClient(http).createDraft({
			from: 'a@b.com',
			to: ['kim@acme.com'],
			subject: 'Re: Next steps',
			body: 'Thanks!',
			threadId: 't1',
			inReplyTo: '<abc@mail.gmail.com>',
		});
		expect(out).toEqual({ draftId: 'r1', messageId: 'm9', threadId: 't1' });
		const r = reqs[0];
		expect(r?.method).toBe('POST');
		expect(r?.url).toBe(`${G}/drafts`);
		const body = r?.body as { message: { raw: string; threadId: string } };
		expect(Object.keys(body)).toEqual(['message']);
		expect(body.message.threadId).toBe('t1');
		const headers = Buffer.from(body.message.raw, 'base64url')
			.toString('utf8')
			.split('\r\n\r\n')[0]
			?.split('\r\n')
			.map((l) => l.split(':')[0]);
		expect(headers?.slice(0, 5)).toEqual(['From', 'To', 'Subject', 'In-Reply-To', 'References']);
	});

	it('updateDraft puts to the draft', async () => {
		const { http, reqs } = fakeHttp(() => ({ id: 'r1', message: { id: 'm10', threadId: 't1' } }));
		await gmailClient(http).updateDraft('r1', {
			from: 'a@b.com',
			to: ['k@x.com'],
			subject: 's',
			body: 'b',
		});
		expect(reqs[0]?.method).toBe('PUT');
		expect(reqs[0]?.url).toBe(`${G}/drafts/r1`);
		expect(reqs[0]?.body).toMatchObject({ message: { raw: expect.any(String) } });
	});

	it('getDraft reads the draft as raw; updateDraftRaw puts it back in its thread', async () => {
		const { http, reqs } = fakeHttp(() => ({
			id: 'r1',
			message: { id: 'm10', threadId: 't1', raw: 'UkFX' },
		}));
		const g = gmailClient(http);
		expect(await g.getDraft('r1')).toEqual({
			draftId: 'r1',
			messageId: 'm10',
			threadId: 't1',
			raw: 'UkFX',
		});
		expect(reqs[0]).toEqual({ method: 'GET', url: `${G}/drafts/r1?format=raw` });
		await g.updateDraftRaw('r1', 'UkFX', 't1');
		expect(reqs[1]).toEqual({
			method: 'PUT',
			url: `${G}/drafts/r1`,
			body: { message: { raw: 'UkFX', threadId: 't1' } },
		});
	});

	it('deleteDraft deletes the draft', async () => {
		const { http, reqs } = fakeHttp(() => undefined);
		await gmailClient(http).deleteDraft('r1');
		expect(reqs).toEqual([{ method: 'DELETE', url: `${G}/drafts/r1` }]);
	});

	it('draftMessageId reads the draft’s current message id; null on 404', async () => {
		const { http, reqs } = fakeHttp(() => ({ id: 'r1', message: { id: 'dm2', threadId: 't' } }));
		expect(await gmailClient(http).draftMessageId('r1')).toBe('dm2');
		expect(reqs[0]?.url).toBe(`${G}/drafts/r1?format=minimal`);
		expect(
			await gmailClient(fakeHttp(() => new GoogleHttpError(404)).http).draftMessageId('r1'),
		).toBeNull();
	});

	it('get lists attachment file names, never their contents', async () => {
		const { http } = fakeHttp(() => ({
			id: 'm1',
			threadId: 't1',
			historyId: '9',
			internalDate: '1',
			payload: {
				mimeType: 'multipart/mixed',
				headers: [],
				parts: [
					{ mimeType: 'text/plain', body: { data: b64('Hi') } },
					{
						mimeType: 'application/pdf',
						filename: 'Renee resume.pdf',
						body: { attachmentId: 'a' },
					},
				],
			},
		}));
		expect((await gmailClient(http).get('m1')).files).toEqual(['Renee resume.pdf']);
	});

	it('get lists the attachments a reader sees: not inline ones like a signature logo', async () => {
		const { http } = fakeHttp(() => ({
			id: 'm1',
			threadId: 't1',
			historyId: '9',
			internalDate: '1',
			payload: {
				mimeType: 'multipart/mixed',
				headers: [],
				parts: [
					{
						mimeType: 'multipart/related',
						parts: [
							{ mimeType: 'text/html', body: { data: b64('<p>Hi</p>') } },
							{
								mimeType: 'image/png',
								filename: 'image001.png',
								headers: [
									{ name: 'Content-Disposition', value: 'inline; filename="image001.png"' },
								],
								body: { attachmentId: 'i' },
							},
						],
					},
					{
						mimeType: 'application/pdf',
						filename: 'Renee resume.pdf',
						headers: [
							{ name: 'Content-Disposition', value: 'attachment; filename="Renee resume.pdf"' },
						],
						body: { attachmentId: 'a' },
					},
					{ mimeType: 'text/plain', filename: 'notes.txt', body: { attachmentId: 'n' } },
				],
			},
		}));
		expect((await gmailClient(http).get('m1')).attachments).toEqual([
			'Renee resume.pdf',
			'notes.txt',
		]);
	});

	it('sendAs lists addresses', async () => {
		const { http, reqs } = fakeHttp(() => ({
			sendAs: [{ sendAsEmail: 'a@b.com' }, { sendAsEmail: 'renee@ellis.example' }],
		}));
		expect(await gmailClient(http).sendAs()).toEqual(['a@b.com', 'renee@ellis.example']);
		expect(reqs[0]?.url).toBe(`${G}/settings/sendAs`);
	});

	it('encodes ids into the path', async () => {
		const { http, reqs } = fakeHttp();
		await gmailClient(http).archive('a/b');
		expect(reqs[0]?.url).toBe(`${G}/messages/a%2Fb/modify`);
	});
});

describe('parseAddressList (final review 5)', () => {
	it('keeps a comma inside a quoted display name with its address', () => {
		expect(parseAddressList('"Lee, Kim" <Kim@Acme.com>, Pat <pat@acme.com>, c@d.com')).toEqual([
			'kim@acme.com',
			'pat@acme.com',
			'c@d.com',
		]);
	});

	it('handles escaped quotes, brackets with commas around them, and drops what is not an address', () => {
		expect(
			parseAddressList(
				'"Kim \\"K, L\\" Lee" <kim@acme.com>,, undisclosed-recipients:;, Lee, not-an-address',
			),
		).toEqual(['kim@acme.com']);
	});

	it("keeps a group's members", () => {
		expect(parseAddressList('Team: a@b.com, "C, D" <c@d.com>;, e@f.com')).toEqual([
			'a@b.com',
			'c@d.com',
			'e@f.com',
		]);
	});

	it('get reads the To header with it', async () => {
		const { http } = fakeHttp(() => ({
			id: 'm1',
			threadId: 't1',
			historyId: '9',
			internalDate: '1',
			payload: {
				mimeType: 'text/plain',
				headers: [
					{ name: 'From', value: 'me@b.com' },
					{ name: 'To', value: '"Lee, Kim" <kim@acme.com>' },
				],
				body: { data: b64('x') },
			},
		}));
		expect((await gmailClient(http).get('m1')).to).toEqual(['kim@acme.com']);
	});
});
