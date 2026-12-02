import { z } from 'zod';
import type { Posting } from '../../shared/matches.js';
import { ollamaReady } from '../ai/ollama.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import { serial } from '../ai/serial.js';
import type { MailParts } from '../google/gmail.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

/** Alert emails from senders without a parser (spec §6, `alert_extract`). */

const MAX_TEXT = 8_000;

const schema = z.object({
	postings: z
		.array(
			z.object({
				title: z.string().trim().min(1).max(200),
				company: z.string().trim().min(1).max(200),
				location: z.string().trim().max(200).optional(),
				url: z.string().trim().max(2000),
			}),
		)
		.max(50),
});

const SYSTEM = [
	'You read one job-alert email and list the job postings in it.',
	'For each posting give its title, company, location (if the email states one) and the link to the posting, exactly as written in the email.',
	'List only postings the email itself contains. If it contains none, return an empty list.',
	UNTRUSTED_RULE,
].join('\n');

/** Query parameters that only track the click. */
const TRACKING = /^(utm_|trk|tracking|ref(id)?$|mid|lipi|token|otp|eid$|e$|campaign|click|src$)/i;

function cleanUrl(raw: string): string | null {
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:') return null;
	u.hash = '';
	for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
	return u.href;
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether the host appears in the text as a whole host: not inside a longer one, so `acme.com`
 * isn't found in `evil-acme.com` or `acme.com.evil.net`.
 */
export const hasHost = (text: string, host: string): boolean =>
	new RegExp(`(?<![a-z0-9.-])${escapeRe(host.toLowerCase())}(?![a-z0-9-]|\\.[a-z0-9])`).test(
		text.toLowerCase(),
	);

/**
 * The postings in an alert, read by the AI. Null when it couldn't run (Ollama not ready, provider
 * down), so the email stays in the Inbox and is retried. [] when it ran and found none. A posting
 * is kept only with an https link whose host, title and company all appear in the email.
 */
export async function extractAlert(deps: Deps, m: MailParts): Promise<Posting[] | null> {
	const task = readSettings(deps.db).ai.tasks.alert_extract;
	if (task.provider === 'ollama' && !(await ollamaReady(deps, task.model))) return null;
	// One mail AI read at a time across the process (Global Constraints: Ollama on the CPU).
	const r = await serial(() =>
		runAi(deps, 'alert_extract', {
			system: SYSTEM,
			prompt: untrusted('alert_email', `${m.subject}\n\n${m.text.slice(0, MAX_TEXT)}`),
			schema,
		}),
	);
	if (!r.ok) return r.error === 'ai_invalid_output' ? [] : null;
	const source = `${m.subject}\n${m.text}`.toLowerCase();
	const out: Posting[] = [];
	for (const p of r.data.postings) {
		const url = cleanUrl(p.url);
		if (!url) continue;
		if (
			!source.includes(p.title.toLowerCase()) ||
			!source.includes(p.company.toLowerCase()) ||
			!hasHost(source, new URL(url).host)
		)
			continue;
		out.push({
			title: p.title,
			company: p.company,
			...(p.location ? { location: p.location } : {}),
			url,
			source: 'other',
		});
	}
	return out;
}
