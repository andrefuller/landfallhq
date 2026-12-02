// Dates, times and lengths written the way an answer says them, so the AI copies them as given.

/** A YYYY-MM-DD day as "Thu, Nov 19". */
export const dayLabel = (day: string): string =>
	new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});

/** A moment's clock time in `tz`, as "1:00 PM". */
export const timeLabel = (iso: string, tz: string): string =>
	new Date(iso)
		.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })
		// Some ICU versions put a narrow no-break space before AM/PM.
		.replace(/\s/g, ' ');

const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Minutes as "30 minutes", "1 hour", "3 hours" or "1 hour 30 minutes". */
export const lengthLabel = (min: number): string => {
	const h = Math.floor(min / 60);
	const m = min % 60;
	if (h === 0) return unit(m, 'minute');
	return m === 0 ? unit(h, 'hour') : `${unit(h, 'hour')} ${unit(m, 'minute')}`;
};
