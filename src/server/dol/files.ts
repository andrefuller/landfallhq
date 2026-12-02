import { randomUUID } from 'node:crypto';
import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';

import { MAX_UPLOAD } from '../../shared/api.js';

export { MAX_UPLOAD };

/** Allowed proof types by extension; the claimed MIME must match it. */
const TYPES: Record<string, string> = {
	'.pdf': 'application/pdf',
	'.eml': 'message/rfc822',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.txt': 'text/plain',
};

const MAGIC: Record<string, number[]> = {
	'application/pdf': [0x25, 0x50, 0x44, 0x46], // %PDF
	'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
	'image/jpeg': [0xff, 0xd8, 0xff],
};

/**
 * Claimed types also accepted per stored type. Browsers report '' or octet-stream for .eml when no
 * mail app is registered (common on Windows); the extension still decides what is stored.
 */
const ALSO_CLAIMED: Record<string, string[]> = {
	'message/rfc822': ['', 'application/octet-stream'],
};

/** The stored MIME for an allowed upload, or null. Checks extension, claimed type and magic bytes. */
export function checkUpload(fileName: string, claimed: string, bytes: Uint8Array): string | null {
	const mime = TYPES[extname(fileName).toLowerCase()];
	if (!mime || bytes.length === 0 || bytes.length > MAX_UPLOAD) return null;
	const type = (claimed.split(';')[0] ?? '').trim().toLowerCase();
	if (type !== mime && !ALSO_CLAIMED[mime]?.includes(type)) return null;
	const magic = MAGIC[mime];
	if (magic && !magic.every((b, i) => bytes[i] === b)) return null;
	return mime;
}

/** Display name only (never a path): last segment, no control or bidi characters, capped. */
export const cleanFileName = (name: string) =>
	(name.split(/[/\\]/).pop() ?? '')
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
		.trim()
		.slice(-200) || 'file';

export const uploadsDir = (databasePath: string) => join(dirname(databasePath), 'uploads');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const pathOf = (dir: string, storedName: string) => {
	if (!UUID.test(storedName)) throw new Error('invalid stored name');
	return join(dir, storedName);
};

/** Writes the bytes under a fresh uuid and returns that name. */
export function saveUpload(dir: string, bytes: Uint8Array): string {
	mkdirSync(dir, { recursive: true });
	const storedName = randomUUID();
	writeFileSync(pathOf(dir, storedName), bytes, { flag: 'wx' });
	return storedName;
}

export function openUpload(dir: string, storedName: string) {
	const path = pathOf(dir, storedName);
	if (!existsSync(path)) return null;
	return {
		size: statSync(path).size,
		stream: Readable.toWeb(createReadStream(path)) as ReadableStream,
	};
}

/** The stored bytes, or null when the file is missing or unreadable. */
export function readUpload(dir: string, storedName: string): Uint8Array | null {
	try {
		return readFileSync(pathOf(dir, storedName));
	} catch {
		return null;
	}
}

export const removeUpload = (dir: string, storedName: string) =>
	rmSync(pathOf(dir, storedName), { force: true });

/** RFC 6266/5987 attachment header: ASCII fallback plus UTF-8 filename*. */
export function contentDisposition(fileName: string): string {
	const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
	const encoded = encodeURIComponent(fileName).replace(
		/['()*]/g,
		(ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
