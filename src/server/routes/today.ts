import { and, asc, eq, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { Hono } from 'hono';
import type { TodayInterview, TodayResponse } from '../../shared/api.js';
import { addDays, dateIn, todayIn } from '../../shared/dates.js';
import { logoUrl } from '../companies/logo.js';
import { company, contact, interview, job, status, task, user } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import type { AppEnv, Deps } from '../http/context.js';
import { listJobs } from '../jobs/repo.js';
import { readSettings } from '../settings.js';
import { weekView } from './dol.js';
import { thankYouOf } from './interviews.js';

const QUIET_AFTER_DAYS = 7;
const WAITING_ROLES = new Set(['applied', 'screen']);

/**
 * Non-cancelled interviews that fall on each of `dates` in `timeZone`, by time: one read for all
 * the dates.
 */
function interviewsForDates(
	db: Deps['db'],
	timeZone: string,
	dates: string[],
	today: string,
): { byDate: TodayInterview[][]; past: TodayInterview[] } {
	// startsAt is an instant; whether it's on a date depends on the zone, so filter after reading.
	const rows = db
		.select({
			interview,
			title: job.title,
			company: company.name,
			companyId: company.id,
			logo: company.logoStoredName,
			logoUpdatedAt: company.logoUpdatedAt,
			closed: status.isEnd,
		})
		.from(interview)
		.innerJoin(job, eq(interview.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.innerJoin(status, eq(job.statusId, status.id))
		.where(and(isNotNull(interview.startsAt), ne(interview.outcome, 'cancelled')))
		.all()
		.sort(
			(a, b) => Date.parse(a.interview.startsAt ?? '') - Date.parse(b.interview.startsAt ?? ''),
		);
	const out = (r: (typeof rows)[number]): TodayInterview => ({
		...r.interview,
		// The API always sets these (interviewInput); the columns are nullable only in SQL.
		round: r.interview.round ?? 0,
		startsAt: r.interview.startsAt ?? '',
		durationMin: r.interview.durationMin ?? 0,
		// Where its thank-you is: "Earlier today" shows it once the round is over.
		thankYou: thankYouOf(db, r.interview.id),
		job: {
			title: r.title,
			company: r.company,
			logoUrl: logoUrl(r.companyId, r.logo, r.logoUpdatedAt),
		},
	});
	return {
		byDate: dates.map((date) =>
			rows.filter((r) => dateIn(r.interview.startsAt as string, timeZone) === date).map(out),
		),
		// Earlier days' rounds on open jobs with no outcome yet: "How did it go?".
		past: rows
			.filter(
				(r) =>
					!r.closed &&
					r.interview.outcome === 'pending' &&
					dateIn(r.interview.startsAt as string, timeZone) < today,
			)
			.map(out),
	};
}

/** Interviewing jobs still waiting on a reply: no round ahead (a round that has started counts as contact). */
function roundAhead(db: Deps['db'], at: number): Set<number> {
	const ids = new Set<number>();
	for (const iv of db
		.select({ jobId: interview.jobId, startsAt: interview.startsAt })
		.from(interview)
		.where(eq(interview.outcome, 'pending'))
		.all())
		if (Date.parse(iv.startsAt ?? '') > at) ids.add(iv.jobId);
	return ids;
}

/** GET /api/today: what's on today, in the DOL time zone (never the container's). */
export function todayRoutes({ db, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/', (c) => {
		const at = clock();
		const { dol, contact: me } = readSettings(db);
		const today = todayIn(dol.timeZone, new Date(at));
		const userId = c.get('userId');
		const username =
			userId === undefined
				? ''
				: (db.select({ username: user.username }).from(user).where(eq(user.id, userId)).get()
						?.username ?? '');

		const {
			byDate: [interviews = [], tomorrow = []],
			past: pastRounds,
		} = interviewsForDates(db, dol.timeZone, [today, addDays(today, 1)], today);

		const tasks = db
			.select({ task, title: job.title, name: contact.name })
			.from(task)
			.leftJoin(job, eq(task.jobId, job.id))
			.leftJoin(contact, eq(task.contactId, contact.id))
			.where(and(isNull(task.doneAt), isNotNull(task.dueDate), lte(task.dueDate, today)))
			.orderBy(asc(task.dueDate), asc(task.createdAt), asc(task.id))
			.all()
			.map((r) => ({
				...r.task,
				overdue: (r.task.dueDate ?? today) < today,
				job: r.title === null ? null : { title: r.title },
				contact: r.name === null ? null : { name: r.name },
			}));

		const week = dolOn(db) ? weekView(db, today, at) : null;
		const ahead = roundAhead(db, at);
		const quiet = listJobs(db, at).filter(
			(j) =>
				j.daysQuiet > QUIET_AFTER_DAYS &&
				((j.status.role !== null && WAITING_ROLES.has(j.status.role)) ||
					(j.status.role === 'interviewing' && !ahead.has(j.id))),
		);
		const withdrawn = db.select().from(status).where(eq(status.role, 'withdrawn')).get();

		const hasJobs = db.select({ id: job.id }).from(job).limit(1).get() !== undefined;

		return c.json({
			today,
			timeZone: dol.timeZone,
			greetingName: me.firstName || username,
			interviews,
			tomorrow,
			tasks,
			dol: week && {
				count: week.summary.count,
				required: dol.required,
				met: week.summary.met,
				sameDay: week.summary.sameDay,
				deadline: week.deadline,
				weekStart: week.week.start,
				weekEnd: week.week.end,
				earlier: week.earlier,
				run: week.run,
			},
			quiet,
			withdrawStatusId: withdrawn?.id ?? null,
			pastRounds,
			hasJobs,
		} satisfies TodayResponse);
	});

	return app;
}
