import { describe, expect, it } from 'vitest';
import {
	addAttachment,
	buildRaw,
	removeAttachment,
	setReplyTo,
	stripQuoted,
	textOf,
} from './mime.js';

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const decode = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');

describe('textOf', () => {
	it('prefers text/plain anywhere in the tree', () => {
		expect(
			textOf({
				mimeType: 'multipart/mixed',
				parts: [
					{
						mimeType: 'multipart/alternative',
						parts: [
							{ mimeType: 'text/html', body: { data: b64('<b>HTML</b>') } },
							{ mimeType: 'text/plain', body: { data: b64('Plain café') } },
						],
					},
				],
			}),
		).toBe('Plain café');
	});

	it('falls back to stripped HTML', () => {
		expect(
			textOf({
				mimeType: 'text/html',
				body: { data: b64('<style>p{}</style><p>Hi &amp; welcome</p><div>Next   line</div>') },
			}),
		).toBe('Hi & welcome\nNext line');
	});

	it('ignores attachments', () => {
		expect(
			textOf({
				mimeType: 'multipart/mixed',
				parts: [
					{ mimeType: 'text/plain', filename: 'notes.txt', body: { attachmentId: 'a1' } },
					{ mimeType: 'text/html', body: { data: b64('<p>Body</p>') } },
				],
			}),
		).toBe('Body');
	});

	it('decodes the part in its own charset, and UTF-8 when the label is unknown', () => {
		const cp1252 = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x77, 0x65, 0x92, 0x72, 0x65]);
		const part = (charset: string) => ({
			mimeType: 'text/plain',
			headers: [{ name: 'Content-Type', value: `text/plain; charset="${charset}"` }],
			body: { data: cp1252.toString('base64url') },
		});
		expect(textOf(part('windows-1252'))).toBe('Café we’re');
		expect(
			textOf({
				mimeType: 'text/plain',
				headers: [{ name: 'content-type', value: 'text/plain; charset=x-nonsense' }],
				body: { data: b64('Plain café') },
			}),
		).toBe('Plain café');
	});

	it('joins text split around an inline image', () => {
		expect(
			textOf({
				mimeType: 'multipart/mixed',
				parts: [
					{ mimeType: 'text/plain', body: { data: b64('Before the picture.') } },
					{ mimeType: 'image/png', body: { data: b64('png') } },
					{ mimeType: 'text/plain', body: { data: b64('After the picture.') } },
				],
			}),
		).toBe('Before the picture.\nAfter the picture.');
	});

	it('uses the HTML when the plain part is only a stub', () => {
		expect(
			textOf({
				mimeType: 'multipart/alternative',
				parts: [
					{ mimeType: 'text/plain', body: { data: b64('This message is in HTML format') } },
					{
						mimeType: 'text/html',
						body: { data: b64('<p>We would like to invite you to a second interview.</p>') },
					},
				],
			}),
		).toBe('We would like to invite you to a second interview.');
	});

	it('reads the main body before a forwarded message, and the forwarded one only if alone', () => {
		const fwd = {
			mimeType: 'message/rfc822',
			parts: [
				{ mimeType: 'text/plain', body: { data: b64('The original mail that was forwarded.') } },
			],
		};
		expect(
			textOf({
				mimeType: 'multipart/mixed',
				parts: [
					fwd,
					{
						mimeType: 'text/html',
						body: { data: b64('<p>See below, can you take a look at this one?</p>') },
					},
				],
			}),
		).toBe('See below, can you take a look at this one?');
		expect(textOf({ mimeType: 'multipart/mixed', parts: [fwd] })).toBe(
			'The original mail that was forwarded.',
		);
	});

	it('is empty when there is no text', () => {
		expect(textOf({ mimeType: 'multipart/mixed', parts: [] })).toBe('');
	});
});

describe('stripQuoted', () => {
	it('removes a Gmail-style quoted block', () => {
		const text = [
			'Thanks, Tuesday works.',
			'',
			'Kim',
			'',
			'On Mon, Nov 9, 2026 at 10:00 AM X <x@y> wrote:',
			'> Would Tuesday work?',
			'>',
			'> Renee',
		].join('\n');
		expect(stripQuoted(text)).toBe('Thanks, Tuesday works.\n\nKim');
	});

	it('handles an attribution wrapped over two lines', () => {
		const text =
			'Yes.\n\nOn Mon, Nov 9, 2026 at 10:00 AM Some Long Name <x@y>\nwrote:\n\n> earlier';
		expect(stripQuoted(text)).toBe('Yes.');
	});

	it('keeps a two-line "On ..." that is not followed by quoted text', () => {
		const text = 'On Monday I spoke to the team.\nAs I wrote: we can start in March.\n\nKim';
		expect(stripQuoted(text)).toBe(text);
		const bare = 'Thanks.\n\nOn Monday we met.\nAs I wrote:\n\nThe plan stands.';
		expect(stripQuoted(bare)).toBe(bare);
	});

	it('drops stray > lines and keeps the rest', () => {
		expect(stripQuoted('Top\n> quoted\nBottom')).toBe('Top\nBottom');
	});

	it('cuts at an Outlook "Original Message" line', () => {
		expect(stripQuoted('Sounds good.\n\n---- original message -----\nFrom: Kim\nHi')).toBe(
			'Sounds good.',
		);
	});

	it('cuts at an Outlook header block', () => {
		const text =
			'Sounds good.\n\nFrom: Kim Lee <kim@acme.com>\nSent: Monday, November 9, 2026 10:00 AM\nTo: me\nSubject: Next';
		expect(stripQuoted(text)).toBe('Sounds good.');
		expect(stripQuoted('Yes.\n\nFrom: Kim\nTo: me\nDate: Mon\n\nOld')).toBe('Yes.');
	});

	it('cuts at an underscore separator followed by From:', () => {
		const text = 'Sounds good.\n\n________________________________\nFrom: Kim Lee\nOld text';
		expect(stripQuoted(text)).toBe('Sounds good.');
	});

	it('cuts at French, German and Spanish attributions', () => {
		expect(stripQuoted('Oui.\n\nLe lun. 9 nov. 2026 à 10:00, Kim <k@x> a écrit :\nancien')).toBe(
			'Oui.',
		);
		expect(stripQuoted('Ja.\n\nAm Mo., 9. Nov. 2026 um 10:00 Uhr schrieb Kim <k@x>:\nalt')).toBe(
			'Ja.',
		);
		expect(stripQuoted('Sí.\n\nEl lun, 9 nov 2026 a las 10:00, Kim (<k@x>) escribió:\nviejo')).toBe(
			'Sí.',
		);
	});

	it('cuts at the earliest marker', () => {
		const text =
			'Top.\n\n-----Original Message-----\nFrom: Kim\nSent: Mon\n\nMid\n\nOn Mon, Kim wrote:\n> old';
		expect(stripQuoted(text)).toBe('Top.');
	});

	it('keeps ordinary text with a From: line', () => {
		const text = 'Thanks for the call.\nFrom: our team, a warm welcome.\nTalk soon.';
		expect(stripQuoted(text)).toBe(text);
	});

	it('leaves text without quotes alone', () => {
		expect(stripQuoted('On second thought, yes.')).toBe('On second thought, yes.');
	});
});

describe('buildRaw', () => {
	it('builds a reply with threading headers in order', () => {
		const msg = decode(
			buildRaw({
				from: 'a@b.com',
				to: ['kim@acme.com', 'lee@acme.com'],
				subject: 'Re: Next steps',
				body: 'Thanks!\nRenee',
				inReplyTo: '<abc@mail.gmail.com>',
			}),
		);
		const [head, body] = msg.split('\r\n\r\n');
		expect(head?.split('\r\n')).toEqual([
			'From: a@b.com',
			'To: kim@acme.com, lee@acme.com',
			'Subject: Re: Next steps',
			'In-Reply-To: <abc@mail.gmail.com>',
			'References: <abc@mail.gmail.com>',
			'MIME-Version: 1.0',
			'Content-Type: text/plain; charset=UTF-8',
			'Content-Transfer-Encoding: base64',
		]);
		expect(Buffer.from(body ?? '', 'base64').toString('utf8')).toBe('Thanks!\r\nRenee');
	});

	it('omits threading headers for a new message', () => {
		const head = decode(
			buildRaw({ from: 'a@b.com', to: ['k@x.com'], subject: 'Hi', body: 'b' }),
		).split('\r\n\r\n')[0];
		expect(head).not.toMatch(/In-Reply-To|References/);
	});

	it('encodes a non-ASCII subject and blocks header injection', () => {
		const head =
			decode(
				buildRaw({
					from: 'a@b.com',
					to: ['k@x.com\r\nBcc: evil@x.com'],
					subject: 'Merci Renée\r\nBcc: evil@x.com',
					body: 'b',
				}),
			).split('\r\n\r\n')[0] ?? '';
		expect(head.split('\r\n').some((l) => l.startsWith('Bcc'))).toBe(false);
		const subject = head.split('\r\n').find((l) => l.startsWith('Subject: ')) ?? '';
		const m = /=\?UTF-8\?B\?(.+)\?=/.exec(subject);
		expect(Buffer.from(m?.[1] ?? '', 'base64').toString('utf8')).toBe(
			'Merci Renée Bcc: evil@x.com',
		);
	});
});

describe('attachments', () => {
	const PDF = new Uint8Array(Buffer.from('%PDF-1.7 fake resume bytes'));
	const att = { fileName: 'Renée Ellis - Larkspur Resume.pdf', bytes: PDF };
	const b64raw = (s: string) => Buffer.from(s, 'latin1').toString('base64url');
	const text = (raw: string) => Buffer.from(raw, 'base64url').toString('latin1');
	const PLAIN = [
		'From: a@b.com',
		'To: kim@acme.com',
		'Subject: Thanks',
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset="UTF-8"',
		'Content-Transfer-Encoding: quoted-printable',
		'',
		'Hi Kim,=0D=0Athanks for today. They edited this in Gmail.',
		'',
	].join('\r\n');
	const ALT = [
		'From: a@b.com',
		'To: kim@acme.com',
		'Subject: Thanks',
		'MIME-Version: 1.0',
		'Content-Type: multipart/alternative;',
		' boundary="alt1"',
		'',
		'--alt1',
		'Content-Type: text/plain; charset="UTF-8"',
		'',
		'Hi Kim',
		'--alt1',
		'Content-Type: text/html; charset="UTF-8"',
		'',
		'<div>Hi Kim</div>',
		'--alt1--',
		'',
	].join('\r\n');
	const MIXED = [
		'From: a@b.com',
		'Subject: Thanks',
		'MIME-Version: 1.0',
		'Content-Type: multipart/mixed; boundary=mix1',
		'',
		'--mix1',
		'Content-Type: text/plain; charset="UTF-8"',
		'',
		'Hi Kim, my portfolio is attached too.',
		'--mix1',
		'Content-Type: image/png; name="shot.png"',
		'Content-Disposition: attachment; filename="shot.png"',
		'Content-Transfer-Encoding: base64',
		'',
		'iVBORw0KGgo=',
		'--mix1--',
		'',
	].join('\r\n');

	/** The parts of a multipart/mixed message: [headers, body] each. */
	function partsOf(msg: string) {
		const b = /boundary="?([^";\r\n]+)"?/i.exec(msg.split('\r\n\r\n')[0] ?? '')?.[1] ?? '';
		const body = msg.slice(msg.indexOf('\r\n\r\n') + 4);
		return body
			.split(`--${b}`)
			.slice(1, -1)
			.map((p) => {
				const t = p.replace(/^\r\n/, '').replace(/\r\n$/, '');
				const i = t.indexOf('\r\n\r\n');
				return [t.slice(0, i), t.slice(i + 4)] as const;
			});
	}
	const pdfOf = (parts: (readonly [string, string])[]) =>
		parts.find(([h]) => h.includes('application/pdf'));

	it('wraps a plain-text body into multipart/mixed, the body unchanged, the PDF after it', () => {
		const out = text(addAttachment(b64raw(PLAIN), att));
		const [head] = out.split('\r\n\r\n');
		expect(head).toMatch(/^From: a@b\.com\r\nTo: kim@acme\.com\r\nSubject: Thanks\r\n/);
		expect(head).toMatch(/Content-Type: multipart\/mixed; boundary="/);
		expect(head).not.toMatch(/quoted-printable/);
		const parts = partsOf(out);
		expect(parts).toHaveLength(2);
		expect(parts[0]).toEqual([
			'Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: quoted-printable',
			'Hi Kim,=0D=0Athanks for today. They edited this in Gmail.\r\n',
		]);
		const pdf = pdfOf(parts);
		expect(Buffer.from(pdf?.[1].replace(/\r\n/g, '') ?? '', 'base64')).toEqual(Buffer.from(PDF));
	});

	it('encodes a non-ASCII file name per RFC 2231 and RFC 2047', () => {
		const [h] = pdfOf(partsOf(text(addAttachment(b64raw(PLAIN), att)))) ?? [''];
		expect(h).toContain("filename*=UTF-8''Ren%C3%A9e%20Ellis%20-%20Larkspur%20Resume.pdf");
		const word = /filename="=\?UTF-8\?B\?([^?]+)\?="/.exec(h)?.[1] ?? '';
		expect(Buffer.from(word, 'base64').toString('utf8')).toBe(att.fileName);
		expect(h).toMatch(/Content-Type: application\/pdf; name="=\?UTF-8\?B\?/);
		expect(h).toContain('Content-Transfer-Encoding: base64');
		expect(h).toMatch(/Content-Disposition: attachment;/);
	});

	it('keeps a multipart/alternative body whole as the first part', () => {
		const out = text(addAttachment(b64raw(ALT), att));
		const parts = partsOf(out);
		expect(parts).toHaveLength(2);
		expect(parts[0]?.[0]).toBe('Content-Type: multipart/alternative;\r\n boundary="alt1"');
		expect(parts[0]?.[1]).toBe(ALT.slice(ALT.indexOf('\r\n\r\n') + 4));
		expect(pdfOf(parts)).toBeDefined();
	});

	it('appends to an already-mixed message, its other parts unchanged', () => {
		const out = text(addAttachment(b64raw(MIXED), att));
		expect(out.split('\r\n\r\n')[0]).toBe(MIXED.split('\r\n\r\n')[0]);
		const parts = partsOf(out);
		expect(parts).toHaveLength(3);
		expect(out.startsWith(MIXED.slice(0, MIXED.indexOf('--mix1--')))).toBe(true);
		expect(pdfOf(parts)).toBeDefined();
		expect(out.endsWith('--mix1--\r\n')).toBe(true);
	});

	it('removing takes out only the part it added, and unwraps what it wrapped', () => {
		for (const m of [PLAIN, ALT, MIXED])
			expect(text(removeAttachment(addAttachment(b64raw(m), att), att.fileName))).toBe(m);
	});

	it('removing is a no-op when the file is not attached', () => {
		for (const m of [PLAIN, MIXED]) expect(text(removeAttachment(b64raw(m), att.fileName))).toBe(m);
	});

	it('attaching again replaces the earlier copy', () => {
		const once = addAttachment(b64raw(PLAIN), att);
		const twice = text(addAttachment(once, { ...att, bytes: new Uint8Array([1, 2, 3]) }));
		const pdfs = partsOf(twice).filter(([h]) => h.includes('application/pdf'));
		expect(pdfs).toHaveLength(1);
		expect(Buffer.from(pdfs[0]?.[1].replace(/\r\n/g, '') ?? '', 'base64')).toEqual(
			Buffer.from([1, 2, 3]),
		);
	});

	it('buildRaw with an attachment makes a mixed message: text first, then the PDF', () => {
		const out = decode(
			buildRaw({ from: 'a@b.com', to: ['k@x.com'], subject: 'Hi', body: 'Hello', attachment: att }),
		);
		const parts = partsOf(out);
		expect(parts[0]?.[0]).toBe(
			'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64',
		);
		expect(Buffer.from(parts[0]?.[1] ?? '', 'base64').toString()).toBe('Hello');
		expect(pdfOf(parts)).toBeDefined();
	});
});

describe('setReplyTo', () => {
	const raw = (s: string) => Buffer.from(s, 'latin1').toString('base64url');
	const text = (r: string) => Buffer.from(r, 'base64url').toString('latin1');
	const EDITED = [
		'From: a@b.com',
		'To: ryan@grey.example',
		'Subject: Re: Invitation: Intro Call',
		'In-Reply-To: <inv@google.com>',
		'References: <old@x.com>',
		' <inv@google.com>',
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=UTF-8',
		'',
		'Hello Ryan, edited in Gmail.',
	].join('\r\n');

	it('points the reply at the new email and keeps everything else', () => {
		const out = text(
			setReplyTo(raw(EDITED), { inReplyTo: '<next@grey.example>', subject: 'Re: Next Steps' }),
		);
		expect(out).toBe(
			[
				'From: a@b.com',
				'To: ryan@grey.example',
				'Subject: Re: Next Steps',
				'In-Reply-To: <next@grey.example>',
				'References: <next@grey.example>',
				'MIME-Version: 1.0',
				'Content-Type: text/plain; charset=UTF-8',
				'',
				'Hello Ryan, edited in Gmail.',
			].join('\r\n'),
		);
	});

	it('leaves the subject alone when none is given, and keeps an attachment', () => {
		const pdf = { fileName: 'Resume.pdf', bytes: new Uint8Array(Buffer.from('%PDF-1.7 x')) };
		const out = text(
			setReplyTo(addAttachment(raw(EDITED), pdf), { inReplyTo: '<next@grey.example>' }),
		);
		expect(out).toContain('Subject: Re: Invitation: Intro Call');
		expect(out).toContain('In-Reply-To: <next@grey.example>');
		expect(out).not.toContain('<inv@google.com>');
		expect(out).toContain('filename="Resume.pdf"');
		expect(out).toContain('Hello Ryan, edited in Gmail.');
	});
});
