import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { profileFact, resumeCompany } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { buildBase } from '../tailor/base.js';
import { keyA, tempDb } from '../test/helpers.js';
import { diffImport } from './diff.js';
import { factsForPrompt, hasProfile, insertFact, listFacts } from './repo.js';

const ORIGIN = 'http://localhost:8090';

async function setup() {
	const db = tempDb();
	const now = 1_800_000_000_000;
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => now,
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
	return { db, send, now };
}

const role = {
	kind: 'role',
	company: 'Acme',
	title: 'Staff Engineer',
	startYear: 2021,
	startMonth: 6,
	isCurrent: true,
} as const;

describe('profile facts', () => {
	it('creates a role and a bullet under it', async () => {
		const { send } = await setup();
		const r = await send('POST', '/api/profile/facts', { draft: role });
		expect(r.status).toBe(201);
		const roleRow = (await r.json()) as { id: number };
		const b = await send('POST', '/api/profile/facts', {
			draft: { kind: 'bullet', text: 'Led X' },
			parentId: roleRow.id,
		});
		expect(b.status).toBe(201);
		const { facts } = (await (await send('GET', '/api/profile')).json()) as {
			facts: { id: number; kind: string; parentId: number | null; source: string }[];
		};
		expect(facts).toHaveLength(2);
		expect(facts.find((f) => f.kind === 'bullet')?.parentId).toBe(roleRow.id);
		expect(facts.every((f) => f.source === 'manual')).toBe(true);
	});

	it('deleting a role removes its bullets', async () => {
		const { send, db } = await setup();
		const r = (await (await send('POST', '/api/profile/facts', { draft: role })).json()) as {
			id: number;
		};
		await send('POST', '/api/profile/facts', {
			draft: { kind: 'bullet', text: 'Led X' },
			parentId: r.id,
		});
		expect((await send('DELETE', `/api/profile/facts/${r.id}`)).status).toBe(204);
		expect(listFacts(db)).toHaveLength(0);
		expect((await send('DELETE', `/api/profile/facts/${r.id}`)).status).toBe(404);
	});

	it('a fact created by hand is handMade, and an edit keeps that', async () => {
		const { send } = await setup();
		const made = (await (
			await send('POST', '/api/profile/facts', { draft: { kind: 'skill', text: 'Go' } })
		).json()) as { id: number; handMade: boolean };
		expect(made.handMade).toBe(true);
		const edited = await send('PATCH', `/api/profile/facts/${made.id}`, {
			draft: { kind: 'skill', text: 'Rust' },
		});
		expect(await edited.json()).toMatchObject({ handMade: true });
	});

	it('patching an imported fact makes it manual', async () => {
		const { send, db, now } = await setup();
		const f = insertFact(db, { kind: 'skill', text: 'Go' }, 'resume_pdf', null, now);
		const res = await send('PATCH', `/api/profile/facts/${f.id}`, {
			draft: { kind: 'skill', text: 'Rust' },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { source: string; text: string };
		// Edited, not created by hand: the term check still doesn't trust it (R24).
		expect(body).toMatchObject({ source: 'manual', text: 'Rust', handMade: false });
		expect(
			(await send('PATCH', '/api/profile/facts/999', { draft: { kind: 'skill' } })).status,
		).toBe(404);
	});

	it('PUT /about replaces the single about fact; empty text removes it', async () => {
		const { send, db } = await setup();
		await send('PUT', '/api/profile/about', { text: 'one' });
		await send('PUT', '/api/profile/about', { text: 'two' });
		let abouts = listFacts(db).filter((f) => f.kind === 'about');
		expect(abouts).toHaveLength(1);
		expect(abouts[0]).toMatchObject({ text: 'two', source: 'about_me' });
		await send('PUT', '/api/profile/about', { text: '' });
		abouts = listFacts(db).filter((f) => f.kind === 'about');
		expect(abouts).toHaveLength(0);
	});

	it('PUT /about keeps the same fact id', async () => {
		const { send, db } = await setup();
		await send('PUT', '/api/profile/about', { text: 'one' });
		const first = listFacts(db).find((f) => f.kind === 'about')?.id;
		insertFact(db, { kind: 'skill', text: 'Go' }, 'manual', null, 1);
		await send('PUT', '/api/profile/about', { text: 'two' });
		expect(listFacts(db).find((f) => f.kind === 'about')?.id).toBe(first);
	});

	it('refuses a kind change on a role with bullets, or on a bullet with a parent', async () => {
		const { send } = await setup();
		const r = (await (await send('POST', '/api/profile/facts', { draft: role })).json()) as {
			id: number;
		};
		const b = (await (
			await send('POST', '/api/profile/facts', {
				draft: { kind: 'bullet', text: 'did x' },
				parentId: r.id,
			})
		).json()) as { id: number };
		const patch = (id: number, draft: unknown) =>
			send('PATCH', `/api/profile/facts/${id}`, { draft });
		expect((await patch(r.id, { kind: 'project', title: 'P' })).status).toBe(400);
		expect((await patch(b.id, { kind: 'skill', text: 'x' })).status).toBe(400);
		expect((await patch(b.id, { kind: 'bullet', text: 'edited' })).status).toBe(200);
	});

	it('rejects a bullet whose parent is not a role', async () => {
		const { send } = await setup();
		const s = (await (
			await send('POST', '/api/profile/facts', { draft: { kind: 'skill', text: 'Go' } })
		).json()) as { id: number };
		for (const parentId of [s.id, 999]) {
			const res = await send('POST', '/api/profile/facts', {
				draft: { kind: 'bullet', text: 'x' },
				parentId,
			});
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'bad_request' });
		}
		const res = await send('POST', '/api/profile/facts', {
			draft: { kind: 'skill', text: 'x' },
			parentId: s.id,
		});
		expect(res.status).toBe(400);
	});
});

describe('use on resumes', () => {
	async function twoSummaries() {
		const t = await setup();
		const add = async (kind: 'summary' | 'headline', text: string) =>
			(
				(await (await t.send('POST', '/api/profile/facts', { draft: { kind, text } })).json()) as {
					id: number;
				}
			).id;
		const old = await add('summary', 'Staff engineer with 16+ years.');
		const next = await add('summary', 'Product-focused engineer with 20+ years.');
		const headline = await add('headline', 'Staff Software Engineer');
		t.db
			.update(profileFact)
			.set({ base: true, basePosition: 3 })
			.where(eq(profileFact.id, old))
			.run();
		return { ...t, old, next, headline };
	}
	const baseOf = (db: Awaited<ReturnType<typeof setup>>['db'], kind: 'summary' | 'headline') =>
		db
			.select({ id: profileFact.id, position: profileFact.basePosition })
			.from(profileFact)
			.where(and(eq(profileFact.kind, kind), eq(profileFact.base, true)))
			.all();

	it('makes this summary the base one, in the place of the old one, which stays', async () => {
		const { db, send, old, next } = await twoSummaries();
		const r = await send('POST', `/api/profile/facts/${next}/use-on-resumes`);
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({ id: next, base: true });
		expect(baseOf(db, 'summary')).toEqual([{ id: next, position: 3 }]);
		expect(db.select().from(profileFact).where(eq(profileFact.id, old)).get()).toMatchObject({
			base: false,
			text: 'Staff engineer with 16+ years.',
		});
	});

	it('works for a headline without touching the summary; anything else or nothing is refused', async () => {
		const { db, send, old, headline } = await twoSummaries();
		expect((await send('POST', `/api/profile/facts/${headline}/use-on-resumes`)).status).toBe(200);
		expect(baseOf(db, 'headline').map((f) => f.id)).toEqual([headline]);
		expect(baseOf(db, 'summary').map((f) => f.id)).toEqual([old]);
		const r = (await (await send('POST', '/api/profile/facts', { draft: role })).json()) as {
			id: number;
		};
		expect((await send('POST', `/api/profile/facts/${r.id}/use-on-resumes`)).status).toBe(400);
		expect((await send('POST', '/api/profile/facts/9999/use-on-resumes')).status).toBe(404);
	});
});

describe('moving bullets', () => {
	const roleB = { ...role, company: 'Beta' };
	const applyItems = (items: object[]) => ({ source: 'resume_pdf', items });

	it('PATCH parentId moves a bullet and makes it manual; bad targets are 400', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, role, 'resume_pdf', null, 1);
		const b = insertFact(db, roleB, 'resume_pdf', null, 1);
		const skill = insertFact(db, { kind: 'skill', text: 'Go' }, 'resume_pdf', null, 1);
		const bullet = insertFact(db, { kind: 'bullet', text: 'Led X' }, 'resume_pdf', a.id, 1);
		const draft = { kind: 'bullet', text: 'Led X' };
		const ok = await send('PATCH', `/api/profile/facts/${bullet.id}`, { draft, parentId: b.id });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ parentId: b.id, source: 'manual' });
		const toSkill = await send('PATCH', `/api/profile/facts/${bullet.id}`, {
			draft,
			parentId: skill.id,
		});
		expect(toSkill.status).toBe(400);
		const onRole = await send('PATCH', `/api/profile/facts/${a.id}`, {
			draft: role,
			parentId: b.id,
		});
		expect(onRole.status).toBe(400);
		const detach = await send('PATCH', `/api/profile/facts/${bullet.id}`, {
			draft,
			parentId: null,
		});
		expect(detach.status).toBe(400);
	});

	it('a re-import keeps a moved bullet: kept, and apply adds no bullet', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, role, 'resume_pdf', null, 1);
		const b = insertFact(db, roleB, 'resume_pdf', null, 1);
		const bullet = insertFact(db, { kind: 'bullet', text: 'Led X' }, 'resume_pdf', a.id, 1);
		await send('PATCH', `/api/profile/facts/${bullet.id}`, {
			draft: { kind: 'bullet', text: 'Led X' },
			parentId: b.id,
		});
		const items = diffImport(listFacts(db), 'resume_pdf', [
			{ key: 'r', parentKey: null, draft: role },
			{ key: 'b', parentKey: 'r', draft: { kind: 'bullet', text: 'Led X' } },
		]);
		expect(items[1]).toMatchObject({ status: 'kept' });
		expect(items[1]?.existing?.parentId).toBe(b.id);
		await send(
			'POST',
			'/api/profile/import/apply',
			applyItems(
				items.map((i) => ({
					key: i.key,
					parentKey: i.parentKey,
					draft: i.draft,
					existingId: i.existing?.id ?? null,
					choice: i.defaultChoice,
				})),
			),
		);
		const bullets = listFacts(db).filter((f) => f.kind === 'bullet');
		expect(bullets).toHaveLength(1);
		expect(bullets[0]).toMatchObject({ parentId: b.id, source: 'manual' });
	});

	it('apply saves a bullet under an existing role by parentId, without a posted role row', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, role, 'resume_pdf', null, 1);
		const r = await send(
			'POST',
			'/api/profile/import/apply',
			applyItems([
				{
					key: 'b',
					parentKey: null,
					parentId: a.id,
					draft: { kind: 'bullet', text: 'New one' },
					existingId: null,
					choice: 'incoming',
				},
			]),
		);
		expect(r.status).toBe(200);
		expect(listFacts(db).find((f) => f.kind === 'bullet')?.parentId).toBe(a.id);
	});
});

describe('import base marking', () => {
	const post = (
		send: (m: string, p: string, b?: unknown) => Promise<Response>,
		source: string,
		items: object[],
		companies: object[] = [],
	) => send('POST', '/api/profile/import/apply', { source, items, companies });
	const item = (key: string, draft: object, over: object = {}) => ({
		key,
		parentKey: null,
		draft,
		existingId: null,
		choice: 'incoming',
		...over,
	});

	it('a resume apply marks the base in request order and unmarks the rest', async () => {
		const { db, send } = await setup();
		const li = insertFact(db, { kind: 'bullet', text: 'LinkedIn one' }, 'linkedin_export', null, 1);
		const oldB = insertFact(db, { kind: 'bullet', text: 'Old' }, 'resume_pdf', null, 1);
		const stale = insertFact(db, { kind: 'bullet', text: 'Stale' }, 'resume_pdf', null, 1);
		// Request order: role, bullet A, bullet B (same as old); the sort puts bullets after parents anyway.
		const r = await post(send, 'resume_pdf', [
			item('r', role),
			item('a', { kind: 'bullet', text: 'A' }, { parentKey: 'r' }),
			item(
				'b',
				{ kind: 'bullet', text: 'Old' },
				{ parentKey: null, existingId: oldB.id, choice: 'existing' },
			),
		]);
		expect(r.status).toBe(200);
		const facts = listFacts(db);
		const pos = (text: string) => facts.find((f) => f.text === text || f.company === text);
		expect(pos('Acme')).toMatchObject({ base: true, basePosition: 1 });
		expect(pos('A')).toMatchObject({ base: true, basePosition: 2 });
		expect(pos('Old')).toMatchObject({ base: true, basePosition: 3 });
		expect(facts.find((f) => f.id === li.id)).toMatchObject({ base: false, basePosition: null });
		expect(facts.find((f) => f.id === stale.id)).toMatchObject({ base: false, basePosition: null });
	});

	it('a renamed role keeps its matched bullets on the resume (Copilot, PR #2)', async () => {
		const { db, send } = await setup();
		const oldRole = insertFact(db, { ...role, title: 'Engineer' } as never, 'resume_pdf', null, 1);
		const bullet = insertFact(db, { kind: 'bullet', text: 'Built X' }, 'resume_pdf', oldRole.id, 1);
		// The re-imported resume renames the role; the diff matches the unchanged bullet across roles.
		const r = await post(send, 'resume_pdf', [
			item('r', role),
			item(
				'b',
				{ kind: 'bullet', text: 'Built X' },
				{ parentKey: 'r', existingId: bullet.id, choice: 'existing' },
			),
		]);
		expect(r.status).toBe(200);
		const facts = listFacts(db);
		const renamed = facts.find((f) => f.kind === 'role' && f.title === 'Staff Engineer');
		expect(facts.find((f) => f.id === bullet.id)).toMatchObject({
			parentId: renamed?.id,
			base: true,
		});
		const base = buildBase(db);
		expect(base?.roles.map((x) => x.bullets.map((b) => b.text))).toEqual([['Built X']]);
	});

	it('a LinkedIn import never moves an existing bullet', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, { ...role, title: 'Engineer' } as never, 'linkedin_export', null, 1);
		const bullet = insertFact(db, { kind: 'bullet', text: 'Built X' }, 'linkedin_export', a.id, 1);
		await post(send, 'linkedin_export', [
			item('r', role),
			item(
				'b',
				{ kind: 'bullet', text: 'Built X' },
				{ parentKey: 'r', existingId: bullet.id, choice: 'existing' },
			),
		]);
		expect(listFacts(db).find((f) => f.id === bullet.id)?.parentId).toBe(a.id);
	});

	it('base positions follow request order, not the parents-first sort', async () => {
		const { db, send } = await setup();
		// Request order: skill, bullet (parent posted later), role. The handler sorts bullets last.
		const r = await post(send, 'resume_pdf', [
			item('s', { kind: 'skill', text: 'Go' }),
			item('b', { kind: 'bullet', text: 'A' }, { parentKey: 'r' }),
			item('r', role),
		]);
		expect(r.status).toBe(200);
		const facts = listFacts(db);
		expect(facts.find((f) => f.text === 'Go')?.basePosition).toBe(1);
		expect(facts.find((f) => f.text === 'A')?.basePosition).toBe(2);
		expect(facts.find((f) => f.company === 'Acme')?.basePosition).toBe(3);
	});

	it('apply accepts companies with omitted fields and keeps saved values', async () => {
		const { db, send } = await setup();
		await post(send, 'resume_pdf', [], [{ name: 'Acme', location: 'NYC', positioning: 'Ads' }]);
		const r = await post(send, 'resume_pdf', [], [{ name: 'Acme' }, { name: 'Beta' }]);
		expect(r.status).toBe(200);
		const rows = db.select().from(resumeCompany).all();
		expect(rows.find((c) => c.name === 'Acme')).toMatchObject({
			location: 'NYC',
			positioning: 'Ads',
		});
		expect(rows.find((c) => c.name === 'Beta')).toMatchObject({
			location: null,
			positioning: null,
		});
	});

	it('a LinkedIn apply leaves base alone', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, { kind: 'bullet', text: 'Base' }, 'resume_pdf', null, 1);
		db.update(profileFact)
			.set({ base: true, basePosition: 1 })
			.where(eq(profileFact.id, a.id))
			.run();
		await post(send, 'linkedin_export', [item('n', { kind: 'skill', text: 'Go' })]);
		const facts = listFacts(db);
		expect(facts.find((f) => f.id === a.id)).toMatchObject({ base: true, basePosition: 1 });
		expect(facts.find((f) => f.text === 'Go')).toMatchObject({ base: false, basePosition: null });
	});

	it('companies upsert case-insensitively', async () => {
		const { db, send } = await setup();
		await post(send, 'resume_pdf', [], [{ name: 'Acme', location: 'NYC' }]);
		await post(send, 'resume_pdf', [], [{ name: 'ACME', location: 'Remote', positioning: 'Ads' }]);
		const rows = db.select().from(resumeCompany).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ name: 'Acme', location: 'Remote', positioning: 'Ads' });
	});

	it('a blank company field in a hand-built apply stores null and never blanks a saved value', async () => {
		const { db, send } = await setup();
		await post(send, 'resume_pdf', [], [{ name: 'Acme', location: 'NYC', positioning: 'Ads' }]);
		const r = await post(
			send,
			'resume_pdf',
			[],
			[
				{ name: 'Acme', location: '', positioning: ' ' },
				{ name: 'Beta', location: '', positioning: '' },
			],
		);
		expect(r.status).toBe(200);
		const rows = db.select().from(resumeCompany).all();
		expect(rows.find((c) => c.name === 'Acme')).toMatchObject({
			location: 'NYC',
			positioning: 'Ads',
		});
		expect(rows.find((c) => c.name === 'Beta')).toMatchObject({
			location: null,
			positioning: null,
		});
	});
});

describe('profile repo', () => {
	it('hasProfile ignores the about fact', () => {
		const db = tempDb();
		insertFact(db, { kind: 'about', text: 'hi' }, 'about_me', null, 1);
		expect(hasProfile(db)).toBe(false);
		insertFact(db, { kind: 'skill', text: 'Go' }, 'manual', null, 1);
		expect(hasProfile(db)).toBe(true);
	});

	it('factsForPrompt lists bullets under their role', () => {
		const db = tempDb();
		const r = insertFact(db, role, 'manual', null, 1);
		insertFact(db, { kind: 'bullet', text: 'Led X' }, 'manual', r.id, 1);
		expect(factsForPrompt(db)).toBe(
			'[1] role: Staff Engineer at Acme (2021-06–present)\n  [2] bullet: Led X',
		);
	});

	it('factsForPrompt puts parentless bullets last, unindented', () => {
		const db = tempDb();
		insertFact(db, { kind: 'bullet', text: 'Orphan' }, 'manual', null, 1);
		insertFact(db, { kind: 'skill', text: 'Go' }, 'manual', null, 1);
		expect(factsForPrompt(db)).toBe('[2] skill: Go\n[1] bullet: Orphan');
	});

	it('factsForPrompt handles other kinds and partial dates', () => {
		const db = tempDb();
		insertFact(
			db,
			{ kind: 'role', company: 'B', title: 'Dev', startYear: 2019, endYear: 2020, endMonth: 3 },
			'manual',
			null,
			1,
		);
		insertFact(
			db,
			{ kind: 'role', company: 'C', title: 'Dev', startYear: 2021, startMonth: 6 },
			'manual',
			null,
			1,
		);
		insertFact(db, { kind: 'role', company: 'D', title: 'Dev' }, 'manual', null, 1);
		insertFact(db, { kind: 'skill', text: 'TypeScript' }, 'manual', null, 1);
		insertFact(
			db,
			{ kind: 'education', company: 'MIT', title: 'BS', text: 'CS' },
			'manual',
			null,
			1,
		);
		insertFact(db, { kind: 'project', title: 'Tool', text: 'A CLI' }, 'manual', null, 1);
		insertFact(db, { kind: 'summary', text: 'Builder' }, 'manual', null, 1);
		expect(factsForPrompt(db).split('\n')).toEqual([
			'[1] role: Dev at B (2019–2020-03)',
			'[2] role: Dev at C (2021-06)',
			'[3] role: Dev at D',
			'[4] skill: TypeScript',
			'[5] education: BS at MIT (CS)',
			'[6] project: Tool — A CLI',
			'[7] summary: Builder',
		]);
	});
});

describe('import apply', () => {
	const item = (
		key: string,
		draft: object,
		choice: 'incoming' | 'existing' | 'skip',
		parentKey: string | null = null,
		existingId: number | null = null,
	) => ({ key, parentKey, draft, existingId, choice });

	it('creates a new role plus bullet, parented, and a LinkedIn-only profile counts', async () => {
		const { db, send } = await setup();
		const r = await send('POST', '/api/profile/import/apply', {
			source: 'linkedin_export',
			items: [
				item('b', { kind: 'bullet', text: 'Led X' }, 'incoming', 'r'),
				item('r', role, 'incoming'),
			],
		});
		expect(r.status).toBe(200);
		const { facts } = (await r.json()) as {
			facts: { id: number; kind: string; parentId: number | null; source: string }[];
		};
		const roleRow = facts.find((f) => f.kind === 'role');
		expect(facts.find((f) => f.kind === 'bullet')?.parentId).toBe(roleRow?.id);
		expect(roleRow?.source).toBe('linkedin_export');
		expect(hasProfile(db)).toBe(true);
	});

	it('skipping a role skips its bullet', async () => {
		const { db, send } = await setup();
		await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [
				item('r', role, 'skip'),
				item('b', { kind: 'bullet', text: 'Led X' }, 'incoming', 'r'),
			],
		});
		expect(listFacts(db)).toHaveLength(0);
	});

	it('merges an incoming conflict, keeps manual facts, maps existing parents', async () => {
		const { db, send } = await setup();
		const r = insertFact(db, role, 'linkedin_export', null, 1);
		const skill = insertFact(db, { kind: 'skill', text: 'TypeScript' }, 'manual', null, 1);
		await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [
				item(
					'r',
					{ ...role, startYear: 2022, startMonth: undefined, endYear: 2024 },
					'incoming',
					null,
					r.id,
				),
				item('s', { kind: 'skill', text: 'typescript' }, 'incoming', null, skill.id),
				item('b', { kind: 'bullet', text: 'Led X' }, 'incoming', 'r'),
			],
		});
		const facts = listFacts(db);
		const merged = facts.find((f) => f.id === r.id);
		expect(merged).toMatchObject({
			startYear: 2022,
			startMonth: null,
			endYear: 2024,
			source: 'resume_pdf',
		});
		expect(facts.find((f) => f.id === skill.id)).toMatchObject({
			...skill,
			base: true,
			basePosition: 2,
		});
		expect(facts.find((f) => f.kind === 'bullet')?.parentId).toBe(r.id);
		const kept = await send('POST', '/api/profile/import/apply', { source: 'x', items: [] });
		expect(kept.status).toBe(400);
	});

	it('rejects about drafts', async () => {
		const { send } = await setup();
		const r = await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [item('a', { kind: 'about', text: 'x' }, 'incoming')],
		});
		expect(r.status).toBe(400);
	});

	it('parents a new bullet under a role posted with choice existing', async () => {
		const { db, send } = await setup();
		const r = insertFact(db, role, 'resume_pdf', null, 1);
		await send('POST', '/api/profile/import/apply', {
			source: 'linkedin_export',
			items: [
				item('r', role, 'existing', null, r.id),
				item('b', { kind: 'bullet', text: 'Led X' }, 'incoming', 'r'),
			],
		});
		const facts = listFacts(db);
		expect(facts.find((f) => f.kind === 'bullet')?.parentId).toBe(r.id);
		expect(facts.find((f) => f.id === r.id)).toEqual(r);
	});

	it('never changes an about_me fact', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, { kind: 'summary', text: 'Mine' }, 'about_me', null, 1);
		await send('POST', '/api/profile/import/apply', {
			source: 'resume_pdf',
			items: [item('s', { kind: 'summary', text: 'Theirs' }, 'incoming', null, a.id)],
		});
		expect(listFacts(db).find((f) => f.id === a.id)).toMatchObject({
			...a,
			base: true,
			basePosition: 1,
		});
	});
});

describe('profile companies and contact settings', () => {
	it('GET /api/profile includes companies', async () => {
		const { send } = await setup();
		const body = await (await send('GET', '/api/profile')).json();
		expect(body).toEqual({ facts: [], companies: [] });
	});

	it('PUT /api/settings stores contact details and rejects a javascript: URL', async () => {
		const { send } = await setup();
		const ok = await send('PUT', '/api/settings', {
			contact: { name: 'Casey', websiteUrl: 'https://example.com' },
		});
		expect(ok.status).toBe(200);
		const got = (await (await send('GET', '/api/settings')).json()) as {
			contact: { name: string; websiteUrl: string; email: string };
		};
		expect(got.contact).toMatchObject({
			name: 'Casey',
			websiteUrl: 'https://example.com',
			email: '',
		});
		const bad = await send('PUT', '/api/settings', {
			contact: { linkedinUrl: 'javascript:alert(1)' },
		});
		expect(bad.status).toBe(400);
	});
});

describe('profile layout data edits', () => {
	it('editing a base fact keeps it in the base', async () => {
		const { db, send } = await setup();
		const a = insertFact(db, { kind: 'skill', text: 'Go' }, 'resume_pdf', null, 1);
		db.update(profileFact)
			.set({ base: true, basePosition: 4 })
			.where(eq(profileFact.id, a.id))
			.run();
		const r = await send('PATCH', `/api/profile/facts/${a.id}`, {
			draft: { kind: 'skill', text: 'Golang', groupLabel: 'Languages' },
		});
		expect(r.status).toBe(200);
		expect(listFacts(db).find((f) => f.id === a.id)).toMatchObject({
			text: 'Golang',
			groupLabel: 'Languages',
			source: 'manual',
			base: true,
			basePosition: 4,
		});
	});

	it('PUT companies upserts', async () => {
		const { send } = await setup();
		await send('PUT', '/api/profile/companies', { name: 'Acme', location: 'NYC' });
		const r = await send('PUT', '/api/profile/companies', { name: 'ACME', positioning: 'Ads' });
		expect(r.status).toBe(200);
		const body = (await r.json()) as {
			companies: { name: string; location: string | null; positioning: string | null }[];
		};
		expect(body.companies).toHaveLength(1);
		expect(body.companies[0]).toMatchObject({ name: 'Acme', location: 'NYC', positioning: 'Ads' });
		expect((await send('PUT', '/api/profile/companies', { name: '' })).status).toBe(400);
	});
});
