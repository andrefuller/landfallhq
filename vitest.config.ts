import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// Half the cores: with every core busy, the 1,900-test suite timed out at random on a 12-core
		// Mac (load ~90) while each failing file passed alone. Half keeps a full run green.
		maxWorkers: '50%',
		globalSetup: ['src/server/test/tmpdir-setup.ts'],
		projects: [
			{
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/server/**/*.test.ts', 'src/shared/**/*.test.ts', 'scripts/**/*.test.ts'],
				},
			},
			{
				plugins: [react()],
				resolve: { alias: { '@': fileURLToPath(new URL('./src/web', import.meta.url)) } },
				test: {
					name: 'web',
					environment: 'jsdom',
					// One jsdom per worker instead of one per file, with each file still isolated in its
					// own VM context: the web run went from 30.6 s to 17.4 s (2026-11-10).
					pool: 'vmThreads',
					include: ['src/web/**/*.test.{ts,tsx}'],
					setupFiles: ['src/web/test-setup.ts'],
					// Each file's first test pays jsdom/React warm-up: ~300ms alone, but with 20+
					// parallel jsdom workers on a busy CPU it once hit the 5s default.
					testTimeout: 15000,
				},
			},
		],
	},
});
