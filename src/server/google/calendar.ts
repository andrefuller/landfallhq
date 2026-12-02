import { type Http, isStatus } from './request.js';

export type CalEvent = {
	id: string;
	status: 'confirmed' | 'tentative' | 'cancelled';
	summary: string;
	description: string;
	start?: string;
	end?: string;
	updated: number;
	organizerSelf: boolean;
	/** The organizer's address, when Google gives one. */
	organizer?: string;
	/** Everyone invited except you. */
	attendees: string[];
	/** Your own answer to the invite, when you are on its guest list. */
	selfStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted';
	ourUid?: string;
};

/** What the app writes to an event. `start`/`end` are ISO date-times with an offset. */
export type EventInput = {
	summary: string;
	description: string;
	start: string;
	end: string;
	/** Where, or the video link; '' clears it. */
	location?: string;
	ourUid?: string;
};

type RawEvent = {
	id: string;
	status?: CalEvent['status'];
	summary?: string;
	description?: string;
	start?: { dateTime?: string; date?: string };
	end?: { dateTime?: string; date?: string };
	updated?: string;
	organizer?: { email?: string; self?: boolean };
	attendees?: { email?: string; self?: boolean; responseStatus?: CalEvent['selfStatus'] }[];
	extendedProperties?: { private?: Record<string, string> };
};

const UID_KEY = 'landfallhqInterviewUid';
/** Every write says so explicitly: Calendar never emails attendees about the app's changes. */
const QUIET = '?sendUpdates=none';

function events(calendarId: string): string {
	return `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
}

function mapEvent(e: RawEvent): CalEvent {
	const out: CalEvent = {
		id: e.id,
		status: e.status ?? 'confirmed',
		summary: e.summary ?? '',
		description: e.description ?? '',
		updated: e.updated ? Date.parse(e.updated) : 0,
		organizerSelf: e.organizer?.self === true,
		attendees: (e.attendees ?? []).flatMap((a) => (a.email && !a.self ? [a.email] : [])),
	};
	const self = e.attendees?.find((a) => a.self)?.responseStatus;
	if (e.organizer?.email) out.organizer = e.organizer.email;
	if (self) out.selfStatus = self;
	const start = e.start?.dateTime ?? e.start?.date;
	const end = e.end?.dateTime ?? e.end?.date;
	const uid = e.extendedProperties?.private?.[UID_KEY];
	if (start) out.start = start;
	if (end) out.end = end;
	if (uid) out.ourUid = uid;
	return out;
}

function toRaw(e: Partial<EventInput>) {
	return {
		...(e.summary !== undefined && { summary: e.summary }),
		...(e.description !== undefined && { description: e.description }),
		...(e.location !== undefined && { location: e.location }),
		...(e.start !== undefined && { start: { dateTime: e.start } }),
		...(e.end !== undefined && { end: { dateTime: e.end } }),
		...(e.ourUid !== undefined && { extendedProperties: { private: { [UID_KEY]: e.ourUid } } }),
	};
}

export type Calendar = ReturnType<typeof calendarClient>;

export function calendarClient(http: Http) {
	return {
		/** All pages of events; 'expired' when Google drops the sync token (410). */
		async list(
			calendarId: string,
			q: { syncToken?: string; timeMin?: string; timeMax?: string; showDeleted?: boolean },
		): Promise<{ events: CalEvent[]; nextSyncToken?: string } | 'expired'> {
			const out: CalEvent[] = [];
			let pageToken: string | undefined;
			let nextSyncToken: string | undefined;
			try {
				do {
					const params = new URLSearchParams();
					// Google answers 400 to a sync token with a time window: the token wins.
					if (q.syncToken) params.set('syncToken', q.syncToken);
					else {
						if (q.timeMin) params.set('timeMin', q.timeMin);
						if (q.timeMax) params.set('timeMax', q.timeMax);
					}
					if (q.showDeleted) params.set('showDeleted', 'true');
					if (pageToken) params.set('pageToken', pageToken);
					const r = (await http({ method: 'GET', url: `${events(calendarId)}?${params}` })) as {
						items?: RawEvent[];
						nextPageToken?: string;
						nextSyncToken?: string;
					};
					out.push(...(r.items ?? []).map(mapEvent));
					pageToken = r.nextPageToken;
					nextSyncToken = r.nextSyncToken;
				} while (pageToken);
			} catch (e) {
				if (isStatus(e, 410)) return 'expired';
				throw e;
			}
			return nextSyncToken ? { events: out, nextSyncToken } : { events: out };
		},

		/** The event, or null when it no longer exists. */
		async get(calendarId: string, eventId: string): Promise<CalEvent | null> {
			try {
				const r = await http({
					method: 'GET',
					url: `${events(calendarId)}/${encodeURIComponent(eventId)}`,
				});
				return mapEvent(r as RawEvent);
			} catch (e) {
				if (isStatus(e, 404, 410)) return null;
				throw e;
			}
		},

		async insert(calendarId: string, e: EventInput): Promise<CalEvent> {
			const r = await http({
				method: 'POST',
				url: `${events(calendarId)}${QUIET}`,
				body: toRaw(e),
			});
			return mapEvent(r as RawEvent);
		},

		async patch(calendarId: string, eventId: string, e: Partial<EventInput>): Promise<CalEvent> {
			const r = await http({
				method: 'PATCH',
				url: `${events(calendarId)}/${encodeURIComponent(eventId)}${QUIET}`,
				body: toRaw(e),
			});
			return mapEvent(r as RawEvent);
		},

		/** Deletes the event; one that is already gone counts as deleted. */
		async remove(calendarId: string, eventId: string): Promise<void> {
			try {
				await http({
					method: 'DELETE',
					url: `${events(calendarId)}/${encodeURIComponent(eventId)}${QUIET}`,
				});
			} catch (e) {
				if (!isStatus(e, 404, 410)) throw e;
			}
		},
	};
}
