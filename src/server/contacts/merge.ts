import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { contact, draft, interaction, jobContact, mailMessage, task } from '../db/schema.js';

const blank = (v: string | null | undefined) => !v?.trim();

/**
 * Folds the duplicate contact `fromId` into `intoId` and deletes it, in one transaction. Its job
 * links move over (where both are on a job, the kept one's role stays), and so do its calls and
 * emails, tasks, mail and drafts. The kept contact's empty details are filled from the duplicate,
 * its other addresses are kept as other emails, and both sets of notes are kept. False when either
 * is missing.
 */
export function mergeContact(db: Db, fromId: number, intoId: number): boolean {
	return db.transaction((tx) => {
		const from = tx.select().from(contact).where(eq(contact.id, fromId)).get();
		const into = tx.select().from(contact).where(eq(contact.id, intoId)).get();
		if (!from || !into) return false;

		for (const link of tx.select().from(jobContact).where(eq(jobContact.contactId, fromId)).all()) {
			const mine = tx
				.select()
				.from(jobContact)
				.where(and(eq(jobContact.jobId, link.jobId), eq(jobContact.contactId, intoId)))
				.get();
			if (!mine)
				tx.insert(jobContact)
					.values({ ...link, contactId: intoId })
					.run();
			else if (mine.role === null && link.role !== null)
				tx.update(jobContact)
					.set({ role: link.role })
					.where(and(eq(jobContact.jobId, link.jobId), eq(jobContact.contactId, intoId)))
					.run();
		}
		for (const t of [interaction, task, mailMessage, draft])
			tx.update(t).set({ contactId: intoId }).where(eq(t.contactId, fromId)).run();

		const fill = <K extends 'title' | 'company' | 'phone' | 'linkedinUrl' | 'bookingUrl'>(k: K) =>
			blank(into[k]) && !blank(from[k]) ? { [k]: from[k] } : {};
		const email = blank(into.email) ? from.email : into.email;
		const seen = new Set([email?.trim().toLowerCase()]);
		const otherEmails = [into.email, ...into.otherEmails, from.email, ...from.otherEmails]
			.map((e) => e?.trim() ?? '')
			.filter((e) => {
				const k = e.toLowerCase();
				if (!e || seen.has(k)) return false;
				seen.add(k);
				return true;
			});
		const notes = [into.notes, from.notes]
			.map((n) => n?.trim() ?? '')
			.filter((n, i, all) => n && all.indexOf(n) === i)
			.join('\n\n');
		tx.update(contact)
			.set({
				...fill('title'),
				...fill('company'),
				...fill('phone'),
				...fill('linkedinUrl'),
				...fill('bookingUrl'),
				// The link follows the company text: taken with it, or when both name the same company.
				...(into.companyId === null &&
				from.companyId !== null &&
				(blank(into.company) ||
					into.company?.trim().toLowerCase() === from.company?.trim().toLowerCase())
					? { companyId: from.companyId }
					: {}),
				email,
				otherEmails,
				notes: notes || null,
			})
			.where(eq(contact.id, intoId))
			.run();
		tx.delete(contact).where(eq(contact.id, fromId)).run();
		return true;
	});
}
