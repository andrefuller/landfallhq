import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { ContactDetails } from '../../shared/api.js';
import { readableAccent } from '../../shared/color.js';
import { letterDate } from '../../shared/dates.js';
import type { Resume, TailoredResume, VersionView } from '../../shared/resume.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { company, profileFact, setting, tailoredDocVersion } from '../db/schema.js';
import { applyPackage } from '../docs/apply.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { keyA, tempDb } from '../test/helpers.js';
import { buildBase } from './base.js';
import '../docs/all-kinds.js';
import { DOC_KINDS } from '../docs/kinds.js';
import { assetFiles, readResumeAsset, renderCoverHtml, renderResumeHtml } from './render.js';
import { saveVersion } from './versions.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-09T12:00:00Z');
const fixture = (name: string) =>
	JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const RESUME: Resume = {
	identity: {
		name: 'Ada Example',
		title: 'Platform Engineer',
		location: 'Austin, TX',
		email: 'ada@example.com',
		website: 'example.com',
		websiteUrl: 'https://example.com',
		linkedin: 'in/ada',
		linkedinUrl: 'https://www.linkedin.com/in/ada',
	},
	summary: 'Builds reliable things.',
	experience: [
		{
			company: 'Acme',
			location: 'Remote',
			roles: [
				{ title: 'Engineer', period: '2020 - 2024', bullets: ['First bullet', 'Second bullet'] },
			],
		},
	],
	skills: [{ label: 'Languages', skills: ['TypeScript', 'Go'] }],
	education: [{ institution: 'State U', degree: 'BSc' }],
};

/** The header's contact lines as text: [[location, phone], [email, links…]]. */
const contactLines = (html: string): string[][] => {
	const block = /<address class="resume-contact">([\s\S]*?)<\/address>/.exec(html)?.[1] ?? '';
	return [...block.matchAll(/<ul[^>]*>([\s\S]*?)<\/ul>/g)].map((m) =>
		[...(m[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((li) =>
			(li[1] ?? '').replace(/<[^>]+>/g, ''),
		),
	);
};

describe('resume print rules', () => {
	// A heading never ends a page with only a line or two of its details: checked by rendering
	// shifted layouts through Gotenberg; here, that the PDF stylesheet still carries the rules.
	it('keeps headings with their details and short sections whole', async () => {
		const css = (await assetFiles(['resume.css']))[0]?.bytes.toString() ?? '';
		const print = css.slice(css.indexOf('@media print'));
		expect(print).toMatch(
			/\.resume-company-header,\s*\.resume-company-positioning,\s*\.resume-role-header\s*\{\s*break-after:\s*avoid;/,
		);
		expect(print).toMatch(
			/\.resume-role-bullets > li:nth-child\(2\)\s*\{\s*break-before:\s*avoid;/,
		);
		expect(print).toMatch(
			/\.resume-section:not\(:has\(\.resume-experience-list\)\)\s*\{\s*break-inside:\s*avoid;/,
		);
	});
});

describe('renderResumeHtml', () => {
	it('renders Projects after Experience only when the resume shows some', async () => {
		const opts = { draft: false, assetBase: '' };
		expect(await renderResumeHtml(RESUME, opts)).not.toContain('Projects');
		const html = await renderResumeHtml(
			{ ...RESUME, projects: [{ name: 'Landfall HQ', description: 'A job search app.' }] },
			opts,
		);
		expect(html).toMatch(
			/<h3 class="resume-project-name">Landfall HQ<\/h3><p class="resume-project-description">A job search app\.<\/p>/,
		);
		expect(html.indexOf('Experience')).toBeLessThan(html.indexOf('Projects'));
		expect(html.indexOf('Projects')).toBeLessThan(html.indexOf('resume-project-name'));
	});

	it('stacks name, title, location and phone, then email and links, each item with an icon', async () => {
		const html = await renderResumeHtml(
			{ ...RESUME, identity: { ...RESUME.identity, phone: '555-0100' } },
			{ draft: false, assetBase: '' },
		);
		expect(contactLines(html)).toEqual([
			['Austin, TX', '555-0100'],
			['ada@example.com', 'example.com', 'in/ada'],
		]);
		expect(html).toMatch(
			/<header class="resume-header"><h1 class="resume-name">Ada Example<\/h1><p class="resume-title">Platform Engineer<\/p><address class="resume-contact">/,
		);
		const block = /<address[\s\S]*?<\/address>/.exec(html)?.[0] ?? '';
		const icons = [...block.matchAll(/<svg[^>]*class="resume-icon resume-icon-(\w+)"/g)].map(
			(m) => m[1],
		);
		expect(icons).toEqual(['pin', 'phone', 'at', 'link', 'link']);
		// Decoration only: hidden from screen readers, drawn inline (no external file).
		expect(block.match(/<svg/g)).toHaveLength(5);
		expect(block.match(/aria-hidden="true"/g)).toHaveLength(5);
	});

	it('a link saved with no display text shows its address, shortened; nothing empty is listed', async () => {
		const html = await renderResumeHtml(
			{
				...RESUME,
				identity: {
					...RESUME.identity,
					website: '',
					websiteUrl: 'https://reneeellis.example/',
					linkedin: ' ',
					linkedinUrl: 'https://www.linkedin.com/in/renee-ellis-example/',
					github: '',
					githubUrl: 'https://github.com/renee-ellis-example',
				},
			},
			{ draft: false, assetBase: '' },
		);
		expect(html).toContain('<a href="https://reneeellis.example/">reneeellis.example</a>');
		expect(html).toContain(
			'<a href="https://www.linkedin.com/in/renee-ellis-example/">in/renee-ellis-example</a>',
		);
		expect(html).toContain(
			'<a href="https://github.com/renee-ellis-example">github.com/renee-ellis-example</a>',
		);
		expect(html).not.toMatch(/<li>\s*<\/li>|<a [^>]*><\/a>/);
		const bare = await renderResumeHtml(
			{
				...RESUME,
				identity: {
					...RESUME.identity,
					location: '',
					website: '',
					websiteUrl: '',
					linkedin: '',
					linkedinUrl: '',
				},
			},
			{ draft: false, assetBase: '' },
		);
		expect(bare).not.toMatch(/<li>\s*<\/li>|<a [^>]*><\/a>/);
		expect(contactLines(bare)).toEqual([['ada@example.com']]); // no location line at all
	});

	it('the stylesheet has no rule under the header, and big headings over a thick black rule', () => {
		const css = readFileSync(
			new URL('../../resume/assets/resume.css', import.meta.url),
			'utf8',
		).replace(/\/\*[\s\S]*?\*\//g, '');
		const rule = (sel: string, from = 0) => {
			const at = css.indexOf(`${sel} {`, from);
			return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
		};
		expect(rule('.resume-header')).not.toContain('border');
		const print = css.indexOf('@media print');
		const title = rule('.resume-section-title', print);
		expect(title).toContain('font-size: 13pt');
		expect(rule('.resume-section-title')).toContain(
			'border-bottom: 2.5px solid var(--resume-doc-accent, #000)',
		);
		expect(title).toMatch(/margin-bottom: 0\.65rem/);
		expect(rule('.resume-name')).toContain('text-transform: uppercase');
		expect(css).not.toContain('::after');
	});

	it('prints the phone number on the location line when there is one, and nothing when not', async () => {
		const html = await renderResumeHtml(
			{ ...RESUME, identity: { ...RESUME.identity, phone: '+1 512 555 0100' } },
			{ draft: false, assetBase: '' },
		);
		expect(contactLines(html)[0]).toEqual(['Austin, TX', '+1 512 555 0100']);
		const none = await renderResumeHtml(RESUME, { draft: false, assetBase: '' });
		expect(none).not.toContain('<li></li>');
	});

	it('renders name, headline, company location, role period and bullets in order', async () => {
		const html = await renderResumeHtml(RESUME, { draft: false, assetBase: '/api/resume-assets/' });
		const at = (s: string) => {
			const i = html.indexOf(s);
			expect(i, s).toBeGreaterThan(-1);
			return i;
		};
		const order = [
			'Ada Example',
			'Platform Engineer',
			'Builds reliable things.',
			'Acme',
			'Remote',
			'Engineer</h4>',
			'2020 - 2024',
			'First bullet',
			'Second bullet',
			'TypeScript · Go',
			'State U',
		].map(at);
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
	});

	it('prints the headline under the name, and no empty line without one', async () => {
		const html = await renderResumeHtml(RESUME, { draft: false, assetBase: '' });
		expect(html).toContain(
			'<h1 class="resume-name">Ada Example</h1><p class="resume-title">Platform Engineer</p>',
		);
		const none = await renderResumeHtml(
			{ ...RESUME, identity: { ...RESUME.identity, title: ' ' } },
			{ draft: false, assetBase: '' },
		);
		expect(none).not.toContain('resume-title');
	});

	it('an accent sets the document color variable; none leaves it out', async () => {
		const opts = { draft: false, assetBase: '' };
		const html = await renderResumeHtml({ ...RESUME, accent: '#7a005d' }, opts);
		expect(html).toContain(
			'<article class="resume-document" lang="en" style="--resume-doc-accent:#7a005d">',
		);
		expect(await renderResumeHtml(RESUME, opts)).not.toContain('--resume-doc-accent');
	});

	it('the stylesheets use the document color for exactly the rules, title, icons and hiring line', () => {
		const sheet = (name: string) =>
			readFileSync(new URL(`../../resume/assets/${name}`, import.meta.url), 'utf8').replace(
				/\/\*[\s\S]*?\*\//g,
				'',
			);
		const uses = [sheet('resume.css'), sheet('cover.css')].flatMap((css) =>
			[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
				[...(m[2] ?? '').matchAll(/([\w-]+):[^;]*var\(--resume-doc-accent,/g)].map(
					(d) => `${(m[1] ?? '').trim()} ${d[1]}`,
				),
			),
		);
		expect(uses.sort()).toEqual([
			'.cover-letter .cover-to color',
			'.resume-icon color',
			'.resume-section-title border-bottom',
			'.resume-title color',
		]);
	});

	it('a draft has the watermark; an approved one does not', async () => {
		const opts = { assetBase: '/api/resume-assets/' };
		expect(await renderResumeHtml(RESUME, { ...opts, draft: true })).toContain('resume-draft-mark');
		expect(await renderResumeHtml(RESUME, { ...opts, draft: false })).not.toContain(
			'resume-draft-mark',
		);
	});
});

async function setup(summary: TailoredResume['summary'] = null) {
	const db = tempDb();
	for (const f of fixture('acme-base.json').facts as Record<string, unknown>[]) {
		db.insert(profileFact)
			.values({ base: false, source: 'manual', createdAt: 1, updatedAt: 1, ...f } as never)
			.run();
	}
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const get = (path: string) => app.request(path, { headers: { cookie } });
	const post = (path: string) =>
		app.request(path, {
			method: 'POST',
			headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
			body: '{}',
		});
	const patch = (path: string, body: unknown) =>
		app.request(path, {
			method: 'PATCH',
			headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
	const jobId = createJob(db, { company: 'Globex', title: 'Eng', description: 'd' }, NOW).id;
	const base = buildBase(db);
	if (!base) throw new Error('no base');
	const content: TailoredResume = {
		headline: 'Platform Engineer',
		summary,
		roles: [],
		skillGroups: [],
	};
	const row = saveVersion(db, jobId, 'resume', content, 'edit', { now: NOW });
	return { db, get, post, patch, row, app, jobId };
}

describe('print and asset routes', () => {
	it('the print route returns text/html with no external URLs', async () => {
		const { get, row } = await setup();
		const res = await get(`/api/versions/${row.id}/print`);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/html');
		const html = await res.text();
		expect(html).toContain('resume-draft-mark');
		expect(html).toContain('/api/resume-assets/resume.css');
		expect(html).not.toMatch(/(?:href|src)=["']https?:/i);
		expect((await get('/api/versions/9999/print')).status).toBe(404);
	});

	it('the print route shows contact links and the tailored bullets, loading nothing external', async () => {
		const { get, db, jobId } = await setup();
		db.insert(setting)
			.values({ key: 'contact', value: JSON.stringify(CONTACT), updatedAt: NOW })
			.run();
		const content: TailoredResume = {
			headline: 'Platform Engineer',
			summary: null,
			roles: [
				{
					roleFactId: 1,
					bullets: [
						{
							factId: 11,
							text: 'Cut AWS spend 30% across 12 services',
							replaces: null,
							swap: null,
						},
						{ factId: 14, text: 'Ran weekly architecture reviews', replaces: 12, swap: 'accepted' },
					],
				},
			],
			skillGroups: [],
		};
		const row = saveVersion(db, jobId, 'resume', content, 'edit', { now: NOW });
		const html = await (await get(`/api/versions/${row.id}/print`)).text();
		// Their own links are links; nothing is fetched from elsewhere.
		expect(html).toContain('<a href="https://example.com">example.com</a>');
		expect(html).toContain('<a href="https://www.linkedin.com/in/ada">in/ada</a>');
		expect(html).toContain('<a href="mailto:ada@example.com">');
		expect(html).not.toMatch(/<(?:link|script|img|iframe)\b[^>]*(?:href|src)=["']https?:/i);
		expect(html).not.toMatch(/url\(\s*["']?https?:/i);
		const at = (t: string) => html.indexOf(t);
		expect(at('Cut AWS spend 30% across 12 services')).toBeGreaterThan(-1);
		expect(at('Ran weekly architecture reviews')).toBeGreaterThan(at('Cut AWS spend 30%'));
		// The swap replaced bullet 12, and bullets left out of the version don't print.
		expect(html).not.toContain('Mentored 6 engineers');
		expect(html).not.toContain('Led the migration of 40 services');
	});

	it('an approved version prints without the watermark', async () => {
		const { get, row, db } = await setup();
		db.update(tailoredDocVersion)
			.set({ approvedAt: NOW })
			.where(eq(tailoredDocVersion.id, row.id))
			.run();
		const html = await (await get(`/api/versions/${row.id}/print`)).text();
		expect(html).not.toContain('resume-draft-mark');
	});

	it('an approved version prints what was approved, not later contact or profile edits (Copilot, PR #2)', async () => {
		const { get, post, row, db, jobId } = await setup();
		const setName = (name: string) =>
			db
				.insert(setting)
				.values({ key: 'contact', value: JSON.stringify({ ...CONTACT, name }), updatedAt: NOW })
				.onConflictDoUpdate({
					target: setting.key,
					set: { value: JSON.stringify({ ...CONTACT, name }) },
				})
				.run();
		setName('Ada Approved');
		expect((await post(`/api/versions/${row.id}/approve`)).status).toBe(200);
		setName('Bea Later');
		const approved = await (await get(`/api/versions/${row.id}/print`)).text();
		expect(approved).toContain('Ada Approved');
		expect(approved).not.toContain('Bea Later');
		// A draft still renders from the live profile.
		const draft = saveVersion(db, jobId, 'resume', row.content, 'edit', { now: NOW });
		expect(await (await get(`/api/versions/${draft.id}/print`)).text()).toContain('Bea Later');
	});

	it('an approved resume whose profile changed is refused, and Approve again makes a fresh version (Copilot, PR #2)', async () => {
		const { get, post, row, db, jobId } = await setup();
		expect((await post(`/api/versions/${row.id}/approve`)).status).toBe(200);
		const view = async (id: number) =>
			(await (await get(`/api/versions/${id}`)).json()) as VersionView;
		expect((await view(row.id)).profileChanged).toBe(false);
		// A contact edit other than the name isn't a claim: still fine.
		db.insert(setting)
			.values({
				key: 'contact',
				value: JSON.stringify({ ...readSettings(db).contact, phone: '+1 555 0100' }),
				updatedAt: NOW,
			})
			.run();
		expect((await view(row.id)).profileChanged).toBe(false);

		// Renaming a role is: the approved snapshot no longer matches the profile.
		db.update(profileFact).set({ title: 'Principal Engineer' }).where(eq(profileFact.id, 1)).run();
		expect((await view(row.id)).profileChanged).toBe(true);
		const pdf = await post(`/api/versions/${row.id}/pdf`);
		expect(pdf.status).toBe(409);
		expect(await pdf.json()).toEqual({ error: 'profile_changed' });
		expect(applyPackage(db, jobId, NOW)).toMatchObject({ ready: false, blocked: ['resume'] });
		const old = await (await get(`/api/versions/${row.id}/print`)).text();
		expect(old).toContain('Staff Engineer');
		expect(old).toContain('resume-draft-mark');

		const again = await post(`/api/versions/${row.id}/approve`);
		expect(again.status).toBe(200);
		const fresh = (await again.json()) as VersionView;
		expect(fresh.id).not.toBe(row.id);
		expect(fresh.approvedAt).toBe(NOW);
		expect(fresh.profileChanged).toBe(false);
		expect(await (await get(`/api/versions/${fresh.id}/print`)).text()).toContain(
			'Principal Engineer',
		);
		// The version that was approved before still shows what it showed then.
		expect(await (await get(`/api/versions/${row.id}/print`)).text()).toContain('Staff Engineer');
	});

	it('a name changed since approval (an accent added) asks for Approve again, for a resume and a cover letter', async () => {
		const { get, post, row, db, jobId } = await setup();
		const setName = (name: string) =>
			db
				.insert(setting)
				.values({ key: 'contact', value: JSON.stringify({ ...CONTACT, name }), updatedAt: NOW })
				.onConflictDoUpdate({
					target: setting.key,
					set: { value: JSON.stringify({ ...CONTACT, name }) },
				})
				.run();
		setName('Renee Ellis');
		const cover = saveVersion(
			db,
			jobId,
			'cover_letter',
			{ opening: 'Hello.', proofs: [], close: 'Thanks.' },
			'edit',
			{ now: NOW },
		);
		const view = async (id: number) =>
			(await (await get(`/api/versions/${id}`)).json()) as { id: number; profileChanged: boolean };
		for (const id of [row.id, cover.id]) {
			expect((await post(`/api/versions/${id}/approve`)).status).toBe(200);
			expect((await view(id)).profileChanged).toBe(false);
		}
		setName('Renée Ellis');
		for (const id of [row.id, cover.id]) {
			expect((await view(id)).profileChanged).toBe(true);
			const pdf = await post(`/api/versions/${id}/pdf`);
			expect(pdf.status).toBe(409);
			expect(await pdf.json()).toEqual({ error: 'profile_changed' });
			const fresh = (await (await post(`/api/versions/${id}/approve`)).json()) as {
				id: number;
				profileChanged: boolean;
			};
			expect(fresh.id).not.toBe(id);
			expect(fresh.profileChanged).toBe(false);
			expect(await (await get(`/api/versions/${fresh.id}/print`)).text()).toContain('Renée Ellis');
			// The old approval still shows the name it was approved with.
			expect(await (await get(`/api/versions/${id}/print`)).text()).toContain('Renee Ellis');
		}
	});

	it('switching the company color on after approval asks for Approve again, for a resume and a cover letter', async () => {
		const { get, post, patch, row, db, jobId } = await setup();
		db.update(company).set({ docColor: '#ffd400' }).run();
		const cover = saveVersion(
			db,
			jobId,
			'cover_letter',
			{ opening: 'Hello.', proofs: [], close: 'Thanks.' },
			'edit',
			{ now: NOW },
		);
		const view = async (id: number) =>
			(await (await get(`/api/versions/${id}`)).json()) as { id: number; profileChanged: boolean };
		for (const id of [row.id, cover.id]) {
			expect((await post(`/api/versions/${id}/approve`)).status).toBe(200);
			expect((await view(id)).profileChanged).toBe(false);
		}
		const docColor = { company: 'Globex', color: '#ffd400', on: false };
		expect(await (await get(`/api/jobs/${jobId}/resume`)).json()).toMatchObject({ docColor });
		const on = await patch(`/api/jobs/${jobId}`, { useCompanyColor: true });
		expect(await on.json()).toMatchObject({ useCompanyColor: true });
		const lit = { ...docColor, on: true };
		expect(await (await get(`/api/jobs/${jobId}/resume`)).json()).toMatchObject({ docColor: lit });
		expect(await (await get(`/api/jobs/${jobId}/cover`)).json()).toMatchObject({ docColor: lit });
		const accent = readableAccent('#ffd400');
		for (const id of [row.id, cover.id]) {
			expect((await view(id)).profileChanged).toBe(true);
			const fresh = (await (await post(`/api/versions/${id}/approve`)).json()) as {
				id: number;
				profileChanged: boolean;
			};
			expect(fresh.profileChanged).toBe(false);
			expect(await (await get(`/api/versions/${fresh.id}/print`)).text()).toContain(
				`--resume-doc-accent:${accent}`,
			);
			// The old approval still prints black.
			expect(await (await get(`/api/versions/${id}/print`)).text()).not.toContain(
				'--resume-doc-accent',
			);
		}
		// A new company color after approval is stale too.
		db.update(company).set({ docColor: '#7a005d' }).run();
		const latest = async (path: string) =>
			(
				(await (await get(`/api/jobs/${jobId}/${path}`)).json()) as {
					latest: { profileChanged: boolean };
				}
			).latest;
		expect((await latest('resume')).profileChanged).toBe(true);
		expect((await latest('cover')).profileChanged).toBe(true);
	});

	it('an approved cover letter keeps its name, company and date', async () => {
		const { get, post, db, jobId } = await setup();
		db.insert(setting)
			.values({
				key: 'contact',
				value: JSON.stringify({ ...CONTACT, name: 'Ada Approved' }),
				updatedAt: NOW,
			})
			.run();
		const cover = saveVersion(
			db,
			jobId,
			'cover_letter',
			{ opening: 'Hello.', proofs: [], close: 'Thanks.' },
			'edit',
			{ now: NOW },
		);
		expect((await post(`/api/versions/${cover.id}/approve`)).status).toBe(200);
		db.update(setting)
			.set({ value: JSON.stringify({ ...CONTACT, name: 'Bea Later' }) })
			.run();
		const html = await (await get(`/api/versions/${cover.id}/print`)).text();
		expect(html).toContain('Ada Approved');
		expect(html).toContain('Globex');
		expect(html).not.toContain('Bea Later');
	});

	it('an approved version whose cited fact was deleted prints as a draft (ruling R23)', async () => {
		const summary = {
			text: 'Platform engineer who builds reliable cloud services.',
			factIds: [41],
		};
		const { get, row, db } = await setup(summary);
		db.update(tailoredDocVersion)
			.set({ approvedAt: NOW })
			.where(eq(tailoredDocVersion.id, row.id))
			.run();
		const print = async () => (await get(`/api/versions/${row.id}/print`)).text();
		expect(await print()).not.toContain('resume-draft-mark');
		db.delete(profileFact).where(eq(profileFact.id, 41)).run();
		expect(await print()).toContain('resume-draft-mark');
	});

	it('assets serve css and fonts and refuse ../ paths', async () => {
		const { get } = await setup();
		const css = await get('/api/resume-assets/resume.css');
		expect(css.status).toBe(200);
		expect(css.headers.get('content-type')).toContain('text/css');
		const font = await get('/api/resume-assets/fonts/dm-sans-latin-wght-normal.woff2');
		expect(font.status).toBe(200);
		expect(font.headers.get('content-type')).toBe('font/woff2');
		for (const p of [
			'/api/resume-assets/../app.ts',
			'/api/resume-assets/%2e%2e/app.ts',
			'/api/resume-assets/..%2f..%2fapp.ts',
			'/api/resume-assets/fonts/../../../app.ts',
			'/api/resume-assets/nope.css',
		]) {
			expect((await get(p)).status, p).toBe(404);
		}
	});
});

const CONTACT: ContactDetails = {
	name: 'Ada Example',
	location: 'Austin, TX',
	email: 'ada@example.com',
	phone: '555-0100',
	website: 'example.com',
	websiteUrl: 'https://example.com',
	linkedin: 'in/ada',
	linkedinUrl: 'https://www.linkedin.com/in/ada',
};
const COVER = {
	contact: CONTACT,
	date: 'November 9, 2026',
	company: 'Brightline Health',
	paragraphs: ['Opening para.', 'Proof one. Proof two.', 'Closing para.'],
	draft: false,
	assetBase: '/api/resume-assets/',
};

describe('renderCoverHtml', () => {
	it('renders the letter in order, under the resume letterhead', async () => {
		const html = await renderCoverHtml(COVER);
		const order = [
			'Ada Example',
			'ada@example.com',
			'November 9, 2026',
			'Hiring team, Brightline Health',
			'Dear hiring team,',
			'Opening para.',
			'Proof one. Proof two.',
			'Closing para.',
			'Sincerely,',
		];
		const idx = order.map((s) => html.indexOf(s));
		expect(idx.every((i) => i > -1)).toBe(true);
		expect(idx).toEqual([...idx].sort((a, b) => a - b));
		expect(html.lastIndexOf('Ada Example')).toBeGreaterThan(html.indexOf('Closing para.'));
		// The same letterhead as the resume: name, then location and phone, then email and links.
		expect(html).toContain('<h1 class="resume-name">Ada Example</h1>');
		expect(contactLines(html)).toEqual([
			['Austin, TX', '555-0100'],
			['ada@example.com', 'example.com', 'in/ada'],
		]);
		expect(html).toContain('<title>Ada Example — Cover letter, Brightline Health</title>');
		expect(html).toContain('href="/api/resume-assets/cover.css"');
		expect(html).toContain('href="/api/resume-assets/resume.css"');
	});

	it('a website saved with no display text shows its address, shortened', async () => {
		const html = await renderCoverHtml({
			...COVER,
			contact: { ...CONTACT, website: '', websiteUrl: 'https://www.reneeellis.example/' },
		});
		expect(contactLines(html)[1]).toEqual(['ada@example.com', 'reneeellis.example', 'in/ada']);
	});

	it('skips an empty phone and an empty name', async () => {
		const html = await renderCoverHtml({ ...COVER, contact: { ...CONTACT, phone: undefined } });
		expect(contactLines(html)[0]).toEqual(['Austin, TX']);
		const bare = await renderCoverHtml({ ...COVER, contact: { ...CONTACT, name: '' } });
		expect(bare).not.toContain('resume-name');
		expect(bare).not.toContain('cover-signoff');
	});

	it('an empty company or name leaves no dangling comma or dash', async () => {
		const noCompany = await renderCoverHtml({ ...COVER, company: '  ' });
		expect(noCompany).toContain('<p class="cover-to">Hiring team</p>');
		expect(noCompany).toContain('<title>Ada Example — Cover letter</title>');
		const noName = await renderCoverHtml({ ...COVER, contact: { ...CONTACT, name: '' } });
		expect(noName).toContain('<title>Cover letter, Brightline Health</title>');
		const neither = await renderCoverHtml({
			...COVER,
			company: '',
			contact: { ...CONTACT, name: '' },
		});
		expect(neither).toContain('<title>Cover letter</title>');
	});

	it('an accent sets the document color variable; none leaves it out', async () => {
		expect(await renderCoverHtml({ ...COVER, accent: '#7a005d' })).toContain(
			'<article class="resume-document cover-letter" lang="en" style="--resume-doc-accent:#7a005d">',
		);
		expect(await renderCoverHtml(COVER)).not.toContain('--resume-doc-accent');
	});

	it('marks Draft only when draft', async () => {
		expect(await renderCoverHtml(COVER)).not.toContain('resume-draft-mark');
		expect(await renderCoverHtml({ ...COVER, draft: true })).toContain('resume-draft-mark');
	});

	it('escapes markup in a paragraph', async () => {
		const html = await renderCoverHtml({ ...COVER, paragraphs: ['<script>alert(1)</script>'] });
		expect(html).not.toContain('<script>');
		expect(html).toContain('&lt;script&gt;');
	});
});

describe('readResumeAsset', () => {
	it('refuses a symlink in the assets directory that points outside it', async () => {
		const root = mkdtempSync(join(tmpdir(), 'lfq-assets-'));
		try {
			const assets = join(root, 'assets');
			mkdirSync(join(assets, 'fonts'), { recursive: true });
			writeFileSync(join(assets, 'resume.css'), 'body{}');
			writeFileSync(join(root, 'secret.css'), 'secret');
			symlinkSync(join(root, 'secret.css'), join(assets, 'leak.css'));
			symlinkSync(join(root), join(assets, 'fonts', 'up'));
			symlinkSync(join(assets, 'resume.css'), join(assets, 'alias.css'));
			expect((await readResumeAsset('resume.css', assets))?.bytes.toString()).toBe('body{}');
			expect(await readResumeAsset('leak.css', assets)).toBeNull();
			expect(await readResumeAsset('fonts/up/secret.css', assets)).toBeNull();
			// A link that stays inside is fine.
			expect((await readResumeAsset('alias.css', assets))?.bytes.toString()).toBe('body{}');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('PDF assets', () => {
	it('two identical paragraphs both render, with no duplicate-key warning', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const html = await renderCoverHtml({ ...COVER, paragraphs: ['Same text.', 'Same text.'] });
		const keyWarnings = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
		errors.mockRestore();
		expect(html.match(/<p class="cover-paragraph">Same text\.<\/p>/g)).toHaveLength(2);
		expect(keyWarnings).toEqual([]);
	});

	it('each kind sends the stylesheets its print page loads, and the fonts', async () => {
		const names = async (kind: 'resume' | 'cover_letter') =>
			(await (DOC_KINDS[kind]?.pdf?.assets() ?? [])).map((f) => f.name);
		const cover = await names('cover_letter');
		expect(cover).toEqual(expect.arrayContaining(['resume.css', 'cover.css', 'fonts.css']));
		expect(cover.some((n) => n.endsWith('.woff2'))).toBe(true);
		const resume = await names('resume');
		expect(resume).toContain('resume.css');
		expect(resume).not.toContain('cover.css');
	});

	// The shell's screen min-height (100vh) fills a whole printed page, so with the body's margin a
	// one-page letter spilled onto a blank second page (verified through Gotenberg: 2 pages → 1).
	it('print styles drop the shell min-height so a short document stays one page', async () => {
		const css = new TextDecoder().decode(
			(await assetFiles(['resume.css'])).find((f) => f.name === 'resume.css')?.bytes,
		);
		const print = css.slice(css.indexOf('@media print'));
		expect(print).toMatch(/\.resume-shell\s*\{[^}]*min-height:\s*0/);
	});
});

describe('letterDate', () => {
	it('is the long date in the zone', () => {
		expect(letterDate(Date.UTC(2026, 10, 9, 12), 'America/New_York')).toBe('November 9, 2026');
		expect(letterDate(Date.UTC(2026, 10, 10, 2), 'America/New_York')).toBe('November 9, 2026');
	});
});
