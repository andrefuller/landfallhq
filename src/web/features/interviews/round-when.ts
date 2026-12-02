import type { InterviewRow } from '../../../shared/api';

type Opts = { locale?: string; timeZone?: string };

/** "45 min", "1 h", "1 h 30 min". */
export function durationLabel(min: number): string {
	const h = Math.floor(min / 60);
	const m = min % 60;
	if (h === 0) return `${m} min`;
	return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/**
 * When a round is, on one short line: "Wed, Nov 11 · 1:31 – 2:16 AM (45 min)". The year shows only
 * when it isn't this year. Pass the settings' zone; without one it uses the browser's.
 */
export function roundWhen(
	startsAt: string,
	durationMin: number,
	now: number,
	o: Opts = {},
): string {
	const start = new Date(startsAt);
	const end = new Date(start.getTime() + durationMin * 60_000);
	const year = (d: Date) =>
		new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: o.timeZone }).format(d);
	const day = new Intl.DateTimeFormat(o.locale, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		...(year(start) === year(new Date(now)) ? {} : { year: 'numeric' }),
		timeZone: o.timeZone,
	}).format(start);
	const times = new Intl.DateTimeFormat(o.locale, {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: o.timeZone,
	})
		.formatRange(start, end)
		// ICU puts thin and narrow no-break spaces around the dash and before AM/PM.
		.replace(/[\u2009\u202f]/g, ' ');
	return `${day} · ${times} (${durationLabel(durationMin)})`;
}

/** The soonest round still to come that isn't cancelled, or null. */
export function nextRoundId(
	rounds: Pick<InterviewRow, 'id' | 'startsAt' | 'outcome'>[],
	now: number,
): number | null {
	let best: { id: number; at: number } | null = null;
	for (const r of rounds) {
		const at = Date.parse(r.startsAt);
		if (r.outcome === 'cancelled' || Number.isNaN(at) || at <= now) continue;
		if (!best || at < best.at) best = { id: r.id, at };
	}
	return best?.id ?? null;
}
