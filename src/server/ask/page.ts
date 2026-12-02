// The page the user asked from, as one prompt line, so "this job" means the job they have open.
// Only known pages and ids are read from the path; a job is named from the database, not the URL.
import { untrusted } from '../ai/prompt.js';
import type { Db } from '../db/client.js';
import { dolOn } from '../dol/enabled.js';
import { getJob } from '../jobs/repo.js';
import { dayLabel } from './format.js';

export const MAX_PAGE = 500;

const PAGES: Record<string, string> = {
	'/': 'Today',
	'/review': 'Review',
	'/pipeline': 'Pipeline',
	'/dol': 'DOL',
	'/contacts': 'Contacts',
	'/offers': 'Offers',
	'/analytics': 'Analytics',
	'/profile': 'Profile',
};

const idOf = (s: string | null) => (s && /^\d{1,9}$/.test(s) ? Number(s) : null);

/** The line naming the page, or null for a page it doesn't know (or none). */
export function pageLine(db: Db, page: string | undefined, at: number): string | null {
	if (!page) return null;
	let url: URL;
	try {
		url = new URL(page, 'http://app.invalid');
	} catch {
		return null;
	}
	const path = url.pathname.replace(/\/+$/, '') || '/';
	const name = path.startsWith('/settings') ? 'Settings' : PAGES[path];
	if (!name || (name === 'DOL' && !dolOn(db))) return null;
	const intro = `The user asked this from the ${name} page`;
	const hint = 'Use it only when the question is about what they are looking at.';

	const jobId = path === '/pipeline' ? idOf(url.searchParams.get('job')) : null;
	const j = jobId === null ? null : getJob(db, jobId, at);
	if (j)
		return `${intro}, with this job open (job id ${j.id}): ${untrusted('job', `${j.company.name} · ${j.title}`)}. "This job", "this role" or "this company" means it; get_job has its details. ${hint}`;

	const date = name === 'DOL' ? url.searchParams.get('date') : null;
	if (date && /^\d{4}-\d\d-\d\d$/.test(date))
		return `${intro}, showing the week that includes ${dayLabel(date)}. ${hint}`;

	return `${intro}. ${hint}`;
}
