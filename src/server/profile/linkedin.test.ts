import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { type ImportReview, MAX_UPLOAD } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { parseCsv, readLinkedInZip } from './linkedin.js';
import { insertFact, listFacts } from './repo.js';

const ORIGIN = 'http://localhost:8090';

const zip = (files: Record<string, string>) =>
	zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

const positions =
	'Company Name,Title,Description,Location,Started On,Finished On\n' +
	'Acme,Staff Engineer,"Led checkout rewrite\nCut latency 40%",Remote,Jun 2021,Mar 2023\n';
const skills = 'Name\nTypeScript\nReact\n';
const education = 'School Name,Start Date,End Date,Notes,Degree Name\nMIT,2010,2014,Robotics,BSc\n';

async function setup() {
	const db = tempDb();
	await createUser(db, 'casey', 'correct-horse-battery');
	// No Claude key and no generate stub: any AI call would fail with ai_no_key.
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => 1_800_000_000_000,
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const upload = (bytes: Uint8Array, name = 'export.zip') => {
		const form = new FormData();
		form.set('file', new File([bytes as BlobPart], name, { type: 'application/zip' }));
		return app.request('/api/profile/import/linkedin', {
			method: 'POST',
			headers: { origin: ORIGIN, cookie },
			body: form,
		});
	};
	return { db, upload };
}

describe('parseCsv', () => {
	it('handles quotes, escaped quotes and CRLF', () => {
		expect(parseCsv('a,b\r\n"x, y","they said ""hi"""\n')).toEqual([
			{ a: 'x, y', b: 'they said "hi"' },
		]);
	});
});

describe('readLinkedInZip', () => {
	it('reads roles, bullets, skills and education', () => {
		const out = readLinkedInZip(
			zip({ 'Positions.csv': positions, 'Skills.csv': skills, 'Education.csv': education }),
		);
		const kinds = (k: string) => out?.filter((e) => e.draft.kind === k) ?? [];
		expect(kinds('role')).toHaveLength(1);
		expect(kinds('role')[0]).toMatchObject({
			key: 'r0',
			draft: { company: 'Acme', startYear: 2021, startMonth: 6, endYear: 2023, endMonth: 3 },
		});
		expect(kinds('bullet').map((b) => [b.key, b.parentKey])).toEqual([
			['r0.b0', 'r0'],
			['r0.b1', 'r0'],
		]);
		expect(kinds('skill')).toHaveLength(2);
		expect(kinds('education')[0]?.draft).toMatchObject({
			company: 'MIT',
			title: 'BSc',
			endYear: 2014,
		});
	});

	it('marks a role with no end date as current and omits unparseable dates', () => {
		const out = readLinkedInZip(
			zip({
				'Positions.csv': 'Company Name,Title,Description,Started On,Finished On\nA,B,,sometime,\n',
			}),
		);
		expect(out?.[0]?.draft).toMatchObject({ isCurrent: true });
		expect(out?.[0]?.draft.startYear).toBeUndefined();
	});

	it('matches by basename at any depth and ignores traversal names', () => {
		const out = readLinkedInZip(
			zip({ 'export/Skills.csv': 'Name\nGo\n', '../Skills.csv': 'Name\nEvil\n' }),
		);
		expect(out?.map((e) => e.draft.text)).toEqual(['Go']);
		expect(readLinkedInZip(zip({ '../Skills.csv': 'Name\nEvil\n' }))).toBeNull();
	});

	it('ignores an entry named after an Object prototype member', () => {
		expect(() => readLinkedInZip(zip({ toString: 'x', 'Skills.csv': 'Name\nGo\n' }))).not.toThrow();
		expect(readLinkedInZip(zip({ toString: 'x', constructor: 'y' }))?.length ?? 0).toBe(0);
	});

	it('returns null for non-zip bytes, an oversized entry, and too many entries', () => {
		expect(readLinkedInZip(new Uint8Array([1, 2, 3]))).toBeNull();
		expect(
			readLinkedInZip(zip({ 'Skills.csv': `Name\n${'x'.repeat(2 * 1024 * 1024)}` })),
		).toBeNull();
		const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`f${i}.txt`, 'x']));
		expect(readLinkedInZip(zip(many))).toBeNull();
	});
});

describe('POST /api/profile/import/linkedin', () => {
	it('returns an import review with no AI key set', async () => {
		const { db, upload } = await setup();
		const res = await upload(zip({ 'Positions.csv': positions, 'Skills.csv': skills }));
		expect(res.status).toBe(200);
		const review = (await res.json()) as ImportReview;
		expect(review.source).toBe('linkedin_export');
		expect(review.items.map((i) => i.key)).toEqual(['r0', 'r0.b0', 'r0.b1', 's0', 's1']);
		expect(listFacts(db)).toEqual([]);
	});

	it('flags a conflict with a resume-imported role and defaults to existing', async () => {
		const { db, upload } = await setup();
		insertFact(
			db,
			{
				kind: 'role',
				company: 'Acme',
				title: 'Staff Engineer',
				startYear: 2021,
				startMonth: 6,
				endYear: 2023,
				endMonth: 5,
			},
			'resume_pdf',
			null,
			1,
		);
		const res = await upload(zip({ 'Positions.csv': positions }));
		const review = (await res.json()) as ImportReview;
		expect(review.items[0]).toMatchObject({
			status: 'conflict',
			defaultChoice: 'existing',
		});
	});

	it('rejects a ZIP whose entry inflates past 2 MB, saving nothing', async () => {
		const { db, upload } = await setup();
		const res = await upload(zip({ 'Skills.csv': `Name\n${'x'.repeat(3 * 1024 * 1024)}` }));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_file' });
		expect(listFacts(db)).toEqual([]);
	});

	it('returns 400 bad_file for a ZIP with none of the known CSVs, and 200 for Profile.csv only', async () => {
		const { upload } = await setup();
		const none = await upload(zip({ 'readme.txt': 'hi' }));
		expect(none.status).toBe(400);
		expect(await none.json()).toEqual({ error: 'bad_file' });
		const only = await upload(zip({ 'Profile.csv': 'First Name,Headline\nA,B\n' }));
		expect(only.status).toBe(200);
		expect(((await only.json()) as ImportReview).items).toEqual([]);
	});

	it('rejects wrong extension, wrong magic and oversize uploads', async () => {
		const { upload } = await setup();
		const z = zip({ 'Skills.csv': skills });
		expect((await upload(z, 'export.txt')).status).toBe(400);
		expect((await upload(new Uint8Array(200).fill(7))).status).toBe(400);
		expect((await upload(new Uint8Array(MAX_UPLOAD + 1))).status).toBe(413);
	});
});
