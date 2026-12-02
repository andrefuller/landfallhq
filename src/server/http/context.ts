import type { Converse } from '../ai/converse.js';
import type { Generate } from '../ai/run.js';
import type { LoginLimiter } from '../auth/rate-limit.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { safeFetch } from '../net/safe-fetch.js';
import type { PdfRenderer } from '../pdf/renderer.js';
import type { Scheduler } from '../schedule/scheduler.js';
import type { SecretStore } from '../secrets.js';

export type Deps = {
	db: Db;
	config: Config;
	secrets: SecretStore;
	limiter: LoginLimiter;
	/** The one-time code for creating the first account; main.ts sets it only when no user exists at start. */
	setupCode?: string;
	now?: () => number;
	webRoot?: string;
	generate?: Generate;
	/** The chat's tool-loop call; tests inject a fake. */
	converse?: Converse;
	fetch?: typeof safeFetch;
	/** Plain fetch for provider model lists (not user URLs); tests inject a fake. */
	providerFetch?: typeof fetch;
	/** Plain fetch for Google, only ever called through googleRequest(); tests inject a fake. */
	googleFetch?: typeof fetch;
	/** Plain fetch for the ntfy server (fixed internal address), only used by sendPush(); tests inject a fake. */
	ntfyFetch?: typeof fetch;
	/** Plain fetch for the three job-board feed hosts, only called through fetchBoard(); tests inject a fake. */
	boardFetch?: typeof fetch;
	background?: (job: () => Promise<void>) => void;
	/** The PDF service; undefined (no GOTENBERG_URL) counts as unavailable. */
	pdf?: PdfRenderer;
	/** The in-process scheduler (spec §5); main.ts starts it. Absent in most tests. */
	scheduler?: Scheduler;
};

export type AppEnv = { Variables: { userId?: number; cspNonce?: string } };

export const SESSION_COOKIE = 'lf_session';
