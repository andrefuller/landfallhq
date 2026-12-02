import { describe, expect, it } from 'vitest';
import { fakeHttp } from '../test/fake-google.js';
import { calendarClient } from './calendar.js';
import { allowed, GoogleHttpError, type GoogleReq } from './request.js';

const C = 'https://www.googleapis.com/calendar/v3/calendars';

const raw = {
	id: 'ev1',
	status: 'confirmed',
	summary: 'Interview: Acme — Phone screen',
	description: 'Notes',
	start: { dateTime: '2026-11-10T15:00:00-05:00' },
	end: { dateTime: '2026-11-10T15:30:00-05:00' },
	updated: '2026-11-09T12:00:00.000Z',
	organizer: { email: 'a@b.com', self: true },
	attendees: [{ email: 'kim@acme.com' }, { email: 'a@b.com', self: true }],
	extendedProperties: { private: { landfallhqInterviewUid: 'iv-1' } },
};

const mapped = {
	id: 'ev1',
	status: 'confirmed',
	summary: 'Interview: Acme — Phone screen',
	description: 'Notes',
	start: '2026-11-10T15:00:00-05:00',
	end: '2026-11-10T15:30:00-05:00',
	updated: Date.parse('2026-11-09T12:00:00.000Z'),
	organizerSelf: true,
	organizer: 'a@b.com',
	attendees: ['kim@acme.com'],
	ourUid: 'iv-1',
};

describe('calendarClient', () => {
	it('list maps events across pages and returns the sync token', async () => {
		const { http, reqs } = fakeHttp((r) =>
			r.url.includes('pageToken')
				? { items: [{ id: 'ev2', status: 'cancelled' }], nextSyncToken: 'sync2' }
				: { items: [raw], nextPageToken: 'p2' },
		);
		const out = await calendarClient(http).list('primary', { syncToken: 'sync1' });
		expect(out).toEqual({
			events: [
				mapped,
				{
					id: 'ev2',
					status: 'cancelled',
					summary: '',
					description: '',
					updated: 0,
					organizerSelf: false,
					attendees: [],
				},
			],
			nextSyncToken: 'sync2',
		});
		const u = new URL(reqs[0]?.url ?? '');
		expect(`${u.origin}${u.pathname}`).toBe(`${C}/primary/events`);
		expect(u.searchParams.get('syncToken')).toBe('sync1');
		expect(new URL(reqs[1]?.url ?? '').searchParams.get('pageToken')).toBe('p2');
	});

	it('maps the organizer, your own answer to the invite, and only the other attendees', async () => {
		const { http } = fakeHttp(() => ({
			...raw,
			organizer: { email: 'kim@acme.com' },
			attendees: [
				{ email: 'kim@acme.com', responseStatus: 'accepted' },
				{ email: 'a@b.com', self: true, responseStatus: 'declined' },
			],
		}));
		const ev = await calendarClient(http).get('primary', 'ev1');
		expect(ev).toMatchObject({
			organizerSelf: false,
			organizer: 'kim@acme.com',
			attendees: ['kim@acme.com'],
			selfStatus: 'declined',
		});
	});

	it('list passes a time window', async () => {
		const { http, reqs } = fakeHttp(() => ({ items: [] }));
		await calendarClient(http).list('a@group.calendar.google.com', {
			timeMin: '2026-11-01T00:00:00Z',
			timeMax: '2026-12-01T00:00:00Z',
		});
		const u = new URL(reqs[0]?.url ?? '');
		expect(u.pathname).toBe('/calendar/v3/calendars/a%40group.calendar.google.com/events');
		expect(u.searchParams.get('timeMin')).toBe('2026-11-01T00:00:00Z');
		expect(u.searchParams.get('timeMax')).toBe('2026-12-01T00:00:00Z');
	});

	it('list never sends a sync token together with a time window (Google answers 400)', async () => {
		const { http, reqs } = fakeHttp(() => ({ items: [] }));
		await calendarClient(http).list('primary', {
			syncToken: 's1',
			timeMin: '2026-11-01T00:00:00Z',
			timeMax: '2026-12-01T00:00:00Z',
		});
		const q = new URL(reqs[0]?.url ?? '').searchParams;
		expect(q.get('syncToken')).toBe('s1');
		expect(q.has('timeMin')).toBe(false);
		expect(q.has('timeMax')).toBe(false);
	});

	it('a calendar ID with # (a holiday calendar) is URL-encoded and allowed', async () => {
		const id = 'en.usa#holiday@group.v.calendar.google.com';
		const { http, reqs } = fakeHttp(() => raw);
		await calendarClient(http).list(id, { timeMin: '2026-11-01T00:00:00Z' });
		await calendarClient(http).get(id, 'ev1');
		expect(reqs[0]?.url).toBe(
			`${C}/en.usa%23holiday%40group.v.calendar.google.com/events?timeMin=2026-11-01T00%3A00%3A00Z`,
		);
		expect(reqs[1]?.url).toBe(`${C}/en.usa%23holiday%40group.v.calendar.google.com/events/ev1`);
		for (const r of reqs) expect(allowed(r)).toBe(true);
	});

	it('list returns expired on 410', async () => {
		const { http } = fakeHttp(() => new GoogleHttpError(410));
		expect(await calendarClient(http).list('primary', { syncToken: 'old' })).toBe('expired');
	});

	it('get maps an event, null when gone', async () => {
		const { http, reqs } = fakeHttp(() => raw);
		expect(await calendarClient(http).get('primary', 'ev1')).toEqual(mapped);
		expect(reqs[0]).toEqual({ method: 'GET', url: `${C}/primary/events/ev1` });
		const gone = fakeHttp(() => new GoogleHttpError(404));
		expect(await calendarClient(gone.http).get('primary', 'ev1')).toBeNull();
	});

	it('insert sends our uid as a private property', async () => {
		const { http, reqs } = fakeHttp(() => raw);
		const out = await calendarClient(http).insert('primary', {
			summary: 'Interview: Acme — Phone screen',
			description: 'Notes',
			start: '2026-11-10T15:00:00-05:00',
			end: '2026-11-10T15:30:00-05:00',
			ourUid: 'iv-1',
		});
		expect(out).toEqual(mapped);
		expect(reqs[0]).toEqual({
			method: 'POST',
			// Final review A: never let Calendar email anyone.
			url: `${C}/primary/events?sendUpdates=none`,
			body: {
				summary: 'Interview: Acme — Phone screen',
				description: 'Notes',
				start: { dateTime: '2026-11-10T15:00:00-05:00' },
				end: { dateTime: '2026-11-10T15:30:00-05:00' },
				extendedProperties: { private: { landfallhqInterviewUid: 'iv-1' } },
			},
		});
	});

	it('patch sends only the given fields', async () => {
		const { http, reqs } = fakeHttp(() => raw);
		await calendarClient(http).patch('primary', 'ev1', { start: '2026-11-11T10:00:00Z' });
		expect(reqs[0]).toEqual({
			method: 'PATCH',
			url: `${C}/primary/events/ev1?sendUpdates=none`,
			body: { start: { dateTime: '2026-11-11T10:00:00Z' } },
		});
		expect(allowed(reqs[0] as GoogleReq)).toBe(true);
	});

	it('patch sends a location; list asks for deleted events only when told to', async () => {
		const { http, reqs } = fakeHttp(() => ({ ...raw, items: [] }));
		const cal = calendarClient(http);
		await cal.patch('primary', 'ev1', { location: 'Zoom' });
		expect(reqs[0]?.body).toEqual({ location: 'Zoom' });
		await cal.list('primary', { timeMin: '2026-11-01T00:00:00Z' });
		expect(new URL(reqs[1]?.url ?? '').searchParams.has('showDeleted')).toBe(false);
		await cal.list('primary', { timeMin: '2026-11-01T00:00:00Z', showDeleted: true });
		expect(new URL(reqs[2]?.url ?? '').searchParams.get('showDeleted')).toBe('true');
	});

	it('remove deletes, and an already-gone event is fine', async () => {
		const { http, reqs } = fakeHttp(() => undefined);
		await calendarClient(http).remove('primary', 'ev1');
		expect(reqs).toEqual([{ method: 'DELETE', url: `${C}/primary/events/ev1?sendUpdates=none` }]);
		expect(allowed(reqs[0] as GoogleReq)).toBe(true);
		await expect(
			calendarClient(fakeHttp(() => new GoogleHttpError(410)).http).remove('primary', 'ev1'),
		).resolves.toBeUndefined();
		await expect(
			calendarClient(fakeHttp(() => new GoogleHttpError(500)).http).remove('primary', 'ev1'),
		).rejects.toThrow('google 500');
	});
});
