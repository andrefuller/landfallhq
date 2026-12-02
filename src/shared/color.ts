// A company's document color: '#rrggbb' read from its logo, darkened at render time so the
// accents on the resume and cover letter stay readable on white.

export const HEX = /^#[0-9a-f]{6}$/;

const channels = (hex: string): [number, number, number] => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
];

const luminance = ([r, g, b]: [number, number, number]): number => {
	const lin = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const toHex = (rgb: number[]): string =>
	`#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** WCAG contrast ratio of the color against white (1 to 21). */
export function contrastOnWhite(hex: string): number {
	return 1.05 / (luminance(channels(hex.toLowerCase())) + 0.05);
}

/** The color, darkened (RGB times 0.92, repeatedly) until it reads at 4.5:1 on white; null if not a hex. */
export function readableAccent(hex: string): string | null {
	const h = hex.toLowerCase();
	if (!HEX.test(h)) return null;
	let rgb = channels(h);
	let out = h;
	while (contrastOnWhite(out) < 4.5) {
		rgb = rgb.map((c) => c * 0.92) as [number, number, number];
		out = toHex(rgb);
	}
	return out;
}
