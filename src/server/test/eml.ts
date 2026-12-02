import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MailParts } from '../google/gmail.js';
import type { GmailPart } from '../google/mime.js';
import { textOf } from '../google/mime.js';

const FIXTURES = join(import.meta.dirname, '..', 'alerts', 'fixtures');

/** A committed fixture's text. Fixtures are single-part text/plain, 8bit, UTF-8 (see `multipart`). */
export const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

/** The `messages.get?format=full` reply Gmail would give for an .eml (headers + a text/plain part). */
export function rawMessage(
	eml: string,
	o: {
		id: string;
		historyId?: string;
		labelIds?: string[];
		/**
		 * Deliver it the way most real mail arrives: multipart/mixed holding a multipart/alternative
		 * (the text/plain part and an HTML copy) and a PDF attachment, which must never be read.
		 */
		multipart?: boolean;
		/** The attachment's file name in a multipart message (default job.pdf). */
		fileName?: string;
	},
): {
	id: string;
	threadId: string;
	historyId: string;
	internalDate: string;
	labelIds: string[];
	payload: GmailPart;
} {
	const split = eml.indexOf('\n\n');
	const head = eml.slice(0, split).replace(/\n[ \t]+/g, ' ');
	const body = eml.slice(split + 2);
	const headers = head.split('\n').map((l) => {
		const i = l.indexOf(':');
		return { name: l.slice(0, i), value: l.slice(i + 1).trim() };
	});
	const date = headers.find((h) => h.name.toLowerCase() === 'date')?.value ?? '';
	return {
		id: o.id,
		threadId: `t-${o.id}`,
		historyId: o.historyId ?? '1',
		internalDate: String(Date.parse(date) || 0),
		labelIds: o.labelIds ?? ['INBOX', 'UNREAD'],
		payload: o.multipart
			? {
					mimeType: 'multipart/mixed',
					headers,
					body: {},
					parts: [
						{
							mimeType: 'multipart/alternative',
							body: {},
							parts: [
								{ mimeType: 'text/plain', body: { data: b64(body) } },
								{ mimeType: 'text/html', body: { data: b64(`<p>${body}</p>`) } },
							],
						},
						{
							mimeType: 'application/pdf',
							filename: o.fileName ?? 'job.pdf',
							body: { attachmentId: 'att-1' },
						},
					],
				}
			: { mimeType: 'text/plain', headers, body: { data: b64(body) } },
	};
}

const b64 = (s: string) => Buffer.from(s).toString('base64url');

/** The MailParts gmail.get would return for a fixture. */
export function mailOf(eml: string, id = 'm1'): MailParts {
	const raw = rawMessage(eml, { id });
	const h = (n: string) => raw.payload.headers?.find((x) => x.name === n)?.value ?? '';
	const from = /^(.*?)\s*<([^>]+)>$/.exec(h('From'));
	return {
		id,
		threadId: raw.threadId,
		historyId: raw.historyId,
		from: { name: from?.[1] ?? '', email: (from?.[2] ?? h('From')).toLowerCase() },
		to: [],
		subject: h('Subject'),
		date: Number(raw.internalDate),
		labels: raw.labelIds,
		text: textOf(raw.payload),
		messageIdHeader: h('Message-ID'),
		headers: Object.fromEntries(
			(raw.payload.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]),
		),
	};
}

/** The fixture with every job block (between the header and the "See all jobs" line) removed. */
export function stripJobs(eml: string): string {
	const start = eml.indexOf('\n\n') + 2;
	const firstBlock = eml.indexOf('            \n', start);
	const end = eml.indexOf('See all jobs on LinkedIn');
	return eml.slice(0, firstBlock) + eml.slice(end);
}
