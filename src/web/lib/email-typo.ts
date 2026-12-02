/** Misspelled mail providers and endings, mapped to what was surely meant. */
const PROVIDERS: Record<string, string> = {
	gmial: 'gmail',
	gamil: 'gmail',
	gmai: 'gmail',
	gmal: 'gmail',
	gnail: 'gmail',
	gmaill: 'gmail',
	hotmial: 'hotmail',
	hotmal: 'hotmail',
	hotmai: 'hotmail',
	yahooo: 'yahoo',
	yaho: 'yahoo',
	yhoo: 'yahoo',
	outlok: 'outlook',
	outllok: 'outlook',
	outloo: 'outlook',
	iclod: 'icloud',
	icoud: 'icloud',
	icluod: 'icloud',
	iclould: 'icloud',
};
const ENDINGS: Record<string, string> = { con: 'com', cmo: 'com', comm: 'com', cm: 'com' };

/** "pat@gmial.con" → "pat@gmail.com"; null when nothing looks mistyped. */
export function emailTypo(addr: string): string | null {
	const at = addr.trim().lastIndexOf('@');
	if (at < 1) return null;
	const local = addr.trim().slice(0, at);
	const domain = addr
		.trim()
		.slice(at + 1)
		.toLowerCase();
	const labels = domain.split('.');
	if (labels.length < 2) return null;
	const last = labels.length - 1;
	const fixed = labels
		.map((l, i) => (i === last ? (ENDINGS[l] ?? l) : (PROVIDERS[l] ?? l)))
		.join('.');
	return fixed === domain ? null : `${local}@${fixed}`;
}
