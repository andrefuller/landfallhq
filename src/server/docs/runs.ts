import type { AiError, RunError } from '../../shared/ai.js';
import { runInBackground } from '../ai/run.js';
import type { Deps } from '../http/context.js';

/**
 * Background AI runs per job: a second tap while one runs is refused (409, not a second AI call),
 * and the last failure is kept until the next run starts. Keyed by the job's `jobStamp` (its
 * never-reused uid), not its id: SQLite may give a deleted job's id to a new one, which must not
 * show the old job's error or running draft.
 */
export function createRuns() {
	const active = new Set<string>();
	const failed = new Map<string, RunError>();
	return {
		running: (stamp: string): boolean => active.has(stamp),
		error: (stamp: string): RunError | null => failed.get(stamp) ?? null,
		/** Starts `work` in the background; false if a run for `stamp` is already going. */
		start(deps: Deps, stamp: string, work: () => Promise<AiError | null>): boolean {
			if (active.has(stamp)) return false;
			active.add(stamp);
			failed.delete(stamp);
			runInBackground(deps)(async () => {
				try {
					const error = await work();
					if (error) failed.set(stamp, error);
				} catch (e) {
					// AI errors are returned, never thrown: this is a bug or a database error.
					failed.set(stamp, 'run_failed');
					throw e;
				} finally {
					active.delete(stamp);
				}
			});
			return true;
		},
	};
}
