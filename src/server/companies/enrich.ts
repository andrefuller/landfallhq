import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import { company } from '../db/schema.js';
import { removeUpload, saveUpload } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import { pageText } from '../net/html.js';
import { safeFetch } from '../net/safe-fetch.js';
import { fetchLogo, logosDir, nextLogoStamp, resetDocColor } from './logo.js';

export const companyDetails = z.object({
	size: z.string().optional(),
	industry: z.string().optional(),
	description: z.string().max(300).optional(),
});

const SYSTEM = `You read a company's homepage text and report basic facts. Reply with only size (for example "50-200 employees"), industry, and description (at most 300 characters, plain words). Leave out anything the text does not state; never guess or invent. ${UNTRUSTED_RULE}`;

type Details = z.infer<typeof companyDetails>;
const DETAIL_FIELDS = ['size', 'industry', 'description'] as const;

/** Fetches the homepage, then stores the logo and the AI details. Never throws. */
export async function enrichCompany(deps: Deps, companyId: number): Promise<void> {
	const dir = logosDir(deps.config.databasePath);
	const saved: string[] = [];
	try {
		await enrich(deps, companyId, dir, saved);
	} catch {
		console.error('company enrichment failed');
	} finally {
		// Whatever this run saved but the row does not reference is an orphan.
		const kept = deps.db
			.select({ n: company.logoStoredName })
			.from(company)
			.where(eq(company.id, companyId))
			.get()?.n;
		for (const name of saved) if (name !== kept) removeUpload(dir, name);
	}
}

async function enrich(deps: Deps, companyId: number, dir: string, saved: string[]): Promise<void> {
	const { db } = deps;
	const start = db.select().from(company).where(eq(company.id, companyId)).get();
	if (!start?.website) return;
	const website = start.website;
	const fetcher = deps.fetch ?? safeFetch;
	// Fresh read and write in one synchronous step; a stale run (website changed since) writes nothing.
	const commit = (
		build: (fresh: NonNullable<typeof start>) => Partial<typeof company.$inferInsert>,
	) => {
		const fresh = db.select().from(company).where(eq(company.id, companyId)).get();
		if (!fresh || fresh.website !== website) return;
		const set = build(fresh);
		db.update(company).set(set).where(eq(company.id, companyId)).run();
		if (set.logoStoredName && fresh.logoStoredName && fresh.logoStoredName !== set.logoStoredName)
			removeUpload(dir, fresh.logoStoredName);
	};
	// A logo they supplied is their edit: never fetch candidates to replace it.
	const supplied = (row: NonNullable<typeof start>) => row.editedFields.includes('logo');

	const page = await fetcher(website, { accept: 'text/html' });
	if (!page.ok) return commit(() => ({ fetchError: 'fetch_failed' }));
	const html = new TextDecoder().decode(page.bytes);

	const logo = supplied(start) ? null : await fetchLogo(page.url, html, fetcher);
	const logoSet: Partial<typeof company.$inferInsert> = {};
	if (logo) {
		const stored = saveUpload(dir, logo.bytes);
		saved.push(stored);
		logoSet.logoStoredName = stored;
		logoSet.logoMime = logo.mime;
	}

	const ai = await runAi(deps, 'company_details', {
		system: SYSTEM,
		prompt: `Company: ${start.name}\n${untrusted('homepage', pageText(html))}`,
		schema: companyDetails,
	});

	commit((fresh) => {
		const now = (deps.now ?? Date.now)();
		// A logo supplied, removed or stored by another run while this one was fetching wins: the
		// fetched file is cleaned up as an orphan.
		const logoUnchanged = !supplied(fresh) && fresh.logoUpdatedAt === start.logoUpdatedAt;
		const set: Partial<typeof company.$inferInsert> = {
			...(logoUnchanged &&
				logoSet.logoStoredName && {
					...logoSet,
					...resetDocColor(fresh.editedFields),
					logoUpdatedAt: nextLogoStamp(fresh.logoUpdatedAt, now),
				}),
			fetchedAt: now,
		};
		if (ai.ok) {
			const data: Details = ai.data;
			for (const f of DETAIL_FIELDS) {
				const v = data[f];
				if (v !== undefined && !fresh.editedFields.includes(f)) set[f] = v;
			}
			set.fetchError = null;
		} else {
			set.fetchError = ai.error;
		}
		return set;
	});
}
