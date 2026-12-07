import { api, writeCount } from '@/lib/api';
import type { JobDetail } from '../../../shared/api';

/** How long a job read on pointerdown stays good for the page that opens next. */
export const PREFETCH_FRESH_MS = 10_000;

type Early = { job: Promise<JobDetail>; writes: number; at: number };
const early = new Map<number, Early>();

/** Still the job as the server has it: young, with nothing saved since it was asked for. */
const fresh = (e: Early) => e.writes === writeCount() && Date.now() - e.at < PREFETCH_FRESH_MS;

/**
 * Starts reading a job before its row's click lands (on pointerdown), so its page can draw sooner.
 * A fresh read already on its way is reused.
 */
export function prefetchJob(id: number) {
	const had = early.get(id);
	if (had && fresh(had)) return;
	const job = api.get<JobDetail>(`/api/jobs/${id}`);
	// Nobody may take it: a failure here is the page's to report when it reads the job itself.
	job.catch(() => {});
	early.set(id, { job, writes: writeCount(), at: Date.now() });
}

/** The early read of a job, if it's still fresh; once taken it's gone, so a reload reads anew. */
export function takePrefetchedJob(id: number): Promise<JobDetail> | null {
	const e = early.get(id);
	early.delete(id);
	return e && fresh(e) ? e.job : null;
}
