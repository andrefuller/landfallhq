import type { Breakdown } from '../../shared/matches.js';
import { normalize } from '../jobs/paste.js';
import type { QuickFitContext } from './matches.js';

const STATES: Record<string, string> = {
	AL: 'Alabama',
	AK: 'Alaska',
	AZ: 'Arizona',
	AR: 'Arkansas',
	CA: 'California',
	CO: 'Colorado',
	CT: 'Connecticut',
	DE: 'Delaware',
	DC: 'District of Columbia',
	FL: 'Florida',
	GA: 'Georgia',
	HI: 'Hawaii',
	ID: 'Idaho',
	IL: 'Illinois',
	IN: 'Indiana',
	IA: 'Iowa',
	KS: 'Kansas',
	KY: 'Kentucky',
	LA: 'Louisiana',
	ME: 'Maine',
	MD: 'Maryland',
	MA: 'Massachusetts',
	MI: 'Michigan',
	MN: 'Minnesota',
	MS: 'Mississippi',
	MO: 'Missouri',
	MT: 'Montana',
	NE: 'Nebraska',
	NV: 'Nevada',
	NH: 'New Hampshire',
	NJ: 'New Jersey',
	NM: 'New Mexico',
	NY: 'New York',
	NC: 'North Carolina',
	ND: 'North Dakota',
	OH: 'Ohio',
	OK: 'Oklahoma',
	OR: 'Oregon',
	PA: 'Pennsylvania',
	RI: 'Rhode Island',
	SC: 'South Carolina',
	SD: 'South Dakota',
	TN: 'Tennessee',
	TX: 'Texas',
	UT: 'Utah',
	VT: 'Vermont',
	VA: 'Virginia',
	WA: 'Washington',
	WV: 'West Virginia',
	WI: 'Wisconsin',
	WY: 'Wyoming',
};

const US_WORDS =
	/(?<![\w.])(US|USA|U\.S\.A?\.?|United States|(?<!Latin |South |Central )America)(?![\w])/i;
const US_ABBR = new RegExp(`,\\s*(${Object.keys(STATES).join('|')})\\b`);
const US_STATE = new RegExp(`\\b(${Object.values(STATES).join('|')})\\b`, 'i');
const OTHER =
	/\b(EMEA|Europe|European|EU|UK|United Kingdom|Britain|England|Canada|Canadian|LATAM|Latin America|South America|Central America|APAC|Asia|India|Germany|France|Spain|Ireland|Netherlands|Poland|Portugal|Australia|New Zealand|Brazil|Mexico|Argentina|Israel|Singapore|Japan|Africa|Middle East|Worldwide|Global)\b/i;

/** True when the text names the US: the country, a state abbreviation after a comma, or a state. */
export function isUs(text: string): boolean {
	return US_WORDS.test(text) || US_ABBR.test(text) || US_STATE.test(text);
}

const part = (
	points: number,
	status: Breakdown['location']['status'],
	note: string,
): Breakdown['location'] => ({ points, max: 20, status, note });

/** The location part of the quick fit (spec §4.3). The first rule that applies decides. */
export function locationFit(
	location: string | undefined,
	workplace: 'remote' | 'hybrid' | 'onsite' | undefined,
	ctx: Pick<QuickFitContext, 'locations' | 'remoteOk'>,
): Breakdown['location'] {
	const text = location?.trim() ?? '';
	const remote = workplace === 'remote' || /remote|anywhere/i.test(text);
	if ((!text || /multiple locations/i.test(text)) && !remote) {
		return part(0, 'unknown', 'Location unknown');
	}
	if (remote && ctx.remoteOk) {
		if (isUs(text)) return part(20, 'ok', 'Remote (US)');
		if (OTHER.test(text)) return part(0, 'outside', 'Remote outside the US');
		return part(20, 'ok', 'Remote, region not stated');
	}
	// Whole words only, so the place NY does not match Sunnyvale or Berlin.
	const padded = ` ${normalize(text)} `;
	const listed = ctx.locations.find((l) => normalize(l) && padded.includes(` ${normalize(l)} `));
	if (listed) return part(20, 'ok', `In ${text}`);
	if (ctx.locations.length === 0) return part(0, 'outside', 'No locations set');
	return part(0, 'outside', 'Not remote, not one of your places');
}
