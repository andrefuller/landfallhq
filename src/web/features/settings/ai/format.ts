/** 1234 → "1.2k", 999 → "999", 1_250_000 → "1.3M". */
export function compact(n: number): string {
	const trim = (v: number) => String(Math.round(v * 10) / 10);
	if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
	if (n >= 1000) return `${trim(n / 1000)}k`;
	return String(n);
}

/** 3 → "$3.00", 0.075 → "$0.075". */
export const price = (n: number) =>
	`$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/** "$3.00 · $15.00 per M tokens" (input · output), or undefined when the list has no prices. */
export const priceText = (m: { inputPerMTok?: number; outputPerMTok?: number }) =>
	m.inputPerMTok !== undefined && m.outputPerMTok !== undefined
		? `${price(m.inputPerMTok)} · ${price(m.outputPerMTok)} per M tokens`
		: undefined;

/** "2026-11" → "November". */
export function monthName(month: string): string {
	const [y, m] = month.split('-').map(Number);
	return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)).toLocaleString('en-US', {
		month: 'long',
		timeZone: 'UTC',
	});
}
