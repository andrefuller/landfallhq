import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { newSetupCode } from './auth/setup-code.js';
import { userCount } from './auth/users.js';
import { ConfigError, loadConfig } from './config.js';
import { openDb } from './db/client.js';
import type { Deps } from './http/context.js';
import { gotenbergRenderer } from './pdf/gotenberg.js';
import { registerJobs } from './schedule/jobs.js';
import { createScheduler } from './schedule/scheduler.js';
import { createSecretStore } from './secrets.js';
import { readSettings } from './settings.js';
import { appVersion } from './version.js';

let config: ReturnType<typeof loadConfig>;
try {
	config = loadConfig(process.env);
} catch (e) {
	if (e instanceof ConfigError) {
		console.error(`LandfallHQ: invalid configuration: ${e.message}`);
		process.exit(1);
	}
	throw e;
}

const db = openDb(config.databasePath);
const setupCode = userCount(db) === 0 ? newSetupCode() : undefined;
const deps: Deps = {
	db,
	config,
	secrets: createSecretStore(db, config.secretKey),
	limiter: createLoginLimiter(),
	setupCode,
	pdf: config.gotenbergUrl ? gotenbergRenderer(config.gotenbergUrl) : undefined,
};
const scheduler = createScheduler({
	db,
	jobs: registerJobs(deps),
	now: Date.now,
	tz: () => readSettings(db).dol.timeZone,
});
deps.scheduler = scheduler;
const app = createApp(deps);

const { version, commit } = appVersion();
const build = commit ? `${version} (${commit})` : version;
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
	console.log(
		`LandfallHQ ${build} listening on ${config.host}:${info.port} (public origin ${config.publicOrigin})`,
	);
	if (setupCode)
		console.log(
			`LandfallHQ: no account yet. Open ${config.publicOrigin}/login and enter setup code ${setupCode}`,
		);
});
// After serve: start() ticks at once, which is the catch-up for anything missed while stopped.
scheduler.start();

let shuttingDown = false;
const shutdown = () => {
	if (shuttingDown) return;
	shuttingDown = true;
	// Stop taking requests, let a running job finish (up to 8 s), then close the database.
	const closed = new Promise<void>((r) => server.close(() => r()));
	void Promise.all([scheduler.stop(), closed]).then(() => {
		db.$client.close();
		process.exit(0);
	});
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
