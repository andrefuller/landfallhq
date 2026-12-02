import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MAX_UPLOAD, MULTIPART_OVERHEAD } from '../../shared/api.js';
import { badRequest } from './params.js';

export const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
export const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/** A multipart route's body limit: MAX_UPLOAD plus room for boundaries and part headers. */
export const uploadLimit = bodyLimit({
	maxSize: MAX_UPLOAD + MULTIPART_OVERHEAD,
	onError: (c) => c.json({ error: 'too_large' }, 413),
});

/**
 * The multipart `file` of an import upload, read in memory, or the error Response to return:
 * 400 without a file, 413 over MAX_UPLOAD, 400 bad_file for the wrong extension or magic bytes.
 */
export async function importFile(
	c: Context,
	ext: string,
	magic: number[],
): Promise<Uint8Array | Response> {
	const form = await c.req.parseBody().catch(() => null);
	const file = form?.file;
	if (!(file instanceof File)) return c.json(badRequest, 400);
	if (file.size > MAX_UPLOAD) return c.json({ error: 'too_large' }, 413);
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!file.name.toLowerCase().endsWith(ext) || !magic.every((b, i) => bytes[i] === b))
		return c.json({ error: 'bad_file' }, 400);
	return bytes;
}
