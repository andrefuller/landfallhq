import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { job } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import type { JobExtract } from './paste.js';
import { createJob } from './repo.js';

const ORIGIN = 'http://localhost:8090';
// 2027-01-15 08:00 UTC; the settings time zone default puts it on Jan 15.
const NOW = 1_800_000_000_000;

const extracted: JobExtract = {
	title: 'Staff Web Engineer',
	company: 'Acme',
	location: 'Berlin',
	mustHaves: ['React', 'Go'],
	niceToHaves: [],
	description: 'They want someone who ships.',
};

async function pdf(text: string): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const page = doc.addPage();
	if (text) {
		const font = await doc.embedFont(StandardFonts.Helvetica);
		for (let i = 0; i * 80 < text.length; i++)
			page.drawText(text.slice(i * 80, i * 80 + 80), { x: 20, y: 750 - i * 14, size: 10, font });
	}
	return doc.save();
}

async function setup(extra: Partial<Deps> = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const prompts: string[] = [];
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async (a) => {
			prompts.push(a.prompt);
			return { output: extracted, inputTokens: 1, outputTokens: 1 };
		},
		...extra,
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const upload = (path: string, file: File) => {
		const form = new FormData();
		form.set('file', file);
		return app.request(path, { method: 'POST', headers: { origin: ORIGIN, cookie }, body: form });
	};
	const created = createJob(
		db,
		{ company: 'Acme', title: 'Staff Web Engineer', mustHaves: ['React'], location: 'Remote' },
		NOW,
	);
	return { db, send, upload, prompts, id: created.id };
}

const rowOf = (db: ReturnType<typeof tempDb>, id: number) =>
	db
		.select()
		.from(job)
		.all()
		.find((j) => j.id === id);

describe('POST /api/jobs/:id/update/read', () => {
	it('returns the changes for pasted text and saves nothing', async () => {
		const { db, send, prompts, id } = await setup();
		const before = rowOf(db, id);
		const res = await send('POST', `/api/jobs/${id}/update/read`, { text: 'Recruiter note' });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.needText).toBe(false);
		expect(body.mismatch).toBeNull();
		expect(body.changes.map((c: { field: string }) => c.field)).toEqual([
			'location',
			'mustHaves',
			'description',
		]);
		expect(rowOf(db, id)).toEqual(before);
		expect(prompts[0]).toContain('<untrusted_posting>');
	});

	it('404 for an unknown job, without calling generate', async () => {
		const { send, prompts } = await setup();
		const res = await send('POST', '/api/jobs/999/update/read', { text: 'x' });
		expect(res.status).toBe(404);
		expect(prompts).toHaveLength(0);
	});

	it('400 for an empty body', async () => {
		const { send, id } = await setup();
		expect((await send('POST', `/api/jobs/${id}/update/read`, {})).status).toBe(400);
	});

	it('a blocked link asks for text, without calling generate', async () => {
		const { send, prompts, id } = await setup();
		const res = await send('POST', `/api/jobs/${id}/update/read`, { url: 'http://127.0.0.1/job' });
		expect(await res.json()).toEqual({ needText: true });
		expect(prompts).toHaveLength(0);
	});
});

describe('POST /api/jobs/:id/update/pdf', () => {
	const path = (id: number) => `/api/jobs/${id}/update/pdf`;

	it("reads a PDF's text", async () => {
		const { upload, id, prompts } = await setup();
		const bytes = await pdf('Hello from the recruiter about the role. '.repeat(8));
		const res = await upload(path(id), new File([bytes], 'role.pdf', { type: 'application/pdf' }));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.needText).toBe(false);
		expect(body.changes.length).toBeGreaterThan(0);
		expect(prompts[0]).toContain('recruiter');
	});

	it('a PDF with no text is bad_file and calls no AI', async () => {
		const { upload, id, prompts } = await setup();
		const res = await upload(
			path(id),
			new File([await pdf('')], 'scan.pdf', { type: 'application/pdf' }),
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
		expect(prompts).toHaveLength(0);
	});

	it('a PDF with under 200 characters of text is bad_file and calls no AI', async () => {
		const { upload, id, prompts } = await setup();
		const bytes = await pdf('Short note from the recruiter, about fifty chars.');
		const res = await upload(path(id), new File([bytes], 's.pdf', { type: 'application/pdf' }));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
		expect(prompts).toHaveLength(0);
	});

	it('over 10 MB is too_large', async () => {
		const { upload, id } = await setup();
		const big = new Uint8Array(10 * 1024 * 1024 + 1);
		big.set([0x25, 0x50, 0x44, 0x46]);
		const res = await upload(path(id), new File([big], 'big.pdf', { type: 'application/pdf' }));
		expect(res.status).toBe(413);
	});

	it('a .txt or non-%PDF file is bad_file', async () => {
		const { upload, id } = await setup();
		const a = await upload(path(id), new File(['hello'], 'a.txt', { type: 'text/plain' }));
		const b = await upload(path(id), new File(['hello'], 'a.pdf', { type: 'application/pdf' }));
		expect(a.status).toBe(400);
		expect(b.status).toBe(400);
		expect(await b.json()).toEqual({ error: 'bad_file' });
	});

	it('JSON to the pdf route is 415', async () => {
		const { send, id } = await setup();
		expect((await send('POST', path(id), { text: 'x' })).status).toBe(415);
	});

	it('404 for an unknown job', async () => {
		const { upload } = await setup();
		const res = await upload(path(999), new File([await pdf('x')], 'a.pdf'));
		expect(res.status).toBe(404);
	});
});

describe('POST /api/jobs/:id/update/apply', () => {
	const apply = (id: number) => `/api/jobs/${id}/update/apply`;

	it('saves only the sent changes', async () => {
		const { send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [{ field: 'location', next: 'Berlin' }],
		});
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.location).toBe('Berlin');
		expect(body.title).toBe('Staff Web Engineer');
	});

	it('merges must-haves into the list as saved now', async () => {
		const { send, id } = await setup();
		const read = await (await send('POST', `/api/jobs/${id}/update/read`, { text: 't' })).json();
		const change = read.changes.find((c: { field: string }) => c.field === 'mustHaves');
		expect(change.added).toEqual(['Go']);
		await send('PATCH', `/api/jobs/${id}`, { mustHaves: ['React', 'Rust'] });
		const res = await send('POST', apply(id), { changes: [change] });
		expect((await res.json()).mustHaves).toEqual(['React', 'Rust', 'Go']);
	});

	it('a fill becomes an append when a description arrived meanwhile', async () => {
		const { send, id } = await setup();
		const read = await (await send('POST', `/api/jobs/${id}/update/read`, { text: 't' })).json();
		const change = read.changes.find((c: { field: string }) => c.field === 'description');
		expect(change.mode).toBe('fill');
		await send('PATCH', `/api/jobs/${id}`, { description: 'Written meanwhile.' });
		const res = await send('POST', apply(id), { changes: [change] });
		expect((await res.json()).description).toBe(
			'Written meanwhile.\n\nFrom the recruiter (Jan 15):\nThey want someone who ships.',
		);
	});

	it('appends to the description as saved now', async () => {
		const { send, id } = await setup();
		await send('PATCH', `/api/jobs/${id}`, { description: 'First version.' });
		const read = await (await send('POST', `/api/jobs/${id}/update/read`, { text: 't' })).json();
		const change = read.changes.find((c: { field: string }) => c.field === 'description');
		expect(change.mode).toBe('append');
		await send('PATCH', `/api/jobs/${id}`, { description: 'Second version.' });
		const res = await send('POST', apply(id), { changes: [change] });
		expect((await res.json()).description).toBe(
			'Second version.\n\nFrom the recruiter (Jan 15):\nThey want someone who ships.',
		);
	});

	it('an append saves only the text when the description was emptied meanwhile', async () => {
		const { send, id } = await setup();
		await send('PATCH', `/api/jobs/${id}`, { description: 'First version.' });
		const read = await (await send('POST', `/api/jobs/${id}/update/read`, { text: 't' })).json();
		const change = read.changes.find((c: { field: string }) => c.field === 'description');
		await send('PATCH', `/api/jobs/${id}`, { description: '' });
		const res = await send('POST', apply(id), { changes: [change] });
		expect((await res.json()).description).toBe('They want someone who ships.');
	});

	it('adds no second section when a similar one got there in the meantime', async () => {
		const { send, id } = await setup();
		await send('PATCH', `/api/jobs/${id}`, { description: 'First version.' });
		const read = await (await send('POST', `/api/jobs/${id}/update/read`, { text: 't' })).json();
		const change = read.changes.find((c: { field: string }) => c.field === 'description');
		expect(change.mode).toBe('append');
		const already = 'First version.\n\nFrom the recruiter (Nov 23):\nThey want someone who ships.';
		await send('PATCH', `/api/jobs/${id}`, { description: already });
		const res = await send('POST', apply(id), { changes: [change] });
		expect((await res.json()).description).toBe(already);
	});

	it('400 for an empty apply target', async () => {
		const { send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [{ field: 'apply', next: { method: 'web', target: '  ' } }],
		});
		expect(res.status).toBe(400);
	});

	it('400 for an append without the recruiter heading', async () => {
		const { send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [{ field: 'description', next: 'Just some text', mode: 'append' }],
		});
		expect(res.status).toBe(400);
	});

	it('skips an inverted salary, sent or made by a min-only change', async () => {
		const { send, id } = await setup();
		await send('PATCH', `/api/jobs/${id}`, { salaryMin: 150000, salaryMax: 200000 });
		const a = await send('POST', apply(id), {
			changes: [{ field: 'salary', next: { min: 300000, max: 200000 } }],
		});
		expect((await a.json()).salaryMin).toBe(150000);
		const b = await send('POST', apply(id), {
			changes: [{ field: 'salary', next: { min: 250000, max: null } }],
		});
		const body = await b.json();
		expect([body.salaryMin, body.salaryMax]).toEqual([150000, 200000]);
	});

	it('saves duplicate added items once and stops at 40', async () => {
		const { send, id } = await setup();
		const a = await send('POST', apply(id), {
			changes: [{ field: 'mustHaves', added: ['Go', ' go ', 'GO.', 'Rust'] }],
		});
		expect((await a.json()).mustHaves).toEqual(['React', 'Go', 'Rust']);
		const many = Array.from({ length: 40 }, (_, i) => `Skill ${i}`);
		const b = await send('POST', apply(id), { changes: [{ field: 'mustHaves', added: many }] });
		expect((await b.json()).mustHaves).toHaveLength(40);
	});

	it('400 for a blank added item or a blank description, and nothing is saved', async () => {
		const { db, send, id } = await setup();
		for (const change of [
			{ field: 'mustHaves', added: ['   '] },
			{ field: 'description', next: '  ', mode: 'fill' },
		]) {
			const res = await send('POST', apply(id), { changes: [change] });
			expect(res.status).toBe(400);
		}
		expect(rowOf(db, id)?.mustHaves).toEqual(['React']);
		expect(rowOf(db, id)?.description).toBeNull();
	});

	it('trims added items before saving them', async () => {
		const { db, send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [{ field: 'mustHaves', added: ['  Go  '] }],
		});
		expect(res.status).toBe(200);
		expect(rowOf(db, id)?.mustHaves).toEqual(['React', 'Go']);
	});

	it('400 for a value over its limit', async () => {
		const { send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [{ field: 'mustHaves', added: ['x'.repeat(301)] }],
		});
		expect(res.status).toBe(400);
	});

	it('400 for two changes to the same field', async () => {
		const { send, id } = await setup();
		const res = await send('POST', apply(id), {
			changes: [
				{ field: 'description', next: 'a', mode: 'fill' },
				{ field: 'description', next: 'b', mode: 'fill' },
			],
		});
		expect(res.status).toBe(400);
	});

	it('404 for an unknown job', async () => {
		const { send } = await setup();
		const res = await send('POST', apply(999), { changes: [{ field: 'title', next: 'x' }] });
		expect(res.status).toBe(404);
	});
});
