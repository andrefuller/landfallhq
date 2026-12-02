import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

const TIMEOUT_MS = 2_000;
const TTL_MS = 60_000;

/** Per database, so tests with their own database don't share answers. */
const cache = new WeakMap<object, Map<string, { ready: boolean; at: number }>>();

/** The mail_triage task's provider and model. */
const mailTask = (deps: Deps) => readSettings(deps.db).ai.tasks.mail_triage;

/** Whether replies are read by Ollama; only then can Ollama being down hold them back. */
export const mailUsesOllama = (deps: Deps): boolean => mailTask(deps).provider === 'ollama';

const mailModel = (deps: Deps): string => mailTask(deps).model;

const listed = (body: unknown, model: string): boolean => {
	const models = (body as { models?: unknown } | null)?.models;
	if (!Array.isArray(models)) return false;
	const want = model.includes(':') ? [model] : [model, `${model}:latest`];
	return models.some((m) => {
		const { name, model: id } = (m ?? {}) as { name?: unknown; model?: unknown };
		return want.includes(String(name)) || want.includes(String(id));
	});
};

/** True when Ollama answers within 2 s and lists the model. Cached 60 s. Never throws. */
export async function ollamaReady(deps: Deps, model = mailModel(deps)): Promise<boolean> {
	const base = readSettings(deps.db).ai.ollamaBaseUrl.replace(/\/+$/, '');
	const now = (deps.now ?? Date.now)();
	let byKey = cache.get(deps.db);
	if (!byKey) {
		byKey = new Map();
		cache.set(deps.db, byKey);
	}
	const key = `${base}\n${model}`;
	const hit = byKey.get(key);
	if (hit && now - hit.at < TTL_MS) return hit.ready;

	let ready = false;
	try {
		const res = await (deps.providerFetch ?? fetch)(`${base}/tags`, {
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		ready = res.ok && listed(await res.json(), model);
	} catch {
		ready = false;
	}
	byKey.set(key, { ready, at: now });
	return ready;
}

/** Pings in flight, per database and key, so a page of status reads starts one. */
const pinging = new WeakMap<object, Set<string>>();

/**
 * The last answer for the mail model without waiting: null when Ollama hasn't been asked yet. A
 * missing or stale answer is refreshed in the background, so no request waits on the 2 s ping.
 */
export function ollamaReadyNow(deps: Deps, model = mailModel(deps)): boolean | null {
	const base = readSettings(deps.db).ai.ollamaBaseUrl.replace(/\/+$/, '');
	const key = `${base}\n${model}`;
	const hit = cache.get(deps.db)?.get(key);
	const now = (deps.now ?? Date.now)();
	if (!hit || now - hit.at >= TTL_MS) {
		let busy = pinging.get(deps.db);
		if (!busy) {
			busy = new Set();
			pinging.set(deps.db, busy);
		}
		if (!busy.has(key)) {
			const set = busy;
			set.add(key);
			void ollamaReady(deps, model).finally(() => set.delete(key));
		}
	}
	return hit?.ready ?? null;
}
