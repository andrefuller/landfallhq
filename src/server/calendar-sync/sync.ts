import { and, eq, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { INTERVIEW_KIND_LABELS, MAX_CALENDAR_PUSH_FAILS } from '../../shared/api.js';
import { timeOf } from '../../shared/mail.js';
import {
	calendarAsk,
	calendarRemoval,
	company,
	contact,
	interview,
	job,
	jobContact,
	proposal,
	syncState,
} from '../db/schema.js';
import type { CalEvent, Calendar, EventInput } from '../google/calendar.js';
import { GoogleAuthError } from '../google/request.js';
import type { Deps } from '../http/context.js';
import { patchInterview } from '../interviews/create.js';
import { normalize } from '../jobs/paste.js';
import { appendJobNote } from '../jobs/repo.js';
import { openJobs, sameDomain, senderDomain, websiteDomain } from '../mail/prefilter.js';
import { readSettings } from '../settings.js';

/**
 * Interviews in Google Calendar, both ways (spec §10). One run:
 *
 * 1. Removals: deletes the app's own events whose interviews were deleted.
 * 2. Push: every interview changed in the app. One with no event first looks for an invite
 *    already in the calendar (±2 h, naming the company or with a contact on the job) and links
 *    it; otherwise it gets a new event. The app edits and deletes only events it created.
 * 3. Pull: events changed in Calendar since the last sync token (or, with no usable token, a
 *    window from 30 days back to 180 ahead). A deleted event cancels its interview (the round
 *    records when); a moved one moves it. When both sides changed, the later change wins and the
 *    job gets a note.
 *
 * Google is never called inside a transaction. Each step re-reads its row before writing, so a
 * failed call leaves the interview dirty for the next run, and an interview edited meanwhile
 * keeps its edit.
 */

export const CALENDAR_SYNC_KEY = 'calendar_sync_token';
/** The calendar id the stored links and token belong to. */
export const CALENDAR_ID_KEY = 'calendar_sync_calendar_id';
export type CalendarCounts = { pushed: number; pulled: number; linked: number; removed: number };

type Db = Deps['db'];
type Iv = typeof interview.$inferSelect;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN = 60_000;

const readIv = (db: Pick<Db, 'select'>, id: number) =>
	db.select().from(interview).where(eq(interview.id, id)).get();

/** "2026-11-12 14:00" in their time zone, for notes. */
function when(ms: number, timeZone: string): string {
	const p = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).formatToParts(new Date(ms));
	const v = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
	return `${v('year')}-${v('month')}-${v('day')} ${v('hour')}:${v('minute')}`;
}

/** An event's start and length; null for an all-day event or one without times. */
function eventTimes(ev: CalEvent): { start: number; durationMin: number } | null {
	if (!ev.start?.includes('T') || !ev.end?.includes('T')) return null;
	const start = Date.parse(ev.start);
	const end = Date.parse(ev.end);
	if (Number.isNaN(start) || Number.isNaN(end)) return null;
	// An interview is 15 to 480 minutes (the form's range); a longer or shorter event is clamped.
	const minutes = Math.round((end - start) / MIN);
	return { start, durationMin: Math.min(MAX_MIN, Math.max(MIN_MIN, minutes)) };
}

const MIN_MIN = 15;
const MAX_MIN = 480;
/** The job form's cap on notes: a note from the sync that would pass it is left out. */
const NOTES_MAX = 10_000;
const note = (tx: Parameters<typeof appendJobNote>[0], jobId: number, line: string, at: number) =>
	appendJobNote(tx, jobId, line, at, NOTES_MAX);

type Resolution =
	| { kind: 'same' }
	| { kind: 'take'; start: number; durationMin: number; note?: string }
	| { kind: 'keep'; note?: string };

/**
 * Whose time stands when the event and the interview disagree. "Changed" means since they last
 * agreed (`calendarSyncedAt`): for the app, a change of the time itself (`timeUpdatedAt`), never
 * an edit of notes, people or place (Ruling 27). Both changed: the later change wins, and the
 * note names the time it replaced (Review Focus 5).
 */
function resolve(iv: Iv, ev: CalEvent, timeZone: string): Resolution {
	const t = eventTimes(ev);
	if (!t || !iv.startsAt) return { kind: 'same' };
	const ivStart = Date.parse(iv.startsAt);
	const ivDur = iv.durationMin ?? 60;
	if (t.start === ivStart && t.durationMin === ivDur) return { kind: 'same' };
	const synced = iv.calendarSyncedAt ?? 0;
	const appChanged = iv.timeUpdatedAt > synced;
	// `ev.updated` is Google's clock and `synced` is this machine's: if this clock runs behind,
	// the app's own push can look like a Calendar change made after it. Harmless while the times
	// agree (no change at all); when they differ it may count as "both changed", and the note
	// then names both times, so nothing is lost.
	const calChanged = ev.updated > synced;
	if (appChanged && calChanged) {
		const eventWins = ev.updated > iv.timeUpdatedAt;
		const [kept, replaced] = eventWins ? [t.start, ivStart] : [ivStart, t.start];
		const note = `Calendar and landfallhq both changed this interview; kept ${when(kept, timeZone)}, replaced ${when(replaced, timeZone)}`;
		return eventWins ? { kind: 'take', ...t, note } : { kind: 'keep', note };
	}
	if (calChanged) return { kind: 'take', ...t };
	if (appChanged) return { kind: 'keep' };
	return { kind: 'same' };
}

function writeState(db: Pick<Db, 'insert'>, key: string, value: string, at: number) {
	db.insert(syncState)
		.values({ key, value, updatedAt: at })
		.onConflictDoUpdate({ target: syncState.key, set: { value, updatedAt: at } })
		.run();
}

/** Text as whole words: punctuation becomes a space, so "Interview:Acme" has the word "acme". */
const words = (s: string) => normalize(s.replace(/[^\p{L}\p{N}\s&]/gu, ' '));

/** What ties an invite to a job: its company's name and website domain, its contacts' addresses. */
type JobKeys = { name: string; domain: string; emails: Set<string> };

/**
 * Someone else's event, so it can be an invite: not one the app made, and organized by someone
 * else or with someone else on it. Your own "Prep: Acme interview" block never is (item 11).
 */
const othersEvent = (ev: CalEvent) => !ev.ourUid && (!ev.organizerSelf || ev.attendees.length > 0);
const peopleOn = (ev: CalEvent) =>
	[...(ev.organizerSelf ? [] : [ev.organizer ?? '']), ...ev.attendees]
		.map((a) => a.trim().toLowerCase())
		.filter(Boolean);
const byMail = (k: JobKeys, ev: CalEvent) =>
	othersEvent(ev) && peopleOn(ev).some((a) => k.emails.has(a));
/** Someone at the company's website domain, a contact or not. */
const byDomain = (k: JobKeys, ev: CalEvent) =>
	othersEvent(ev) && peopleOn(ev).some((a) => sameDomain(senderDomain(a), k.domain));
// A short name ("AI") would match too much; only 3+ characters, as whole words.
const byName = (k: JobKeys, ev: CalEvent) =>
	othersEvent(ev) &&
	k.name.length >= 3 &&
	` ${words(`${ev.summary} ${ev.description}`)} `.includes(` ${k.name} `);
/** The strongest tie first: a contact's address, then the company's domain, then its name. */
const TIES = [byMail, byDomain, byName];
const tiedTo = (k: JobKeys, ev: CalEvent) => TIES.some((t) => t(k, ev));

function jobKeys(db: Pick<Db, 'select'>, jobId: number): JobKeys {
	const co = db
		.select({ name: company.name, website: company.website })
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(job.id, jobId))
		.get();
	const emails = new Set(
		db
			.select({ email: contact.email, other: contact.otherEmails })
			.from(jobContact)
			.innerJoin(contact, eq(jobContact.contactId, contact.id))
			.where(eq(jobContact.jobId, jobId))
			.all()
			.flatMap((c) => [c.email ?? '', ...c.other])
			.map((e) => e.trim().toLowerCase())
			.filter(Boolean),
	);
	return { name: words(co?.name ?? ''), domain: websiteDomain(co?.website), emails };
}

/**
 * The calendar the links point into, as of the last sync. When the setting changes, every link
 * is dropped and the interviews are pushed again to the new calendar; nothing is cancelled and
 * the old calendar's events are left alone (Ruling 29).
 */
function switchCalendar(db: Db, calendarId: string, at: number) {
	db.transaction((tx) => {
		const last = tx.select().from(syncState).where(eq(syncState.key, CALENDAR_ID_KEY)).get()?.value;
		if (last === calendarId) return;
		if (last !== undefined) dropCalendarLinks(tx, at);
		writeState(tx, CALENDAR_ID_KEY, calendarId, at);
	});
}

/**
 * Forgets every interview's Calendar link, the removal queue and the sync token: nothing is
 * cancelled, and each upcoming pending interview is pushed again. Used when the calendar
 * (Ruling 29) or the Google account (Ruling 34) changes.
 */
export function dropCalendarLinks(tx: Pick<Db, 'select' | 'update' | 'delete'>, at: number) {
	tx.update(interview)
		.set({ calendarEventId: null, calendarOwned: false, calendarSyncedAt: null })
		.where(isNotNull(interview.calendarEventId))
		.run();
	for (const iv of tx
		.select({ id: interview.id, startsAt: interview.startsAt })
		.from(interview)
		.where(eq(interview.outcome, 'pending'))
		.all())
		if (Date.parse(iv.startsAt ?? '') > at)
			tx.update(interview)
				.set({ calendarDirty: true, calendarFailCount: 0 })
				.where(eq(interview.id, iv.id))
				.run();
	tx.delete(calendarRemoval).run();
	tx.delete(syncState).where(eq(syncState.key, CALENDAR_SYNC_KEY)).run();
}

export async function syncCalendar(deps: Deps, cal: Calendar): Promise<CalendarCounts> {
	const { db } = deps;
	const clock = () => (deps.now ?? Date.now)();
	const settings = readSettings(db);
	const calendarId = settings.google.calendarId;
	const tz = settings.dol.timeZone;
	const counts: CalendarCounts = { pushed: 0, pulled: 0, linked: 0, removed: 0 };

	/**
	 * Saves what a push did, if the interview still exists and is still linked as read. The dirty
	 * flag clears only when nobody edited it meanwhile (same `updatedAt`).
	 */
	function settle(iv: Iv, set: Partial<typeof interview.$inferInsert>): boolean {
		return db.transaction((tx) => {
			const cur = readIv(tx, iv.id);
			if (!cur) return false;
			tx.update(interview)
				.set({
					...set,
					calendarFailCount: 0,
					...(cur.updatedAt === iv.updatedAt ? { calendarDirty: false } : {}),
				})
				.where(eq(interview.id, iv.id))
				.run();
			return true;
		});
	}

	/** The event's time becomes the interview's, through the PATCH path (DOL row follows). */
	function takeEventTime(iv: Iv, r: { start: number; durationMin: number; note?: string }) {
		const at = clock();
		return db.transaction((tx) => {
			const cur = readIv(tx, iv.id);
			if (!cur || cur.updatedAt !== iv.updatedAt || cur.calendarEventId !== iv.calendarEventId)
				return false;
			patchInterview(
				tx,
				iv.id,
				{ startsAt: new Date(r.start).toISOString(), durationMin: r.durationMin },
				{ updatedAt: at, calendarSyncedAt: at, calendarDirty: false },
				tz,
				at,
			);
			if (r.note) note(tx, iv.jobId, r.note, at);
			return true;
		});
	}

	/**
	 * Deleted in Calendar: a pending interview still ahead is cancelled (history kept), and the
	 * round records when (shown under it). One already past is only unlinked: it happened. The
	 * job's notes are left alone.
	 */
	function cancelFromCalendar(iv: Iv): boolean {
		const at = clock();
		const unlink = { calendarEventId: null, calendarOwned: false, calendarDirty: false };
		return db.transaction((tx) => {
			const cur = readIv(tx, iv.id);
			if (!cur || cur.calendarEventId !== iv.calendarEventId) return false;
			if (cur.outcome !== 'pending' || Date.parse(cur.startsAt ?? '') <= at) {
				tx.update(interview).set(unlink).where(eq(interview.id, iv.id)).run();
				return false;
			}
			patchInterview(
				tx,
				iv.id,
				{ outcome: 'cancelled' },
				{ ...unlink, updatedAt: at, calendarSyncedAt: at, calendarRemovedAt: at },
				tz,
				at,
			);
			return true;
		});
	}

	function eventFor(iv: Iv): EventInput {
		const co = db
			.select({ name: company.name })
			.from(job)
			.innerJoin(company, eq(job.companyId, company.id))
			.where(eq(job.id, iv.jobId))
			.get();
		const start = Date.parse(iv.startsAt ?? '');
		const description = [
			iv.people ? `With ${iv.people}` : null,
			`${deps.config.publicOrigin}/pipeline?job=${iv.jobId}`,
		]
			.filter(Boolean)
			.join('\n');
		return {
			summary: `Interview: ${co?.name ?? ''} — ${INTERVIEW_KIND_LABELS[iv.kind]}`,
			description,
			start: new Date(start).toISOString(),
			end: new Date(start + (iv.durationMin ?? 60) * MIN).toISOString(),
			location: iv.location ?? '',
		};
	}

	/** An invite already in the calendar for this interview (spec §10, §11), or null. */
	async function findExisting(iv: Iv, start: number): Promise<CalEvent | null> {
		const found = await cal.list(calendarId, {
			timeMin: new Date(start - 2 * HOUR).toISOString(),
			timeMax: new Date(start + 2 * HOUR).toISOString(),
		});
		if (found === 'expired') return null;
		const keys = jobKeys(db, iv.jobId);
		const taken = new Set(
			db
				.select({ id: interview.calendarEventId })
				.from(interview)
				.all()
				.map((r) => r.id),
		);
		const open = (ev: CalEvent) =>
			ev.status !== 'cancelled' && !taken.has(ev.id) && (!ev.ourUid || ev.ourUid === iv.uid);
		const pool = found.events.filter(open);
		const ours = pool.find((ev) => ev.ourUid === iv.uid);
		if (ours) return ours;
		for (const tie of TIES) {
			const ev = pool.find((e) => tie(keys, e));
			if (ev) return ev;
		}
		return null;
	}

	async function push(iv: Iv | undefined) {
		if (!iv?.calendarDirty) return;
		const start = Date.parse(iv.startsAt ?? '');
		if (Number.isNaN(start)) {
			settle(iv, {});
			return;
		}
		const at = clock();

		if (!iv.calendarEventId) {
			// Only an upcoming round goes into the calendar.
			if (iv.outcome !== 'pending' || start <= at) {
				settle(iv, {});
				return;
			}
			const existing = await findExisting(iv, start);
			if (existing) {
				// Ours only if we made it; anyone else's is followed and never edited.
				const owned = existing.organizerSelf && existing.ourUid === iv.uid;
				if (
					settle(iv, { calendarEventId: existing.id, calendarOwned: owned, calendarSyncedAt: at })
				)
					counts.linked++;
				return;
			}
			const ev = await cal.insert(calendarId, { ...eventFor(iv), ourUid: iv.uid ?? undefined });
			if (settle(iv, { calendarEventId: ev.id, calendarOwned: true, calendarSyncedAt: clock() }))
				counts.pushed++;
			// Deleted while Google was answering: the new event goes too, next run.
			else
				db.insert(calendarRemoval)
					.values({ eventId: ev.id, createdAt: clock() })
					.onConflictDoNothing()
					.run();
			return;
		}

		if (!iv.calendarOwned) {
			// A recruiter's invite: a cancel unlinks it; any other change stays in the app.
			settle(iv, iv.outcome === 'cancelled' ? { calendarEventId: null, calendarOwned: false } : {});
			return;
		}

		if (iv.outcome === 'cancelled') {
			await cal.remove(calendarId, iv.calendarEventId);
			if (settle(iv, { calendarEventId: null, calendarOwned: false, calendarSyncedAt: clock() }))
				counts.removed++;
			return;
		}

		const ev = await cal.get(calendarId, iv.calendarEventId);
		if (!ev || ev.status === 'cancelled') {
			if (cancelFromCalendar(iv)) counts.pulled++;
			return;
		}
		const r = resolve(iv, ev, tz);
		if (r.kind === 'take') {
			// Calendar's time stands; the app's other changes (title, place, people) still go.
			const { start: _s, end: _e, ...rest } = eventFor(iv);
			await cal.patch(calendarId, iv.calendarEventId, rest);
			if (takeEventTime(iv, r)) counts.pulled++;
			return;
		}
		await cal.patch(calendarId, iv.calendarEventId, eventFor(iv));
		const done = clock();
		const saved = db.transaction((tx) => {
			if (!readIv(tx, iv.id)) return false;
			if (r.kind === 'keep' && r.note) note(tx, iv.jobId, r.note, done);
			return true;
		});
		if (saved && settle(iv, { calendarSyncedAt: done })) counts.pushed++;
	}

	/**
	 * A recruiter's invite for a round the app already put in Calendar: the round follows the invite
	 * (its time too) and the app's own event is queued for removal (item 10).
	 */
	function relink(iv: Iv, ev: CalEvent, t: { start: number; durationMin: number }): boolean {
		const at = clock();
		return db.transaction((tx) => {
			const cur = readIv(tx, iv.id);
			if (!cur?.calendarOwned || !cur.calendarEventId || cur.calendarEventId !== iv.calendarEventId)
				return false;
			patchInterview(
				tx,
				iv.id,
				{ startsAt: new Date(t.start).toISOString(), durationMin: t.durationMin },
				{
					calendarEventId: ev.id,
					calendarOwned: false,
					calendarDirty: false,
					calendarSyncedAt: at,
					updatedAt: at,
				},
				tz,
				at,
			);
			tx.insert(calendarRemoval)
				.values({ eventId: cur.calendarEventId, createdAt: at })
				.onConflictDoNothing()
				.run();
			return true;
		});
	}

	/** Each open job's keys, read once per pull. */
	let openKeys: { id: number; keys: JobKeys }[] | null = null;
	const near = (a: string | null | undefined, b: number, within = 2 * HOUR) =>
		Math.abs(Date.parse(a ?? '') - b) <= within;
	/**
	 * How far an invite may move a round the app put in Calendar. Tighter than `near`: an onsite
	 * sent as back-to-back invites (1pm, 2pm…) must not hand the 1pm round the 2pm time.
	 */
	const TAKE_OVER = 30 * 60_000;

	/**
	 * An upcoming invite from someone else that no round follows. One for a round the app put in
	 * Calendar itself replaces that event (item 10). Otherwise, when it is tied to exactly one open
	 * job (a contact's address, the company's domain, or its name), an email round on that job still
	 * waiting for a time takes the invite's time, or else you're asked "Add round on {date}?"
	 * (item 9). Nothing is added without your OK.
	 */
	function unlinkedInvite(ev: CalEvent) {
		const t = eventTimes(ev);
		const at = clock();
		if (!t || t.start <= at || !othersEvent(ev) || ev.selfStatus === 'declined') return;

		const mine = db
			.select()
			.from(interview)
			.where(
				and(
					eq(interview.outcome, 'pending'),
					eq(interview.calendarOwned, true),
					isNotNull(interview.calendarEventId),
				),
			)
			.all()
			.filter((iv) => near(iv.startsAt, t.start, TAKE_OVER) && Date.parse(iv.startsAt ?? '') > at)
			.sort(
				(a, b) =>
					Math.abs(Date.parse(a.startsAt ?? '') - t.start) -
					Math.abs(Date.parse(b.startsAt ?? '') - t.start),
			)
			.find((iv) => tiedTo(jobKeys(db, iv.jobId), ev));
		if (mine) {
			if (relink(mine, ev, t)) counts.linked++;
			return;
		}

		openKeys ??= openJobs(db).map((j) => ({ id: j.id, keys: jobKeys(db, j.id) }));
		let jobs: number[] = [];
		for (const tie of TIES) {
			jobs = (openKeys ?? []).filter((j) => tie(j.keys, ev)).map((j) => j.id);
			if (jobs.length > 0) break;
		}
		const jobId = jobs.length === 1 ? jobs[0] : undefined;
		if (jobId === undefined) return;
		const rounds = db
			.select({ startsAt: interview.startsAt })
			.from(interview)
			.where(and(eq(interview.jobId, jobId), ne(interview.outcome, 'cancelled')))
			.all();
		if (rounds.some((r) => near(r.startsAt, t.start))) return;
		const asked = db
			.select()
			.from(proposal)
			.where(
				and(eq(proposal.jobId, jobId), eq(proposal.kind, 'interview'), eq(proposal.state, 'open')),
			)
			.all();
		const timeIn = (p: (typeof asked)[number]) => timeOf(p.payload.startsAt as string | undefined);
		if (asked.some((p) => near(timeIn(p), t.start))) return;
		const startsAt = new Date(t.start).toISOString();
		const untimed = asked.find((p) => !timeIn(p));
		if (untimed) {
			db.update(proposal)
				.set({ payload: { ...untimed.payload, startsAt } })
				.where(and(eq(proposal.id, untimed.id), eq(proposal.state, 'open')))
				.run();
			return;
		}
		db.insert(calendarAsk)
			.values({
				kind: 'add_round',
				eventId: ev.id,
				jobId,
				title: ev.summary,
				startsAt,
				durationMin: t.durationMin,
				createdAt: at,
			})
			.onConflictDoNothing()
			.run();
	}

	/** You declined a recruiter's invite to an upcoming round: "Was Round n cancelled?" (item 12). */
	function askCancelled(iv: Iv, ev: CalEvent) {
		const at = clock();
		if (iv.outcome !== 'pending' || Date.parse(iv.startsAt ?? '') <= at) return;
		db.insert(calendarAsk)
			.values({
				kind: 'cancelled',
				eventId: ev.id,
				jobId: iv.jobId,
				interviewId: iv.id,
				title: ev.summary,
				startsAt: iv.startsAt ?? '',
				durationMin: iv.durationMin ?? 60,
				createdAt: at,
			})
			.onConflictDoNothing()
			.run();
	}

	async function pull() {
		const token = db
			.select()
			.from(syncState)
			.where(eq(syncState.key, CALENDAR_SYNC_KEY))
			.get()?.value;
		let res = token ? await cal.list(calendarId, { syncToken: token }) : 'expired';
		if (res === 'expired') {
			const now = clock();
			res = await cal.list(calendarId, {
				timeMin: new Date(now - 30 * DAY).toISOString(),
				timeMax: new Date(now + 180 * DAY).toISOString(),
				showDeleted: true,
			});
			if (res === 'expired') throw new Error('calendar listing expired without a sync token');
		}
		for (const ev of res.events) {
			// An event not linked to an interview is never changed; an invite may become a question.
			const iv = db.select().from(interview).where(eq(interview.calendarEventId, ev.id)).get();
			if (!iv) {
				if (ev.status !== 'cancelled') unlinkedInvite(ev);
				continue;
			}
			if (ev.status === 'cancelled') {
				if (cancelFromCalendar(iv)) counts.pulled++;
				continue;
			}
			if (iv.outcome === 'cancelled') continue;
			if (ev.selfStatus === 'declined' && !iv.calendarOwned) askCancelled(iv, ev);
			const r = resolve(iv, ev, tz);
			if (r.kind === 'take') {
				if (takeEventTime(iv, r)) counts.pulled++;
			} else if (r.kind === 'keep') {
				// The app's time stands: its own event gets it on the next push; an invite is left be.
				const at = clock();
				db.transaction((tx) => {
					const cur = readIv(tx, iv.id);
					if (!cur || cur.updatedAt !== iv.updatedAt) return;
					// Its own event is pushed next run, and that push notes the conflict: noting it here
					// too would add it twice. An invite is never pushed, so it is noted here.
					if (r.note && !iv.calendarOwned) note(tx, iv.jobId, r.note, at);
					tx.update(interview)
						.set(iv.calendarOwned ? { calendarDirty: true } : { calendarSyncedAt: at })
						.where(and(eq(interview.id, iv.id), eq(interview.updatedAt, iv.updatedAt)))
						.run();
				});
			}
		}
		if (res.nextSyncToken) writeState(db, CALENDAR_SYNC_KEY, res.nextSyncToken, clock());
	}

	/**
	 * One removal or push failing leaves its row queued or dirty and the run goes on; the run
	 * still fails at the end so the scheduler records it. Google refusing the account stops it.
	 */
	let failed = 0;
	async function each(what: string, step: () => Promise<void>, onFail?: () => void) {
		try {
			await step();
		} catch (e) {
			if (e instanceof GoogleAuthError) throw e;
			failed++;
			onFail?.();
			// A fixed message: the error could carry event or request data.
			console.error(`landfallhq: calendar ${what} failed`);
		}
	}

	switchCalendar(db, calendarId, clock());
	for (const r of db.select().from(calendarRemoval).all())
		await each('removal', async () => {
			await cal.remove(calendarId, r.eventId);
			db.delete(calendarRemoval).where(eq(calendarRemoval.eventId, r.eventId)).run();
			counts.removed++;
		});
	const dirty = db
		.select({ id: interview.id })
		.from(interview)
		.where(
			and(
				eq(interview.calendarDirty, true),
				lt(interview.calendarFailCount, MAX_CALENDAR_PUSH_FAILS),
			),
		)
		.all();
	for (const { id } of dirty) {
		const iv = readIv(db, id);
		await each(
			'push',
			() => push(iv),
			// Only when nobody edited it during the push: an edit resets the count and gets fresh tries.
			() =>
				iv &&
				db
					.update(interview)
					.set({ calendarFailCount: sql`${interview.calendarFailCount} + 1` })
					.where(and(eq(interview.id, id), eq(interview.updatedAt, iv.updatedAt)))
					.run(),
		);
	}
	await each('pull', pull);
	if (failed) throw new Error(`calendar sync: ${failed} change(s) not sent; retried next run`);
	return counts;
}
