import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

const brand = join(import.meta.dirname, '..', 'docs', 'brand');
const read = (file: string) => readFileSync(join(brand, file), 'utf8');
/** The home-screen icon (the planted l word on navy), its Android safe-zone cut, and the browser-tab icon. */
const app = read('app-icon.svg');
const maskable = read('app-icon-maskable.svg');
const favicon = read('favicon.svg');

const PNGS: Array<[file: string, svg: string, size: number]> = [
	['favicon-16.png', favicon, 16],
	['favicon-32.png', favicon, 32],
	['favicon-48.png', favicon, 48],
	['apple-touch-icon.png', app, 180],
	['icon-192.png', app, 192],
	['icon-512.png', app, 512],
	['icon-maskable-512.png', maskable, 512],
];
/** iOS turns transparency black, so these are written without an alpha channel. */
const OPAQUE = new Set([
	'apple-touch-icon.png',
	'icon-192.png',
	'icon-512.png',
	'icon-maskable-512.png',
]);

const chunk = (type: string, data: Buffer) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([len, body, crc]);
};

/** An RGB PNG (colour type 2) from RGBA pixels, dropping the alpha of a fully opaque image. */
export function opaquePng(rgba: Uint8Array, width: number, height: number): Buffer {
	const rows = Buffer.alloc(height * (1 + width * 3));
	for (let y = 0; y < height; y++) {
		const row = y * (1 + width * 3);
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			rows.set(rgba.subarray(i, i + 3), row + 1 + x * 3);
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

/** A .ico holding PNG images (supported by every current browser). */
export function ico(images: Array<{ size: number; png: Buffer }>): Buffer {
	const head = Buffer.alloc(6 + images.length * 16);
	head.writeUInt16LE(1, 2);
	head.writeUInt16LE(images.length, 4);
	let offset = head.length;
	images.forEach(({ size, png }, i) => {
		const e = 6 + i * 16;
		head[e] = size % 256;
		head[e + 1] = size % 256;
		head.writeUInt16LE(1, e + 4);
		head.writeUInt16LE(32, e + 6);
		head.writeUInt32LE(png.length, e + 8);
		head.writeUInt32LE(offset, e + 12);
		offset += png.length;
	});
	return Buffer.concat([head, ...images.map((i) => i.png)]);
}

export async function buildIcons(outDir: string): Promise<string[]> {
	mkdirSync(outDir, { recursive: true });
	const pngs = new Map<string, Buffer>();
	const written = PNGS.map(([file, svg, size]) => {
		const image = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render();
		const png = OPAQUE.has(file)
			? opaquePng(image.pixels, image.width, image.height)
			: image.asPng();
		pngs.set(file, png);
		writeFileSync(join(outDir, file), png);
		return join(outDir, file);
	});
	const icoFile = join(outDir, 'favicon.ico');
	writeFileSync(
		icoFile,
		ico([16, 32, 48].map((size) => ({ size, png: pngs.get(`favicon-${size}.png`) as Buffer }))),
	);
	written.push(icoFile);
	for (const file of ['favicon.svg', 'icon-mono.svg']) {
		copyFileSync(join(brand, file), join(outDir, file));
		written.push(join(outDir, file));
	}
	return written;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const files = await buildIcons(process.argv[2] ?? 'public/icons');
	console.log(files.join('\n'));
}
