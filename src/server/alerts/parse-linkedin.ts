import type { Posting } from '../../shared/matches.js';
import type { MailParts } from '../google/gmail.js';

/**
 * LinkedIn job-alert emails, from their text/plain part. Each job is a block between dashed
 * lines: title, company and location on their own lines, optional notes ("Fast growing",
 * "1 connection"), then `View job: <link to /jobs/view/<id>>`. The first block also carries the
 * "Your job alert for …" header.
 */

const SEPARATOR = /^-{10,}$/;
const VIEW_JOB = /^View job:\s*(\S+)/;
const HEADER = /^Your job alert for /;
const JOB_ID = /\/jobs\/view\/(\d+)/;
/** Lines LinkedIn adds under a job; one of these is never a location. */
const NOTE =
	/^(fast growing|this company is actively hiring|top applicant|apply with resume|easy apply|be an early applicant|actively recruiting|promoted|\d+ (connections?|alumni|school alumni))/i;

function parseBlock(lines: string[]): Posting | null {
	const at = lines.findIndex((l) => VIEW_JOB.test(l));
	const link = at === -1 ? undefined : VIEW_JOB.exec(lines[at] ?? '')?.[1];
	const id = link ? JOB_ID.exec(link)?.[1] : undefined;
	if (!id) return null;
	const [title, company, location] = lines.slice(0, at).filter((l) => l && !HEADER.test(l));
	if (!title || !company || NOTE.test(title) || NOTE.test(company)) return null;
	const p: Posting = {
		title,
		company,
		url: `https://www.linkedin.com/jobs/view/${id}`,
		boardId: id,
		source: 'linkedin',
	};
	return location && !NOTE.test(location) ? { ...p, location } : p;
}

/** The postings in a LinkedIn alert, or null when it isn't in the format above. Never []. */
export function parseLinkedIn(m: MailParts): Posting[] | null {
	const blocks: string[][] = [[]];
	for (const raw of m.text.split(/\r?\n/)) {
		const line = raw.trim();
		if (SEPARATOR.test(line)) blocks.push([]);
		else blocks.at(-1)?.push(line);
	}
	const jobBlocks = blocks.filter((b) => b.some((l) => VIEW_JOB.test(l)));
	if (jobBlocks.length === 0) return null;
	const out: Posting[] = [];
	for (const b of jobBlocks) {
		const p = parseBlock(b);
		if (!p) return null; // one unreadable job means the format changed: don't half-parse
		out.push(p);
	}
	return out;
}
