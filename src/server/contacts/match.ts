import { eq, sql } from 'drizzle-orm';
import type { ContactDraft } from '../../shared/thread.js';
import type { Db } from '../db/client.js';
import { company, contact } from '../db/schema.js';
import { normalize } from '../jobs/paste.js';

/** The id of an existing company whose name equals `name` (trimmed, any case), or null. Never creates one. */
export function linkCompanyId(
	db: Pick<Db, 'select'>,
	name: string | null | undefined,
): number | null {
	const wanted = name?.trim().toLowerCase();
	if (!wanted) return null;
	return (
		db.select({ id: company.id }).from(company).where(sql`lower(${company.name}) = ${wanted}`).get()
			?.id ?? null
	);
}

const lower = (s: string | null | undefined): string => s?.trim().toLowerCase() ?? '';
const linkedinKey = (s: string | null | undefined): string =>
	lower(s)
		.replace(/^[a-z]+:\/\//, '')
		.replace(/^www\./, '')
		.replace(/[?#].*$/, '')
		.replace(/\/+$/, '');

/** True when `email` (lowercased) is the contact's email or one of its other addresses. */
export const hasEmail = (
	r: { email: string | null; otherEmails: string[] },
	email: string,
): boolean => lower(r.email) === email || r.otherEmails.some((e) => lower(e) === email);

/** The first contact with this address (its email or one of its other addresses), or null. */
export function contactByEmail(db: Pick<Db, 'select'>, email: string): number | null {
	const want = lower(email);
	if (!want) return null;
	return (
		db
			.select({ id: contact.id, email: contact.email, otherEmails: contact.otherEmails })
			.from(contact)
			.orderBy(contact.id)
			.all()
			.find((r) => hasEmail(r, want))?.id ?? null
	);
}

/**
 * The id of the existing contact a draft refers to, or null: by email (or other address), then LinkedIn URL,
 * then name + company (the contact's own text or its linked company's name). Never creates one.
 */
export function matchContact(db: Pick<Db, 'select'>, d: ContactDraft): number | null {
	const rows = db
		.select({
			id: contact.id,
			name: contact.name,
			email: contact.email,
			otherEmails: contact.otherEmails,
			linkedinUrl: contact.linkedinUrl,
			company: contact.company,
			linkedCompany: company.name,
		})
		.from(contact)
		.leftJoin(company, eq(contact.companyId, company.id))
		.orderBy(contact.id)
		.all();
	const email = lower(d.email);
	const byEmail = email && rows.find((r) => hasEmail(r, email));
	if (byEmail) return byEmail.id;
	const url = linkedinKey(d.linkedinUrl);
	const byUrl = url && rows.find((r) => linkedinKey(r.linkedinUrl) === url);
	if (byUrl) return byUrl.id;
	const name = normalize(d.name);
	const co = normalize(d.company ?? '');
	if (!name || !co) return null;
	return (
		rows.find(
			(r) =>
				normalize(r.name) === name &&
				[r.company, r.linkedCompany].some((c) => c && normalize(c) === co),
		)?.id ?? null
	);
}
