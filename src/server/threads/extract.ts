import { z } from 'zod';
import { interactionChannel, interactionDirection, interviewKind } from '../../shared/api.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';

const companyRef = z.object({ name: z.string(), website: z.string().optional() });

/** The AI's reading of a pasted thread. Every string is untrimmed AI text; code clips it. */
export const threadExtract = z.object({
	channel: interactionChannel,
	direction: interactionDirection,
	contact: z
		.object({
			name: z.string(),
			title: z.string().optional(),
			company: z.string().optional(),
			email: z.string().optional(),
			phone: z.string().optional(),
			linkedinUrl: z.string().optional(),
			bookingUrl: z.string().optional(),
		})
		.nullable(),
	employer: companyRef.nullable(),
	agency: companyRef.nullable(),
	job: z
		.object({
			title: z.string(),
			location: z.string().optional(),
			workMode: z.enum(['remote', 'hybrid', 'onsite']).optional(),
		})
		.nullable(),
	recruiterClaims: z.array(z.string()),
	messages: z.array(
		z.object({
			date: z.string().nullable(),
			dateSource: z.enum(['stated', 'relative_to_message', 'relative_to_paste', 'none']),
			channel: interactionChannel,
			direction: interactionDirection,
			kind: z.enum(['message', 'call', 'interview']),
			summary: z.string(),
		}),
	),
	nextStep: z.object({ title: z.string(), dueDate: z.string().nullable() }).nullable(),
	interview: z
		.object({
			kind: interviewKind,
			date: z.string().nullable(),
			time: z.string().nullable(),
			people: z.string(),
			location: z.string(),
		})
		.nullable(),
	rejection: z.boolean(),
});
export type ThreadExtract = z.infer<typeof threadExtract>;

export const THREAD_SYSTEM = `You read a pasted recruiting thread (email, LinkedIn message or call notes) into structured fields. ${UNTRUSTED_RULE}
- channel and direction describe the thread as a whole: direction is outbound only when the user sent the latest message.
- LinkedIn page furniture (the site name, the user's own name as a header, "View message", profile picture captions, notices, subject teasers) is not a message. Only real messages, calls and interviews go in messages, oldest first, each with a one or two sentence summary that calls the user "you" (e.g. "You thanked Maya and booked Wednesday at 2pm ET."), never "the user".
- contact is the person writing to the user (the recruiter or hiring manager), never the user. linkedinUrl is that person's own profile, not a company page. bookingUrl is a scheduling link they shared.
- employer is the company hiring for the role. agency is the contact's company only when it is a recruiting agency different from the employer; otherwise null.
- job holds only the role's title, location and work mode as stated. Marketing figures and selling points (valuation, headcount, growth, awards, culture) go in recruiterClaims, one short claim each, and never in job fields.
- Dates are YYYY-MM-DD. Set a date only when the thread states it (dateSource "stated") or it is relative to a message's own stated date ("relative_to_message"). A relative date with no message date to anchor it is "relative_to_paste", resolved against the paste date. With no date at all, use null and "none". Never guess.
- nextStep is the user's next action, e.g. "Reply to Jordan / book a call", with a dueDate only if the thread gives one.
- interview only when the thread schedules one: kind phone_screen for a recruiter screen, portfolio_review for a portfolio, design or case-study review. time is HH:MM, 24-hour, in the user's time zone.
- rejection is true only when the thread clearly rejects the user.`;

export function threadPrompt(
	text: string,
	ctx: { pasteDate: string; timeZone: string; name: string },
): string {
	return `The paste date is ${ctx.pasteDate}. The user's time zone is ${ctx.timeZone}. The user is ${ctx.name}.\n\n${untrusted('thread', text)}`;
}
