import type { Context } from 'hono';
import { contentDisposition } from '../dol/files.js';

// pdf-lib, fflate and TextEncoder all return bytes over a plain ArrayBuffer.
export const download = (c: Context, bytes: Uint8Array, type: string, fileName: string) =>
	c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
		'Content-Type': type,
		'Content-Disposition': contentDisposition(fileName),
		'X-Content-Type-Options': 'nosniff',
	});
