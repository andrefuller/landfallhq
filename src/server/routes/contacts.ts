import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
	type ContactListItem,
	channelOfKind,
	contactInput,
	contactPatch,
	type DolRow,
	interactionInput,
	interactionPatch,
	jobContactBody,
} from '../../shared/api.js';
import { todayIn } from '../../shared/dates.js';
import { logoUrl } from '../companies/logo.js';
import { linkCompanyId } from '../contacts/match.js';
import { mergeContact } from '../contacts/merge.js';
import type { Db } from '../db/client.js';
import {
	auditLog,
	company,
	contact,
	dolActivity,
	interaction,
	job,
	jobContact,
	status,
	task,
} from '../db/schema.js';
import { recordDol } from '../dol/record.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { readSettings } from '../settings.js';

const WS5_METHOD = {
	call: 'Phone',
	email: 'Email',
	meeting: 'In person',
	// A message could be any channel: they pick the method when they log it.
	message: '',
} as const;

/** A contact's jobs, oldest first. */
const jobsOfContact = (db: Db, contactId: number) =>
	db
		.select({ id: job.id, title: job.title, company: company.name, role: jobContact.role })
		.from(jobContact)
		.innerJoin(job, eq(jobContact.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(jobContact.contactId, contactId))
		.orderBy(job.id)
		.all();

const logoOfCompany = (db: Db, companyId: number | null) => {
	if (companyId === null) return null;
	const c = db.select().from(company).where(eq(company.id, companyId)).get();
	return c ? logoUrl(c.id, c.logoStoredName, c.logoUpdatedAt) : null;
};

/** Other addresses without blanks, repeats (any case) or the main address. */
const otherEmailsOf = (list: string[], main: string | null | undefined) => {
	const seen = new Set([(main ?? '').trim().toLowerCase()]);
	return list.filter((e) => {
		const key = e.trim().toLowerCase();
		if (!key || seen.has(key)) return false;
		seen.add(key);
		return true;
	});
};

const newestFirst = [desc(interaction.date), desc(interaction.id)];

export function contactsRoutes({ db }: Deps) {
	const app = new Hono<AppEnv>();

	app.get('/', (c) => {
		const last = new Map(
			db
				.select({ id: interaction.contactId, last: max(interaction.date) })
				.from(interaction)
				.groupBy(interaction.contactId)
				.all()
				.map((r) => [r.id, r.last]),
		);
		// Every contact's jobs in one query, grouped here (GET /:id keeps jobsOfContact). `closed`:
		// the job is in an end status, so the list can hide people only on closed jobs.
		const jobsBy = new Map<number, ContactListItem['jobs']>();
		for (const { contactId, ...link } of db
			.select({
				contactId: jobContact.contactId,
				id: job.id,
				title: job.title,
				company: company.name,
				role: jobContact.role,
				closed: status.isEnd,
			})
			.from(jobContact)
			.innerJoin(job, eq(jobContact.jobId, job.id))
			.innerJoin(company, eq(job.companyId, company.id))
			.innerJoin(status, eq(job.statusId, status.id))
			// Oldest job first, as GET /:id lists them.
			.orderBy(job.id)
			.all()) {
			const list = jobsBy.get(contactId);
			if (list) list.push(link);
			else jobsBy.set(contactId, [link]);
		}
		// Only the companies the contacts link to, in the same query.
		const contacts = db
			.select({
				contact,
				logo: {
					id: company.id,
					storedName: company.logoStoredName,
					logoUpdatedAt: company.logoUpdatedAt,
				},
			})
			.from(contact)
			.leftJoin(company, eq(contact.companyId, company.id))
			.orderBy(contact.name)
			.all()
			.map(({ contact: r, logo }) => ({
				...r,
				logoUrl: logo ? logoUrl(logo.id, logo.storedName, logo.logoUpdatedAt) : null,
				jobs: jobsBy.get(r.id) ?? [],
				lastInteractionDate: last.get(r.id) ?? null,
			}));
		return c.json({ contacts });
	});

	app.post('/', async (c) => {
		const body = contactInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const d = body.data;
		const created = db
			.insert(contact)
			.values({
				name: d.name,
				title: d.title ?? null,
				company: d.company ?? null,
				companyId: linkCompanyId(db, d.company),
				email: d.email ?? null,
				otherEmails: otherEmailsOf(d.otherEmails ?? [], d.email),
				phone: d.phone ?? null,
				linkedinUrl: d.linkedinUrl ?? null,
				bookingUrl: d.bookingUrl ?? null,
				notes: d.notes ?? null,
				createdAt: Date.now(),
			})
			.returning()
			.get();
		return c.json({ ...created, logoUrl: logoOfCompany(db, created.companyId) }, 201);
	});

	app.get('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const found =
			id === null ? undefined : db.select().from(contact).where(eq(contact.id, id)).get();
		if (id === null || !found) return c.json(notFound, 404);
		return c.json({
			...found,
			logoUrl: logoOfCompany(db, found.companyId),
			interactions: db
				.select()
				.from(interaction)
				.where(eq(interaction.contactId, id))
				.orderBy(...newestFirst)
				.all(),
			tasks: db
				.select()
				.from(task)
				.where(eq(task.contactId, id))
				.orderBy(task.createdAt, task.id)
				.all(),
			jobs: jobsOfContact(db, id),
		});
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = contactPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const current =
			id === null ? undefined : db.select().from(contact).where(eq(contact.id, id)).get();
		if (id === null || !current) return c.json(notFound, 404);
		if (Object.keys(body.data).length === 0)
			return c.json({ ...current, logoUrl: logoOfCompany(db, current.companyId) });
		const d = body.data;
		const set = {
			...d,
			...('company' in d ? { companyId: linkCompanyId(db, d.company) } : {}),
			// A new main address that was also an other one isn't kept twice.
			...('email' in d || d.otherEmails
				? {
						otherEmails: otherEmailsOf(
							d.otherEmails ?? current.otherEmails,
							'email' in d ? d.email : current.email,
						),
					}
				: {}),
		};
		const updated = db.update(contact).set(set).where(eq(contact.id, id)).returning().get();
		return c.json({ ...updated, logoUrl: logoOfCompany(db, updated.companyId) });
	});

	// Duplicates: everything on this contact moves to `into`, then this one is deleted.
	app.post('/:id/merge', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = z
			.object({ into: z.number().int().positive() })
			.strict()
			.safeParse(await c.req.json().catch(() => null));
		if (id === null || !body.success || body.data.into === id) return c.json(badRequest, 400);
		if (!mergeContact(db, id, body.data.into)) return c.json(notFound, 404);
		return c.json({ id: body.data.into });
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !db.select().from(contact).where(eq(contact.id, id)).get())
			return c.json(notFound, 404);
		// FKs null out interaction/task links and cascade job_contact; DOL rows keep their WS5 text.
		db.delete(contact).where(eq(contact.id, id)).run();
		return c.body(null, 204);
	});

	return app;
}

/** PUT/DELETE /api/jobs/:jobId/contacts/:contactId, mounted beside the jobs routes. */
export function jobContactsRoutes({ db }: Deps) {
	const app = new Hono<AppEnv>();

	const refs = (jobId: number | null, contactId: number | null) =>
		jobId !== null &&
		contactId !== null &&
		!!db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get() &&
		!!db.select({ id: contact.id }).from(contact).where(eq(contact.id, contactId)).get();

	app.put('/:jobId/contacts/:contactId', async (c) => {
		const jobId = idOf(c.req.param('jobId'));
		const contactId = idOf(c.req.param('contactId'));
		const body = jobContactBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		if (jobId === null || contactId === null || !refs(jobId, contactId))
			return c.json(notFound, 404);
		const values = { jobId, contactId, role: body.data.role };
		const target = [jobContact.jobId, jobContact.contactId];
		const row = body.data.keepRole
			? (db.insert(jobContact).values(values).onConflictDoNothing({ target }).returning().get() ??
				db
					.select()
					.from(jobContact)
					.where(and(eq(jobContact.jobId, jobId), eq(jobContact.contactId, contactId)))
					.get())
			: db
					.insert(jobContact)
					.values(values)
					.onConflictDoUpdate({ target, set: { role: body.data.role } })
					.returning()
					.get();
		return c.json(row);
	});

	app.delete('/:jobId/contacts/:contactId', (c) => {
		const jobId = idOf(c.req.param('jobId'));
		const contactId = idOf(c.req.param('contactId'));
		if (jobId === null || contactId === null) return c.json(notFound, 404);
		db.delete(jobContact)
			.where(and(eq(jobContact.jobId, jobId), eq(jobContact.contactId, contactId)))
			.run();
		return c.body(null, 204);
	});

	return app;
}

export function interactionsRoutes({ db, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/', (c) => {
		const jobId = c.req.query('jobId');
		const contactId = c.req.query('contactId');
		const jid = jobId === undefined ? undefined : idOf(jobId);
		const cid = contactId === undefined ? undefined : idOf(contactId);
		if (jid === null || cid === null) return c.json(badRequest, 400);
		if (jid !== undefined && !db.select().from(job).where(eq(job.id, jid)).get())
			return c.json(badRequest, 400);
		if (cid !== undefined && !db.select().from(contact).where(eq(contact.id, cid)).get())
			return c.json(badRequest, 400);
		const rows = db
			.select()
			.from(interaction)
			.where(
				and(
					jid === undefined ? undefined : eq(interaction.jobId, jid),
					cid === undefined ? undefined : eq(interaction.contactId, cid),
				),
			)
			.orderBy(...newestFirst)
			.all();
		return c.json({ interactions: rows });
	});

	// Delete one activity entry, written to the audit log with everything it said (it can't be
	// undone). One a DOL row was logged from is refused: that row is the record of what was
	// certified, and would point at nothing.
	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const row =
			id === null ? undefined : db.select().from(interaction).where(eq(interaction.id, id)).get();
		if (id === null || !row) return c.json(notFound, 404);
		const logged = db
			.select({ id: dolActivity.id })
			.from(dolActivity)
			.where(and(eq(dolActivity.origin, 'interaction'), eq(dolActivity.originId, id)))
			.get();
		if (logged) return c.json({ error: 'dol_logged' }, 409);
		const at = clock();
		db.transaction((tx) => {
			tx.delete(interaction).where(eq(interaction.id, id)).run();
			tx.insert(auditLog)
				.values({
					at,
					actor: 'user',
					action: 'activity.delete',
					detail: JSON.stringify({
						interactionId: row.id,
						jobId: row.jobId,
						contactId: row.contactId,
						kind: row.kind,
						channel: row.channel,
						direction: row.direction,
						date: row.date,
						summary: row.summary,
						nextSteps: row.nextSteps,
						gmailMessageId: row.gmailMessageId,
					}),
				})
				.run();
		});
		return c.body(null, 204);
	});

	// Change who or which job an entry is about, keeping its id, date and text. One a DOL row was
	// made from is refused: that row holds the employer and person it was logged with.
	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = interactionPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const row =
			id === null ? undefined : db.select().from(interaction).where(eq(interaction.id, id)).get();
		if (id === null || !row) return c.json(notFound, 404);
		const contactId = body.data.contactId === undefined ? row.contactId : body.data.contactId;
		const jobId = body.data.jobId === undefined ? row.jobId : body.data.jobId;
		if (contactId === row.contactId && jobId === row.jobId) return c.json(row);
		if (contactId === null && jobId === null) return c.json(badRequest, 400);
		if (
			(contactId !== null &&
				!db.select({ id: contact.id }).from(contact).where(eq(contact.id, contactId)).get()) ||
			(jobId !== null && !db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get())
		)
			return c.json(badRequest, 400);
		const tied = db
			.select({ id: dolActivity.id })
			.from(dolActivity)
			.where(
				and(inArray(dolActivity.origin, ['interaction', 'email']), eq(dolActivity.originId, id)),
			)
			.get();
		if (tied) return c.json({ error: 'dol_tied' }, 409);
		const updated = db.transaction((tx) => {
			tx.insert(auditLog)
				.values({
					at: clock(),
					actor: 'user',
					action: 'activity.edit',
					detail: JSON.stringify({
						interactionId: id,
						from: { contactId: row.contactId, jobId: row.jobId },
						to: { contactId, jobId },
					}),
				})
				.run();
			// The job's last activity is left alone: the entry happened when it did.
			return tx
				.update(interaction)
				.set({ contactId, jobId })
				.where(eq(interaction.id, id))
				.returning()
				.get();
		});
		return c.json(updated);
	});

	app.post('/', async (c) => {
		const body = interactionInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const input = body.data;
		const at = clock();
		if (input.date > todayIn(readSettings(db).dol.timeZone, new Date(at)))
			return c.json(badRequest, 400);
		if (input.countsForDol && (input.kind === 'note' || (!input.jobId && !input.contactId)))
			return c.json(badRequest, 400);

		const linkedJob =
			input.jobId === undefined
				? undefined
				: db
						.select({ job, company: company.name })
						.from(job)
						.innerJoin(company, eq(job.companyId, company.id))
						.where(eq(job.id, input.jobId))
						.get();
		const linkedContact =
			input.contactId === undefined
				? undefined
				: db.select().from(contact).where(eq(contact.id, input.contactId)).get();
		if (
			(input.jobId !== undefined && !linkedJob) ||
			(input.contactId !== undefined && !linkedContact)
		)
			return c.json(badRequest, 400);

		const { created, dol } = db.transaction((tx) => {
			const created = tx
				.insert(interaction)
				.values({
					contactId: input.contactId ?? null,
					jobId: input.jobId ?? null,
					kind: input.kind,
					channel: input.channel ?? channelOfKind(input.kind),
					direction: input.direction ?? null,
					date: input.date,
					summary: input.summary,
					nextSteps: input.nextSteps || null,
					createdAt: at,
				})
				.returning()
				.get();
			if (input.jobId !== undefined)
				tx.update(job).set({ lastActivityAt: at }).where(eq(job.id, input.jobId)).run();
			let dol: DolRow | null = null;
			if (input.countsForDol && input.kind !== 'note') {
				dol = recordDol(
					tx,
					{
						type: 'employer_contact',
						state: 'logged',
						date: input.date,
						position: linkedJob?.job.title ?? '',
						employer: linkedJob?.company || linkedContact?.company || '',
						personNameTitle: linkedContact
							? linkedContact.name + (linkedContact.title ? `, ${linkedContact.title}` : '')
							: '',
						method: WS5_METHOD[input.kind],
						contactInfo: linkedContact
							? linkedContact.email || linkedContact.phone || linkedContact.linkedinUrl || ''
							: '',
						result: input.result ?? '',
						origin: 'interaction',
						originId: created.id,
						jobId: input.jobId,
					},
					at,
				);
			}
			return { created, dol };
		});
		return c.json(
			{
				interaction: created,
				dol,
				...(input.nextSteps ? { suggestedTask: { title: input.nextSteps } } : {}),
			},
			201,
		);
	});

	return app;
}
