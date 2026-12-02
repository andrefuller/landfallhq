import { eq } from 'drizzle-orm';
import { todayIn } from '../../shared/dates.js';
import { pruneMatches, rescoreMatches } from '../alerts/matches.js';
import { readScan, runAuditScan } from '../audit/scan.js';
import { BoardsBusyError, checkBoards, MatchesPausedError } from '../boards/check.js';
import { syncCalendar } from '../calendar-sync/sync.js';
import { BackupBusyError, pruneBackups, runBackup } from '../data/backup.js';
import { scheduleState } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import { runFollowups, runThankYous } from '../drafts/followups.js';
import { google } from '../google/oauth.js';
import type { Deps } from '../http/context.js';
import { backfillAttachments } from '../mail/attachments.js';
import { checkMail } from '../mail/check.js';
import { runDolShortfall, runReminders } from '../notify/reminders.js';
import { readSettings } from '../settings.js';
import { JOB, type JobName } from './names.js';
import { dailyAfter, dailyAt, every, type Job, RetrySoon, weeklyAt } from './scheduler.js';

export { JOB, JOB_NAMES, type JobName } from './names.js';

type Clients = NonNullable<ReturnType<typeof google>>;

/** When a job's last finished run started, or null if it never ran. */
const lastRunOf = (deps: Deps, name: JobName): number | null =>
	deps.db.select().from(scheduleState).where(eq(scheduleState.job, name)).get()?.lastRunAt ?? null;

/** A job that needs Google: `{ skipped: 1 }`, without calling Google, while not connected. */
export function googleJob(
	deps: Deps,
	name: JobName,
	due: Job['due'],
	run: (g: Clients) => Promise<Record<string, number>>,
): Job {
	return {
		name,
		due,
		run: async (): Promise<Record<string, number>> => {
			const g = google(deps);
			return g ? run(g) : { skipped: 1 };
		},
	};
}

/** Every scheduled job, in the order a tick runs them. Tasks 4 onward add theirs here. */
export function registerJobs(deps: Deps): Job[] {
	const now = () => (deps.now ?? Date.now)();
	return [
		// Thank-yous right after the mail check, so a round gets one within a run of its end.
		googleJob(deps, JOB.mail, every(10 * 60_000), async (g) => ({
			...(await checkMail(deps, g.gmail)),
			...(await runThankYous(deps)),
			// Older mail's attachment names, a batch at a time, after the new mail is in.
			...(await backfillAttachments(deps.db, g.gmail, undefined, now())),
		})),
		{
			name: JOB.daily,
			due: dailyAt(() => readSettings(deps.db).google.dailyTime),
			run: async () => {
				const pruned = pruneMatches(deps.db, now());
				// Rows stored before M5 have no breakdown until they're scored again.
				return { ...pruned, ...rescoreMatches(deps.db) };
			},
		},
		googleJob(deps, JOB.calendar, every(10 * 60_000), (g) => syncCalendar(deps, g.calendar)),
		// Follow-ups: after the morning's mail check has finished, so a reply that came in is seen first.
		googleJob(
			deps,
			JOB.followups,
			dailyAfter(
				() => readSettings(deps.db).google.dailyTime,
				() => lastRunOf(deps, JOB.mail),
			),
			() => runFollowups(deps),
		),
		// The DOL audit back-scan (spec §9): only while one is requested, 20 messages a minute.
		googleJob(
			deps,
			JOB.audit,
			(last, now, tz) =>
				dolOn(deps.db) && readScan(deps.db)?.running === true && every(60_000)(last, now, tz),
			(g) => runAuditScan(deps, g.gmail),
		),
		// Interview pushes through ntfy: `{ skipped: 1 }` until it is configured.
		{ name: JOB.reminders, due: every(60_000), run: () => runReminders(deps) },
		// The weekly DOL shortfall push: `{ skipped: 1 }` until ntfy is configured.
		{
			name: JOB.dolShortfall,
			due: weeklyAt(
				() => readSettings(deps.db).notify.dolDay,
				() => readSettings(deps.db).notify.dolTime,
			),
			run: () => runDolShortfall(deps),
		},
		// The nightly online backup (spec M4b): `{ skipped: 1 }` without BACKUP_DIR. Also due on
		// start and whenever a day has passed, so a night the app was off is made up. Old nightly
		// files are pruned only after a successful backup. A failure waits for the next due time;
		// only a busy collision retries next minute.
		{
			name: JOB.backup,
			due: (last, at, tz) =>
				dailyAt(() => readSettings(deps.db).data.backupTime)(last, at, tz) ||
				last === null ||
				at - last > 24 * 3_600_000,
			run: async (): Promise<Record<string, number>> => {
				const dir = deps.config.backupDir;
				if (!dir) return { skipped: 1 };
				// Busy (a manual backup, here or in another process): try again next minute.
				const { bytes } = await runBackup(deps).catch((e: unknown) => {
					throw e instanceof BackupBusyError ? new RetrySoon(e.message) : e;
				});
				const { data, dol } = readSettings(deps.db);
				const pruned = pruneBackups(dir, todayIn(dol.timeZone, new Date(now())), data.keepDays);
				return { bytes, pruned: pruned.length };
			},
		},
		// The watched boards (spec §3): one board at a time; a board that fails counts in `failed`
		// and is retried the next day. A collision with Check now retries next minute. While new
		// matches are paused: `{ skipped: 1 }`.
		{
			name: JOB.boards,
			due: dailyAt(() => readSettings(deps.db).google.dailyTime),
			run: () =>
				checkBoards(deps).catch((e: unknown): Record<string, number> => {
					if (e instanceof MatchesPausedError) return { skipped: 1 };
					throw e instanceof BoardsBusyError ? new RetrySoon(e.message) : e;
				}),
		},
	];
}
