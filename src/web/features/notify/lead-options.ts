/** "Also before it starts" choices, in minutes; 0 is off. Shared by Settings and the interview form. */
export const LEAD_MINUTE_OPTIONS: { value: number; label: string }[] = [
	{ value: 0, label: 'Off' },
	{ value: 15, label: '15 min' },
	{ value: 30, label: '30 min' },
	{ value: 60, label: '1 hour' },
	{ value: 120, label: '2 hours' },
];

const label = (minutes: number) => {
	if (minutes % 60 !== 0) return `${minutes} min`;
	const h = minutes / 60;
	return h === 1 ? '1 hour' : `${h} hours`;
};

/** The choices, plus `current` in order when it isn't one of them (set elsewhere), so it still shows. */
export function leadOptionsWith(current: number): { value: number; label: string }[] {
	if (LEAD_MINUTE_OPTIONS.some((o) => o.value === current)) return LEAD_MINUTE_OPTIONS;
	return [...LEAD_MINUTE_OPTIONS, { value: current, label: label(current) }].sort(
		(a, b) => a.value - b.value,
	);
}
