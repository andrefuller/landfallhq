import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { type ImportReview, MAX_UPLOAD } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { profileFact } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import {
	pdfText,
	RESUME_SYSTEM,
	resumeCompanies,
	resumeContact,
	resumeDrafts,
	resumeSchema,
} from './resume.js';

const ORIGIN = 'http://localhost:8090';

async function makePdf(lines: string[]) {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const page = doc.addPage();
	lines.forEach((line, i) => {
		page.drawText(line, { x: 40, y: 740 - i * 20, size: 11, font });
	});
	return doc.save();
}
const resumeLines = [
	'Acme Corp - Staff Engineer, 2021-2023',
	'- Led checkout rewrite',
	'Skills: TypeScript, React',
];

const fakeOutput = {
	roles: [
		{
			company: 'Acme Corp',
			title: 'Staff Engineer',
			startYear: 2021,
			endYear: 2023,
			bullets: ['Led checkout rewrite'],
		},
	],
	skills: [{ skills: ['TypeScript', 'React'] }],
	education: [],
	projects: [],
	summary: 'Engineer.',
};

async function setup(opts: { key?: boolean; prompts?: string[]; output?: unknown } = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	if (opts.key !== false) secrets.set('anthropic_api_key', 'sk-test');
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets,
		limiter: createLoginLimiter(),
		now: () => 1_800_000_000_000,
		generate: async ({ prompt }) => {
			opts.prompts?.push(prompt);
			return { output: opts.output ?? fakeOutput, inputTokens: 1, outputTokens: 1 };
		},
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const upload = (bytes: Uint8Array | ArrayBuffer, name = 'cv.pdf') => {
		const form = new FormData();
		form.set('file', new File([bytes as BlobPart], name, { type: 'application/pdf' }));
		return app.request('/api/profile/import/resume', {
			method: 'POST',
			headers: { origin: ORIGIN, cookie },
			body: form,
		});
	};
	const send = (method: string, path: string, body: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: JSON.stringify(body),
		});
	return { db, upload, send };
}

describe('pdfText', () => {
	it('extracts the text of a PDF', async () => {
		expect(await pdfText(await makePdf(resumeLines))).toContain('Led checkout rewrite');
	});
});

describe('RESUME_SYSTEM', () => {
	it('says a bullet belongs to the title directly above it', () => {
		expect(RESUME_SYSTEM).toContain(
			'One company heading can list several titles, each with its own dates. A bullet belongs to the title directly above it.',
		);
	});
});

describe('POST /api/profile/import/resume', () => {
	it('keeps bullets under their own title when one company lists two titles', async () => {
		const output = {
			...fakeOutput,
			roles: [
				{
					company: 'Acme Corp',
					title: 'Engineer',
					startYear: 2019,
					endYear: 2021,
					bullets: ['Built A'],
				},
				{
					company: 'Acme Corp',
					title: 'Staff Engineer',
					startYear: 2021,
					endYear: 2023,
					bullets: ['Led B'],
				},
			],
		};
		const { upload } = await setup({ output });
		const res = await upload(
			await makePdf([
				'Acme Corp',
				'Engineer 2019-2021',
				'- Built A',
				'Staff Engineer 2021-2023',
				'- Led B',
			]),
		);
		const { items } = (await res.json()) as ImportReview;
		const roleKeys = items.filter((i) => i.draft.kind === 'role').map((i) => i.key);
		expect(roleKeys).toHaveLength(2);
		const parent = (text: string) =>
			items.find((i) => i.draft.kind === 'bullet' && i.draft.text === text)?.parentKey;
		expect(parent('Built A')).toBe(roleKeys[0]);
		expect(parent('Led B')).toBe(roleKeys[1]);
	});

	it('returns an import review and saves nothing', async () => {
		const prompts: string[] = [];
		const { db, upload } = await setup({ prompts });
		const res = await upload(await makePdf(resumeLines));
		expect(res.status).toBe(200);
		const review = (await res.json()) as ImportReview;
		expect(review.source).toBe('resume_pdf');
		expect(review.items).toHaveLength(5);
		expect(review.items.every((i) => i.status === 'new')).toBe(true);
		expect(prompts[0]).toContain('<untrusted_resume>');
		expect(prompts[0]).toContain('Led checkout rewrite');
		expect(db.select().from(profileFact).all()).toHaveLength(0);
	});

	it('a number or term the PDF does not have starts unticked', async () => {
		const output = {
			...fakeOutput,
			roles: [
				{
					...fakeOutput.roles[0],
					bullets: ['Led checkout rewrite', 'Cut costs 40%', 'Moved billing to Kubernetes'],
				},
			],
		};
		const { upload } = await setup({ output });
		const { items } = (await (await upload(await makePdf(resumeLines))).json()) as ImportReview;
		const choice = (text: string) => items.find((i) => i.draft.text === text)?.defaultChoice;
		expect(choice('Led checkout rewrite')).toBe('incoming');
		expect(choice('TypeScript')).toBe('incoming');
		expect(choice('Cut costs 40%')).toBe('existing');
		expect(choice('Moved billing to Kubernetes')).toBe('existing');
	});

	it('rejects a .pdf whose bytes are not a PDF', async () => {
		const { upload } = await setup();
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
		const res = await upload(png);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
	});

	it('rejects a file over 10 MB with 413', { timeout: 15_000 }, async () => {
		const { upload } = await setup();
		const big = new Uint8Array(MAX_UPLOAD + 1);
		big.set(new TextEncoder().encode('%PDF-1.7'));
		const res = await upload(big);
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: 'too_large' });
	});

	it('lets a file of exactly 10 MB reach extraction', { timeout: 15_000 }, async () => {
		const { upload } = await setup();
		const exact = new Uint8Array(MAX_UPLOAD);
		exact.set(new TextEncoder().encode('%PDF-1.7'));
		const res = await upload(exact);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
	});

	it('rejects a PDF with almost no text', async () => {
		const { upload } = await setup();
		const res = await upload(await makePdf(['Hi']));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
	});

	it('returns 409 ai_no_key without a key', async () => {
		const { upload } = await setup({ key: false });
		const res = await upload(await makePdf(resumeLines));
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'ai_no_key', provider: 'anthropic' });
	});
});

describe('layout data', () => {
	it('skill groups and company layout become drafts', () => {
		const parsed = resumeSchema.parse({
			skills: [{ label: 'Languages', skills: ['TypeScript'] }],
			roles: [
				{
					company: 'Acme',
					title: 'Dev',
					companyLocation: 'Remote',
					companyPositioning: 'Ad platform',
					bullets: [],
				},
				{ company: 'Acme', title: 'Lead', companyLocation: 'Elsewhere', bullets: [] },
			],
			education: [{ school: 'MIT', location: 'Cambridge, MA' }],
			projects: [],
		});
		const drafts = resumeDrafts(parsed);
		expect(drafts.find((d) => d.draft.kind === 'skill')?.draft).toEqual({
			kind: 'skill',
			text: 'TypeScript',
			groupLabel: 'Languages',
		});
		expect(drafts.find((d) => d.draft.kind === 'education')?.draft.location).toBe('Cambridge, MA');
		expect(resumeCompanies(parsed)).toEqual([
			{ name: 'Acme', location: 'Remote', positioning: 'Ad platform' },
		]);
	});
});

describe('contact details from a resume', () => {
	const contact = {
		name: ' Ada Example ',
		location: 'Austin, TX',
		email: 'ada@example.com',
		phone: '+1 512 555 0100',
		website: 'example.com',
		linkedin: 'https://linkedin.com/in/ada',
		github: 'not a url',
	};

	it('resumeContact trims, and gives a URL only to a field that reads as one', () => {
		const parsed = resumeSchema.parse({ ...fakeOutput, contact });
		expect(resumeContact(parsed)).toEqual({
			name: 'Ada Example',
			location: 'Austin, TX',
			email: 'ada@example.com',
			phone: '+1 512 555 0100',
			website: 'example.com',
			websiteUrl: 'https://example.com',
			linkedin: 'linkedin.com/in/ada',
			linkedinUrl: 'https://linkedin.com/in/ada',
			github: 'not a url',
		});
		expect(resumeContact(resumeSchema.parse(fakeOutput))).toEqual({});
	});

	it('the review proposes only the contact fields still empty; apply fills only those', async () => {
		const { upload, send } = await setup({ output: { ...fakeOutput, contact } });
		await send('PUT', '/api/settings', { contact: { name: 'Renée', email: '' } });
		const review = (await (await upload(await makePdf(resumeLines))).json()) as ImportReview;
		expect(review.contact).toMatchObject({
			email: 'ada@example.com',
			websiteUrl: 'https://example.com',
		});
		expect(review.contact).not.toHaveProperty('name');

		// A hand-built apply can't overwrite a saved field either.
		const r = await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [],
			contact: { name: 'Someone Else', email: 'ada@example.com', location: 'Austin, TX' },
		});
		expect(r.status).toBe(200);
		const got = (await (await send('GET', '/api/settings', undefined)).json()) as {
			contact: Record<string, string>;
		};
		expect(got.contact).toMatchObject({
			name: 'Renée',
			email: 'ada@example.com',
			location: 'Austin, TX',
			website: '',
		});
	});

	it('apply refuses a contact URL that is not http(s)', async () => {
		const { send } = await setup();
		const r = await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [],
			contact: { websiteUrl: 'javascript:alert(1)' },
		});
		expect(r.status).toBe(400);
	});
});
