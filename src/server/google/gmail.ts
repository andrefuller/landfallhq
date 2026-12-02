import { buildRaw, type GmailPart, type PdfAttachment, textOf } from './mime.js';
import { type Http, isStatus } from './request.js';

/**
 * Gmail, limited to what the app may do: read, archive (remove INBOX), manage its own
 * drafts and list send-as addresses. There is deliberately no way to send (spec §4).
 */

export type MailParts = {
	id: string;
	threadId: string;
	historyId: string;
	from: { name: string; email: string };
	to: string[];
	subject: string;
	date: number;
	labels: string[];
	text: string;
	messageIdHeader: string;
	/** Every header by lowercased name (the last one wins when a name repeats). */
	headers: Record<string, string>;
	/** Attachment file names (a full read only; never their contents). */
	files?: string[];
	/**
	 * Full reads only: the attachments' file names, less inline parts (a signature's logo). Empty
	 * when it has none.
	 */
	attachments?: string[];
};

export type DraftInput = {
	from: string;
	to: string[];
	subject: string;
	body: string;
	threadId?: string;
	inReplyTo?: string;
	/** A PDF to attach (the resume): the message is then multipart/mixed. */
	attachment?: PdfAttachment;
};

export type Gmail = ReturnType<typeof gmailClient>;

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const enc = encodeURIComponent;

type RawMessage = {
	id: string;
	threadId: string;
	historyId: string;
	internalDate: string;
	labelIds?: string[];
	payload: GmailPart;
};
type RawDraft = { id: string; message: { id: string; threadId: string } };

function header(p: GmailPart, name: string): string {
	return p.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

/** `"Kim Lee" <kim@acme.com>` → { name: 'Kim Lee', email: 'kim@acme.com' }. */
function parseAddress(s: string): { name: string; email: string } {
	const m = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(s);
	if (!m) return { name: '', email: s.trim().toLowerCase() };
	return {
		name: (m[1] ?? '').replace(/^"|"$/g, '').trim(),
		email: (m[2] ?? '').trim().toLowerCase(),
	};
}

const ADDRESS = /^[^\s@<>",;:()]+@[^\s@<>",;:()]+\.[^\s@<>",;:()]+$/;

/**
 * An address-list header (To, Cc) → its addresses, lowercased. Commas split entries only outside
 * quotes and angle brackets, so `"Lee, Kim" <kim@acme.com>` is one entry; an entry without a valid
 * address (a stray word, an empty group) is dropped; a group's members are kept.
 */
export function parseAddressList(header: string): string[] {
	const entries: string[] = [];
	let cur = '';
	let quoted = false;
	let angle = false;
	for (let i = 0; i < header.length; i++) {
		const ch = header[i] as string;
		if (quoted && ch === '\\') {
			cur += ch + (header[i + 1] ?? '');
			i++;
			continue;
		}
		if (ch === '"' && !angle) quoted = !quoted;
		else if (!quoted && ch === '<') angle = true;
		else if (!quoted && ch === '>') angle = false;
		else if (!quoted && !angle && ch === ':') {
			// A group's name (`Team: a@b.com, c@d.com;`): its members are the entries.
			cur = '';
			continue;
		} else if (!quoted && !angle && (ch === ',' || ch === ';')) {
			entries.push(cur);
			cur = '';
			continue;
		}
		cur += ch;
	}
	entries.push(cur);
	return entries.map((e) => parseAddress(e).email).filter((e) => ADDRESS.test(e));
}

function draftResult(d: RawDraft) {
	return { draftId: d.id, messageId: d.message.id, threadId: d.message.threadId };
}

function draftBody(d: DraftInput) {
	return { message: { raw: buildRaw(d), threadId: d.threadId } };
}

/** What `getMeta` asks for: every header the code filter and the outreach filter read. */
export const METADATA_HEADERS = [
	'From',
	'To',
	'Subject',
	'Date',
	'Message-ID',
	'List-Unsubscribe',
	'List-Id',
	'Precedence',
	'Feedback-ID',
	'X-LinkedIn-Class',
] as const;

/** Attachments a reader would see: parts with a file name that aren't shown inline. */
function attachmentNames(p: GmailPart): string[] {
	const disposition =
		p.headers?.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? '';
	const own = p.filename?.trim() && !/^\s*inline\b/i.test(disposition) ? [p.filename.trim()] : [];
	return [...own, ...(p.parts ?? []).flatMap(attachmentNames)];
}

/** The file names of the message's parts, at any depth. */
function fileNames(p: GmailPart): string[] {
	return [...(p.filename ? [p.filename] : []), ...(p.parts ?? []).flatMap(fileNames)];
}

function partsOf(m: RawMessage, text: string, full = false): MailParts {
	const files = full ? fileNames(m.payload) : [];
	return {
		id: m.id,
		threadId: m.threadId,
		historyId: m.historyId,
		from: parseAddress(header(m.payload, 'From')),
		to: parseAddressList(header(m.payload, 'To')),
		subject: header(m.payload, 'Subject'),
		date: Number(m.internalDate),
		labels: m.labelIds ?? [],
		text,
		messageIdHeader: header(m.payload, 'Message-ID'),
		headers: Object.fromEntries(
			(m.payload.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]),
		),
		...(files.length ? { files } : {}),
		...(full ? { attachments: attachmentNames(m.payload) } : {}),
	};
}

export function gmailClient(http: Http) {
	return {
		async profile(): Promise<{ email: string; historyId: string }> {
			const p = (await http({ method: 'GET', url: `${BASE}/profile` })) as {
				emailAddress: string;
				historyId: string;
			};
			return { email: p.emailAddress, historyId: p.historyId };
		},

		async list(
			q: string,
			pageToken?: string,
		): Promise<{ ids: { id: string; threadId: string }[]; next?: string; estimate?: number }> {
			const params = new URLSearchParams({ q });
			if (pageToken) params.set('pageToken', pageToken);
			const r = (await http({ method: 'GET', url: `${BASE}/messages?${params}` })) as {
				messages?: { id: string; threadId: string }[];
				nextPageToken?: string;
				resultSizeEstimate?: number;
			};
			const ids = (r.messages ?? []).map((m) => ({ id: m.id, threadId: m.threadId }));
			// Gmail's estimate of the whole query's size (the audit's progress total).
			return {
				ids,
				...(r.nextPageToken ? { next: r.nextPageToken } : {}),
				...(typeof r.resultSizeEstimate === 'number' ? { estimate: r.resultSizeEstimate } : {}),
			};
		},

		async get(id: string): Promise<MailParts> {
			const m = (await http({
				method: 'GET',
				url: `${BASE}/messages/${enc(id)}?format=full`,
			})) as RawMessage;
			return partsOf(m, textOf(m.payload), true);
		},

		/**
		 * The message's labels and the headers the code filter reads, without its body: `text` is
		 * ''. Cheaper than `get` for mail most of which is dropped on headers alone.
		 */
		async getMeta(id: string): Promise<MailParts> {
			const params = new URLSearchParams({ format: 'metadata' });
			for (const h of METADATA_HEADERS) params.append('metadataHeaders', h);
			const m = (await http({
				method: 'GET',
				url: `${BASE}/messages/${enc(id)}?${params}`,
			})) as RawMessage;
			return partsOf(m, '');
		},

		/** Ids of messages added since `startHistoryId`; 'expired' when Gmail no longer has it. */
		async history(
			startHistoryId: string,
		): Promise<{ added: string[]; historyId: string } | 'expired'> {
			const added = new Set<string>();
			let historyId = startHistoryId;
			let pageToken: string | undefined;
			try {
				do {
					const params = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded' });
					if (pageToken) params.set('pageToken', pageToken);
					const r = (await http({ method: 'GET', url: `${BASE}/history?${params}` })) as {
						history?: { messagesAdded?: { message: { id: string } }[] }[];
						nextPageToken?: string;
						historyId: string;
					};
					for (const h of r.history ?? []) {
						for (const a of h.messagesAdded ?? []) added.add(a.message.id);
					}
					historyId = r.historyId;
					pageToken = r.nextPageToken;
				} while (pageToken);
			} catch (e) {
				if (isStatus(e, 404)) return 'expired';
				throw e;
			}
			return { added: [...added], historyId };
		},

		async archive(id: string): Promise<void> {
			await http({
				method: 'POST',
				url: `${BASE}/messages/${enc(id)}/modify`,
				body: { removeLabelIds: ['INBOX'] },
			});
		},

		async createDraft(
			d: DraftInput,
		): Promise<{ draftId: string; messageId: string; threadId: string }> {
			const r = (await http({
				method: 'POST',
				url: `${BASE}/drafts`,
				body: draftBody(d),
			})) as RawDraft;
			return draftResult(r);
		},

		async updateDraft(
			id: string,
			d: DraftInput,
		): Promise<{ draftId: string; messageId: string; threadId: string }> {
			const r = (await http({
				method: 'PUT',
				url: `${BASE}/drafts/${enc(id)}`,
				body: draftBody(d),
			})) as RawDraft;
			return draftResult(r);
		},

		/** The draft as they left it (they may have edited it in Gmail): its whole message, base64url. */
		async getDraft(
			id: string,
		): Promise<{ draftId: string; messageId: string; threadId: string; raw: string }> {
			const r = (await http({
				method: 'GET',
				url: `${BASE}/drafts/${enc(id)}?format=raw`,
			})) as RawDraft & { message: { raw: string } };
			return { ...draftResult(r), raw: r.message.raw };
		},

		/** Replaces the draft's message with `raw` (base64url), in the same thread. */
		async updateDraftRaw(
			id: string,
			raw: string,
			threadId: string | null,
		): Promise<{ draftId: string; messageId: string; threadId: string }> {
			const r = (await http({
				method: 'PUT',
				url: `${BASE}/drafts/${enc(id)}`,
				body: { message: { raw, ...(threadId ? { threadId } : {}) } },
			})) as RawDraft;
			return draftResult(r);
		},

		async deleteDraft(id: string): Promise<void> {
			await http({ method: 'DELETE', url: `${BASE}/drafts/${enc(id)}` });
		},

		/**
		 * The draft's current message id, or null when the draft is gone. The id changes whenever
		 * the draft is saved, so a new one means it was edited.
		 */
		async draftMessageId(id: string): Promise<string | null> {
			try {
				const r = (await http({
					method: 'GET',
					url: `${BASE}/drafts/${enc(id)}?format=minimal`,
				})) as Partial<RawDraft>;
				return r.message?.id ?? '';
			} catch (e) {
				if (isStatus(e, 404)) return null;
				throw e;
			}
		},

		/** The addresses Gmail lets them use as From. */
		async sendAs(): Promise<string[]> {
			const r = (await http({ method: 'GET', url: `${BASE}/settings/sendAs` })) as {
				sendAs?: { sendAsEmail: string }[];
			};
			return (r.sendAs ?? []).map((s) => s.sendAsEmail);
		},
	};
}
