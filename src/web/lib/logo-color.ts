const SIZE = 64;

/**
 * The logo's main color from RGBA pixel data, as '#rrggbb', or '' when it has none (black, white,
 * grey, or no color covering 3% of the visible pixels). Not darkened: the server does that.
 */
export function dominantColor(data: ArrayLike<number>): string {
	const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
	let visible = 0;
	for (let i = 0; i + 3 < data.length; i += 4) {
		const r = data[i] as number;
		const g = data[i + 1] as number;
		const b = data[i + 2] as number;
		if ((data[i + 3] as number) < 200) continue;
		visible++;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		if (max < 40 || min > 225 || (max - min) / max < 0.25) continue;
		const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
		const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
		s.n++;
		s.r += r;
		s.g += g;
		s.b += b;
		buckets.set(key, s);
	}
	let top: { n: number; r: number; g: number; b: number } | undefined;
	for (const s of buckets.values()) if (!top || s.n > top.n) top = s;
	if (!top || top.n < visible * 0.03) return '';
	const n = top.n;
	const hex = (v: number) =>
		Math.round(v / n)
			.toString(16)
			.padStart(2, '0');
	return `#${hex(top.r)}${hex(top.g)}${hex(top.b)}`;
}

/** Draws the (same-origin) logo into a 64x64 canvas and reads its main color. */
export function logoColor(img: CanvasImageSource, w: number, h: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) return '';
	ctx.drawImage(img, 0, 0, w, h, 0, 0, SIZE, SIZE);
	return dominantColor(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

/** Loads a same-origin logo URL and reads its main color. The card's seam for tests (no canvas in jsdom). */
export function readLogoColor(src: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => {
			try {
				resolve(logoColor(img, img.naturalWidth, img.naturalHeight));
			} catch (e) {
				reject(e);
			}
		};
		img.onerror = () => reject(new Error('logo did not load'));
		img.src = src;
	});
}
