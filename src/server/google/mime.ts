import { randomUUID } from 'node:crypto';
import { pageText } from '../net/html.js';
import type { DraftInput } from './gmail.js';

/** A Gmail message part, as returned by `messages.get?format=full`. */
export type GmailPart = {
	mimeType?: string;
	filename?: string;
	headers?: { name: string; value: string }[];
	body?: { data?: string; attachmentId?: string };
	parts?: GmailPart[];
};

/** The part's body in the charset its Content-Type names; UTF-8 when none or unknown. */
function decode(p: GmailPart, data: string): string {
	const type = p.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
	const bytes = Buffer.from(data, 'base64url');
	try {
		return new TextDecoder(/charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1] ?? 'utf-8').decode(bytes);
	} catch {
		return new TextDecoder().decode(bytes); // RangeError: a label TextDecoder doesn't know
	}
}

/** Every inline part of this type, in order; a forwarded message (rfc822) only when asked. */
function partsOf(p: GmailPart, mimeType: string, forwarded: boolean): string[] {
	if (p.filename) return []; // an attachment, never read
	const type = p.mimeType?.toLowerCase();
	if (type === 'message/rfc822' && !forwarded) return [];
	if (type === mimeType && p.body?.data) return [decode(p, p.body.data)];
	return (p.parts ?? []).flatMap((child) => partsOf(child, mimeType, forwarded));
}

function bodyOf(payload: GmailPart, forwarded: boolean): string {
	const plain = partsOf(payload, 'text/plain', forwarded).join('\n').replace(/\r\n/g, '\n').trim();
	// A stub like "This message is in HTML format": the HTML has the real text.
	if (plain.length >= 40) return plain;
	const html = partsOf(payload, 'text/html', forwarded);
	const fromHtml = html.length ? pageText(html.join('\n')) : '';
	return fromHtml.length > plain.length ? fromHtml : plain;
}

/** The message's text: its text/plain parts joined, else its HTML stripped. A forwarded
 *  message inside is read only when the mail has no text of its own. */
export function textOf(payload: GmailPart): string {
	return bodyOf(payload, false) || bodyOf(payload, true);
}

// "On Mon, Nov 9, 2026 at 10:00 AM X <x@y> wrote:" on one line.
const ATTRIBUTION = /^On [^\n]*wrote:[ \t]*$/m;
// The same wrapped by Gmail onto a second line. Two lines like that can be real text ("On
// Monday...\nAs I wrote:"), so this one counts only when quoted (`>`) lines follow it.
const WRAPPED = /^On [^\n]*\n[^\n]*wrote:[ \t]*\n(?:[ \t]*\n)*>/m;
/** Where other mail apps and languages start the quoted mail. */
const MARKERS = [
	ATTRIBUTION,
	WRAPPED,
	/^[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}/im, // Outlook
	// Outlook's header block: "From:" alone can be real text, so Sent:/Date: must follow.
	/^\*?From:[^\n]*\n(?:[^\n]*\n)?\*?(?:Sent|Date):/im,
	/^_{10,}[ \t]*\n(?:[ \t]*\n)*\*?From:/m, // Apple Mail / Outlook separator
	/^Le [^\n]*a écrit\s*:[ \t]*$/m,
	/^Am [^\n]*schrieb[^\n]*:[ \t]*$/m,
	/^El [^\n]*escribió:[ \t]*$/m,
];

/** The new text of a reply: drops the quoted earlier mail. */
export function stripQuoted(text: string): string {
	const m = MARKERS.map((r) => r.exec(text))
		.filter((x) => x !== null)
		.sort((a, b) => a.index - b.index)[0];
	const top = m ? text.slice(0, m.index) : text;
	return top
		.split('\n')
		.filter((l) => !l.startsWith('>'))
		.join('\n')
		.trim();
}

/** Header values come from mail and AI; a line break would let them add headers. */
function oneLine(s: string): string {
	return s.replace(/[\r\n]+/g, ' ').trim();
}

function encodeWord(s: string): string {
	return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
}

/** An RFC 2822 plain-text message, base64url-encoded for Gmail's `raw` field; multipart/mixed
 *  with the PDF after the text when `d.attachment` is set. */
export function buildRaw(d: DraftInput): string {
	const lines = [
		`From: ${oneLine(d.from)}`,
		`To: ${d.to.map(oneLine).join(', ')}`,
		`Subject: ${encodeWord(oneLine(d.subject))}`,
	];
	if (d.inReplyTo) {
		const id = oneLine(d.inReplyTo);
		lines.push(`In-Reply-To: ${id}`, `References: ${id}`);
	}
	lines.push(
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=UTF-8',
		'Content-Transfer-Encoding: base64',
	);
	const body = Buffer.from(d.body.replace(/\r?\n/g, '\r\n'))
		.toString('base64')
		.replace(/.{76}/g, '$&\r\n');
	const raw = Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body}`).toString('base64url');
	return d.attachment ? addAttachment(raw, d.attachment) : raw;
}

// ——— Attachments on a message they may have edited in Gmail ———
// The message is handled as bytes (latin1), so any 8-bit text in it round-trips unchanged; only
// the part the app adds (or removes) and, when it has to wrap, the top-level Content-* headers move.

/** A PDF the app attaches to its own draft (the resume). */
export type PdfAttachment = { fileName: string; bytes: Uint8Array };

type Split = { fields: string[]; body: string; eol: string };

/** Header fields (each with its folded lines) and the body after the blank line. */
function split(m: string): Split {
	const blank = /\r?\n\r?\n/.exec(m);
	const eol = blank?.[0].startsWith('\r') || !blank ? '\r\n' : '\n';
	const head = blank ? m.slice(0, blank.index) : m;
	const body = blank ? m.slice(blank.index + blank[0].length) : '';
	const fields: string[] = [];
	for (const line of head.split(/\r?\n/)) {
		if (/^[ \t]/.test(line) && fields.length) fields[fields.length - 1] += eol + line;
		else if (line) fields.push(line);
	}
	return { fields, body, eol };
}

const nameOf = (f: string) => f.slice(0, f.indexOf(':')).trim().toLowerCase();
const headerValue = (f: string) =>
	f
		.slice(f.indexOf(':') + 1)
		.replace(/\r?\n[ \t]/g, ' ')
		.trim();
const isContent = (f: string) => nameOf(f).startsWith('content-');
const field = (fields: string[], name: string) => {
	const f = fields.find((x) => nameOf(x) === name);
	return f === undefined ? '' : headerValue(f);
};

/** A header's parameters, names lowercased, quoted values unquoted. */
function params(value: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of value.matchAll(/;\s*([^=\s;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))/g))
		out.set(
			(m[1] ?? '').toLowerCase(),
			m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? ''),
		);
	return out;
}

const boundaryOf = (fields: string[]) => {
	const ct = field(fields, 'content-type');
	return /^multipart\/mixed\b/i.test(ct) ? (params(ct).get('boundary') ?? null) : null;
};

const pct = (s: string) => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};

/** RFC 2047 encoded words (B or Q, UTF-8) decoded; raw 8-bit text read as UTF-8. */
function decodeWords(s: string): string {
	return Buffer.from(s, 'latin1')
		.toString('utf8')
		.replace(/=\?[^?]+\?([bq])\?([^?]*)\?=/gi, (_, enc: string, data: string) =>
			(enc.toLowerCase() === 'b'
				? Buffer.from(data, 'base64')
				: Buffer.from(
						data
							.replace(/_/g, ' ')
							.replace(/=([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
						'latin1',
					)
			).toString('utf8'),
		);
}

/** `name*` (RFC 2231, maybe split in `name*0*`, `name*1*`…), else `name` (maybe RFC 2047). */
function paramText(p: Map<string, string>, name: string): string | null {
	const ext = p.get(`${name}*`);
	if (ext !== undefined) return pct(ext.replace(/^[^']*'[^']*'/, ''));
	if (p.has(`${name}*0`) || p.has(`${name}*0*`)) {
		let out = '';
		for (let i = 0; p.has(`${name}*${i}`) || p.has(`${name}*${i}*`); i++) {
			const enc = p.get(`${name}*${i}*`);
			out +=
				enc !== undefined
					? pct(i === 0 ? enc.replace(/^[^']*'[^']*'/, '') : enc)
					: p.get(`${name}*${i}`);
		}
		return out;
	}
	const plain = p.get(name);
	return plain === undefined ? null : decodeWords(plain);
}

/** The file name a part carries (Content-Disposition, else Content-Type's name). */
function fileNameOf(fields: string[]): string | null {
	return (
		paramText(params(field(fields, 'content-disposition')), 'filename') ??
		paramText(params(field(fields, 'content-type')), 'name')
	);
}

/** RFC 2231 `filename*` value: UTF-8, percent-encoded beyond attribute-chars. */
const ext2231 = (s: string) =>
	`UTF-8''${encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

function pdfPart(a: PdfAttachment, eol: string): string {
	const name = oneLine(a.fileName).replace(/["\\]/g, '');
	const quoted = `"${encodeWord(name)}"`;
	const data = Buffer.from(a.bytes)
		.toString('base64')
		.replace(/.{76}(?!$)/g, `$&${eol}`);
	return [
		`Content-Type: application/pdf; name=${quoted}`,
		`Content-Disposition: attachment; filename=${quoted};${eol} filename*=${ext2231(name)}`,
		'Content-Transfer-Encoding: base64',
		'',
		data,
	].join(eol);
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Delimiter lines of a multipart body: where each starts (with its leading line break) and ends. */
function delimiters(body: string, boundary: string) {
	const re = new RegExp(`(?:^|\\r?\\n)--${escRe(boundary)}(--)?[ \\t]*(?:\\r?\\n|$)`, 'g');
	return [...body.matchAll(re)].map((m) => ({
		start: m.index,
		end: m.index + m[0].length,
		close: m[1] !== undefined,
	}));
}

const toText = (raw: string) => Buffer.from(raw, 'base64url').toString('latin1');
const toRaw = (m: string) => Buffer.from(m, 'latin1').toString('base64url');

/**
 * Removes the PDF named `fileName` from a base64url message, nothing else. A mixed message left
 * with one part is unwrapped (that part's headers back on top), undoing `addAttachment`.
 */
export function removeAttachment(raw: string, fileName: string): string {
	const m = toText(raw);
	const { fields, body, eol } = split(m);
	const b = boundaryOf(fields);
	if (!b) return raw;
	const ds = delimiters(body, b);
	const want = oneLine(fileName).replace(/["\\]/g, '');
	let kept = body;
	let removed = false;
	// From the last part back, so earlier offsets stay valid.
	for (let i = ds.length - 2; i >= 0; i--) {
		const d = ds[i];
		const next = ds[i + 1];
		if (!d || !next || d.close) continue;
		const part = split(body.slice(d.end, next.start));
		const type = field(part.fields, 'content-type').toLowerCase();
		if (!type.startsWith('application/pdf') || fileNameOf(part.fields) !== want) continue;
		kept = kept.slice(0, d.start) + kept.slice(next.start);
		removed = true;
	}
	if (!removed) return raw;
	const left = delimiters(kept, b);
	const only = left.length === 2 && !left[0]?.close && left[1]?.close;
	if (only && left[0] && left[1] && kept.slice(0, left[0].start) === '') {
		const part = split(kept.slice(left[0].end, left[1].start));
		const head = [...fields.filter((f) => !isContent(f)), ...part.fields].join(eol);
		return toRaw(`${head}${eol}${eol}${part.body}`);
	}
	return toRaw(`${fields.join(eol)}${eol}${eol}${kept}`);
}

/**
 * Adds the PDF to a base64url message without changing its content: a multipart/mixed message
 * gets one more part; anything else is wrapped, its own body (and Content-* headers) the first
 * part. An earlier copy of the same file is replaced.
 */
export function addAttachment(raw: string, a: PdfAttachment): string {
	const m = toText(removeAttachment(raw, a.fileName));
	const { fields, body, eol } = split(m);
	const part = pdfPart(a, eol);
	const b = boundaryOf(fields);
	if (b) {
		const close = delimiters(body, b).find((d) => d.close);
		const at = close?.start ?? body.length;
		const tail = close ? body.slice(at) : `${eol}--${b}--${eol}`;
		return toRaw(
			`${fields.join(eol)}${eol}${eol}${body.slice(0, at)}${eol}--${b}${eol}${part}${tail}`,
		);
	}
	const nb = `mixed_${randomUUID().replaceAll('-', '')}`;
	const own = fields.filter(isContent);
	const top = fields.filter((f) => !isContent(f));
	if (!top.some((f) => nameOf(f) === 'mime-version')) top.push('MIME-Version: 1.0');
	top.push(`Content-Type: multipart/mixed; boundary="${nb}"`);
	const inner = `${(own.length ? own : ['Content-Type: text/plain; charset=us-ascii']).join(eol)}${eol}${eol}${body}`;
	return toRaw(
		`${top.join(eol)}${eol}${eol}--${nb}${eol}${inner}${eol}--${nb}${eol}${part}${eol}--${nb}--${eol}`,
	);
}

/**
 * Makes a base64url message a reply to another email: In-Reply-To and References name `inReplyTo`,
 * and the subject becomes `subject` when given. Everything else (their edits, attachments) is kept.
 */
export function setReplyTo(raw: string, to: { inReplyTo: string; subject?: string }): string {
	const { fields, body, eol } = split(toText(raw));
	const id = oneLine(to.inReplyTo);
	const drop = new Set([
		'in-reply-to',
		'references',
		...(to.subject === undefined ? [] : ['subject']),
	]);
	const kept = fields.filter((f) => !drop.has(nameOf(f)));
	const added = [
		...(to.subject === undefined ? [] : [`Subject: ${encodeWord(oneLine(to.subject))}`]),
		`In-Reply-To: ${id}`,
		`References: ${id}`,
	];
	// Ahead of MIME-Version (or the first Content-* header), where buildRaw puts them.
	const at = kept.findIndex((f) => nameOf(f) === 'mime-version' || isContent(f));
	const head = at < 0 ? [...kept, ...added] : [...kept.slice(0, at), ...added, ...kept.slice(at)];
	return toRaw(`${head.join(eol)}${eol}${eol}${body}`);
}
