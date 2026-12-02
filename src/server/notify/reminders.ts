import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { addDays, dateIn, todayIn, zonedIso } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { company, interview, job, pushSent } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import type { Deps } from '../http/context.js';
import { weekView } from '../routes/dol.js';
import { RetrySoon } from '../schedule/scheduler.js';
import { readSettings } from '../settings.js';
import { sendPush } from './ntfy.js';

type Due = { key: string; body: string };

const clockTime = (iso: string, timeZone: string) =>
	new Date(iso)
		.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
		.replace(/[  ]/g, ' ');

/**
 * The interview pushes due at `nowMs` that haven't gone out. The evening push covers the day before
 * only: once the interview's own day starts it is dropped, never sent saying "tomorrow". Keys use the start
 * instant (ms), so the same time written another way is the same push; a moved interview has a new
 * start, so new keys. Cancelled, untimed and started interviews get nothing.
 */
export function dueInterviewPushes(db: Db, nowMs: number): Due[] {
	const { notify, dol } = readSettings(db);
	if (!notify.interviews) return [];
	const tz = dol.timeZone;
	const rows = db
		.select({
			id: interview.id,
			startsAt: interview.startsAt,
			remindEvening: interview.remindEvening,
			remindMinutes: interview.remindMinutes,
			company: company.name,
		})
		.from(interview)
		.innerJoin(job, eq(interview.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(and(isNotNull(interview.startsAt), ne(interview.outcome, 'cancelled')))
		.all();
	const out: Due[] = [];
	const today = dateIn(new Date(nowMs).toISOString(), tz);
	for (const r of rows) {
		const startsAt = r.startsAt;
		const start = Date.parse(startsAt ?? '');
		if (!startsAt || Number.isNaN(start) || nowMs >= start) continue;
		const day = dateIn(startsAt, tz);
		const eveningAt = Date.parse(zonedIso(addDays(day, -1), notify.eveningTime, tz));
		if ((r.remindEvening ?? true) && nowMs >= eveningAt && today < day)
			out.push({
				key: `interview:${r.id}:evening:${start}`,
				body: `Interview tomorrow ${clockTime(startsAt, tz)} · ${r.company}`,
			});
		const minutes = r.remindMinutes ?? notify.leadMinutes;
		if (minutes > 0 && nowMs >= start - minutes * 60_000)
			out.push({
				key: `interview:${r.id}:lead:${minutes}:${start}`,
				body: `Interview at ${clockTime(startsAt, tz)} · ${r.company}`,
			});
	}
	if (out.length === 0) return out;
	const sent = new Set(
		db
			.select({ key: pushSent.key })
			.from(pushSent)
			.where(
				inArray(
					pushSent.key,
					out.map((d) => d.key),
				),
			)
			.all()
			.map((s) => s.key),
	);
	return out.filter((d) => !sent.has(d.key));
}

/** Sends the due interview pushes, recording each key only after ntfy accepted it. */
export async function runReminders(deps: Deps): Promise<{ sent: number } | { skipped: 1 }> {
	if (!readSettings(deps.db).notify.interviews) return { skipped: 1 };
	const now = (deps.now ?? Date.now)();
	let sent = 0;
	for (const push of dueInterviewPushes(deps.db, now)) {
		const res = await sendPush(deps, { body: push.body });
		if (!res.ok) {
			if (res.error === 'not_configured') return { skipped: 1 };
			throw new Error(res.error === 'rejected' ? 'ntfy rejected' : 'ntfy unreachable');
		}
		deps.db.insert(pushSent).values({ key: push.key, sentAt: now }).onConflictDoNothing().run();
		sent += 1;
	}
	return { sent };
}

/** Pushes once a week, when the count the Today ring shows is still short of `dol.required`. */
export async function runDolShortfall(deps: Deps): Promise<{ sent: number } | { skipped: 1 }> {
	if (!dolOn(deps.db)) return { skipped: 1 };
	const { notify, dol } = readSettings(deps.db);
	if (!notify.dolShortfall) return { skipped: 1 };
	const now = (deps.now ?? Date.now)();
	const week = weekView(deps.db, todayIn(dol.timeZone, new Date(now)), now);
	const n = dol.required - week.summary.count;
	if (n <= 0) return { sent: 0 };
	const key = `dol:${week.week.start}`;
	if (deps.db.select().from(pushSent).where(eq(pushSent.key, key)).get()) return { sent: 0 };
	const body =
		n === 1
			? 'DOL: 1 more activity needed this week'
			: `DOL: ${n} more activities needed this week`;
	const res = await sendPush(deps, { body });
	if (!res.ok) {
		if (res.error === 'not_configured') return { skipped: 1 };
		// Retry next minute: a failed send must not use up the week's push (ruling 15).
		throw new RetrySoon(res.error === 'rejected' ? 'ntfy rejected' : 'ntfy unreachable');
	}
	deps.db.insert(pushSent).values({ key, sentAt: now }).onConflictDoNothing().run();
	return { sent: 1 };
}
