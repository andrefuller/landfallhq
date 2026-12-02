import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

export type PushResult =
	| { ok: true }
	| { ok: false; error: 'not_configured' | 'unreachable' | 'rejected' };

const TIMEOUT_MS = 10_000;

/**
 * Sends one push through the ntfy container. Plain fetch to a fixed internal address
 * (`NTFY_URL`), never safeFetch. The token goes in one header and is never logged or returned.
 */
export async function sendPush(deps: Deps, msg: { body: string }): Promise<PushResult> {
	const base = deps.config.ntfyUrl;
	const topic = readSettings(deps.db).notify.topic;
	const token = deps.secrets.get('ntfy_token');
	if (!base || !topic || !token) return { ok: false, error: 'not_configured' };
	try {
		// The schema already limits the topic to [A-Za-z0-9_-]; encoding keeps the URL safe regardless.
		const url = `${base.replace(/\/+$/, '')}/${encodeURIComponent(topic)}`;
		const res = await (deps.ntfyFetch ?? fetch)(url, {
			method: 'POST',
			// A redirect would carry the bearer token to wherever it points.
			redirect: 'error',
			headers: { Title: 'Landfall', Authorization: `Bearer ${token}` },
			body: msg.body,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (res.ok) return { ok: true };
		return {
			ok: false,
			error: res.status === 401 || res.status === 403 ? 'rejected' : 'unreachable',
		};
	} catch {
		return { ok: false, error: 'unreachable' };
	}
}
