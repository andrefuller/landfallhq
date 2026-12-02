// One chat answer (spec: Ask anything §8): lookups, the AI's tool loop, the code check, one more
// try naming what failed, then the answer or its error saved on the chat.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { PROVIDER_LABELS, PROVIDER_NAMES } from '../../shared/ai-values.js';
import type { ChatError } from '../../shared/ask.js';
import { todayIn } from '../../shared/dates.js';
import { type ChatTurn, runChat } from '../ai/converse.js';
import { modelName } from '../ai/models.js';
import { UNTRUSTED_RULE } from '../ai/prompt.js';
import { logAiRun } from '../ai/run.js';
import type { Db } from '../db/client.js';
import { chat } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { appVersion } from '../version.js';
import { checkAnswer, keepSources } from './check.js';
import { dayLabel } from './format.js';
import { createLookups } from './lookups.js';
import { pageLine } from './page.js';
import { addMessage, history, lastAnswerFailed, replaceLastAnswer } from './store.js';

export const answerSchema = z.object({
	text: z.string().trim().min(1).max(4000),
	sources: z
		.array(
			z.object({
				kind: z.enum(['job', 'round', 'offer', 'task', 'dol_week']),
				id: z.number().int(),
				week: z.string().optional(),
			}),
		)
		.max(12),
});

/** The prompt's date line. It is evidence too, so "as of today (Wed, Nov 18)" passes the check. */
function todayLine(db: Db, at: number): string {
	const tz = readSettings(db).dol.timeZone;
	const today = todayIn(tz, new Date(at));
	const weekday = new Date(`${today}T00:00:00Z`).toLocaleDateString('en-US', {
		weekday: 'long',
		timeZone: 'UTC',
	});
	return `Today is ${dayLabel(today)} (${weekday}). Dates and times are in ${tz}.`;
}

/**
 * What Ask is: the app's version, the model answering, and the DOL requirement when tracking is on. Evidence too,
 * so "landfallhq 0.12.0" or "3 a week" may be quoted back.
 */
export function appLine(db: Db): string {
	const { version } = appVersion();
	const { ai, dol } = readSettings(db);
	const { provider, model } = ai.tasks.ask;
	// While DOL tracking is off, nothing DOL is said at all.
	const tracking = dolOn(db)
		? ` DOL work search tracking is on, with ${dol.required} activities required a week.`
		: '';
	// PROVIDER_LABELS says where the data goes ("Sends data to Anthropic"); PROVIDER_NAMES is the
	// setting's own name ("Claude").
	const where = PROVIDER_LABELS[provider].replace(/^\w/, (c) => c.toLowerCase());
	return `You are Ask, the chat in landfallhq ${version}, answering with ${modelName(db, provider, model)} (${PROVIDER_NAMES[provider]} in Settings → AI; ${where}).${tracking}`;
}

export function systemPrompt(db: Db, at: number, page?: string | null): string {
	const dol = dolOn(db);
	return `You answer questions about the user's job search from their own data: jobs with their activity (emails, calls, meetings and status changes) and fit, matches waiting on Review, email waiting on them, contacts, companies, their profile, their tailored resumes, cover letters and application answers, interview rounds, ${dol ? 'tasks, DOL weekly reports and the DOL audit, offers and how they weigh up' : 'tasks, offers and how they weigh up'}, the wrap-up after an accepted offer, and the Analytics page's numbers; and questions about using the app from its user guides. Use the lookups to find what you need; look up a resume, cover letter or application answers only when the question is about one.

${appLine(db)}
${todayLine(db, at)}${page ? `\n${page}` : ''}

Rules:
- Answer only from what the lookups return, the lines above and this chat.
- Quote the app's numbers, dates and times exactly as the lookups give them (days quiet, counts, totals, differences). Don't work out new ones: no differences, sums or rounding.
- Say plainly when the data doesn't have the answer.
- Keep it short: a sentence or a short list.
- Describe and compare; don't predict outcomes.
- Don't tell the user which job or offer to take; preparation tips from the prep brief are fine.
- You can't change the user's data. When asked to add, update or change a job's details, say they can edit the job on its page, or use Update from text or PDF there to fold in a recruiter's message or PDF.

Write plain text. You may use **bold** and lists with lines starting "- ". No HTML, no headings and no links.
In sources, list each job, round, offer, task${dol ? ' or DOL week' : ''} the answer uses, with the kind and id the lookups gave${dol ? ', and for a DOL week its week too' : ''}.

${UNTRUSTED_RULE}`;
}

/** Asks once more, naming the numbers and the words that failed. */
const retryTurn = ({ numbers, words }: { numbers: string[]; words: string[] }): ChatTurn => ({
	role: 'user',
	text: [
		numbers.length > 0 && `These numbers aren't in what you looked up: ${numbers.join(', ')}.`,
		words.length > 0 &&
			`Don't tell me which job or offer to take (you wrote: ${words.map((w) => `"${w}"`).join(', ')}).`,
		'Answer again using only numbers and dates the lookups returned.',
	]
		.filter(Boolean)
		.join(' '),
});

/** Answers the chat's last question and saves the answer, or replaces a failed one (retry). */
export async function answer(
	deps: Pick<Deps, 'db' | 'secrets' | 'now' | 'converse'>,
	chatId: number,
	at: number,
	/** The app path the question was asked from. */
	from?: string,
): Promise<void> {
	const { db } = deps;
	const { lookups, returned } = createLookups(db, at);
	const turns = history(db, chatId);
	const page = pageLine(db, from, at);
	const system = systemPrompt(db, at, page);
	// The app, date and page lines are evidence too: "0.12.0", "job id 12" or "Wed, Nov 18" may be quoted back.
	const today = [appLine(db), todayLine(db, at), page].filter(Boolean).join('\n');
	const { provider, model } = readSettings(db).ai.tasks.ask;

	let result: { text: string; sources: ReturnType<typeof keepSources> } | { error: ChatError };
	let messages = turns;
	for (let attempt = 0; ; attempt++) {
		const res = await runChat(deps, { system, messages, lookups, schema: answerSchema });
		if (!res.ok) {
			result = { error: res.error };
			break;
		}
		const seen = returned();
		const evidence = [today, seen.text, ...turns.map((t) => t.text)].join('\n');
		const problems = checkAnswer(res.data.text, evidence);
		if (problems.numbers.length === 0 && problems.words.length === 0) {
			result = { text: res.data.text, sources: keepSources(res.data.sources, seen.sources) };
			break;
		}
		logAiRun(db, { at, task: 'ask', provider, model, outcome: 'invalid_output' });
		if (attempt === 1) {
			result = { error: 'unchecked' };
			break;
		}
		messages = [...turns, retryTurn(problems)];
	}

	// The chat may have been deleted while the AI worked.
	if (!db.select({ id: chat.id }).from(chat).where(eq(chat.id, chatId)).get()) return;
	const m = { role: 'assistant' as const, text: '', ...result };
	if (lastAnswerFailed(db, chatId)) replaceLastAnswer(db, chatId, m, at);
	else addMessage(db, chatId, m, at);
}
