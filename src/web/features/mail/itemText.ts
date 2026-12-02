import type { ProposalItem } from '../../../shared/mail';
import { timeOf } from '../../../shared/mail-values';

export { timeOf };

/** A Gmail thread, opened in their first signed-in account. */
export const gmailThreadUrl = (threadId: string) =>
	`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}`;

/** "Thu 11/12 2:00 PM" in their time zone. */
export function slot(iso: string, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		weekday: 'short',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
	}).formatToParts(new Date(iso));
	const v = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
	return `${v('weekday')} ${v('month')}/${v('day')} ${v('hour')}:${v('minute')} ${v('dayPeriod')}`;
}

/** The status a status item moves to, in words: "Applied on Nov 12", "Offer", "Rejected". */
export function statusName(p: { statusRole: string; date?: string }): string {
	if (p.statusRole === 'offer') return 'Offer';
	if (p.statusRole === 'rejected') return 'Rejected';
	if (!p.date) return 'Applied';
	const day = new Intl.DateTimeFormat('en-US', {
		timeZone: 'UTC',
		month: 'short',
		day: 'numeric',
	}).format(new Date(`${p.date}T12:00:00Z`));
	return `Applied on ${day}`;
}

const tips = (n: number) => `${n} prep ${n === 1 ? 'tip' : 'tips'}`;
const AUTO_WHY = 'You set this to apply on its own in Settings → Google.';

/**
 * What the app did for an applied or confirmed item, and why, in words. `round` is the round
 * number of the email's linked round, when it has one.
 */
export function doneLine(
	p: ProposalItem,
	round: number | null,
	timeZone: string,
): { what: string; why?: string } {
	const roundName = round === null ? 'the round' : `round ${round}`;
	switch (p.kind) {
		case 'status':
			return { what: `Marked as ${statusName(p.payload)}` };
		case 'interview': {
			const at = timeOf(p.payload.startsAt);
			return {
				what: `Added interview: ${at ? slot(at, timeZone) : 'no time yet'}`,
				why: AUTO_WHY,
			};
		}
		case 'task':
			return { what: `Added task: ${p.payload.title}`, why: AUTO_WHY };
		case 'contact':
			return {
				what:
					p.payload.existingContactId !== undefined
						? `Added ${p.payload.email} to ${p.payload.name}`
						: `Added ${p.payload.name} (${p.payload.email}) as a contact`,
				why: AUTO_WHY,
			};
		case 'prep':
			return {
				what: `Saved ${tips(p.payload.tips.length)} to ${roundName}'s prep notes`,
				why: AUTO_WHY,
			};
		case 'link_round': {
			const r = p.payload.round === null ? 'the scheduled round' : `round ${p.payload.round}`;
			const at = timeOf(p.payload.startsAt);
			return {
				what: `Linked to ${r}${at ? `, ${slot(at, timeZone)}` : ''}`,
				why: 'That round is already scheduled, so no new interview is suggested.',
			};
		}
		case 'fill_contact': {
			const named = (
				[
					['email', p.payload.fields.email],
					['phone', p.payload.fields.phone],
					['job title', p.payload.fields.title],
				] as const
			)
				.filter(([, v]) => v)
				.map(([k]) => k);
			return {
				what: `Filled in ${p.payload.name}'s ${named.join(' and ') || 'details'}`,
				why: "It was empty. Nothing you'd already entered was changed.",
			};
		}
		case 'person_round':
			return {
				what: `${p.payload.name} added to ${roundName}`,
				why: p.payload.addToJob
					? 'The email names them for this round; they are also on the job as an interviewer.'
					: 'The email names them for this round, and they were already on the job.',
			};
	}
}
