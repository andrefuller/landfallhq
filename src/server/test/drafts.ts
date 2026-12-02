import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Generate } from '../ai/run.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import {
	application,
	contact,
	jobContact,
	profileFact,
	setting,
	tailoredDocVersion,
} from '../db/schema.js';
import { saveUpload, uploadsDir } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { insertFact } from '../profile/repo.js';
import { createSecretStore } from '../secrets.js';
import { saveVersion } from '../tailor/versions.js';
import { rawMessage } from './eml.js';
import { keyA, tempDb } from './helpers.js';

export const NOW = Date.UTC(2026, 10, 9, 12);
export const DAY = 86_400_000;
export const ORIGIN = 'http://localhost:8090';

/** A Gmail draft the fake mailbox holds. */
export type FakeDraft = { id: string; messageId: string; threadId: string; raw: string };
export type GmailCall = { method: string; path: string; body: unknown };

/**
 * Deps with Google connected (tokens valid until tomorrow) and a fake Gmail behind googleFetch:
 * drafts are created, updated, deleted and looked up in `box.drafts`; messages come from
 * `box.mail` (id → .eml); history and listings from `box.history` and `box.listed`.
 */
export function draftDeps(o: { output?: unknown } = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	secrets.set('google_client_secret', 's');
	secrets.set(
		'gmail_oauth',
		JSON.stringify({
			refreshToken: 'r',
			accessToken: 'a',
			expiresAt: NOW + DAY,
			email: 'casey@example.com',
			scopes: [],
		}),
	);
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({ clientId: 'cid', fromAddress: 'renee@example.com' }),
			updatedAt: NOW,
		})
		.run();
	const box = {
		drafts: new Map<string, FakeDraft>(),
		mail: {} as Record<string, string>,
		labels: {} as Record<string, string[]>,
		threads: {} as Record<string, string>,
		history: [] as string[],
		/** What any `messages?q=` listing returns. */
		listed: [] as string[],
		calls: [] as GmailCall[],
		output: o.output ?? {
			subject: 'Following up on my application',
			body: 'Hello, I applied for the Staff Engineer role and wanted to check in. I still build with React every day.',
		},
		prompts: [] as { system: string; prompt: string }[],
		aiFails: false,
		/** Gmail answers 500 to creating or updating a draft. */
		gmailFails: false,
		/** Runs while the AI call is in flight. */
		onAi: undefined as (() => void) | undefined,
		/** Runs while Gmail is creating a draft, before it answers. */
		onCreate: undefined as (() => void) | undefined,
		/** Deleting a draft waits for this before answering. */
		deleteGate: undefined as Promise<void> | undefined,
		/** Gmail answers 500 to deleting a draft. */
		deleteFails: false,
	};
	let n = 0;
	const googleFetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const u = new URL(String(input));
		const path = u.pathname.replace('/gmail/v1/users/me', '');
		const method = init?.method ?? 'GET';
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		box.calls.push({ method, path, body });
		const ok = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
		const gone = () => new Response('{}', { status: 404 });
		const draft = /^\/drafts\/([^/]+)$/.exec(path)?.[1];
		if (box.gmailFails && (method === 'POST' || method === 'PUT'))
			return new Response('{}', { status: 500 });
		if (path === '/drafts' && method === 'POST') {
			box.onCreate?.();
			n++;
			const d = {
				id: `d${n}`,
				messageId: `dm${n}`,
				threadId: body.message.threadId ?? `tn${n}`,
				raw: body.message.raw,
			};
			box.drafts.set(d.id, d);
			return ok({ id: d.id, message: { id: d.messageId, threadId: d.threadId } });
		}
		if (draft) {
			const d = box.drafts.get(draft);
			if (!d) return gone();
			if (method === 'DELETE') {
				await box.deleteGate;
				if (box.deleteFails) return new Response('{}', { status: 500 });
				box.drafts.delete(draft);
				return new Response(null, { status: 204 });
			}
			if (method === 'PUT') {
				n++;
				Object.assign(d, {
					messageId: `dm${n}`,
					raw: body.message.raw,
					threadId: body.message.threadId ?? d.threadId,
				});
			}
			return ok({ id: d.id, message: { id: d.messageId, threadId: d.threadId, raw: d.raw } });
		}
		if (path === '/profile') return ok({ emailAddress: 'casey@example.com', historyId: '150' });
		if (path === '/history')
			return ok({
				history: [{ messagesAdded: box.history.map((id) => ({ message: { id } })) }],
				historyId: '200',
			});
		if (path === '/messages')
			return ok({ messages: box.listed.map((id) => ({ id, threadId: box.threads[id] ?? id })) });
		const get = /^\/messages\/([^/]+)$/.exec(path)?.[1];
		if (get && box.mail[get] !== undefined) {
			const raw = rawMessage(box.mail[get], { id: get, labelIds: box.labels[get] });
			return ok({ ...raw, threadId: box.threads[get] ?? raw.threadId });
		}
		// A draft's own message, as Gmail serves it (read back to see edits made in Gmail).
		const inDraft = get ? [...box.drafts.values()].find((d) => d.messageId === get) : undefined;
		if (get && inDraft) {
			const eml = Buffer.from(inDraft.raw, 'base64url').toString('latin1');
			return ok({ ...rawMessage(eml, { id: get }), threadId: inDraft.threadId });
		}
		return gone();
	}) as typeof fetch;
	const generate: Generate = async (a) => {
		box.prompts.push({ system: a.system, prompt: a.prompt });
		box.onAi?.();
		if (box.aiFails) throw Object.assign(new Error('down'), { statusCode: 503 });
		return { output: box.output, inputTokens: 1, outputTokens: 1 };
	};
	const background: (() => Promise<void>)[] = [];
	let t = NOW;
	const deps: Deps = {
		db,
		config: loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			PUBLIC_ORIGIN: ORIGIN,
			// Uploads (resume PDFs) go next to it, in a temp folder.
			DATABASE_PATH: join(mkdtempSync(join(tmpdir(), 'lfq-drafts-')), 'test.db'),
		}),
		secrets,
		limiter: createLoginLimiter(),
		now: () => t,
		googleFetch,
		generate,
		background: (j) => {
			background.push(j);
		},
	};
	const runBackground = async () => {
		while (background.length) await background.shift()?.();
	};
	const setNow = (v: number) => {
		t = v;
	};
	/** Gmail draft requests (create, update, delete), in order. */
	const draftCalls = () => box.calls.filter((c) => c.path.startsWith('/drafts'));
	return { db, deps, box, runBackground, setNow, draftCalls };
}

/** "YYYY-MM-DD" n days before NOW. */
export const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString().slice(0, 10);

/** Their profile: React and a role at Initech. */
export function seedFacts(db: Deps['db']) {
	const role = insertFact(
		db,
		{
			kind: 'role',
			title: 'Senior Engineer',
			company: 'Initech',
			startYear: 2018,
			isCurrent: true,
		},
		'manual',
		null,
		NOW,
	);
	insertFact(db, { kind: 'skill', text: 'React' }, 'manual', null, NOW);
	insertFact(
		db,
		{ kind: 'bullet', text: 'Built the billing UI in React.' },
		'manual',
		role.id,
		NOW,
	);
}

/** An applied job at Acme, with an application `appliedDaysAgo` days old. */
export function seedJob(db: Deps['db'], o: { appliedDaysAgo?: number; company?: string } = {}) {
	const j = createJob(
		db,
		{
			company: o.company ?? 'Acme',
			title: 'Staff Engineer',
			website: 'https://acme.com',
			description: 'Build product UI.',
		},
		NOW - 30 * DAY,
	);
	if (o.appliedDaysAgo !== undefined)
		db.insert(application)
			.values({ jobId: j.id, date: daysAgo(o.appliedDaysAgo), createdAt: NOW })
			.run();
	return j;
}

export function seedContact(
	db: Deps['db'],
	jobId: number,
	o: { name?: string; email?: string | null; role?: 'recruiter' | 'interviewer' | 'other' } = {},
) {
	const c = db
		.insert(contact)
		.values({
			name: o.name ?? 'Kim Lee',
			email: o.email === undefined ? 'kim@acme.com' : o.email,
			createdAt: NOW,
		})
		.returning()
		.get();
	db.insert(jobContact)
		.values({ jobId, contactId: c.id, role: o.role ?? 'recruiter' })
		.run();
	return c;
}

/** The decoded MIME of a Gmail draft request body. */
export const mimeOf = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');

/** The PDF bytes `seedResume` stores. */
export const RESUME_PDF = new Uint8Array(Buffer.from('%PDF-1.7 resume'));

/**
 * An approved resume version for the job, with a stored PDF unless `pdf` is false. `approve`
 * approves it through the app (so its snapshot is current); without it, it stays unapproved.
 */
export async function seedResume(
	deps: Deps,
	jobId: number,
	approve?: (versionId: number) => Promise<unknown>,
	o: { pdf?: boolean } = {},
) {
	// The headline is their base role (seedFacts'), so the check passes.
	deps.db.update(profileFact).set({ base: true }).where(eq(profileFact.kind, 'role')).run();
	const row = saveVersion(
		deps.db,
		jobId,
		'resume',
		{ headline: 'Senior Engineer', summary: null, roles: [], skillGroups: [] },
		'edit',
		{ now: NOW },
	);
	await approve?.(row.id);
	if (o.pdf !== false)
		deps.db
			.update(tailoredDocVersion)
			.set({ pdfStoredName: saveUpload(uploadsDir(deps.config.databasePath), RESUME_PDF) })
			.where(eq(tailoredDocVersion.id, row.id))
			.run();
	return row;
}
