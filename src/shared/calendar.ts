/**
 * Questions the calendar sync asks (Today → From your calendar): an invite from a company in your
 * pipeline with no round yet (`add_round`), or an invite to a round that you declined
 * (`cancelled`). Nothing changes until you answer.
 */
export const CALENDAR_ASK_KINDS = ['add_round', 'cancelled'] as const;
export type CalendarAskKind = (typeof CALENDAR_ASK_KINDS)[number];
export const CALENDAR_ASK_STATES = ['open', 'confirmed', 'dismissed'] as const;

export type CalendarAskItem = {
	id: number;
	kind: CalendarAskKind;
	job: { id: number; title: string; company: string; logoUrl: string | null };
	/** The invite's title, as Calendar shows it. */
	title: string;
	/** The invite's start (ISO) and length. */
	startsAt: string;
	durationMin: number;
	/** For `cancelled`: the round it's about. */
	round: number | null;
};
