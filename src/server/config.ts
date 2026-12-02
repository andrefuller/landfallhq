import { z } from 'zod';

export class ConfigError extends Error {}

export type Config = {
	port: number;
	host: string;
	databasePath: string;
	secretKey: Buffer;
	publicOrigin: string;
	allowedOrigins: string[];
	cookieSecure: boolean;
	isProd: boolean;
	/** The PDF service (Gotenberg); null when it isn't configured, and PDFs use the print fallback. */
	gotenbergUrl: string | null;
	/** The ntfy server (compose: http://ntfy:80); null means pushes are skipped. */
	ntfyUrl: string | null;
	/** Absolute folder for the nightly backup; null means the backup is skipped. */
	backupDir: string | null;
};

const keyHelp =
	'LANDFALL_SECRET_KEY must be 32 random bytes in base64 (generate: openssl rand -base64 32)';

const schema = z.object({
	// Containers set HOST=0.0.0.0; compose still publishes only on 127.0.0.1.
	HOST: z.string().min(1).default('127.0.0.1'),
	PORT: z.coerce.number().int().min(1).max(65535).default(8090),
	DATABASE_PATH: z.string().min(1).default('./data/landfall.db'),
	LANDFALL_SECRET_KEY: z.string({ error: keyHelp }),
	PUBLIC_ORIGIN: z.url().default('http://localhost:8090'),
	ALLOWED_ORIGINS: z.string().default(''),
	NODE_ENV: z.string().default('development'),
	// Compose sets http://gotenberg:3000 (internal network). Empty means not configured.
	GOTENBERG_URL: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).optional(),
	// Compose sets http://ntfy:80. Empty means not configured.
	NTFY_URL: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).optional(),
	// Compose sets /backups. Empty means no nightly backup.
	BACKUP_DIR: z
		.union([z.literal(''), z.string().refine((p) => p.startsWith('/'), 'must be an absolute path')])
		.optional(),
});

// 'localhost:5173' parses as origin "null", which sandboxed iframes also send: reject it.
function toOrigin(raw: string, name = 'ALLOWED_ORIGINS'): string {
	const url = URL.canParse(raw) ? new URL(raw) : null;
	if (!url || !['http:', 'https:'].includes(url.protocol)) {
		throw new ConfigError(`${name}: "${raw}" is not an http(s) origin like http://localhost:5173`);
	}
	return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
	const parsed = schema.safeParse(env);
	if (!parsed.success) {
		throw new ConfigError(
			parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
		);
	}
	const e = parsed.data;
	const secretKey = Buffer.from(e.LANDFALL_SECRET_KEY, 'base64');
	// Round-trip check rejects strings Buffer.from silently half-decodes.
	if (secretKey.length !== 32 || secretKey.toString('base64') !== e.LANDFALL_SECRET_KEY) {
		throw new ConfigError(keyHelp);
	}
	const publicOrigin = toOrigin(e.PUBLIC_ORIGIN, 'PUBLIC_ORIGIN');
	const extra = e.ALLOWED_ORIGINS.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((o) => toOrigin(o));
	return {
		port: e.PORT,
		host: e.HOST,
		databasePath: e.DATABASE_PATH,
		secretKey,
		publicOrigin,
		allowedOrigins: [...new Set([publicOrigin, ...extra])],
		cookieSecure: publicOrigin.startsWith('https://'),
		isProd: e.NODE_ENV === 'production',
		gotenbergUrl: e.GOTENBERG_URL || null,
		ntfyUrl: e.NTFY_URL || null,
		backupDir: e.BACKUP_DIR || null,
	};
}
