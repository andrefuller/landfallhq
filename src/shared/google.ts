import { z } from 'zod';
import { foundCounts } from './google-values.js';

export { foundCounts } from './google-values.js';

/** Exactly what Connect asks Google for (spec §4). */
export const GOOGLE_SCOPES = [
	'https://www.googleapis.com/auth/gmail.modify',
	'https://www.googleapis.com/auth/calendar.events',
	'openid',
	'email',
] as const;

/** The two the app cannot work without; Google lets them untick either on the consent screen. */
export const REQUIRED_SCOPES = [GOOGLE_SCOPES[0], GOOGLE_SCOPES[1]] as const;

const text = (max: number) => z.string().trim().max(max).default('');
const askOrAuto = z.enum(['ask', 'auto']).default('ask');
const list = z.array(z.string().trim().min(1).max(300)).max(100);

/** Every M4a setting lives here (Global Constraints). */
export const googleSettings = z.object({
	/** The OAuth client ID; the client secret is the `google_client_secret` secret. */
	clientId: text(300),
	calendarId: z.string().trim().min(1).max(300).default('primary'),
	/** '' means their Gmail address. */
	fromAddress: text(320),
	alertSenders: list.default(['jobalerts-noreply@linkedin.com']),
	alertLabel: text(200),
	dailyTime: z
		.string()
		.regex(/^([01]\d|2[0-3]):[0-5]\d$/)
		.default('07:00'),
	topMatches: z.number().int().min(1).max(100).default(15),
	matchKeepDays: z.number().int().min(1).max(365).default(30),
	followUpDays: z.number().int().min(1).max(90).default(10),
	maxFollowUps: z.number().int().min(0).max(10).default(2),
	auditStart: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.default('2026-09-14'),
	targetTitles: list.default([]),
	locations: list.default([]),
	remoteOk: z.boolean().default(true),
	/** Per kind of change an email suggests: wait for them ('ask') or apply it and show an undo ('auto'). */
	whenEmailArrives: z
		.object({
			contact: askOrAuto,
			interview: askOrAuto,
			task: askOrAuto,
			prep: askOrAuto,
		})
		.default({ contact: 'ask', interview: 'ask', task: 'ask', prep: 'ask' }),
});
export type GoogleSettings = z.infer<typeof googleSettings>;

export const googleClientBody = z
	.object({
		clientId: z.string().trim().min(1).max(300),
		clientSecret: z.string().trim().min(1).max(1000).optional(),
	})
	.strict();

/** One scheduled Google job's last run (filled in by the scheduler, Task 3). */
export type RunSummary = {
	job: string;
	lastRunAt: number | null;
	/** Always set: only jobs that have run are listed, and `POST /run` answers `{ started }`. */
	outcome: 'ok' | 'error' | 'skipped';
	counts: Record<string, number>;
	error: string | null;
	/** The last ok run that found something; may be the last run itself. */
	lastFound: { at: number; counts: Record<string, number> } | null;
};

/** A run found something when any count other than skips is above zero. */
export const foundSomething = (counts: Record<string, number>) => foundCounts(counts).length > 0;

/** Never carries a token: only whether one exists. */
export type GoogleStatus = {
	configured: boolean;
	connected: boolean;
	needsReconnect: boolean;
	email: string | null;
	redirectUri: string;
	scopes: string[];
	lastRuns: RunSummary[];
	/**
	 * Ollama answers and has the mail model; replies wait (`Needs Ollama`) while false. The last
	 * known answer, refreshed in the background; null until the first ping answers.
	 */
	ollamaReady: boolean | null;
};

/** `?error=` codes the callback redirects with. */
export type GoogleConnectError =
	| 'state'
	| 'denied'
	| 'exchange'
	| 'scopes'
	| 'profile'
	| 'logged_out';
