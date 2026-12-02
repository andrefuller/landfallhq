import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { application, auditLog, company, dolActivity, job } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import { recordDol } from '../dol/record.js';
import { setStatus, statusByRole } from './repo.js';

/** Marking a job applied: shared by the Applied flow (POST /jobs/:id/applied) and an email's ask. */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The job's application, and whether it still counts as submitted. With DOL on, deleting its DOL
 * row says the application was a mistake: the job may then be applied for again, which logs a new
 * row. A missing row means that only if the user deleted it (an audit row `dol.delete` names this
 * application); one made while DOL was off never had a row and stays submitted. While DOL is off
 * the application alone makes it logged.
 */
export function applicationOf(db: Pick<Db, 'select'>, jobId: number) {
	const found = db.select().from(application).where(eq(application.jobId, jobId)).get();
	if (!found) return null;
	if (!dolOn(db)) return { ...found, logged: true };
	const row = db
		.select({ id: dolActivity.id })
		.from(dolActivity)
		.where(and(eq(dolActivity.origin, 'application'), eq(dolActivity.originId, found.id)))
		.get();
	if (row) return { ...found, logged: true };
	const deleted = db
		.select({ id: auditLog.id })
		.from(auditLog)
		.where(
			and(
				eq(auditLog.action, 'dol.delete'),
				sql`json_extract(${auditLog.detail}, '$.origin') = 'application'`,
				sql`json_extract(${auditLog.detail}, '$.originId') = ${found.id}`,
			),
		)
		.get();
	return { ...found, logged: deleted === undefined };
}

export type ApplicationValues = {
	date: string;
	method: string;
	contactInfo: string | null;
	resumeVersionId?: number | null;
	coverVersionId?: number | null;
	answersVersionId?: number | null;
	standardAnswers?: { label: string; text: string }[] | null;
};

/**
 * Writes the application (an earlier one whose DOL row was deleted is replaced, keeping its id),
 * moves the job to Applied and logs its DOL row. The caller owns the transaction and has checked
 * that no logged application exists. `replaced` says an earlier row was reused.
 */
export function recordApplication(tx: Tx, jobId: number, values: ApplicationValues, at: number) {
	const found = tx.select().from(job).where(eq(job.id, jobId)).get();
	if (!found) throw new Error('job vanished');
	const employer = tx.select().from(company).where(eq(company.id, found.companyId)).get();
	const prior = applicationOf(tx, jobId);
	const created = prior
		? tx.update(application).set(values).where(eq(application.id, prior.id)).returning().get()
		: tx
				.insert(application)
				.values({ jobId, ...values, createdAt: at })
				.returning()
				.get();
	if (!created) throw new Error('application vanished');
	setStatus(tx, jobId, statusByRole(tx, 'applied').id, 'applied', at);
	const dol = recordDol(
		tx,
		{
			type: 'employer_contact',
			state: 'logged',
			date: values.date,
			position: found.title,
			employer: employer?.name ?? '',
			personNameTitle: '',
			method: values.method,
			contactInfo: values.contactInfo ?? found.applyTarget ?? '',
			result: 'Waiting for response',
			origin: 'application',
			originId: created.id,
			jobId,
		},
		at,
	);
	return { created, dol, replaced: prior !== null };
}
