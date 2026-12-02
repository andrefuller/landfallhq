import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { calendarAsksRoutes } from './calendar-sync/asks.js';
import { dolOn } from './dol/enabled.js';
import type { AppEnv, Deps } from './http/context.js';
import { isUpload, newCspNonce, originCheck, securityHeaders } from './http/security.js';
import { loadSession, requireAuth } from './http/session-middleware.js';
import { aiRoutes } from './routes/ai.js';
import { analyticsRoutes } from './routes/analytics.js';
import { jobAnswersRoutes } from './routes/answers.js';
import { askRoutes } from './routes/ask.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { boardsRoutes } from './routes/boards.js';
import { companiesRoutes } from './routes/companies.js';
import { contactsRoutes, interactionsRoutes, jobContactsRoutes } from './routes/contacts.js';
import { jobCoverRoutes } from './routes/cover.js';
import { dataRoutes } from './routes/data.js';
import { attachmentsRoutes, dolRoutes } from './routes/dol.js';
import { draftsRoutes } from './routes/drafts.js';
import { googleCallbackBounce, googleRoutes } from './routes/google.js';
import { interviewsRoutes, jobInterviewsRoutes } from './routes/interviews.js';
import { jobsRoutes } from './routes/jobs.js';
import { mailRoutes } from './routes/mail.js';
import { matchesRoutes } from './routes/matches.js';
import { notifyRoutes } from './routes/notify.js';
import { offersRoutes } from './routes/offers.js';
import { pasteRoutes } from './routes/paste.js';
import { profileRoutes } from './routes/profile.js';
import { proposalsRoutes } from './routes/proposals.js';
import { settingsRoutes } from './routes/settings.js';
import { statusesRoutes } from './routes/statuses.js';
import { jobTailorRoutes, pdfRoutes, resumeAssetsRoutes } from './routes/tailor.js';
import { tasksRoutes } from './routes/tasks.js';
import { todayRoutes } from './routes/today.js';
import { versionsRoutes } from './routes/versions.js';
import { wrapupRoutes } from './routes/wrapup.js';
import { appVersion } from './version.js';

// dist/server/app.js → dist/web
const defaultWebRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');

export function createApp(deps: Deps) {
	const app = new Hono<AppEnv>();
	app.use('*', securityHeaders(deps.config));
	// Room for the largest text the schemas take (a 60,000-character paste) in multibyte UTF-8.
	const apiLimit = bodyLimit({
		maxSize: 256 * 1024,
		onError: (c) => c.json({ error: 'too_large' }, 413),
	});
	// The upload routes (see isUpload) set their own limits: DOL attachments, resume import,
	// LinkedIn import, a document version's PDF and a job update's PDF at 10 MB, company logos at 512 KB.
	app.use('/api/*', (c, next) => (isUpload(c) ? next() : apiLimit(c, next)));
	app.use('*', originCheck(deps.config.allowedOrigins));
	app.use('/api/*', loadSession(deps));
	// Google's redirect arrives without the SameSite=Strict cookie; see googleCallbackBounce.
	app.use('/api/google/callback', googleCallbackBounce);
	app.use('/api/*', requireAuth);

	app.get('/api/health', (c) => c.json({ ok: true }));
	app.get('/api/version', (c) => c.json(appVersion()));
	app.route('/api/auth', authRoutes(deps));
	app.route('/api/ai', aiRoutes(deps));
	app.route('/api/profile', profileRoutes(deps));
	app.route('/api/settings', settingsRoutes(deps));
	app.route('/api/paste', pasteRoutes(deps));
	app.route('/api/companies', companiesRoutes(deps));
	app.route('/api/jobs', jobsRoutes(deps));
	app.route('/api/jobs', jobContactsRoutes(deps));
	app.route('/api/jobs', jobInterviewsRoutes(deps));
	app.route('/api/jobs', jobTailorRoutes(deps));
	app.route('/api/jobs', jobCoverRoutes(deps));
	app.route('/api/jobs', jobAnswersRoutes(deps));
	app.route('/api/interviews', interviewsRoutes(deps));
	app.route('/api/versions', versionsRoutes(deps));
	app.route('/api/resume-assets', resumeAssetsRoutes());
	app.route('/api/pdf', pdfRoutes(deps));
	app.route('/api/contacts', contactsRoutes(deps));
	app.route('/api/interactions', interactionsRoutes(deps));
	app.route('/api/tasks', tasksRoutes(deps));
	app.route('/api/matches', matchesRoutes(deps));
	app.route('/api/boards', boardsRoutes(deps));
	app.route('/api/mail', mailRoutes(deps));
	app.route('/api/proposals', proposalsRoutes(deps));
	app.route('/api/calendar/asks', calendarAsksRoutes(deps));
	app.route('/api/drafts', draftsRoutes(deps));
	app.route('/api/offers', offersRoutes(deps));
	app.route('/api/analytics', analyticsRoutes(deps));
	app.route('/api/ask', askRoutes(deps));
	app.route('/api/today', todayRoutes(deps));
	app.route('/api/wrapup', wrapupRoutes(deps));
	app.route('/api/statuses', statusesRoutes(deps));
	// DOL tracking is off by default: these routes don't exist until it is switched on in Settings.
	for (const path of ['/api/dol/*', '/api/audit/*', '/api/attachments/*'])
		app.use(path, async (c, next) => {
			if (!dolOn(deps.db)) return c.json({ error: 'dol_off' }, 404);
			await next();
		});
	app.route('/api/dol', dolRoutes(deps));
	app.route('/api/audit', auditRoutes(deps));
	app.route('/api/attachments', attachmentsRoutes(deps));
	app.route('/api/google', googleRoutes(deps));
	app.route('/api/notify', notifyRoutes(deps));
	app.route('/api/data', dataRoutes(deps));
	app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

	// serveStatic resolves root against cwd; it also rejects path traversal.
	const webRoot = deps.webRoot ?? defaultWebRoot;
	const root = relative(process.cwd(), webRoot);
	// Every HTML page gets its own CSP style nonce (security.ts), handed to the client in a meta tag.
	// Read per request: the file is small and a rebuild must not need a restart.
	const serveIndex = async (c: Context<AppEnv>) => {
		const html = await readFile(join(webRoot, 'index.html'), 'utf8').catch(() => null);
		if (html === null) return c.notFound();
		const nonce = newCspNonce();
		c.set('cspNonce', nonce);
		return c.html(html.replace('</head>', `<meta name="csp-nonce" content="${nonce}" /></head>`));
	};
	app.use('*', async (c, next) => {
		await next();
		if (!c.res.ok) return;
		if (c.req.path.startsWith('/assets/'))
			c.header('Cache-Control', 'public, max-age=31536000, immutable');
		else if (c.res.headers.get('content-type')?.startsWith('text/html'))
			c.header('Cache-Control', 'no-cache');
	});
	app.get('/', serveIndex);
	app.get('/index.html', serveIndex);
	app.use('*', serveStatic({ root }));
	// Only extension-less paths are client routes; a missing file must 404, not get index.html.
	app.get('*', async (c) => {
		if (c.req.path.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(c.req.path)) return c.notFound();
		return serveIndex(c);
	});
	return app;
}
