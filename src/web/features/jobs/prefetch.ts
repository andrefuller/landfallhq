import { api, writeCount } from '@/lib/api';
import type { CompanyDetail, JobDetail } from '../../../shared/api';

/** How long a read started on pointerdown stays good for the page that opens next. */
export const PREFETCH_FRESH_MS = 10_000;

type Early = { read: Promise<unknown>; writes: number; at: number };
/** Early reads, by the path they read. */
const early = new Map<string, Early>();
/** The company read early with each job, by job id. */
const companyOf = new Map<number, number>();

/** Still what the server has: young, with nothing saved since it was asked for. */
const fresh = (e: Early) => e.writes === writeCount() && Date.now() - e.at < PREFETCH_FRESH_MS;

function start(path: string) {
	const had = early.get(path);
	if (had && fresh(had)) return;
	const read = api.get<unknown>(path);
	// Nobody may take it: a failure here is the page's to report when it reads for itself.
	read.catch(() => {});
	early.set(path, { read, writes: writeCount(), at: Date.now() });
}

function take<T>(path: string): Promise<T> | null {
	const e = early.get(path);
	early.delete(path);
	return e && fresh(e) ? (e.read as Promise<T>) : null;
}

/**
 * Starts reading a job (and its company, when the row knows it) before its row's click lands, on
 * pointerdown, so its page can draw sooner. A fresh read already on its way is reused.
 */
export function prefetchJob(id: number, companyId?: number) {
	start(`/api/jobs/${id}`);
	if (companyId === undefined) return;
	start(`/api/companies/${companyId}`);
	companyOf.set(id, companyId);
}

/** The early read of a job, if it's still fresh; once taken it's gone, so a reload reads anew. */
export const takePrefetchedJob = (id: number) => take<JobDetail>(`/api/jobs/${id}`);

/**
 * The early read of a job's company, if it's still fresh; taken once, like the job's. Taken with
 * the job, before the page's own reads and checks (which may save) can make it stale.
 */
export function takePrefetchedCompany(jobId: number) {
	const companyId = companyOf.get(jobId);
	companyOf.delete(jobId);
	return companyId === undefined ? null : take<CompanyDetail>(`/api/companies/${companyId}`);
}
