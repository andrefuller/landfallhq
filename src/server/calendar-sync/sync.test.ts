import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	calendarAsk,
	calendarRemoval,
	contact,
	dolActivity,
	interview,
	job,
	mailMessage,
	proposal,
	setting,
	syncState,
} from '../db/schema.js';
import type { CalEvent, Calendar, EventInput } from '../google/calendar.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import { createInterview, editInterview } from '../interviews/create.js';
import { DAY, draftDeps, NOW, ORIGIN, seedContact, seedJob } from '../test/drafts.js';
import { enableDol } from '../test/helpers.js';
import { CALENDAR_SYNC_KEY, syncCalendar } from './sync.js';

const TZ = 'America/New_York';
const HOUR = 3_600_000;
/** Thu 2026-11-12 2:00 PM in New York. */
const AT = '2026-11-12T19:00:00.000Z';
const iso = (ms: number) => new Date(ms).toISOString();

type Call = { op: string; id?: string; body?: unknown; q?: unknown; cal?: string };
const bodyOf = (c: Call | undefined) => (c?.body ?? {}) as EventInput;

/** An in-memory calendar. `changed` is what a sync-token listing returns. */
function fakeCalendar(clock: () => number) {
	const events = new Map<string, CalEvent>();
	const calls: Call[] = [];
	/** Which calendar each event is in; 'primary' unless set. */
	const calOf = new Map<string, string>();
	const inCal = (calId: string, eventId: string) => (calOf.get(eventId) ?? 'primary') === calId;
	const box = { expired: false, changed: [] as CalEvent[], events, calls, calOf };
	let n = 0;
	const apply = (ev: CalEvent, e: Partial<EventInput>) => {
		if (e.summary !== undefined) ev.summary = e.summary;
		if (e.description !== undefined) ev.description = e.description;
		if (e.start !== undefined) ev.start = e.start;
		if (e.end !== undefined) ev.end = e.end;
		if (e.ourUid !== undefined) ev.ourUid = e.ourUid;
		ev.updated = clock();
	};
	const cal = {
		async list(calId: string, q: { syncToken?: string; timeMin?: string; timeMax?: string }) {
			calls.push({ op: 'list', q, cal: calId });
			if (q.syncToken) {
				if (box.expired) return 'expired' as const;
				return { events: box.changed, nextSyncToken: 'tok-next' };
			}
			const lo = q.timeMin ? Date.parse(q.timeMin) : -Infinity;
			const hi = q.timeMax ? Date.parse(q.timeMax) : Infinity;
			const inWindow = [...events.values()].filter(
				(e) =>
					inCal(calId, e.id) &&
					e.start &&
					Date.parse(e.end ?? e.start) > lo &&
					Date.parse(e.start) < hi,
			);
			return { events: inWindow, nextSyncToken: 'tok-full' };
		},
		async get(calId: string, eventId: string) {
			calls.push({ op: 'get', id: eventId, cal: calId });
			return inCal(calId, eventId) ? (events.get(eventId) ?? null) : null;
		},
		async insert(calId: string, e: EventInput) {
			calls.push({ op: 'insert', body: e, cal: calId });
			n++;
			const ev: CalEvent = {
				id: `ev${n}`,
				status: 'confirmed',
				summary: '',
				description: '',
				updated: 0,
				organizerSelf: true,
				attendees: [],
			};
			apply(ev, e);
			events.set(ev.id, ev);
			calOf.set(ev.id, calId);
			return { ...ev };
		},
		async patch(_id: string, eventId: string, e: Partial<EventInput>) {
			calls.push({ op: 'patch', id: eventId, body: e });
			const ev = events.get(eventId);
			if (!ev) throw new Error('gone');
			apply(ev, e);
			return { ...ev };
		},
		async remove(_id: string, eventId: string) {
			calls.push({ op: 'remove', id: eventId });
			events.delete(eventId);
		},
	} satisfies Calendar;
	const ops = (op: string) => calls.filter((c) => c.op === op);
	return { cal, box, ops };
}

function setup(o: { company?: string } = {}) {
	const d = draftDeps();
	enableDol(d.db);
	let t = NOW;
	d.deps.now = () => t;
	const setNow = (v: number) => {
		t = v;
	};
	const fake = fakeCalendar(() => t);
	const j = seedJob(d.db, o.company ? { company: o.company } : {});
	const addInterview = (extra: { startsAt?: string; people?: string; location?: string } = {}) =>
		d.db.transaction((tx) =>
			createInterview(
				tx,
				j.id,
				{ kind: 'phone_screen', startsAt: AT, durationMin: 30, ...extra },
				t,
				TZ,
			),
		);
	const row = (id: number) => d.db.select().from(interview).where(eq(interview.id, id)).get();
	const notes = () => d.db.select().from(job).where(eq(job.id, j.id)).get()?.notes ?? '';
	/** What the PATCH route does to an interview, minus the HTTP. */
	const edit = (id: number, patch: Parameters<typeof editInterview>[2]) =>
		d.db.transaction((tx) => editInterview(tx, id, patch, TZ, t));
	const setCalendarId = (calendarId: string) =>
		d.db
			.update(setting)
			.set({
				value: JSON.stringify({ clientId: 'cid', fromAddress: 'renee@example.com', calendarId }),
			})
			.where(eq(setting.key, 'google'))
			.run();
	const sync = () => syncCalendar(d.deps, fake.cal);
	return { ...d, ...fake, j, addInterview, row, notes, edit, sync, setNow, setCalendarId };
}

describe('syncCalendar: push', () => {
	it('a new interview becomes one event with the exact title, time, link and private uid', async () => {
		const s = setup();
		const iv = s.addInterview({ people: 'Kim Lee', location: 'Zoom' });
		const r = await s.sync();
		expect(r).toMatchObject({ pushed: 1, linked: 0 });
		const [ins] = s.ops('insert');
		expect(s.ops('insert')).toHaveLength(1);
		const body = bodyOf(ins);
		expect(body.summary).toBe('Interview: Acme — Phone screen');
		expect(body.ourUid).toBe(iv.uid);
		expect(Date.parse(body.start)).toBe(Date.parse(AT));
		expect(Date.parse(body.end)).toBe(Date.parse(AT) + 30 * 60_000);
		expect(body.location).toBe('Zoom');
		expect(body.description).toContain('Kim Lee');
		expect(body.description).toContain(`${ORIGIN}/pipeline?job=${s.j.id}`);
		expect(body).not.toHaveProperty('attendees');
		const after = s.row(iv.id);
		expect(after).toMatchObject({
			calendarEventId: 'ev1',
			calendarOwned: true,
			calendarDirty: false,
		});
		expect(after?.calendarSyncedAt).toBe(NOW);
		// Nothing changed since: the next run pushes nothing.
		expect((await s.sync()).pushed).toBe(0);
		expect(s.ops('insert')).toHaveLength(1);
	});

	it("links a recruiter's invite naming the company instead of adding a second event, and never edits it", async () => {
		const s = setup();
		s.box.events.set('rec1', {
			id: 'rec1',
			status: 'confirmed',
			summary: 'ACME Inc. / Renée: intro call',
			description: '',
			start: '2026-11-12T14:00:00-05:00',
			end: '2026-11-12T14:30:00-05:00',
			updated: NOW - DAY,
			organizerSelf: false,
			attendees: ['recruiter@acme.com'],
		});
		const iv = s.addInterview();
		const r = await s.sync();
		expect(r).toMatchObject({ linked: 1, pushed: 0 });
		expect(s.ops('insert')).toHaveLength(0);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'rec1', calendarOwned: false });
		// A later time change in the app does not patch it.
		s.setNow(NOW + HOUR);
		s.edit(iv.id, { startsAt: '2026-11-12T20:00:00.000Z' });
		await s.sync();
		expect(s.ops('patch')).toHaveLength(0);
		expect(s.ops('insert')).toHaveLength(0);
		expect(s.row(iv.id)?.calendarDirty).toBe(false);
	});

	it('links by a contact address (otherEmails too) when the title does not name the company', async () => {
		const s = setup();
		const c = seedContact(s.db, s.j.id, { email: 'kim@acme.com' });
		s.db
			.update(contact)
			.set({ otherEmails: ['kim.lee@talent.example'] })
			.where(eq(contact.id, c.id))
			.run();
		s.box.events.set('rec2', {
			id: 'rec2',
			status: 'confirmed',
			summary: 'Chat',
			description: '',
			start: '2026-11-12T20:30:00Z',
			end: '2026-11-12T21:00:00Z',
			updated: NOW - DAY,
			organizerSelf: false,
			attendees: ['Kim.Lee@talent.example'],
		});
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)?.calendarEventId).toBe('rec2');
		expect(s.ops('insert')).toHaveLength(0);
	});

	it('does not link an event outside ±2 h or one naming another company', async () => {
		const s = setup();
		s.box.events.set('far', {
			id: 'far',
			status: 'confirmed',
			summary: 'Acme interview',
			description: '',
			start: iso(Date.parse(AT) + 3 * HOUR),
			end: iso(Date.parse(AT) + 4 * HOUR),
			updated: 0,
			organizerSelf: false,
			attendees: [],
		});
		s.box.events.set('other', {
			id: 'other',
			status: 'confirmed',
			summary: 'Globex interview',
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + HOUR),
			updated: 0,
			organizerSelf: false,
			attendees: [],
		});
		s.addInterview();
		await s.sync();
		expect(s.ops('insert')).toHaveLength(1);
	});

	it('a time change patches its own event; deleting the interview removes it', async () => {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		s.setNow(NOW + HOUR);
		s.edit(iv.id, { startsAt: '2026-11-13T15:00:00.000Z', durationMin: 45 });
		const r = await s.sync();
		expect(r.pushed).toBe(1);
		const [p] = s.ops('patch');
		expect(p?.id).toBe('ev1');
		expect(Date.parse(bodyOf(p).start)).toBe(Date.parse('2026-11-13T15:00:00Z'));
		expect(Date.parse(bodyOf(p).end)).toBe(Date.parse('2026-11-13T15:45:00Z'));
		// The DELETE route records the removal; the next sync deletes the event.
		s.db.insert(calendarRemoval).values({ eventId: 'ev1', createdAt: NOW }).run();
		s.db.delete(interview).where(eq(interview.id, iv.id)).run();
		const r2 = await s.sync();
		expect(r2.removed).toBe(1);
		expect(s.ops('remove').map((c) => c.id)).toEqual(['ev1']);
		expect(s.box.events.size).toBe(0);
		expect(s.db.select().from(calendarRemoval).all()).toEqual([]);
	});

	it('cancelling in the app removes its own event', async () => {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		s.edit(iv.id, { outcome: 'cancelled' });
		const r = await s.sync();
		expect(r.removed).toBe(1);
		expect(s.ops('remove').map((c) => c.id)).toEqual(['ev1']);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: null, calendarDirty: false });
	});

	it('a failed Google call leaves the interview dirty for the next run', async () => {
		const s = setup();
		const iv = s.addInterview();
		s.cal.insert = async () => {
			throw new Error('500');
		};
		await expect(s.sync()).rejects.toThrow();
		expect(s.row(iv.id)).toMatchObject({ calendarDirty: true, calendarEventId: null });
	});

	it('stops pushing a round after three failed runs; the fourth run succeeds', async () => {
		const s = setup();
		const iv = s.addInterview();
		s.cal.insert = async () => {
			throw new GoogleHttpError(500);
		};
		for (let i = 1; i <= 3; i++) {
			await expect(s.sync()).rejects.toThrow();
			expect(s.row(iv.id)?.calendarFailCount).toBe(i);
		}
		const before = s.ops('insert').length;
		await expect(s.sync()).resolves.toBeDefined();
		expect(s.ops('insert')).toHaveLength(before);
		expect(s.row(iv.id)).toMatchObject({ calendarDirty: true, calendarFailCount: 3 });
	});

	it('editing a stuck round resets the count and it is pushed again', async () => {
		const s = setup();
		const iv = s.addInterview();
		const insert = s.cal.insert;
		s.cal.insert = async () => {
			throw new GoogleHttpError(500);
		};
		for (let i = 0; i < 3; i++) await expect(s.sync()).rejects.toThrow();
		s.cal.insert = insert;
		s.edit(iv.id, { startsAt: '2026-11-13T19:00:00.000Z' });
		expect(s.row(iv.id)?.calendarFailCount).toBe(0);
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'ev1', calendarDirty: false });
	});

	it('a push that fails after an edit made during it spends no try', async () => {
		const s = setup();
		const iv = s.addInterview();
		s.cal.insert = async () => {
			// They edit the round while Google is answering; the edit resets the count.
			s.setNow(NOW + 1000);
			s.edit(iv.id, { location: 'Zoom' });
			throw new GoogleHttpError(500);
		};
		await expect(s.sync()).rejects.toThrow();
		expect(s.row(iv.id)).toMatchObject({ calendarDirty: true, calendarFailCount: 0 });
	});

	it('a successful push resets the count; Google refusing the account is not counted', async () => {
		const s = setup();
		const iv = s.addInterview();
		const insert = s.cal.insert;
		s.cal.insert = async () => {
			throw new GoogleHttpError(500);
		};
		await expect(s.sync()).rejects.toThrow();
		s.cal.insert = async () => {
			throw new GoogleAuthError('invalid_grant');
		};
		await expect(s.sync()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(s.row(iv.id)?.calendarFailCount).toBe(1);
		s.cal.insert = insert;
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({ calendarFailCount: 0, calendarEventId: 'ev1' });
	});

	it('a listing error in the pull is counted, and earlier removals and pushes stay saved', async () => {
		const s = setup();
		s.db.insert(calendarRemoval).values({ eventId: 'gone1', createdAt: NOW }).run();
		const iv = s.addInterview();
		const list = s.cal.list;
		// Only the pull's listing fails (it asks for deleted events); the push's event search works.
		s.cal.list = async (id, q) => {
			if (q.showDeleted || q.syncToken) throw new GoogleHttpError(500);
			return list(id, q);
		};
		await expect(s.sync()).rejects.toThrow(/1 change\(s\) not sent/);
		expect(s.db.select().from(calendarRemoval).all()).toHaveLength(0);
		expect(s.ops('remove').map((c) => c.id)).toEqual(['gone1']);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'ev1', calendarDirty: false });
	});

	it('one bad event does not stop the others or the pull; the run still fails', async () => {
		const s = setup();
		const bad = s.addInterview();
		const good = s.addInterview({ startsAt: '2026-11-20T19:00:00.000Z' });
		const insert = s.cal.insert;
		s.cal.insert = async (id, e) => {
			if (e.ourUid === bad.uid) throw new GoogleHttpError(403);
			return insert(id, e);
		};
		await expect(s.sync()).rejects.toThrow();
		expect(s.row(bad.id)).toMatchObject({ calendarDirty: true, calendarEventId: null });
		expect(s.row(good.id)).toMatchObject({ calendarDirty: false, calendarEventId: 'ev1' });
		// The pull still ran (first run: a full listing) and stored its token.
		expect(
			s.db.select().from(syncState).where(eq(syncState.key, CALENDAR_SYNC_KEY)).get()?.value,
		).toBe('tok-full');
	});

	it('a removal that fails stays queued; the rest of the run goes on', async () => {
		const s = setup();
		s.db.insert(calendarRemoval).values({ eventId: 'gone1', createdAt: NOW }).run();
		s.cal.remove = async () => {
			throw new GoogleHttpError(500);
		};
		const iv = s.addInterview();
		await expect(s.sync()).rejects.toThrow();
		expect(
			s.db
				.select()
				.from(calendarRemoval)
				.all()
				.map((r) => r.eventId),
		).toEqual(['gone1']);
		expect(s.row(iv.id)?.calendarEventId).toBe('ev1');
	});

	it('Google refusing the account stops the run at once', async () => {
		const s = setup();
		s.addInterview();
		s.addInterview({ startsAt: '2026-11-20T19:00:00.000Z' });
		let lists = 0;
		s.cal.list = async () => {
			lists++;
			throw new GoogleAuthError('invalid_grant');
		};
		await expect(s.sync()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(lists).toBe(1);
		expect(s.ops('insert')).toHaveLength(0);
	});

	it('a two-letter company never links by name', async () => {
		const s = setup({ company: 'AI' });
		s.box.events.set('rec', {
			id: 'rec',
			status: 'confirmed',
			summary: 'AI sync with the team',
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + HOUR),
			updated: 0,
			organizerSelf: false,
			attendees: [],
		});
		s.addInterview();
		await s.sync();
		expect(s.ops('insert')).toHaveLength(1);
	});

	it('a name run into punctuation ("Interview:Acme") still links', async () => {
		const s = setup();
		s.box.events.set('rec', {
			id: 'rec',
			status: 'confirmed',
			summary: 'Interview:Acme/Platform',
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + HOUR),
			updated: 0,
			organizerSelf: false,
			attendees: [],
		});
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)?.calendarEventId).toBe('rec');
		expect(s.ops('insert')).toHaveLength(0);
	});

	it("an invite with a contact's address is preferred to one that only names the company", async () => {
		const s = setup();
		seedContact(s.db, s.j.id, { email: 'kim@acme.com' });
		const base = {
			status: 'confirmed' as const,
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + HOUR),
			updated: 0,
			organizerSelf: false,
		};
		s.box.events.set('byname', { ...base, id: 'byname', summary: 'Acme lunch', attendees: [] });
		s.box.events.set('bymail', {
			...base,
			id: 'bymail',
			summary: 'Chat',
			attendees: ['kim@acme.com'],
		});
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)?.calendarEventId).toBe('bymail');
	});

	it('never links your own block that names the company (no one else on it)', async () => {
		const s = setup();
		s.box.events.set('prep', {
			id: 'prep',
			status: 'confirmed',
			summary: 'Prep: Acme interview',
			description: '',
			start: iso(Date.parse(AT) - HOUR),
			end: AT,
			updated: 0,
			organizerSelf: true,
			attendees: [],
		});
		const iv = s.addInterview();
		await s.sync();
		expect(s.ops('insert')).toHaveLength(1);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'ev1', calendarOwned: true });
	});

	it("links an invite from someone at the company's website domain who is not a contact", async () => {
		const s = setup();
		s.box.events.set('dom', {
			id: 'dom',
			status: 'confirmed',
			summary: 'Chat with Jane',
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + HOUR),
			updated: 0,
			organizerSelf: false,
			organizer: 'jane@talent.acme.com',
			attendees: [],
		});
		const iv = s.addInterview();
		await s.sync();
		expect(s.ops('insert')).toHaveLength(0);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'dom', calendarOwned: false });
	});

	it('switching calendars cancels nothing and re-pushes the interviews to the new one', async () => {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)?.calendarEventId).toBe('ev1');
		s.setCalendarId('work@group.calendar.google.com');
		s.setNow(NOW + HOUR);
		await s.sync();
		const after = s.row(iv.id);
		expect(after?.outcome).toBe('pending');
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
		expect(s.notes()).toBe('');
		expect(after).toMatchObject({
			calendarEventId: 'ev2',
			calendarOwned: true,
			calendarDirty: false,
		});
		expect(s.ops('insert').at(-1)?.cal).toBe('work@group.calendar.google.com');
		// The old token is dropped: the new calendar is read in full.
		expect(s.ops('list').at(-1)).toMatchObject({
			cal: 'work@group.calendar.google.com',
			q: { timeMin: expect.any(String) },
		});
		// The old event is left alone.
		expect(s.ops('remove')).toHaveLength(0);
	});
});

describe('syncCalendar: pull', () => {
	async function synced() {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		return { s, iv, ev: s.box.events.get('ev1') as CalEvent };
	}

	it('the first pull lists a window and stores the token; later pulls use it', async () => {
		const { s } = await synced();
		const lists = s.ops('list').filter((c) => !(c.q as { syncToken?: string }).syncToken);
		expect(lists.length).toBeGreaterThan(0);
		const token = () =>
			s.db.select().from(syncState).where(eq(syncState.key, CALENDAR_SYNC_KEY)).get()?.value;
		expect(token()).toBe('tok-full');
		await s.sync();
		expect(s.ops('list').at(-1)?.q).toEqual({ syncToken: 'tok-full' });
		expect(token()).toBe('tok-next');
	});

	it('a full listing covers today − 30 days to + 180 days', async () => {
		const { s } = await synced();
		const full = s.ops('list').find((c) => {
			const q = c.q as { timeMin?: string; timeMax?: string };
			return q.timeMin && Date.parse(q.timeMin) < NOW - 29 * DAY;
		});
		const q = full?.q as { timeMin: string; timeMax: string };
		expect(Date.parse(q.timeMax)).toBeGreaterThan(NOW + 179 * DAY);
		expect(Date.parse(q.timeMax)).toBeLessThan(NOW + 182 * DAY);
	});

	it('a deleted event cancels the interview, drops its suggested DOL row and marks the round', async () => {
		const { s, iv, ev } = await synced();
		s.db.update(job).set({ notes: 'My own notes' }).where(eq(job.id, s.j.id)).run();
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
		s.box.changed = [{ ...ev, status: 'cancelled' }];
		s.setNow(NOW + HOUR);
		const r = await s.sync();
		expect(r.pulled).toBe(1);
		expect(s.row(iv.id)?.outcome).toBe('cancelled');
		expect(s.row(iv.id)?.calendarRemovedAt).toBe(NOW + HOUR);
		expect(s.db.select().from(dolActivity).all()).toEqual([]);
		// Under the round now, never in the job's notes.
		expect(s.notes()).toBe('My own notes');
	});

	it('a deleted event for a round already past only unlinks it: no cancel, DOL row kept', async () => {
		const { s, iv, ev } = await synced();
		s.box.changed = [{ ...ev, status: 'cancelled' }];
		s.setNow(Date.parse(AT) + DAY);
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({
			outcome: 'pending',
			calendarRemovedAt: null,
			calendarEventId: null,
		});
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
	});

	it('an event gone when pushed also marks the round, leaving the notes alone', async () => {
		const { s, iv } = await synced();
		s.box.events.delete('ev1');
		s.edit(iv.id, { people: 'Kim Lee' });
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({ outcome: 'cancelled', calendarRemovedAt: NOW });
		expect(s.notes()).toBe('');
	});

	it('un-cancelling the round clears the mark; it is pushed to Calendar again', async () => {
		const { s, iv, ev } = await synced();
		s.box.changed = [{ ...ev, status: 'cancelled' }];
		await s.sync();
		expect(s.row(iv.id)?.calendarRemovedAt).toBe(NOW);
		s.edit(iv.id, { people: 'Kim Lee' });
		expect(s.row(iv.id)?.calendarRemovedAt).toBe(NOW);
		s.edit(iv.id, { outcome: 'pending' });
		expect(s.row(iv.id)?.calendarRemovedAt).toBeNull();
		s.box.changed = [];
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({ outcome: 'pending', calendarRemovedAt: null });
		expect(s.row(iv.id)?.calendarEventId).toBeTruthy();
	});

	it('a moved event moves the interview', async () => {
		const { s, iv, ev } = await synced();
		s.setNow(NOW + HOUR);
		s.box.changed = [
			{
				...ev,
				start: '2026-11-13T10:00:00-05:00',
				end: '2026-11-13T11:00:00-05:00',
				updated: NOW + HOUR,
			},
		];
		const r = await s.sync();
		expect(r.pulled).toBe(1);
		const after = s.row(iv.id);
		expect(Date.parse(after?.startsAt ?? '')).toBe(Date.parse('2026-11-13T15:00:00Z'));
		expect(after?.durationMin).toBe(60);
		// The suggested DOL row follows the date.
		expect(s.db.select().from(dolActivity).get()?.date).toBe('2026-11-13');
		expect(s.ops('patch')).toHaveLength(0);
	});

	it('a Calendar move, then an app edit that is not the time: the event time wins, no note', async () => {
		const { s, iv, ev } = await synced();
		s.setNow(NOW + HOUR);
		const moved = {
			...ev,
			start: '2026-11-12T22:00:00Z',
			end: '2026-11-12T22:30:00Z',
			updated: NOW + HOUR,
		};
		s.box.events.set('ev1', moved);
		s.box.changed = [moved];
		s.setNow(NOW + 2 * HOUR);
		s.edit(iv.id, { prepNotes: 'Read their eng blog', location: 'Zoom' });
		await s.sync();
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-12T22:00:00Z'));
		expect(Date.parse(s.box.events.get('ev1')?.start ?? '')).toBe(
			Date.parse('2026-11-12T22:00:00Z'),
		);
		// The new location still goes to the event, without a time.
		for (const p of s.ops('patch')) {
			expect(bodyOf(p)).not.toHaveProperty('start');
			expect(bodyOf(p)).not.toHaveProperty('end');
		}
		expect(bodyOf(s.ops('patch').at(-1)).location).toBe('Zoom');
		expect(s.notes()).toBe('');
		expect(s.row(iv.id)?.calendarDirty).toBe(false);
	});

	it("a recruiter's moved invite wins over a later app edit that is not the time", async () => {
		const s = setup();
		s.box.events.set('rec1', {
			id: 'rec1',
			status: 'confirmed',
			summary: 'Acme intro',
			description: '',
			start: AT,
			end: iso(Date.parse(AT) + 30 * 60_000),
			updated: NOW - DAY,
			organizerSelf: false,
			attendees: [],
		});
		const iv = s.addInterview();
		await s.sync();
		s.setNow(NOW + HOUR);
		s.edit(iv.id, { people: 'Kim Lee' });
		s.box.changed = [
			{
				...(s.box.events.get('rec1') as CalEvent),
				start: '2026-11-13T19:00:00Z',
				end: '2026-11-13T19:30:00Z',
				updated: NOW + 30 * 60_000,
			},
		];
		await s.sync();
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-13T19:00:00Z'));
		expect(s.notes()).toBe('');
		expect(s.ops('patch')).toHaveLength(0);
	});

	it('both changed, Calendar later: the event wins and the job notes the replaced app time', async () => {
		const { s, iv, ev } = await synced();
		s.setNow(NOW + HOUR);
		s.edit(iv.id, { startsAt: '2026-11-12T21:00:00.000Z' }); // 4:00 PM
		const moved = {
			...ev,
			start: '2026-11-12T22:00:00Z', // 5:00 PM
			end: '2026-11-12T22:30:00Z',
			updated: NOW + 2 * HOUR,
		};
		s.box.events.set('ev1', moved);
		s.box.changed = [moved];
		s.setNow(NOW + 3 * HOUR);
		await s.sync();
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-12T22:00:00Z'));
		// Its time is not sent back to Calendar.
		for (const p of s.ops('patch')) expect(bodyOf(p)).not.toHaveProperty('start');
		expect(s.notes()).toContain(
			'Calendar and LandfallHQ both changed this interview; kept 2026-11-12 17:00, replaced 2026-11-12 16:00',
		);
	});

	it('a both-changed note never takes the job notes past 10,000 characters', async () => {
		const { s, iv, ev } = await synced();
		const full = 'x'.repeat(9_990);
		s.db.update(job).set({ notes: full }).where(eq(job.id, s.j.id)).run();
		s.setNow(NOW + HOUR);
		s.edit(iv.id, { startsAt: '2026-11-12T21:00:00.000Z' });
		const moved = {
			...ev,
			start: '2026-11-12T22:00:00Z',
			end: '2026-11-12T22:30:00Z',
			updated: NOW + 2 * HOUR,
		};
		s.box.events.set('ev1', moved);
		s.box.changed = [moved];
		s.setNow(NOW + 3 * HOUR);
		await s.sync();
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-12T22:00:00Z'));
		expect(s.notes()).toBe(full);
	});

	it('both changed, app later: the app wins, is pushed, and the job notes the replaced event time', async () => {
		const { s, iv, ev } = await synced();
		const moved = {
			...ev,
			start: '2026-11-12T22:00:00Z',
			end: '2026-11-12T22:30:00Z',
			updated: NOW + HOUR,
		};
		s.box.events.set('ev1', moved);
		s.box.changed = [moved];
		s.setNow(NOW + 2 * HOUR);
		s.edit(iv.id, { startsAt: '2026-11-12T21:00:00.000Z' });
		await s.sync();
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-12T21:00:00Z'));
		const [p] = s.ops('patch');
		expect(Date.parse(bodyOf(p).start)).toBe(Date.parse('2026-11-12T21:00:00Z'));
		expect(Date.parse(s.box.events.get('ev1')?.start ?? '')).toBe(
			Date.parse('2026-11-12T21:00:00Z'),
		);
		expect(s.notes()).toContain(
			'Calendar and LandfallHQ both changed this interview; kept 2026-11-12 16:00, replaced 2026-11-12 17:00',
		);
		expect(s.row(iv.id)?.calendarDirty).toBe(false);
	});

	it('a time edit landing between push and pull is noted once, not again by the next push', async () => {
		const { s, iv, ev } = await synced();
		const moved = {
			...ev,
			start: '2026-11-12T22:00:00Z',
			end: '2026-11-12T22:30:00Z',
			updated: NOW + HOUR,
		};
		s.box.events.set('ev1', moved);
		s.box.changed = [moved];
		s.setNow(NOW + 2 * HOUR);
		const list = s.cal.list;
		let once = true;
		s.cal.list = async (...a: Parameters<typeof list>) => {
			if (once) s.edit(iv.id, { startsAt: '2026-11-12T21:00:00.000Z' });
			once = false;
			return list(...a);
		};
		await s.sync();
		s.box.changed = [];
		s.setNow(NOW + 3 * HOUR);
		await s.sync();
		const note = 'Calendar and LandfallHQ both changed this interview; kept 2026-11-12 16:00';
		expect(s.notes().split(note).length - 1).toBe(1);
		expect(Date.parse(s.box.events.get('ev1')?.start ?? '')).toBe(
			Date.parse('2026-11-12T21:00:00Z'),
		);
	});

	it('a Calendar duration outside 15 to 480 minutes is clamped to that range', async () => {
		const { s, iv, ev } = await synced();
		s.setNow(NOW + HOUR);
		const short = { ...ev, end: iso(Date.parse(ev.start ?? '') + 5 * 60_000), updated: NOW + HOUR };
		s.box.changed = [short];
		await s.sync();
		expect(s.row(iv.id)?.durationMin).toBe(15);
		s.setNow(NOW + 2 * HOUR);
		const long = {
			...ev,
			end: iso(Date.parse(ev.start ?? '') + 600 * 60_000),
			updated: NOW + 2 * HOUR,
		};
		s.box.changed = [long];
		await s.sync();
		expect(s.row(iv.id)?.durationMin).toBe(480);
	});

	it('an event for a deleted interview is ignored, without throwing', async () => {
		const { s, iv, ev } = await synced();
		s.db.delete(interview).where(eq(interview.id, iv.id)).run();
		s.box.changed = [
			{ ...ev, start: '2026-11-14T15:00:00Z', end: '2026-11-14T16:00:00Z', updated: NOW + 1 },
			{ ...ev, id: 'unrelated', status: 'cancelled' },
		];
		await expect(s.sync()).resolves.toMatchObject({ pulled: 0 });
		expect(s.notes()).toBe('');
	});

	it('a sync token answered 410 falls back to a full listing and stores the new token', async () => {
		const { s, iv, ev } = await synced();
		s.box.expired = true;
		s.box.events.set('ev1', {
			...ev,
			start: '2026-11-13T15:00:00Z',
			end: '2026-11-13T15:30:00Z',
			updated: NOW + 1,
		});
		s.setNow(NOW + HOUR);
		const r = await s.sync();
		expect(r.pulled).toBe(1);
		expect(Date.parse(s.row(iv.id)?.startsAt ?? '')).toBe(Date.parse('2026-11-13T15:00:00Z'));
		expect(s.ops('list').at(-1)?.q).toMatchObject({ timeMin: expect.any(String) });
		expect(
			s.db.select().from(syncState).where(eq(syncState.key, CALENDAR_SYNC_KEY)).get()?.value,
		).toBe('tok-full');
	});
});

describe('syncCalendar: past interviews (final review D)', () => {
	it('an interview already over is not added to the calendar or searched for', async () => {
		const s = setup();
		const iv = s.addInterview({ startsAt: iso(NOW - 2 * DAY) });
		expect(s.row(iv.id)?.calendarDirty).toBe(true);
		await s.sync();
		expect(s.ops('insert')).toEqual([]);
		expect(s.ops('list').filter((c) => !(c.q as { syncToken?: string }).syncToken)).toHaveLength(
			// Only the pull's window listing, no ±2 h search for an invite.
			1,
		);
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: null, calendarDirty: false });
	});
});

/** A recruiter's invite: someone at Acme organizes it, you're on it. */
const invite = (id: string, o: Partial<CalEvent> = {}): CalEvent => ({
	id,
	status: 'confirmed',
	summary: 'Chat',
	description: '',
	start: AT,
	end: iso(Date.parse(AT) + HOUR),
	updated: NOW,
	organizerSelf: false,
	organizer: 'jane@acme.com',
	attendees: ['jane@acme.com'],
	selfStatus: 'needsAction',
	...o,
});

describe('syncCalendar: invites the app has no round for', () => {
	/** A first run with an empty calendar, so the next pull reads `box.changed`. */
	async function ready() {
		const s = setup();
		await s.sync();
		const asks = () => s.db.select().from(calendarAsk).all();
		return { s, asks };
	}

	it("a recruiter's invite that arrives after the app made its own event replaces it", async () => {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)).toMatchObject({ calendarEventId: 'ev1', calendarOwned: true });
		s.setNow(NOW + HOUR);
		const rec = invite('rec', { start: iso(Date.parse(AT) + 30 * 60_000) });
		s.box.events.set('rec', rec);
		s.box.changed = [rec];
		const r = await s.sync();
		expect(r.linked).toBe(1);
		const after = s.row(iv.id);
		expect(after).toMatchObject({ calendarEventId: 'rec', calendarOwned: false });
		// The invite's time stands.
		expect(Date.parse(after?.startsAt ?? '')).toBe(Date.parse(AT) + 30 * 60_000);
		expect(
			s.db
				.select()
				.from(calendarRemoval)
				.all()
				.map((x) => x.eventId),
		).toEqual(['ev1']);
		expect(s.db.select().from(calendarAsk).all()).toEqual([]);
		// The next run deletes the app's own event, and never touches the invite.
		s.box.changed = [];
		await s.sync();
		expect(s.ops('remove').map((c) => c.id)).toEqual(['ev1']);
		expect(s.ops('patch')).toEqual([]);
	});

	it("an invite an hour off the app's round is another session: the round keeps its time and event", async () => {
		const s = setup();
		const iv = s.addInterview();
		await s.sync();
		s.setNow(NOW + HOUR);
		// An onsite's 2pm invite, for a round the app has at 1pm.
		const rec = invite('rec2', {
			start: iso(Date.parse(AT) + HOUR),
			end: iso(Date.parse(AT) + 2 * HOUR),
		});
		s.box.events.set('rec2', rec);
		s.box.changed = [rec];
		const r = await s.sync();
		expect(r.linked).toBe(0);
		expect(s.row(iv.id)).toMatchObject({
			calendarEventId: 'ev1',
			calendarOwned: true,
			startsAt: AT,
		});
		expect(s.db.select().from(calendarRemoval).all()).toEqual([]);
	});

	it('an invite from the company with no round asks "Add round?", once', async () => {
		const { s, asks } = await ready();
		s.box.changed = [invite('rec', { summary: 'Intro call' })];
		await s.sync();
		expect(asks()).toEqual([
			expect.objectContaining({
				kind: 'add_round',
				eventId: 'rec',
				jobId: s.j.id,
				title: 'Intro call',
				startsAt: AT,
				durationMin: 60,
				state: 'open',
			}),
		]);
		expect(s.db.select().from(interview).all()).toEqual([]);
		await s.sync();
		expect(asks()).toHaveLength(1);
	});

	it('the company is found by a contact, its domain, or its name in the title', async () => {
		const { s, asks } = await ready();
		seedContact(s.db, s.j.id, { email: 'kim@talent.example' });
		s.box.changed = [
			invite('byMail', { organizer: 'kim@talent.example', attendees: [] }),
			invite('byName', {
				organizer: 'x@scheduler.example',
				attendees: [],
				summary: 'Acme: onsite',
				start: iso(Date.parse(AT) + DAY),
				end: iso(Date.parse(AT) + DAY + HOUR),
			}),
		];
		await s.sync();
		expect(asks().map((a) => a.eventId)).toEqual(['byMail', 'byName']);
	});

	it('asks nothing for your own block, a past or cancelled invite, or another company', async () => {
		const { s, asks } = await ready();
		s.box.changed = [
			invite('mine', {
				organizerSelf: true,
				organizer: 'me@x.com',
				attendees: [],
				summary: 'Acme prep',
			}),
			invite('past', { start: iso(NOW - DAY), end: iso(NOW - DAY + HOUR) }),
			invite('gone', { status: 'cancelled' }),
			invite('other', { organizer: 'bob@globex.com', attendees: [], summary: 'Globex chat' }),
		];
		await s.sync();
		expect(asks()).toEqual([]);
	});

	it("an email round still waiting for a time takes the invite's time instead (still asks)", async () => {
		const { s, asks } = await ready();
		const mail = s.db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't1',
				kind: 'reply',
				fromEmail: 'jane@acme.com',
				fromName: 'Jane',
				subject: 'Next steps',
				date: NOW,
				text: 'Tue or Wed?',
				jobId: s.j.id,
				state: 'done',
				createdAt: NOW,
			})
			.returning()
			.get();
		const p = s.db
			.insert(proposal)
			.values({
				mailMessageId: mail.id,
				jobId: s.j.id,
				kind: 'interview',
				payload: { kind: 'other' },
				createdAt: NOW,
			})
			.returning()
			.get();
		s.box.changed = [invite('rec')];
		await s.sync();
		const after = s.db.select().from(proposal).where(eq(proposal.id, p.id)).get();
		expect(after).toMatchObject({ state: 'open', payload: { kind: 'other', startsAt: AT } });
		expect(asks()).toEqual([]);
		// The next listing of the same invite doesn't ask about it either.
		await s.sync();
		expect(asks()).toEqual([]);
	});

	it('declining a linked invite asks "Was Round 1 cancelled?" and changes nothing yet', async () => {
		const s = setup();
		const rec = invite('rec');
		s.box.events.set('rec', rec);
		const iv = s.addInterview();
		await s.sync();
		expect(s.row(iv.id)?.calendarEventId).toBe('rec');
		s.box.changed = [{ ...rec, selfStatus: 'declined', updated: NOW + HOUR }];
		await s.sync();
		expect(s.db.select().from(calendarAsk).all()).toEqual([
			expect.objectContaining({ kind: 'cancelled', eventId: 'rec', interviewId: iv.id }),
		]);
		expect(s.row(iv.id)).toMatchObject({ outcome: 'pending', calendarEventId: 'rec' });
		await s.sync();
		expect(s.db.select().from(calendarAsk).all()).toHaveLength(1);
	});
});
