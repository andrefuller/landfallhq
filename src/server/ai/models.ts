import { eq } from 'drizzle-orm';
import { type AiProvider, KEY_SECRET, type ModelInfo, type ModelList } from '../../shared/ai.js';
import type { Db } from '../db/client.js';
import { syncState } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { capsFor, type ModelCaps } from './capabilities.js';

const TTL_MS = 24 * 3_600_000;
const TIMEOUT_MS = 10_000;

/** Successful lists only, per provider (per base URL for Ollama). */
const cache = new Map<string, ModelList>();
const keyOf = (provider: AiProvider, baseUrl?: string) =>
	provider === 'ollama' ? `ollama|${baseUrl}` : provider;

const STATE_PREFIX = 'models:';
let loaded = false;

/** Test-only: forget the in-memory lists, as a restart does. */
export function resetModelCacheForTests(): void {
	cache.clear();
	loaded = false;
}

const inProvider = (k: string, provider: AiProvider) =>
	k === provider || k.startsWith(`${provider}|`);

export function clearModelCache(db: Db, provider: AiProvider): void {
	for (const k of [...cache.keys()]) if (inProvider(k, provider)) cache.delete(k);
	for (const r of db.select().from(syncState).all())
		if (r.key.startsWith(STATE_PREFIX) && inProvider(r.key.slice(STATE_PREFIX.length), provider))
			db.delete(syncState).where(eq(syncState.key, r.key)).run();
}

const isStrings = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((x) => typeof x === 'string');
const isLimit = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** A stored model entry as listModels writes it; a hand-edited one may be anything. */
const isModel = (m: unknown): m is ModelInfo => {
	if (!m || typeof m !== 'object') return false;
	const r = m as Row;
	return (
		typeof r.id === 'string' &&
		(r.supportedParameters === undefined || isStrings(r.supportedParameters)) &&
		(r.maxOutputTokens === undefined || isLimit(r.maxOutputTokens))
	);
};

/**
 * Once per process: pull the stored lists in. A row that is not a valid list is skipped. A failed
 * read leaves it unloaded, so the next call tries again (the built-in rules answer meanwhile).
 */
function loadStored(db: Db): void {
	if (loaded) return;
	let stored: (typeof syncState.$inferSelect)[];
	try {
		stored = db.select().from(syncState).all();
	} catch {
		return;
	}
	loaded = true;
	for (const r of stored) {
		if (!r.key.startsWith(STATE_PREFIX)) continue;
		const k = r.key.slice(STATE_PREFIX.length);
		if (cache.has(k)) continue;
		try {
			const v = JSON.parse(r.value) as { fetchedAt?: unknown; models?: unknown } | null;
			if (!v || !Array.isArray(v.models) || typeof v.fetchedAt !== 'number') continue;
			if (!v.models.every(isModel)) continue;
			const provider = k.split('|')[0] as AiProvider;
			cache.set(k, { provider, models: v.models, fetchedAt: v.fetchedAt, error: null });
		} catch {}
	}
}

/** The cached list entry's parameters when there is one, otherwise the built-in rules. */
export function modelCaps(db: Db, provider: AiProvider, model: string): ModelCaps {
	loadStored(db);
	for (const [k, list] of cache) {
		if (!inProvider(k, provider)) continue;
		const hit = list.models.find((m) => m.id === model);
		if (hit) return capsFor(provider, model, hit);
	}
	return capsFor(provider, model);
}

/** The model's name from a stored model list (e.g. "Claude Opus 5.5"), else its id. */
export function modelName(db: Db, provider: AiProvider, model: string): string {
	loadStored(db);
	for (const [k, list] of cache) {
		if (!inProvider(k, provider)) continue;
		const name = list.models.find((m) => m.id === model)?.name?.trim();
		if (name) return name;
	}
	return model;
}

const OPENAI_KEEP = /^(gpt-|o1|o3|o4|chatgpt-)/;
const OPENAI_DROP = /audio|realtime|tts|transcribe|image|embedding|search|moderation/;

type Row = Record<string, unknown>;
const rows = (body: unknown, key = 'data'): Row[] => {
	const v = (body as Row | null)?.[key];
	return Array.isArray(v) ? (v as Row[]) : [];
};
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const perMTok = (v: unknown) => {
	const n = typeof v === 'string' ? Number(v) : Number.NaN;
	return Number.isFinite(n) ? n * 1_000_000 : undefined;
};

function parse(provider: AiProvider, body: unknown): ModelInfo[] {
	const out: ModelInfo[] = [];
	switch (provider) {
		case 'anthropic':
			for (const r of rows(body)) {
				const id = str(r.id);
				if (id)
					out.push({
						id,
						...(str(r.display_name) && { name: str(r.display_name) }),
						...(isLimit(r.max_tokens) && { maxOutputTokens: r.max_tokens }),
					});
			}
			break;
		case 'openai':
			for (const r of rows(body)) {
				const id = str(r.id);
				if (id && OPENAI_KEEP.test(id) && !OPENAI_DROP.test(id)) out.push({ id });
			}
			break;
		case 'openrouter':
			for (const r of rows(body)) {
				const id = str(r.id);
				if (!id) continue;
				const pricing = (r.pricing ?? {}) as Row;
				const inP = perMTok(pricing.prompt);
				const outP = perMTok(pricing.completion);
				const sp = Array.isArray(r.supported_parameters)
					? r.supported_parameters.filter((x): x is string => typeof x === 'string')
					: undefined;
				const max = ((r.top_provider ?? {}) as Row).max_completion_tokens;
				out.push({
					id,
					...(str(r.name) && { name: str(r.name) }),
					...(inP !== undefined && { inputPerMTok: inP }),
					...(outP !== undefined && { outputPerMTok: outP }),
					...(sp && { supportedParameters: sp }),
					...(isLimit(max) && { maxOutputTokens: max }),
				});
			}
			break;
		case 'ollama':
			for (const r of rows(body, 'models')) {
				const id = str(r.name);
				if (id) out.push({ id });
			}
			break;
	}
	return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function request(
	provider: AiProvider,
	apiKey: string | undefined,
	ollamaBaseUrl: string,
): { url: string; headers: Record<string, string> } {
	switch (provider) {
		case 'anthropic':
			return {
				// Anthropic pages at 20 by default.
				url: 'https://api.anthropic.com/v1/models?limit=1000',
				headers: { 'x-api-key': apiKey ?? '', 'anthropic-version': '2023-06-01' },
			};
		case 'openai':
			return {
				url: 'https://api.openai.com/v1/models',
				headers: { authorization: `Bearer ${apiKey}` },
			};
		case 'openrouter':
			return {
				url: 'https://openrouter.ai/api/v1/models',
				headers: { authorization: `Bearer ${apiKey}` },
			};
		case 'ollama':
			return { url: `${ollamaBaseUrl.replace(/\/+$/, '')}/tags`, headers: {} };
	}
}

export async function listModels(
	deps: Pick<Deps, 'db' | 'secrets' | 'now' | 'providerFetch'>,
	provider: AiProvider,
	opts: { refresh?: boolean } = {},
): Promise<ModelList> {
	const empty = (error: NonNullable<ModelList['error']>): ModelList => ({
		provider,
		models: [],
		fetchedAt: null,
		error,
	});
	const secret = KEY_SECRET[provider];
	const apiKey = secret ? (deps.secrets.get(secret) ?? undefined) : undefined;
	if (secret && !apiKey) return empty('ai_no_key');

	const { ollamaBaseUrl } = readSettings(deps.db).ai;
	const key = keyOf(provider, ollamaBaseUrl);
	const now = (deps.now ?? Date.now)();
	const hit = cache.get(key);
	if (hit && !opts.refresh && hit.fetchedAt !== null && now - hit.fetchedAt < TTL_MS) return hit;

	const { url, headers } = request(provider, apiKey, ollamaBaseUrl);
	try {
		const res = await (deps.providerFetch ?? fetch)(url, {
			headers,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (res.status === 401 || res.status === 403) return empty('ai_bad_key');
		if (!res.ok) return empty('unavailable');
		const list: ModelList = {
			provider,
			models: parse(provider, await res.json()),
			fetchedAt: now,
			error: null,
		};
		cache.set(key, list);
		try {
			const value = JSON.stringify({ fetchedAt: now, models: list.models });
			deps.db
				.insert(syncState)
				.values({ key: `${STATE_PREFIX}${key}`, value, updatedAt: now })
				.onConflictDoUpdate({ target: syncState.key, set: { value, updatedAt: now } })
				.run();
		} catch {
			// Best-effort: the fetched list is still good.
		}
		return list;
	} catch {
		// Never include the error: it can carry the request URL or headers.
		return empty('unavailable');
	}
}
