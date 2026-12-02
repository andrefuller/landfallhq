import type { PasteJobResponse } from '../../shared/api.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import type { Deps } from '../http/context.js';
import { pageText } from '../net/html.js';
import { safeFetch } from '../net/safe-fetch.js';
import { readSettings } from '../settings.js';
import { draftOf, type JobExtract, jobExtract, pipelineDuplicates } from './paste.js';
import { postingData } from './posting-data.js';

const MIN_PAGE_TEXT = 200;
const MAX_TEXT = 60_000;

const SYSTEM = `You extract a job posting into structured fields. ${UNTRUSTED_RULE} Use only what the posting states; omit anything it does not say. Put hard requirements in mustHaves and preferences in niceToHaves, one short item each. Set website only if the posting states the company's own site.`;

type AiFailure = Extract<Awaited<ReturnType<typeof runAi>>, { ok: false }>;

type Extracted =
	| { ok: true; needText: true; sourceUrl: string }
	| { ok: true; needText: false; extract: JobExtract; sourceUrl: string | null }
	| AiFailure;

/**
 * Reads a job posting (its text, or the page at `url`) into the fields it states. A page that
 * gives too little text asks for the text instead. Saves nothing.
 */
export async function extractPosting(
	deps: Deps,
	input: { url?: string; text?: string },
): Promise<Extracted> {
	const { url } = input;
	let text = input.text?.trim() ?? '';
	if (!text && url) {
		const res = await (deps.fetch ?? safeFetch)(url, { accept: 'text/html' }).catch(() => null);
		const raw =
			res?.ok && /^(text\/html|application\/xhtml)/i.test(res.contentType)
				? new TextDecoder().decode(res.bytes)
				: '';
		// The posting a page states for search engines (JSON-LD) is the job itself, without the
		// page's menus; a page built by JavaScript (Ashby) may show next to no other text. The
		// visible text is the fallback when there is no posting, or too little of one.
		const posting = postingData(raw, res?.ok ? res.url : url);
		text = posting.length >= MIN_PAGE_TEXT ? posting : pageText(raw);
		if (text.length < MIN_PAGE_TEXT) text = posting;
		if (text.length < MIN_PAGE_TEXT) return { ok: true, needText: true, sourceUrl: url };
	}
	const out = await runAi(deps, 'job_extract', {
		system: SYSTEM,
		prompt: untrusted('posting', text.slice(0, MAX_TEXT)),
		schema: jobExtract,
	});
	if (!out.ok) return out;
	return { ok: true, needText: false, extract: out.data, sourceUrl: url ?? null };
}

/**
 * Reads a job posting into a draft for the job form. Saves nothing. Used by the paste dialog
 * and by Save on a match.
 */
export async function readPosting(
	deps: Deps,
	input: { url?: string; text?: string },
): Promise<{ ok: true; res: PasteJobResponse } | AiFailure> {
	const out = await extractPosting(deps, input);
	if (!out.ok) return out;
	if (out.needText) return { ok: true, res: { needText: true, sourceUrl: out.sourceUrl } };
	const draft = draftOf(out.extract, out.sourceUrl);
	return {
		ok: true,
		res: {
			needText: false,
			draft,
			sourceUrl: out.sourceUrl,
			duplicates: pipelineDuplicates(deps.db, draft, readSettings(deps.db).dol.timeZone),
		},
	};
}
