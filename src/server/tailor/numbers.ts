// Finds every number in a piece of text, written as digits or as words, so the H1 check can
// compare them on value ("30%" = "thirty percent", "$2B" = "2 billion").

export type FoundNumber = {
	value: number;
	/** The text as written, including any percent sign or span unit. */
	raw: string;
	percent: boolean;
	/** Set when the number is followed by year(s) or month(s): a span of time. */
	span?: 'year' | 'month';
	index: number;
};

const SMALL: Record<string, number> = {
	zero: 0,
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
	thirteen: 13,
	fourteen: 14,
	fifteen: 15,
	sixteen: 16,
	seventeen: 17,
	eighteen: 18,
	nineteen: 19,
	twenty: 20,
	thirty: 30,
	forty: 40,
	fifty: 50,
	sixty: 60,
	seventy: 70,
	eighty: 80,
	ninety: 90,
};
const SCALE: Record<string, number> = {
	thousand: 1e3,
	million: 1e6,
	billion: 1e9,
	trillion: 1e12,
};
const LETTER_SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9 };

const WORD = `(?:${Object.keys(SMALL).join('|')}|hundreds?|thousands?|millions?|billions?|trillions?|dozens?|decades?|half|halves|thirds?|quarters?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?)`;
// "half a century", "half a decade": a span of years.
const HALF_SPAN = /(?<![\p{L}\p{N}])half[\s-]+an?[\s-]+(century|decade)(?![\p{L}])/giu;
const ORDINAL: Record<string, number> = {
	first: 1,
	second: 2,
	third: 3,
	fourth: 4,
	fifth: 5,
	sixth: 6,
	seventh: 7,
	eighth: 8,
	ninth: 9,
	tenth: 10,
};
// "the first engineer", "our third hire": a rank among people is a claim, compared on value like
// "1st". Only before a person, so "first time", "at first" and "third quarter" stay words.
const ORDINAL_PERSON = new RegExp(
	`(?<![\\p{L}\\p{N}])(${Object.keys(ORDINAL).join('|')})(?=\\s+(?:engineer|developer|designer|programmer|architect|scientist|analyst|manager|lead|pm|hire|employee|member|teammate|staffer|recruit|person)s?(?![\\p{L}]))`,
	'giu',
);
const ORDINAL_DIVISOR: Record<string, number> = {
	fifth: 5,
	sixth: 6,
	seventh: 7,
	eighth: 8,
	ninth: 9,
	tenth: 10,
};
/**
 * Every decimal digit as ASCII ("٩٠" → "90", "९०" → "90"), so a number in another script is
 * compared like any other. Unicode keeps each script's digits as one run from 0 to 9, so a
 * digit's value is how far it sits from the start of its run.
 */
export function asciiDigits(s: string): string {
	return s.replace(/\p{Nd}/gu, (d) => {
		const cp = d.codePointAt(0) as number;
		let start = cp;
		while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
		return String((cp - start) % 10);
	});
}

// Digits, optionally with a currency sign, thousands commas, decimals and a scale (2B, 3 million).
// Not glued to a letter ("EC2", "B2B"), except a lone "x" ("x10"); a comma or period only
// joins digit to digit, so "12 services,40 teams" still sees 40.
const NUMERAL =
	/(?<!\d[.,])(?:(?<=(?<![\p{L}\p{N}])x)|(?<![\p{L}\p{N}]))([$€£]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:(k|m|bn|b)(?![\p{L}\p{N}])|\s*(thousand|million|billion|trillion)(?![\p{L}]))?/giu;
const WORDS = new RegExp(
	`(?<![\\p{L}\\p{N}])${WORD}(?:(?:\\s+|-)${WORD})*(?![\\p{L}\\p{N}])(?![\\s-]*part(?:y|ies)(?![\\p{L}]))`,
	'giu',
);
// "threefold", "tenfold". "two-fold" and "2-fold" are already read as two and 2.
const FOLD = new RegExp(
	`(?<![\\p{L}\\p{N}])(${Object.keys(SMALL).join('|')})fold(?![\\p{L}\\p{N}])`,
	'giu',
);
// Plural scale words say "many" without a value; they never match anything.
const VAGUE = new Set(['dozens', 'hundreds', 'thousands', 'millions', 'billions', 'trillions']);
const PERCENT = /^\s*(?:%|percent(?![\p{L}])|per\s+cent(?![\p{L}])|pct(?![\p{L}]))/iu;
const MULTIPLIER =
	/(?<![\p{L}\p{N}])(twice|doubl(?:e|ed|es|ing)|tripl(?:e|ed|es|ing)|quadrupl(?:e|ed|es|ing)|halv(?:ed|ing))(?![\p{L}\p{N}])/giu;
// "7 years", "8+ years". A hyphenated "7-year effort" is an adjective: a plain number.
const SPAN = /^(\s*\+)?\s+(years?|months?|decades?)(?![\p{L}])/iu;

function wordValue(words: string[]): { value: number; decades: boolean } {
	if (words.some((w) => VAGUE.has(w)) || (words.length === 1 && words[0] === 'decades')) {
		return { value: Number.NaN, decades: words.includes('decades') };
	}
	let total = 0;
	let cur = 0;
	let decades = false;
	for (const w of words) {
		const base = w.replace(/s$/, '');
		if (w in SMALL) cur += SMALL[w] as number;
		else if (w === 'half' || w === 'halves') cur = (cur || 1) / 2;
		else if (base === 'third' || base === 'quarter' || base in ORDINAL_DIVISOR) {
			const d = base === 'third' ? 3 : base === 'quarter' ? 4 : (ORDINAL_DIVISOR[base] as number);
			// "two thirds" is a share; "twelve quarters" or "six thirds" counts periods, as "12
			// quarters" does: a count at or above the fraction's size keeps its value.
			if (cur < d) cur = (cur || 1) / d;
		} else if (base === 'hundred') cur = (cur || 1) * 100;
		else if (base === 'dozen') cur = (cur || 1) * 12;
		else if (base === 'decade') {
			cur = (cur || 1) * 10;
			decades = true;
		} else if (base in SCALE) {
			total += (cur || 1) * (SCALE[base] as number);
			cur = 0;
		}
	}
	return { value: total + cur, decades };
}

/** Every number in `text`, in order of appearance. */
export function numbersIn(text: string): FoundNumber[] {
	const out: FoundNumber[] = [];
	let masked = text;

	for (const m of text.matchAll(NUMERAL)) {
		const [whole, currency, int, dec, letter, word] = m;
		let value = Number(`${(int as string).replace(/,/g, '')}${dec ? `.${dec}` : ''}`);
		if (letter) value *= LETTER_SCALE[letter.toLowerCase()] as number;
		if (word) value *= SCALE[word.toLowerCase()] as number;
		out.push(finish(text, m.index, whole, value, Boolean(currency || letter || word)));
		masked =
			masked.slice(0, m.index) + ' '.repeat(whole.length) + masked.slice(m.index + whole.length);
	}

	const mask = (index: number, length: number) => {
		masked = masked.slice(0, index) + ' '.repeat(length) + masked.slice(index + length);
	};
	for (const m of masked.matchAll(HALF_SPAN)) {
		const unit = (m[1] as string).toLowerCase();
		out.push({
			value: unit === 'century' ? 50 : 5,
			raw: m[0],
			percent: false,
			span: 'year',
			index: m.index,
		});
		mask(m.index, m[0].length);
	}
	for (const m of masked.matchAll(ORDINAL_PERSON)) {
		const value = ORDINAL[(m[1] as string).toLowerCase()] as number;
		out.push({ value, raw: m[0], percent: false, index: m.index });
		mask(m.index, m[0].length);
	}

	for (const m of masked.matchAll(WORDS)) {
		const words = m[0].toLowerCase().split(/[\s-]+/);
		// A bare "one" is a pronoun far more often than a count ("one of the leads").
		if (words.length === 1 && words[0] === 'one') continue;
		const use = fractionUse(text, m.index, m[0], words);
		if (!use.ok) continue;
		const { value, decades } = wordValue(words);
		if (use.century) {
			const raw = m[0] + use.century;
			out.push({
				value: value * 100,
				raw: raw.trim(),
				percent: false,
				span: 'year',
				index: m.index,
			});
			continue;
		}
		const found = finish(text, m.index, m[0], value, false);
		// "a decade", "two decades": a span of years without a following unit.
		if (decades && !found.span) found.span = 'year';
		out.push(found);
	}

	for (const m of text.matchAll(FOLD)) {
		out.push({
			value: SMALL[(m[1] as string).toLowerCase()] as number,
			raw: m[0],
			percent: false,
			index: m.index,
		});
	}

	// "doubled", "twice", "halved": derived amounts, compared on value like any number.
	for (const m of text.matchAll(MULTIPLIER)) {
		const word = (m[1] as string).toLowerCase();
		const value = word.startsWith('halv')
			? 0.5
			: word.startsWith('quadrupl')
				? 4
				: word.startsWith('tripl')
					? 3
					: 2;
		out.push({ value, raw: m[0], percent: false, index: m.index });
	}

	return out.sort((a, b) => a.index - b.index);
}

const FRACTION = /^(?:third|quarter|fifth|sixth|seventh|eighth|ninth|tenth)s?$/;
// Words that make a following "quarter" a period of time: "each quarter", "second quarter".
const QUARTER_TIME = new Set([
	'each',
	'every',
	'per',
	'in',
	'within',
	'last',
	'next',
	'this',
	'that',
	'first',
	'second',
	'third',
	'fourth',
]);
// Verbs that make a following "third", "fifth" … a rank: "ranked third", "came a third".
const RANK = new Set(['ranked', 'placed', 'finished', 'came']);

/**
 * Fails safe (rulings R12, R13): a fraction word is a number unless it is clearly a period of
 * time or a rank, and it is ALWAYS a number when "of" follows ("over a third of the fleet",
 * "within a quarter of the cost"). The only non-number uses: "quarter" right after a time word
 * ("each quarter", "in a quarter", "second quarter"); a rank ("ranked third", "third place",
 * but not "a third place"); and a numeral that is the count ("12 quarters"). "quarter century"
 * is a span of 25 years.
 */
function fractionUse(
	text: string,
	index: number,
	raw: string,
	words: string[],
): { ok: boolean; century?: string } {
	const k = words.findIndex((w) => FRACTION.test(w));
	if (k === -1) return { ok: true };
	const after = text.slice(index + raw.length);
	const century = /^[\s-]+century(?![\p{L}])/iu.exec(after);
	if (century && k === words.length - 1) return { ok: true, century: century[0] };
	// "one third", "two-thirds": a count word before it. "quarter million": a scale after it.
	if (k > 0) return { ok: (words[k - 1] ?? '') in SMALL };
	if (words.length > 1 && !FRACTION.test(words[1] ?? '')) return { ok: true };
	if (/^\s+of(?![\p{L}])/iu.test(after)) return { ok: true };
	const prev = text.slice(0, index).match(/[\p{L}\p{N}]+/gu) ?? [];
	const last = prev.at(-1)?.toLowerCase();
	if (last !== undefined && /^\p{N}/u.test(last)) return { ok: false };
	const article = last === 'a' || last === 'an' || last === 'the';
	const p = article ? prev.at(-2)?.toLowerCase() : last;
	if ((words[0] as string).replace(/s$/, '') === 'quarter') {
		return { ok: p === undefined || !QUARTER_TIME.has(p) };
	}
	// An ordinal: "third quarter", "third place" (not "a third place"), "ranked third".
	if (FRACTION.test(words[1] ?? '')) return { ok: false };
	if (last !== 'a' && /^\s+place(?![\p{L}])/iu.test(after)) return { ok: false };
	return { ok: p === undefined || !RANK.has(p) };
}

function finish(
	text: string,
	index: number,
	raw: string,
	value: number,
	scaled: boolean,
): FoundNumber {
	const rest = text.slice(index + raw.length);
	const pct = scaled ? null : PERCENT.exec(rest);
	if (pct) return { value, raw: raw + pct[0], percent: true, index };
	const span = scaled ? null : SPAN.exec(rest);
	if (span) {
		const unit = (span[2] as string).toLowerCase().replace(/s$/, '');
		if (unit === 'decade') value *= 10;
		return {
			value,
			raw: raw + span[0],
			percent: false,
			span: unit === 'month' ? 'month' : 'year',
			index,
		};
	}
	return { value, raw, percent: false, index };
}
