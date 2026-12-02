import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { RefusedOffer } from '../../shared/api.js';
import { addDays, dateIn, zonedIso } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { company, job, jobStatusEvent, status } from '../db/schema.js';

/**
 * Jobs moved from Offer to Withdrawn during the week: offers they turned down, which the weekly
 * certification asks about ("I refused a job offer"). A move that Undo put back doesn't count.
 */
export function refusedOffers(
	db: Pick<Db, 'select'>,
	week: { start: string; end: string },
	timeZone: string,
): RefusedOffer[] {
	const roles = db
		.select({ id: status.id, role: status.role })
		.from(status)
		.where(inArray(status.role, ['offer', 'withdrawn']))
		.all();
	const offer = roles.find((r) => r.role === 'offer')?.id;
	const withdrawn = roles.find((r) => r.role === 'withdrawn')?.id;
	if (offer === undefined || withdrawn === undefined) return [];
	const from = Date.parse(zonedIso(week.start, '00:00', timeZone));
	const to = Date.parse(zonedIso(addDays(week.end, 1), '00:00', timeZone));
	const events = db
		.select({
			jobId: jobStatusEvent.jobId,
			fromStatusId: jobStatusEvent.fromStatusId,
			toStatusId: jobStatusEvent.toStatusId,
			at: jobStatusEvent.at,
			reason: jobStatusEvent.reason,
			title: job.title,
			company: company.name,
		})
		.from(jobStatusEvent)
		.innerJoin(job, eq(job.id, jobStatusEvent.jobId))
		.innerJoin(company, eq(company.id, job.companyId))
		.where(and(gte(jobStatusEvent.at, from), lt(jobStatusEvent.at, to)))
		.orderBy(asc(jobStatusEvent.at), asc(jobStatusEvent.id))
		.all();
	return events
		.filter(
			(e, i) =>
				e.reason !== 'undo' &&
				e.fromStatusId === offer &&
				e.toStatusId === withdrawn &&
				!events
					.slice(i + 1)
					.some(
						(u) =>
							u.jobId === e.jobId &&
							u.reason === 'undo' &&
							u.fromStatusId === withdrawn &&
							u.toStatusId === offer,
					),
		)
		.map((e) => ({
			jobId: e.jobId,
			title: e.title,
			company: e.company,
			date: dateIn(new Date(e.at).toISOString(), timeZone),
		}));
}
