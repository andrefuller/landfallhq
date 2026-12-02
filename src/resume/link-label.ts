/**
 * What a contact link shows: its display text, or, when that was left empty, its address made
 * short ("example.com", "in/jane-doe", "github.com/jane-doe"). Empty when neither is set.
 */
export function linkLabel(text: string | undefined, url: string | undefined): string {
	const shown = text?.trim();
	if (shown) return shown;
	const short = (url ?? '')
		.trim()
		.replace(/^https?:\/\//i, '')
		.replace(/^www\./i, '')
		.replace(/\/+$/, '');
	return short.replace(/^linkedin\.com\/(in\/)/i, '$1');
}
