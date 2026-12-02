import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { company } from '../db/schema.js';
import { removeUpload, saveUpload } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import { findIconLinks } from '../net/html.js';
import { safeFetch } from '../net/safe-fetch.js';

/** Logos, fetched or supplied, are at most this size. */
export const MAX_LOGO = 512 * 1024;

export const logosDir = (databasePath: string) => join(dirname(databasePath), 'logos');

/** The URL of a company logo; `v` busts the cache when the logo changes. */
export const logoUrl = (id: number, storedName: string | null, logoUpdatedAt: number | null) =>
	storedName ? `/api/companies/${id}/logo?v=${logoUpdatedAt ?? 0}` : null;

/**
 * The next `logo_updated_at`: now, but always past the previous one, so it also works as a
 * generation that an in-flight Refresh checks before storing its logo.
 */
export const nextLogoStamp = (prev: number | null, now: number) => Math.max(now, (prev ?? 0) + 1);

/** On a logo change: the document color is read again from the new logo, unless you set it. */
export const resetDocColor = (editedFields: string[]): { docColor?: null } =>
	editedFields.includes('docColor') ? {} : { docColor: null };

export type LogoMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/x-icon';

const startsWith = (b: Uint8Array, magic: number[], at = 0) =>
	magic.every((m, i) => b[at + i] === m);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** The image type by magic bytes (never by claimed type); SVG is deliberately not accepted. */
export function sniffImage(b: Uint8Array): LogoMime | null {
	if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
	if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
	if (startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a'))) return 'image/gif';
	if (startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8)) return 'image/webp';
	if (startsWith(b, [0, 0, 1, 0])) return 'image/x-icon';
	return null;
}

const MAX_CANDIDATES = 6;

/** First icon candidate (apple-touch-icon, icon, og:image, /favicon.ico) that is really an image. */
export async function fetchLogo(
	homepageUrl: string,
	html: string | null,
	fetcher: typeof safeFetch = safeFetch,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
	for (const url of findIconLinks(html ?? '', homepageUrl).slice(0, MAX_CANDIDATES)) {
		const res = await fetcher(url, { maxBytes: MAX_LOGO, accept: 'image/*' });
		if (!res.ok) continue;
		const mime = sniffImage(res.bytes);
		if (mime) return { bytes: res.bytes, mime };
	}
	return null;
}

/**
 * Stores a logo they supplied: checked like fetched logos, marked as their edit (`'logo'` in
 * edited_fields) so enrichment never replaces it, and the previous file removed. The fresh read
 * and write are one synchronous step, like enrichment's commit.
 */
export function storeLogo(deps: Deps, companyId: number, bytes: Uint8Array): 'ok' | 'bad_file' {
	const mime = bytes.length <= MAX_LOGO ? sniffImage(bytes) : null;
	if (!mime) return 'bad_file';
	const dir = logosDir(deps.config.databasePath);
	const stored = saveUpload(dir, bytes);
	const fresh = deps.db.select().from(company).where(eq(company.id, companyId)).get();
	if (!fresh) {
		removeUpload(dir, stored);
		return 'ok';
	}
	deps.db
		.update(company)
		.set({
			logoStoredName: stored,
			logoMime: mime,
			editedFields: [...new Set([...fresh.editedFields, 'logo'])],
			...resetDocColor(fresh.editedFields),
			logoUpdatedAt: nextLogoStamp(fresh.logoUpdatedAt, (deps.now ?? Date.now)()),
		})
		.where(eq(company.id, companyId))
		.run();
	if (fresh.logoStoredName) removeUpload(dir, fresh.logoStoredName);
	return 'ok';
}

/**
 * Back to initials: removes the file and the `'logo'` mark, so a later Refresh fetches one again.
 * A Refresh already running when this happens stores no logo (see enrich's commit).
 */
export function removeLogo(deps: Deps, companyId: number): void {
	const fresh = deps.db.select().from(company).where(eq(company.id, companyId)).get();
	if (!fresh) return;
	deps.db
		.update(company)
		.set({
			logoStoredName: null,
			logoMime: null,
			editedFields: fresh.editedFields.filter((f) => f !== 'logo'),
			...resetDocColor(fresh.editedFields),
			logoUpdatedAt: nextLogoStamp(fresh.logoUpdatedAt, (deps.now ?? Date.now)()),
		})
		.where(eq(company.id, companyId))
		.run();
	if (fresh.logoStoredName) removeUpload(logosDir(deps.config.databasePath), fresh.logoStoredName);
}
