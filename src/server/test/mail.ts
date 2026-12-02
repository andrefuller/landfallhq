import type { MailParts } from '../google/gmail.js';

/** A message as gmail.get returns it: a reply from Kim at Acme unless overridden. */
export function mail(o: Partial<MailParts> = {}): MailParts {
	return {
		id: 'm1',
		threadId: 't1',
		historyId: '1',
		from: { name: 'Kim Lee', email: 'kim@acme.com' },
		to: ['me@gmail.com'],
		subject: 'Next steps',
		date: Date.UTC(2026, 10, 9, 10),
		labels: ['INBOX'],
		text: 'Hi Renée, thanks for your time.',
		messageIdHeader: '<a@b>',
		headers: {},
		...o,
	};
}
