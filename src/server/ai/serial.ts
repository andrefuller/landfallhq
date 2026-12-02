/**
 * One mail AI read at a time across the process: the mail check (alerts and replies), an
 * Unmatched assign, the audit scan and follow-ups share the CPU (Global Constraints: Ollama on the
 * CPU). Each job starts once the one before it settles, whether it succeeded or failed.
 */
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(job: () => Promise<T>): Promise<T> {
	const next = chain.then(job, job);
	chain = next.catch(() => {});
	return next;
}
