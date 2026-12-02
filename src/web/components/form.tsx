import type * as React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Native select styled like the shadcn input (native keeps phones' pickers). It may shrink below
 * its longest option, so a long job title in a list never pushes a form or dialog wider than the
 * screen; the chosen option is cut off instead.
 */
export const selectCls =
	'h-11 min-w-0 max-w-full rounded-md border border-input bg-transparent px-g13 text-body md:h-9';

/** Label + input pair; `id` defaults to `name`. */
export function Field({ label, id, ...props }: { label: string } & React.ComponentProps<'input'>) {
	const fieldId = id ?? props.name;
	return (
		<div className="grid gap-g8">
			<Label htmlFor={fieldId}>{label}</Label>
			<Input id={fieldId} className="h-11 md:h-9" {...props} />
		</div>
	);
}

const parts = (date: string) => {
	const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
	return { y, m, d, utc: new Date(Date.UTC(y, m - 1, d)) };
};

/** "2026-11-01" → "Nov 1". Plain calendar math, no time zone. */
export function monthDay(date: string): string {
	const { d, utc } = parts(date);
	return `${utc.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${d}`;
}

/** "2026-11-01" → "Nov 1" (this year) or "Nov 1, 2025". */
export function shortDate(date: string, thisYear = new Date().getFullYear()): string {
	const { y } = parts(date);
	return y === thisYear ? monthDay(date) : `${monthDay(date)}, ${y}`;
}

/** "2026-11-01" → "Sun". */
export const weekday = (date: string) =>
	parts(date).utc.toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' });

/** "2026-11-03" → "11/03", the WS5 date column. */
export const ws5Date = (date: string) => `${date.slice(5, 7)}/${date.slice(8, 10)}`;

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
