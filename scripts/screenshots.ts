/**
 * Retakes the README screenshots in docs/screenshots: `pnpm screenshots`.
 *
 * Starts the built app on its own throwaway database in a temp folder, fills it with made-up demo
 * data, takes each page in light and dark, then stops the app and deletes the folder. It never
 * touches your real app or data.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { seedDemo } from './demo-seed.js';

const root = join(import.meta.dirname, '..');
const out = join(root, 'docs', 'screenshots');
const port = Number(process.env.SCREENSHOTS_PORT ?? 8199);
const base = `http://localhost:${port}`;
const user = { username: 'demo', password: 'demo-pass-123' };

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
// A day last week in New York, where the demo seed puts a filled-in DOL log.
const lastWeek = new Date(Date.now() - 7 * 86_400_000).toLocaleDateString('en-CA', {
	timeZone: 'America/New_York',
});
// A section id scrolls the page so that section sits near the top of the shot.
const PAGES: [name: string, path: string, phone: boolean, section?: string][] = [
	['today', '/', true],
	['pipeline', '/pipeline', true],
	['offers', '/offers', false],
	['dol', '/dol', false],
	['dol-log', `/dol?date=${lastWeek}`, false, 'dol-employers'],
	['analytics', '/analytics', false],
	['contacts', '/contacts', false],
];

async function main() {
	if (
		await fetch(`${base}/api/health`).then(
			() => true,
			() => false,
		)
	)
		throw new Error(`Port ${port} is in use. Set SCREENSHOTS_PORT to a free port.`);

	const dir = mkdtempSync(join(tmpdir(), 'landfall-demo-'));
	// Only what the app needs: no Gmail, ntfy, PDF service or backups.
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		TZ: 'America/New_York',
		LANDFALL_SECRET_KEY: randomBytes(32).toString('base64'),
		DATABASE_PATH: join(dir, 'landfall.db'),
		HOST: '127.0.0.1',
		PORT: String(port),
		PUBLIC_ORIGIN: base,
	};
	let server: ChildProcess | undefined;
	try {
		const made = spawnSync(
			process.execPath,
			['dist/server/cli.js', 'user:create', '--username', user.username, '--password-stdin'],
			{ cwd: root, env, input: `${user.password}\n`, encoding: 'utf8' },
		);
		if (made.status !== 0) throw new Error(`Couldn't create the demo user: ${made.stderr}`);

		server = spawn(process.execPath, ['dist/server/main.js'], { cwd: root, env, stdio: 'ignore' });
		for (let i = 0; ; i++) {
			if (
				await fetch(`${base}/api/health`).then(
					(r) => r.ok,
					() => false,
				)
			)
				break;
			if (i > 50 || server.exitCode !== null) throw new Error('The demo app did not start.');
			await new Promise((r) => setTimeout(r, 200));
		}

		await seedDemo(base, user);
		console.log(`Saved ${await shoot()} screenshots to docs/screenshots.`);
	} finally {
		server?.kill();
		rmSync(dir, { recursive: true, force: true });
	}
}

async function shoot(): Promise<number> {
	let saved = 0;
	const browser = await chromium.launch().catch((e: Error) => {
		throw new Error(
			`${e.message}\nInstall the browser once with: pnpm exec playwright install chromium`,
		);
	});
	try {
		for (const colorScheme of ['light', 'dark'] as const) {
			for (const phone of [false, true]) {
				const context = await browser.newContext({
					colorScheme,
					viewport: phone ? PHONE : DESKTOP,
					timezoneId: 'America/New_York',
				});
				await context.addInitScript(() => localStorage.setItem('lf_theme', 'system'));
				const page = await context.newPage();
				await page.goto(`${base}/login`);
				await page.getByLabel(/username/i).fill(user.username);
				await page.getByLabel(/password/i).fill(user.password);
				await page.getByRole('button', { name: /log in/i }).click();
				await page.waitForURL((u) => !u.pathname.startsWith('/login'));
				for (const [name, path, onPhone, section] of PAGES) {
					if (phone && !onPhone) continue;
					await page.goto(base + path);
					await page.waitForLoadState('networkidle');
					if (section)
						await page.evaluate((id) => {
							const el = document.querySelector(`[aria-labelledby="${id}"]`);
							// Below the sticky search bar, with a little room to spare.
							const bar = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
							if (el)
								window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - bar - 21);
						}, section);
					await page.waitForTimeout(1200);
					const file = `${name}${phone ? '-phone' : ''}-${colorScheme}.png`;
					await page.screenshot({ path: join(out, file) });
					saved++;
				}
				await context.close();
			}
		}
	} finally {
		await browser.close();
	}
	return saved;
}

main().catch((e: Error) => {
	console.error(e.message);
	process.exit(1);
});
