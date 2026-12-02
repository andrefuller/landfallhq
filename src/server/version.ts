import { readFileSync } from 'node:fs';
import type { AppVersion } from '../shared/api.js';

// src/server/version.ts and dist/server/version.js both sit two levels below package.json.
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
	version: string;
};

/** A short or full SHA, with `-dirty` when the tree had uncommitted changes at build time. */
const COMMIT = /^[0-9a-f]{7,40}(-dirty)?$/;

/**
 * The version comes from package.json; the commit is stamped into the Docker image at build
 * time (`LANDFALL_COMMIT`, see the Dockerfile). Outside Docker there is no commit.
 */
export function appVersion(env: NodeJS.ProcessEnv = process.env): AppVersion {
	const commit = env.LANDFALL_COMMIT?.trim() ?? '';
	return { version: pkg.version, commit: COMMIT.test(commit) ? commit : null };
}
