import { asc, eq, sql } from 'drizzle-orm';
import type { OfferItem } from '../../shared/api.js';
import { logoUrl } from '../companies/logo.js';
import type { Db } from '../db/client.js';
import { company, job, offer, status } from '../db/schema.js';

/** Every offer (and the baseline) with its job, current ones first, then by answer-by date. */
export function listOfferItems(db: Db): OfferItem[] {
	return db
		.select({
			offer,
			jobId: job.id,
			title: job.title,
			companyId: company.id,
			company: company.name,
			logo: company.logoStoredName,
			logoUpdatedAt: company.logoUpdatedAt,
			statusLabel: status.label,
			past: status.isEnd,
		})
		.from(offer)
		.leftJoin(job, eq(offer.jobId, job.id))
		.leftJoin(company, eq(job.companyId, company.id))
		.leftJoin(status, eq(job.statusId, status.id))
		.orderBy(
			sql`coalesce(${status.isEnd}, 0)`,
			sql`${offer.answerBy} is null`,
			asc(offer.answerBy),
			asc(offer.id),
		)
		.all()
		.map((r) => ({
			...r.offer,
			job:
				r.jobId === null
					? null
					: {
							id: r.jobId,
							title: r.title ?? '',
							company: r.company ?? '',
							logoUrl: logoUrl(r.companyId ?? 0, r.logo, r.logoUpdatedAt),
							statusLabel: r.statusLabel ?? '',
							past: r.past ?? false,
						},
		}));
}
