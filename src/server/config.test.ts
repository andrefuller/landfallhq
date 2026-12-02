import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const key = Buffer.alloc(32, 1).toString('base64');

describe('loadConfig', () => {
	it('loads valid env', () => {
		const c = loadConfig({ LANDFALL_SECRET_KEY: key, PUBLIC_ORIGIN: 'http://localhost:8090' });
		expect(c.port).toBe(8090);
		expect(c.databasePath).toBe('./data/landfall.db');
		expect(c.cookieSecure).toBe(false);
		expect(c.allowedOrigins).toEqual(['http://localhost:8090']);
		expect(c.secretKey.length).toBe(32);
		expect(c.host).toBe('127.0.0.1');
	});

	it('https origin sets cookieSecure', () => {
		const c = loadConfig({
			LANDFALL_SECRET_KEY: key,
			PUBLIC_ORIGIN: 'https://landfallhq.tail1234.ts.net',
		});
		expect(c.cookieSecure).toBe(true);
	});

	it('ALLOWED_ORIGINS adds extra origins', () => {
		const c = loadConfig({ LANDFALL_SECRET_KEY: key, ALLOWED_ORIGINS: 'http://localhost:5173' });
		expect(c.allowedOrigins).toEqual(['http://localhost:8090', 'http://localhost:5173']);
	});

	it('a PUBLIC_ORIGIN without a scheme fails at startup instead of allowing origin "null"', () => {
		expect(() => loadConfig({ LANDFALL_SECRET_KEY: key, PUBLIC_ORIGIN: 'localhost:8090' })).toThrow(
			/PUBLIC_ORIGIN: "localhost:8090" is not an http\(s\) origin/,
		);
	});

	it('GOTENBERG_URL is optional and must be http(s)', () => {
		expect(loadConfig({ LANDFALL_SECRET_KEY: key }).gotenbergUrl).toBeNull();
		expect(loadConfig({ LANDFALL_SECRET_KEY: key, GOTENBERG_URL: '' }).gotenbergUrl).toBeNull();
		expect(
			loadConfig({ LANDFALL_SECRET_KEY: key, GOTENBERG_URL: 'http://gotenberg:3000' }).gotenbergUrl,
		).toBe('http://gotenberg:3000');
		expect(() =>
			loadConfig({ LANDFALL_SECRET_KEY: key, GOTENBERG_URL: 'file:///etc/passwd' }),
		).toThrow(/GOTENBERG_URL/);
	});

	it('throws when key missing', () => {
		expect(() => loadConfig({})).toThrow(ConfigError);
		expect(() => loadConfig({})).toThrow(/LANDFALL_SECRET_KEY/);
	});

	it('throws when key not 32 bytes', () => {
		const short = Buffer.alloc(16, 1).toString('base64');
		expect(() => loadConfig({ LANDFALL_SECRET_KEY: short })).toThrow(/LANDFALL_SECRET_KEY/);
	});

	it('throws when key not base64', () => {
		expect(() => loadConfig({ LANDFALL_SECRET_KEY: '!!!not-base64!!!'.repeat(3) })).toThrow(
			/LANDFALL_SECRET_KEY/,
		);
	});

	it('reads NTFY_URL and BACKUP_DIR; empty means null', () => {
		const none = loadConfig({ LANDFALL_SECRET_KEY: key });
		expect([none.ntfyUrl, none.backupDir]).toEqual([null, null]);
		const empty = loadConfig({ LANDFALL_SECRET_KEY: key, NTFY_URL: '', BACKUP_DIR: '' });
		expect([empty.ntfyUrl, empty.backupDir]).toEqual([null, null]);
		const set = loadConfig({
			LANDFALL_SECRET_KEY: key,
			NTFY_URL: 'http://ntfy:80',
			BACKUP_DIR: '/backups',
		});
		expect([set.ntfyUrl, set.backupDir]).toEqual(['http://ntfy:80', '/backups']);
	});

	it('rejects a non-http NTFY_URL and a relative BACKUP_DIR', () => {
		expect(() => loadConfig({ LANDFALL_SECRET_KEY: key, NTFY_URL: 'file:///etc/passwd' })).toThrow(
			/NTFY_URL/,
		);
		expect(() => loadConfig({ LANDFALL_SECRET_KEY: key, BACKUP_DIR: 'backups' })).toThrow(
			/BACKUP_DIR/,
		);
	});
});
