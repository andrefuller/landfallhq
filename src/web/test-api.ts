import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, vi } from 'vitest';

let restoreMatchMedia: (() => void) | undefined;
// Registered at import time (not inside a running test) so every test is restored.
afterEach(() => {
	restoreMatchMedia?.();
	restoreMatchMedia = undefined;
});

/** Makes `(hover: none)` match (a touch device) for the current test; restored afterwards. */
export function mockHoverNone() {
	const original = window.matchMedia;
	restoreMatchMedia ??= () => {
		window.matchMedia = original;
	};
	window.matchMedia = ((query: string) => {
		const base = original.call(window, query);
		return { ...base, matches: query.includes('hover: none') || base.matches, media: query };
	}) as typeof window.matchMedia;
}

export const json = (status: number, body: unknown) =>
	new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});

export type Call = { method: string; url: string; body: unknown };
type Handler = (body: unknown) => Response | unknown;

/**
 * Mocks `fetch` by `"METHOD /path"` keys. A handler may return a Response or a
 * plain value (sent as 200 JSON). Unknown routes answer 404. Non-GET calls are
 * recorded in order.
 */
export function mockRoutes(routes: Record<string, Handler>) {
	const calls: Call[] = [];
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		const method = init?.method ?? 'GET';
		// Multipart uploads are recorded as their FormData; everything else is JSON.
		const body =
			init?.body instanceof FormData
				? init.body
				: init?.body
					? JSON.parse(String(init.body))
					: undefined;
		if (method !== 'GET') calls.push({ method, url, body });
		const handler = routes[`${method} ${url}`];
		if (!handler) return json(404, { error: 'not_found' });
		const out = await handler(body);
		return out instanceof Response ? out : json(200, out);
	});
	return calls;
}

/** Opens (or closes) a Settings → AI task row by its task label. */
export async function openTaskRow(label: string) {
	await userEvent.click(await screen.findByRole('button', { name: label }));
}
