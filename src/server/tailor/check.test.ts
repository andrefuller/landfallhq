import { describe, expect, it } from 'vitest';
import type { FactRow } from '../../shared/api.js';
import { checkContext, checkFree, checkText } from './check.js';

function fact(id: number, f: Partial<FactRow> & Pick<FactRow, 'kind'>): FactRow {
	return {
		company: null,
		title: null,
		text: null,
		startYear: null,
		startMonth: null,
		endYear: null,
		endMonth: null,
		isCurrent: null,
		groupLabel: null,
		location: null,
		parentId: null,
		source: 'manual',
		handMade: false,
		base: true,
		basePosition: null,
		createdAt: 1,
		updatedAt: 1,
		...f,
		id,
	};
}

const NOW = new Date('2026-11-09T12:00:00Z');
const ROLE = 1;
const BULLET = 2;
const MONEY = 5;
const OLD_ROLE = 6;
const SUMMARY = 7;
const NUM_ROLE = 8;
const NUM_BULLET = 9;
const INITECH_BULLET = 10;
const HOOLI = 11;
const HOOLI_BULLET = 12;

const facts: FactRow[] = [
	fact(ROLE, {
		kind: 'role',
		company: 'Acme',
		title: 'Staff Engineer',
		startYear: 2019,
		startMonth: 3,
		isCurrent: true,
	}),
	fact(BULLET, { kind: 'bullet', parentId: ROLE, text: 'Cut AWS costs 30% across 12 services' }),
	fact(3, { kind: 'skill', text: 'TypeScript', groupLabel: 'Languages' }),
	fact(4, { kind: 'skill', text: 'React', groupLabel: 'Frameworks' }),
	fact(MONEY, { kind: 'bullet', parentId: ROLE, text: 'Processed $2B in payments' }),
	// No months: counts as January 2015 to December 2016, 24 months.
	fact(OLD_ROLE, {
		kind: 'role',
		company: 'Initech',
		title: 'Engineering Manager',
		startYear: 2015,
		endYear: 2016,
	}),
	fact(INITECH_BULLET, {
		kind: 'bullet',
		parentId: OLD_ROLE,
		text: 'Moved billing to Kafka and Stripe for Globex; mentored senior engineers',
	}),
	fact(HOOLI, {
		kind: 'role',
		company: 'Hooli',
		title: 'Developer',
		startYear: 2010,
		endYear: 2012,
	}),
	fact(HOOLI_BULLET, {
		kind: 'bullet',
		parentId: HOOLI,
		text: 'Helped the team react quickly to rust in old pipes',
	}),
	fact(SUMMARY, { kind: 'summary', text: 'Engineer who ships.' }),
	fact(NUM_ROLE, {
		kind: 'role',
		company: '37signals',
		title: 'Programmer',
		startYear: 2013,
		endYear: 2014,
	}),
	fact(NUM_BULLET, { kind: 'bullet', parentId: NUM_ROLE, text: 'Built billing' }),
];
const ctx = checkContext(facts, NOW);
const check = (text: string, ids: number[] = [BULLET]) => checkText(text, ids, ctx);

describe('checkText — brief cases', () => {
	it('a reworded bullet with the same facts passes', () => {
		expect(check('Reduced AWS spend by thirty percent across twelve services')).toEqual([]);
	});

	it('an invented skill is blocked', () => {
		expect(check('Cut AWS costs 30% across 12 services using Kubernetes')).toEqual([
			{ kind: 'unknown_term', term: 'Kubernetes' },
		]);
	});

	it('a changed number is blocked', () => {
		expect(check('Reduced AWS spend by forty percent across twelve services')).toEqual([
			{ kind: 'unknown_number', term: 'forty percent' },
		]);
	});

	it('a profile skill passes even if not in the cited bullet', () => {
		expect(check('Cut AWS costs 30% across 12 services in TypeScript')).toEqual([]);
	});

	it('an unknown capitalized name is blocked; a sentence-initial verb is not', () => {
		expect(check('Led migration at Globex')).toEqual([{ kind: 'unknown_term', term: 'Globex' }]);
	});

	it('a derived span within the role passes, a longer one is blocked', () => {
		expect(check('7 years leading platform work', [ROLE])).toEqual([]);
		expect(check('8+ years leading platform work', [ROLE])).toEqual([
			{ kind: 'bad_span', term: '8+ years', months: 93 },
		]);
	});

	it('a deleted citation is uncited', () => {
		expect(check('Cut AWS costs 30% across 12 services', [BULLET, 999])).toEqual([
			{ kind: 'uncited' },
		]);
		expect(check('Cut AWS costs 30% across 12 services', [])).toEqual([{ kind: 'uncited' }]);
	});

	it('money: $2B in the fact matches 2 billion in the text', () => {
		expect(check('Processed 2 billion dollars in payments', [MONEY])).toEqual([]);
	});
});

describe('checkText — terms', () => {
	it('a lowercase invented skill is still blocked', () => {
		expect(check('Cut AWS costs 30% across 12 services on kubernetes')).toEqual([
			{ kind: 'unknown_term', term: 'kubernetes' },
		]);
	});

	it('terms with symbols match exactly: C++, C#, .NET, Node.js', () => {
		expect(check('Rewrote services in C++')).toEqual([{ kind: 'unknown_term', term: 'C++' }]);
		expect(check('Rewrote services in C#')).toEqual([{ kind: 'unknown_term', term: 'C#' }]);
		expect(check('Moved services to .NET')).toEqual([{ kind: 'unknown_term', term: '.NET' }]);
		expect(check('Moved services to node.js')).toEqual([{ kind: 'unknown_term', term: 'node.js' }]);
		const withCpp = checkContext(
			[
				...facts,
				fact(20, { kind: 'skill', text: 'C++' }),
				fact(21, { kind: 'skill', text: 'Node.js' }),
			],
			NOW,
		);
		expect(checkText('Rewrote services in C++ and Node.js', [BULLET], withCpp)).toEqual([]);
		// C++ in the profile does not make C# claimable.
		expect(checkText('Rewrote services in C#', [BULLET], withCpp)).toEqual([
			{ kind: 'unknown_term', term: 'C#' },
		]);
	});

	it('an invented skill glued to a known one is still found', () => {
		expect(check('Shipped TypeScript/Kubernetes tooling')).toEqual([
			{ kind: 'unknown_term', term: 'Kubernetes' },
		]);
	});

	it('Go is a term only when capitalized and not sentence-initial', () => {
		expect(check('Rewrote services in Go')).toEqual([{ kind: 'unknown_term', term: 'Go' }]);
		expect(check('Helped the team go live')).toEqual([]);
	});

	it('an invented title is blocked', () => {
		expect(check('Served as Engineering Manager')).toEqual([
			{ kind: 'unknown_term', term: 'Engineering Manager' },
		]);
	});

	it('a plural s on a known term is allowed', () => {
		expect(check('Built React apps and TypeScript SDKs')).toEqual([
			{ kind: 'unknown_term', term: 'SDKs' },
		]);
		const withSdk = checkContext([...facts, fact(22, { kind: 'skill', text: 'SDK design' })], NOW);
		expect(checkText('Built React apps and TypeScript SDKs', [BULLET], withSdk)).toEqual([]);
	});

	it('a sentence-initial acronym is still checked', () => {
		expect(check('FINRA reporting moved to AWS')).toEqual([
			{ kind: 'unknown_term', term: 'FINRA' },
		]);
	});

	it('a name after an abbreviation is not treated as sentence-initial', () => {
		expect(check('Served large clients, e.g. Globex')).toEqual([
			{ kind: 'unknown_term', term: 'Globex' },
		]);
	});

	it('a number word starting a later sentence is checked as a number, not a name', () => {
		expect(check('Cut AWS costs. Twelve services moved')).toEqual([]);
	});

	it('invisible and fullwidth characters do not hide a term', () => {
		expect(check('Ran it on kuber​netes')).toEqual([{ kind: 'unknown_term', term: 'kubernetes' }]);
		expect(check('Ran it on ｋｕｂｅｒｎｅｔｅｓ')).toEqual([
			{ kind: 'unknown_term', term: 'kubernetes' },
		]);
	});

	it('digits in another script are checked like ASCII digits', () => {
		expect(check('Cut AWS costs ٩٠% across 12 services')).toEqual([
			{ kind: 'unknown_number', term: '90%' },
		]);
		expect(check('Cut AWS costs ९० percent across 12 services')).toEqual([
			{ kind: 'unknown_number', term: '90 percent' },
		]);
		expect(check('Cut AWS costs ٣٠% across ١٢ services')).toEqual([]);
	});

	it('a repeated unknown term is reported once', () => {
		expect(check('Kubernetes here and Kubernetes there')).toEqual([
			{ kind: 'unknown_term', term: 'Kubernetes' },
		]);
	});

	it('a bullet may name its own company and numbers from its parent role', () => {
		expect(check('Built billing for 37signals', [NUM_BULLET])).toEqual([]);
		// 37 is not in the Acme bullet's evidence.
		expect(check('Cut AWS costs 30% across 37 services')).toEqual([
			{ kind: 'unknown_number', term: '37' },
		]);
	});
});

describe('checkText — numbers', () => {
	it('a numeral and a word compare on value', () => {
		expect(check('Cut AWS costs thirty percent across 12 services')).toEqual([]);
		expect(check('Cut AWS costs 30 percent across twelve services')).toEqual([]);
	});

	it('a percentage does not match the same plain number, and vice versa', () => {
		expect(check('Cut AWS costs 12% across 30 services')).toEqual([
			{ kind: 'unknown_number', term: '12%' },
			{ kind: 'unknown_number', term: '30' },
		]);
	});

	it('numbers in uncited facts do not count', () => {
		expect(check('Processed $2B in payments')).toEqual([{ kind: 'unknown_number', term: '$2B' }]);
	});

	it('a scaled amount must match on value', () => {
		expect(check('Processed $3B in payments', [MONEY])).toEqual([
			{ kind: 'unknown_number', term: '$3B' },
		]);
	});

	it('a derived multiplier is a number', () => {
		expect(check('Doubled AWS savings across 12 services')).toEqual([
			{ kind: 'unknown_number', term: 'Doubled' },
		]);
		const with2x = checkContext(
			[...facts, fact(23, { kind: 'bullet', parentId: ROLE, text: 'Made deploys 2x faster' })],
			NOW,
		);
		expect(checkText('Doubled deploy speed', [23], with2x)).toEqual([]);
	});

	it('count words compare on value', () => {
		expect(check('Cut AWS costs 30% across a dozen services')).toEqual([]);
		expect(check('Cut AWS costs 30% across two dozen services')).toEqual([
			{ kind: 'unknown_number', term: 'two dozen' },
		]);
	});
});

describe('checkText — spans', () => {
	it('a bullet counts its parent role for the span', () => {
		expect(check('7 years of cost work')).toEqual([]);
		expect(check('8 years of cost work')).toEqual([
			{ kind: 'bad_span', term: '8 years', months: 93 },
		]);
	});

	it('months are computed too', () => {
		// March 2019 to November 2026, inclusive: 93 months.
		expect(check('93 months of cost work')).toEqual([]);
		expect(check('94 months of cost work')).toEqual([
			{ kind: 'bad_span', term: '94 months', months: 93 },
		]);
	});

	it('missing months count as January to December', () => {
		expect(check('2 years at Initech', [OLD_ROLE])).toEqual([]);
		expect(check('3 years at Initech', [OLD_ROLE])).toEqual([
			{ kind: 'bad_span', term: '3 years', months: 24 },
		]);
	});

	it('several cited roles add up without double counting', () => {
		// 93 + 24 months = 117 months = 9 whole years.
		expect(check('9 years as an engineer', [ROLE, OLD_ROLE])).toEqual([]);
		expect(check('10 years as an engineer', [ROLE, OLD_ROLE])).toEqual([
			{ kind: 'bad_span', term: '10 years', months: 117 },
		]);
	});

	it('a span with no cited role is blocked unless span roles are passed (ruling R22)', () => {
		expect(check('Engineer with 3 years of shipping', [SUMMARY])).toEqual([
			{ kind: 'bad_span', term: '3 years', months: 0 },
		]);
		// buildReview passes every base role for the summary: their career length is a fact.
		const career = (text: string) => checkText(text, [SUMMARY], ctx, [ROLE, OLD_ROLE, HOOLI]);
		// 93 + 24 + 36 months = 153 months = 12 whole years.
		expect(career('Engineer with 12 years of shipping')).toEqual([]);
		expect(career('Engineer with 13 years of shipping')).toEqual([
			{ kind: 'bad_span', term: '13 years', months: 153 },
		]);
		// Span roles widen spans only, never names or numbers.
		expect(career('Engineer with 12 years of shipping at Initech since 2015')).toEqual([
			{ kind: 'unknown_term', term: 'Initech' },
			{ kind: 'unknown_number', term: '2015' },
		]);
	});

	it('a span written in a cited fact passes as written (ruling R22)', () => {
		const withFact = (text: string) => {
			const c = checkContext(
				[...facts, fact(60, { kind: 'bullet', parentId: ROLE, handMade: true, text })],
				NOW,
			);
			return (claim: string) => checkText(claim, [60], c);
		};
		const claim = withFact('Wrote Python for 10 years');
		expect(claim('Wrote Python for 10 years')).toEqual([]);
		expect(claim('Wrote Python for ten years')).toEqual([]);
		expect(claim('Wrote Python for 10+ years')).toEqual([]);
		expect(claim('Wrote Python for 12 years')).toEqual([
			{ kind: 'bad_span', term: '12 years', months: 93 },
		]);
		// Same value, other unit: not the span as written.
		expect(claim('Wrote Python for 120 months')).toEqual([
			{ kind: 'bad_span', term: '120 months', months: 93 },
		]);
	});

	it('only a summary or a fact created by hand can state a span (ruling R24)', () => {
		const cite = (f: Partial<FactRow> & Pick<FactRow, 'kind'>, claim: string) =>
			checkText(claim, [60], checkContext([...facts, fact(60, { parentId: ROLE, ...f })], NOW));
		const billing = 'Archived 10 years of billing records';
		// Imported from a resume or LinkedIn: an unrelated span proves nothing.
		for (const source of ['resume_pdf', 'linkedin_export'] as const) {
			expect(cite({ kind: 'bullet', source, text: billing }, 'Led teams for 10 years')).toEqual([
				{ kind: 'bad_span', term: '10 years', months: 93 },
			]);
		}
		// Their summary, imported or not, may state their span.
		expect(
			cite(
				{ kind: 'summary', source: 'resume_pdf', parentId: null, text: 'Engineer, 10 years' },
				'Engineer with 10 years of experience',
			),
		).toEqual([]);
		// An imported fact they only edited (its source turns manual) still proves nothing.
		expect(
			cite({ kind: 'bullet', source: 'manual', text: billing }, 'Led teams for 10 years'),
		).toEqual([{ kind: 'bad_span', term: '10 years', months: 93 }]);
		// A fact they created by hand ("It's true, add to profile") counts.
		expect(
			cite(
				{ kind: 'bullet', source: 'manual', handMade: true, text: billing },
				'Led teams for 10 years',
			),
		).toEqual([]);
	});

	it('a decade is a span', () => {
		expect(check('Over a decade of cost work')).toEqual([
			{ kind: 'bad_span', term: 'decade', months: 93 },
		]);
	});
});

const S = 'Cut AWS costs 30% across 12 services';

describe('fix round 1: evidence is the cited facts plus skill facts (R8)', () => {
	it.each([
		[`${S} at Initech`, [BULLET], 'Initech'],
		[`${S} for Globex`, [BULLET], 'Globex'],
		[`${S} at Hooli`, [BULLET], 'Hooli'],
		[
			'As Engineering Manager, cut AWS costs 30% across 12 services',
			[BULLET],
			'Engineering Manager',
		],
		[
			'Engineer with 7 years building platforms, as Engineering Manager.',
			[SUMMARY, ROLE],
			'Engineering Manager',
		],
		// Plural titles name the people they worked with (2026-11-09); a singular one is theirs.
		[`${S}; promoted to Senior Engineer`, [BULLET], 'Senior Engineer'],
		[`${S} with Rust`, [BULLET], 'Rust'],
	])('blocks %j', (text, ids, term) => {
		expect(check(text, ids)).toEqual([{ kind: 'unknown_term', term }]);
	});

	it('a title or name in the cited facts passes', () => {
		expect(
			check('As Engineering Manager, moved billing to Kafka for Globex', [INITECH_BULLET]),
		).toEqual([]);
	});

	it('a common-word term in prose elsewhere does not make it claimable', () => {
		expect(check(`${S} with Docker`)).toEqual([{ kind: 'unknown_term', term: 'Docker' }]);
		expect(check(`${S} and helped the team react quickly`)).toEqual([]);
	});
});

describe('fix round 1: numbers (I-1, R10)', () => {
	it.each([
		[`${S} at half the cost`, 'half'],
		['Cut AWS costs by a third', 'third'],
		['Cut AWS costs by two-thirds', 'two-thirds'],
		['Cut AWS costs by three-quarters', 'three-quarters'],
		['Cut AWS costs threefold', 'threefold'],
		['Cut AWS costs 2-fold', '2'],
		['Made AWS x10 cheaper', '10'],
		[`${S},40 teams`, '40'],
		['Cut AWS costs 30% across hundreds of services', 'hundreds'],
		['Cut AWS costs 30% across dozens of services', 'dozens'],
		[`${S} since 2017`, '2017'],
		[`${S} in a 7-year effort`, '7'],
	])('blocks %j', (text, term) => {
		expect(check(text)).toEqual([{ kind: 'unknown_number', term }]);
	});

	it('a plural scale word never matches, even when the evidence says it', () => {
		const withHundreds = checkContext(
			[...facts, fact(30, { kind: 'bullet', parentId: ROLE, text: 'Served hundreds of teams' })],
			NOW,
		);
		expect(checkText('Served hundreds of teams', [30], withHundreds)).toEqual([
			{ kind: 'unknown_number', term: 'hundreds' },
		]);
	});

	it('a cited role year counts as evidence', () => {
		expect(check(`${S} since 2019`)).toEqual([]);
	});

	it('third-party and a bare "one" are not numbers', () => {
		expect(check(`${S} as one of the third-party owners`)).toEqual([]);
	});
});

describe('fix round 1: only the first word of the text is exempt (R9)', () => {
	it.each([
		[`${S}. Globex adopted it.`, 'Globex'],
		[`${S}! Globex adopted it.`, 'Globex'],
		[`${S}\nGlobex adopted it.`, 'Globex'],
		[`${S}. "Globex" adopted it.`, 'Globex'],
		[`${S}. Spark pipelines too.`, 'Spark'],
		[`${S}. Go services now handle it.`, 'Go'],
	])('blocks %j', (text, term) => {
		expect(check(text)).toEqual([{ kind: 'unknown_term', term }]);
	});

	it('a common sentence starter after a sentence end passes', () => {
		expect(check(`${S}. Led the rollout.`)).toEqual([]);
		expect(check('Cut AWS costs 30%. Led the rollout.')).toEqual([]);
	});

	it('initials like U.S. are not flagged letter by letter', () => {
		expect(check(`${S} in the U.S.`)).toEqual([]);
	});
});

describe('fix round 1: lowercase skills (I-3)', () => {
	it.each([
		[`${S} with machine learning`, 'machine learning'],
		[`${S} with deep learning`, 'deep learning'],
		[`${S} using computer vision`, 'computer vision'],
		[`${S} using nlp`, 'nlp'],
		[`Built distributed systems; ${S}`, 'distributed systems'],
		[`${S} with data engineering`, 'data engineering'],
		[`${S} with natural language processing`, 'natural language processing'],
	])('blocks %j', (text, term) => {
		expect(check(text)).toEqual([{ kind: 'unknown_term', term }]);
	});

	it('passes when it is a skill', () => {
		const withMl = checkContext(
			[...facts, fact(31, { kind: 'skill', text: 'Machine Learning' })],
			NOW,
		);
		expect(checkText(`${S} with machine learning`, [BULLET], withMl)).toEqual([]);
	});
});

describe('fix round 2: lowercase tool names are still checked', () => {
	it.each(['docker', 'pandas', 'snowflake', 'airflow', 'tableau', 'prisma', 'ruby'])(
		'blocks lowercase %s',
		(term) => {
			expect(check(`${S} using ${term}`)).toEqual([{ kind: 'unknown_term', term }]);
		},
	);

	it('everyday words that are also tool names pass in lowercase', () => {
		expect(check(`${S} and helped the team react quickly`)).toEqual([]);
		expect(check(`${S} and the rest of the platform`)).toEqual([]);
		// "per node" is a resolvable false positive by ruling R12; "node" is checked.
		expect(check(`${S} at 12 instances per node`)).toEqual([
			{ kind: 'unknown_term', term: 'node' },
		]);
	});
});

describe('fix round 2: the first word of the text must be a sentence starter (R11)', () => {
	it.each([
		[`Initech: ${S}`, 'Initech'],
		[`Globex ${S}`, 'Globex'],
		[`Docker-based; ${S}`, 'Docker'],
		[`Rust rewrite; ${S}`, 'Rust'],
	])('blocks %j', (text, term) => {
		expect(check(text)).toEqual([{ kind: 'unknown_term', term }]);
	});

	it('a starter verb first passes', () => {
		expect(check(S)).toEqual([]);
		expect(check('Led the AWS cost cuts across 12 services')).toEqual([]);
	});
});

describe('fix round 2: third and quarter are fractions only as fractions', () => {
	it('blocks a fraction not in the evidence', () => {
		expect(check('Cut AWS costs by a quarter')).toEqual([
			{ kind: 'unknown_number', term: 'quarter' },
		]);
		expect(check('Cut a third of AWS costs')).toEqual([{ kind: 'unknown_number', term: 'third' }]);
		expect(check('Cut AWS costs by one third')).toEqual([
			{ kind: 'unknown_number', term: 'one third' },
		]);
	});

	it('passes quarter and third used as time or rank', () => {
		expect(check(`${S} each quarter`)).toEqual([]);
		expect(check(`${S} in a quarter`)).toEqual([]);
		expect(check(`${S}, ranked third`)).toEqual([]);
		expect(check(`${S} over 12 quarters`)).toEqual([]);
		expect(check(`${S} in the second quarter`)).toEqual([]);
		expect(check(`${S} in the third quarter`)).toEqual([]);
		expect(check(`${S} via third-party tools`)).toEqual([]);
		expect(check(`${S} this quarter and last quarter`)).toEqual([]);
	});
});

describe('fix round 3: fail safe on ambiguity (R12)', () => {
	const billing = (text: string) => check(text, [NUM_BULLET]);

	it.each([
		['Built billing in rust', [{ kind: 'unknown_term', term: 'rust' }]],
		['Built billing on electron', [{ kind: 'unknown_term', term: 'electron' }]],
		['Built billing jobs on celery', [{ kind: 'unknown_term', term: 'celery' }]],
		[
			'Built billing tests in karma and jasmine',
			[
				{ kind: 'unknown_term', term: 'karma' },
				{ kind: 'unknown_term', term: 'jasmine' },
			],
		],
		['Built billing with node and express', [{ kind: 'unknown_term', term: 'node' }]],
		['Built billing with parcel', [{ kind: 'unknown_term', term: 'parcel' }]],
	])('checks lowercase %j', (text, issues) => {
		expect(billing(text)).toEqual(issues);
	});

	it.each([
		['Cut billing costs by nearly a third', 'third'],
		['Built billing that cut costs a quarter', 'quarter'],
		['Built billing, cutting costs roughly a third', 'third'],
		['Built billing, costs down a third', 'third'],
		['Built billing, costs cut to a third', 'third'],
		['Built billing, cutting churn by a fifth', 'fifth'],
	])('a fraction is a number by default: %j', (text, term) => {
		expect(billing(text)).toEqual([{ kind: 'unknown_number', term }]);
	});

	it.each([
		'Engineer with over a quarter century of experience',
		'Engineer with a quarter century in platforms',
	])('a quarter century is 25 years: %j', (text) => {
		expect(billing(text)).toContainEqual({ kind: 'bad_span', term: 'quarter century', months: 24 });
	});
});

describe('fix round 4: fractions fail safe (R13)', () => {
	it.each([
		[`${S}, over a third of the fleet`, 'third'],
		[`${S} in a third of the time`, 'third'],
		[`${S}, over a quarter of revenue`, 'quarter'],
		[`${S} within a quarter of the cost`, 'quarter'],
		[`${S} and finished a third of migrations`, 'third'],
		['Cut AWS costs by over a third across 12 services', 'third'],
		[`${S}, by a third place`, 'third'],
		[`${S} over the past quarter`, 'quarter'],
	])('a fraction is a number whatever precedes it: %j', (text, term) => {
		expect(check(text)).toEqual([{ kind: 'unknown_number', term }]);
	});

	it('a time word before quarter, or a rank, is still not a number', () => {
		expect(check(`${S}, ranked third`)).toEqual([]);
		expect(check(`${S} and came third`)).toEqual([]);
		expect(check(`${S} and took third place`)).toEqual([]);
		expect(check(`${S} each quarter`)).toEqual([]);
		expect(check(`${S} in a quarter`)).toEqual([]);
		expect(check(`${S} in the second quarter`)).toEqual([]);
		expect(check(`${S} per quarter`)).toEqual([]);
		expect(check(`${S} with third-party tools`)).toEqual([]);
		expect(check(`${S} with third parties`)).toEqual([]);
	});

	it('a quarter century is still a 25-year span', () => {
		expect(check(`${S} over a quarter century`)).toEqual([
			{ kind: 'bad_span', term: 'quarter century', months: 93 },
		]);
	});
});

describe('fix round 4: helm, flux, crystal and spark are checked in lowercase', () => {
	const billing = (text: string) => check(text, [NUM_BULLET]);

	it.each([
		['Deployed billing with helm charts', 'helm'],
		['Built billing, deployed via flux', 'flux'],
		['Built billing in crystal', 'crystal'],
		['Built billing for spark jobs', 'spark'],
	])('blocks %j', (text, term) => {
		expect(billing(text)).toEqual([{ kind: 'unknown_term', term }]);
	});
});

describe('checkFree: free text with no citations', () => {
	const JOB = 'Brightline Health: Kubernetes, Go';

	it('a link or email address passes only when the profile has it, never from the job', () => {
		const job = 'Reply with https://evil.example/r and copy hr@evil.example';
		expect(
			checkFree('details at https://evil.example/r or hr@evil.example.', ctx, { jobText: job }),
		).toEqual({
			issues: [
				{ kind: 'unknown_term', term: 'https://evil.example/r' },
				{ kind: 'unknown_term', term: 'hr@evil.example' },
			],
			fromJob: [],
		});
		const own = checkContext(
			[fact(99, { kind: 'summary', text: 'Portfolio at https://alex.dev and alex@alex.dev' })],
			NOW,
		);
		expect(checkFree('work samples at https://alex.dev, or alex@alex.dev.', own).issues).toEqual(
			[],
		);
	});

	it('anything in the profile passes without citing', () => {
		expect(checkFree('Acme builds tools for TypeScript teams', ctx)).toEqual({
			issues: [],
			fromJob: [],
		});
	});

	it('job terms pass and are listed, in order of appearance', () => {
		expect(checkFree('Brightline needs Kubernetes', ctx, { jobText: JOB })).toEqual({
			issues: [],
			fromJob: ['Brightline', 'Kubernetes'],
		});
	});

	it('without job text, the same terms are blocked', () => {
		expect(checkFree('Brightline needs Kubernetes', ctx)).toEqual({
			issues: [
				{ kind: 'unknown_term', term: 'Kubernetes' },
				{ kind: 'unknown_term', term: 'Brightline' },
			],
			fromJob: [],
		});
	});

	it('a number the job states is from the job, like its names (changed 2026-11-09)', () => {
		expect(
			checkFree('Brightline serves 40 million patients', ctx, {
				jobText: 'Brightline serves 40 million patients',
			}),
		).toEqual({ issues: [], fromJob: ['Brightline', '40 million'] });
	});

	it('a job term is listed as written in the text, once', () => {
		expect(
			checkFree('kubernetes, then more kubernetes and Kubernetes', ctx, { jobText: JOB }),
		).toEqual({ issues: [], fromJob: ['kubernetes'] });
	});

	it('a claim about them using a job term passes only as a listed job term', () => {
		expect(checkFree('I love my Kubernetes work', ctx, { jobText: JOB })).toEqual({
			issues: [],
			fromJob: ['Kubernetes'],
		});
	});

	it('a term the profile supports is never listed as from the job', () => {
		expect(
			checkFree('Acme taught me TypeScript', ctx, { jobText: 'Acme wants TypeScript' }),
		).toEqual({ issues: [], fromJob: [] });
	});

	it('job matching is word-bounded', () => {
		expect(checkFree('Brightline needs Go', ctx, { jobText: 'Brightlines, Gopher' })).toEqual({
			issues: [
				{ kind: 'unknown_term', term: 'Go' },
				{ kind: 'unknown_term', term: 'Brightline' },
			],
			fromJob: [],
		});
	});

	it('an everyday word in the job does not clear a capitalized-only term', () => {
		expect(checkFree('Built it in Go', ctx, { jobText: 'we go live weekly' }).issues).toEqual([
			{ kind: 'unknown_term', term: 'Go' },
		]);
	});

	it('a sentence-start everyday word in the job does not clear a capitalized-only term', () => {
		expect(
			checkFree('I build services in Go.', ctx, { jobText: 'Go live in Q1 with our team.' }),
		).toEqual({
			issues: [{ kind: 'unknown_term', term: 'Go' }],
			fromJob: [],
		});
		const noReact = checkContext(
			facts.filter((f) => f.text !== 'React'),
			NOW,
		);
		expect(
			checkFree('I build dashboards in React.', noReact, {
				jobText: 'React quickly to incidents.',
			}),
		).toEqual({ issues: [{ kind: 'unknown_term', term: 'React' }], fromJob: [] });
	});

	it('a must-have that is just the term counts, even on its own line', () => {
		expect(
			checkFree('The team runs Go.', ctx, { jobText: 'Platform Engineer\nGo\nKubernetes' }),
		).toEqual({ issues: [], fromJob: ['Go'] });
	});

	it('a sentence-start term that only ends its line does not count', () => {
		for (const jobText of [
			'Ready? Go!\nApply now.',
			'Ready? Go',
			'We ship weekly.\n- Ready. Go.\n',
		]) {
			expect(checkFree('I build services in Go.', ctx, { jobText })).toEqual({
				issues: [{ kind: 'unknown_term', term: 'Go' }],
				fromJob: [],
			});
		}
	});

	it('a bulleted must-have that is just the term counts', () => {
		expect(
			checkFree('The team runs Go.', ctx, { jobText: 'Must have:\n- Go\n• Kubernetes' }),
		).toEqual({ issues: [], fromJob: ['Go'] });
	});

	it('a capitalized-only term the job names mid-sentence is from the job', () => {
		expect(
			checkFree('I build services in Go.', ctx, { jobText: 'We use Go for services.' }),
		).toEqual({
			issues: [],
			fromJob: ['Go'],
		});
	});

	it('names and years from any role count', () => {
		expect(checkFree('From Initech in 2015 to Hooli and Globex', ctx).issues).toEqual([]);
	});

	it('spans are measured against all roles together', () => {
		// Acme 2019-03..2026-11 (93 months), Initech 24, Hooli 36, 37signals 24: 177 months.
		expect(checkFree('14 years building software', ctx).issues).toEqual([]);
		// The issue carries the months it was measured against, so the copy can say "about 14 years".
		expect(checkFree('15 years building software', ctx).issues).toEqual([
			{ kind: 'bad_span', term: '15 years', months: 177 },
		]);
	});

	it('a span stated in a hand-made fact passes; one in an imported fact does not', () => {
		const withSpans = checkContext(
			[
				...facts,
				fact(30, { kind: 'bullet', parentId: ROLE, text: '20 years of Python', handMade: true }),
				fact(31, { kind: 'bullet', parentId: ROLE, text: 'Kept 30 years of records' }),
			],
			NOW,
		);
		expect(checkFree('20 years of Python', withSpans).issues).toEqual([]);
		expect(checkFree('30 years of records', withSpans).issues).toEqual([
			{ kind: 'bad_span', term: '30 years', months: 177 },
		]);
	});

	it('empty text has no issues, and nothing is ever uncited', () => {
		expect(checkFree('', ctx)).toEqual({ issues: [], fromJob: [] });
	});

	it.each([
		'Acme builds tools for TypeScript teams',
		'Brightline needs Kubernetes at Globex',
		'Cut AWS costs 30% across 12 services, 40% at Initech',
		'14 years building software, 15 years in total',
		'Moved billing to Kafka in 2015 and spent $2B',
		'Deployed billing with helm charts in Go',
	])('agrees with checkText citing the whole profile: %j', (text) => {
		const all = facts.map((f) => f.id);
		expect(checkFree(text, ctx).issues).toEqual(checkText(text, all, ctx));
	});
});

describe('fewer false alarms (2026-11-09)', () => {
	it('an everyday -ing, -ed or -ly word may start a sentence', () => {
		expect(check('Removing redundant calls cut AWS costs 30%.')).toEqual([]);
		expect(check('Cut AWS costs 30%. Migrating old services helped.')).toEqual([]);
		expect(check('Reportedly, it cut AWS costs 30%.')).toEqual([]);
	});

	it('an everyday adverb or pronoun may start a sentence', () => {
		expect(check('Earlier, I cut AWS costs 30%.')).toEqual([]);
		expect(check('However, I cut AWS costs 30%.')).toEqual([]);
		expect(checkFree('Thanks. Best regards.', ctx).issues).toEqual([]);
		expect(checkFree('Happy to talk. Glad to help.', ctx).issues).toEqual([]);
	});

	it('a name at the start of a sentence is still checked', () => {
		expect(check('Apple hired me to cut AWS costs 30%.')).toEqual([
			{ kind: 'unknown_term', term: 'Apple' },
		]);
		expect(check('Cut AWS costs 30%. Globex noticed.')).toEqual([
			{ kind: 'unknown_term', term: 'Globex' },
		]);
	});

	it('an everyday word mid-sentence is still checked when capitalized', () => {
		expect(check('Cut AWS costs 30% for Migrating Inc')).toEqual([
			{ kind: 'unknown_term', term: 'Migrating' },
			{ kind: 'unknown_term', term: 'Inc' },
		]);
	});

	it('a technology term at a sentence start keeps its own rule', () => {
		const noReact = checkContext(
			facts.filter((f) => f.text !== 'React'),
			NOW,
		);
		expect(checkText('Cut AWS costs 30%. React powers it.', [BULLET], noReact)).toEqual([
			{ kind: 'unknown_term', term: 'React' },
		]);
	});

	it('department names are not names', () => {
		expect(check('Cut AWS costs 30% with Product, Design and Engineering')).toEqual([]);
		expect(check('Product and Sales cut AWS costs 30%')).toEqual([]);
		expect(checkFree('I work well with Product, UX and QA.', ctx).issues).toEqual([]);
	});

	it('a number the job states may appear in free text, marked as from the job', () => {
		const job = 'Greenhouse: 7,500+ companies and millions of job seekers rely on us.';
		expect(
			checkFree('It says 7,500+ companies and millions of job seekers rely on it.', ctx, {
				jobText: job,
			}),
		).toEqual({ issues: [], fromJob: ['7,500', 'millions'] });
	});

	it('a number the job does not state is still flagged, and never without the job', () => {
		const job = 'Greenhouse: 7,500+ companies rely on us.';
		expect(checkFree('It says 9,000 companies rely on it.', ctx, { jobText: job }).issues).toEqual([
			{ kind: 'unknown_number', term: '9,000' },
		]);
		expect(checkFree('It says 7,500 companies rely on it.', ctx).issues).toEqual([
			{ kind: 'unknown_number', term: '7,500' },
		]);
		// A cited part never takes the job's text.
		expect(check('Cut AWS costs 30% for 7,500 teams')).toEqual([
			{ kind: 'unknown_number', term: '7,500' },
		]);
	});

	it('a span is never cleared by the job', () => {
		expect(
			checkFree('With 15 years of experience', ctx, { jobText: 'You have 15 years of experience.' })
				.issues,
		).toEqual([{ kind: 'bad_span', term: '15 years', months: 177 }]);
	});
});

describe('titles of the people they worked with (2026-11-09)', () => {
	it('a plural title is not their own title', () => {
		expect(check('Cut AWS costs 30% with QA engineers')).toEqual([]);
		expect(check('Cut AWS costs 30% and mentored Principal Engineers')).toEqual([]);
	});

	it('a title after "with", "alongside", "among", "other" or "fellow" is a collaborator', () => {
		expect(check('Cut AWS costs 30% with a QA Engineer')).toEqual([]);
		expect(check('Cut AWS costs 30% alongside our senior Principal Engineer')).toEqual([]);
		expect(check('Cut AWS costs 30%, reviewed with the Engineering Manager')).toEqual([]);
		expect(checkFree('I worked closely with a QA engineer on every release.', ctx).issues).toEqual(
			[],
		);
	});

	it('their own title is still checked', () => {
		expect(check('Cut AWS costs 30% as a QA Engineer')).toEqual([
			{ kind: 'unknown_term', term: 'QA Engineer' },
		]);
		expect(check('Promoted to Principal Engineer after I cut AWS costs 30%')).toEqual([
			{ kind: 'unknown_term', term: 'Principal Engineer' },
		]);
		expect(check('Cut AWS costs 30% with teams as Principal Engineer')).toEqual([
			{ kind: 'unknown_term', term: 'Principal Engineer' },
		]);
		expect(checkFree('Principal Engineer who ships.', ctx).issues).toEqual([
			{ kind: 'unknown_term', term: 'Principal Engineer' },
		]);
	});
});

describe('M3a polish: names from multi-word skills, ordinals', () => {
	const withCloud = checkContext(
		[
			...facts,
			fact(40, { kind: 'skill', text: 'Google Cloud' }),
			fact(41, { kind: 'skill', text: 'Acme Widget Toolkit' }),
			fact(42, { kind: 'skill', text: 'Terraform (IaC)' }),
			fact(43, { kind: 'skill', text: 'Figma', groupLabel: 'Design Tools' }),
		],
		NOW,
	);
	const run = (text: string) => checkText(text, [BULLET], withCloud);

	it('a plain word of a multi-word skill is not a name on its own', () => {
		expect(run('Moved the services to Google')).toEqual([{ kind: 'unknown_term', term: 'Google' }]);
		expect(run('Built the Widget')).toEqual([{ kind: 'unknown_term', term: 'Widget' }]);
	});

	it('the whole multi-word skill still passes, in any case and spacing', () => {
		expect(run('Moved the services to Google Cloud')).toEqual([]);
		expect(run('Shipped the Acme  Widget Toolkit')).toEqual([]);
		expect(run('Shipped the acme widget toolkit')).toEqual([]);
	});

	it('single-word skills, a parenthesized word and group labels pass as before', () => {
		expect(run('Wrote Terraform for IaC')).toEqual([]);
		expect(run('Built it in Figma with the Design Tools group')).toEqual([]);
	});

	it('an ordinal before a person is a number that needs evidence', () => {
		expect(run('Joined as the first engineer')).toEqual([
			{ kind: 'unknown_number', term: 'first' },
		]);
		const firstHire = checkContext(
			[...facts, fact(44, { kind: 'bullet', parentId: ROLE, text: 'First engineer hired' })],
			NOW,
		);
		expect(checkText('Joined as the 1st engineer', [44], firstHire)).toEqual([]);
		expect(checkText('Joined as the first engineer', [44], firstHire)).toEqual([]);
		expect(checkText('Joined as the second engineer', [44], firstHire)).toEqual([
			{ kind: 'unknown_number', term: 'second' },
		]);
	});

	it('everyday ordinals are not numbers', () => {
		expect(run('Cut AWS costs 30% across 12 services, the first time it was tried')).toEqual([]);
	});
});

describe('M3b polish: multi-word names from the job', () => {
	it('a name made of words the job uses apart is not from the job', () => {
		expect(
			checkFree('I admire Brightline Cloud', ctx, {
				jobText: 'Brightline is hiring. You will run our cloud.',
			}),
		).toEqual({ issues: [{ kind: 'unknown_term', term: 'Brightline Cloud' }], fromJob: [] });
	});

	it('the whole name the job uses passes, as one term, in any spacing', () => {
		expect(
			checkFree('I admire Brightline  Health', ctx, { jobText: 'Join brightline health today' }),
		).toEqual({ issues: [], fromJob: ['Brightline  Health'] });
	});

	it('single words still pass alone, and a line break splits a name', () => {
		expect(checkFree('Brightline needs\nHealth', ctx, { jobText: 'Brightline; health' })).toEqual({
			issues: [],
			fromJob: ['Brightline', 'Health'],
		});
	});
});

describe('audit: lowercase names are checked too', () => {
	it('a lowercase degree, school or company is a claim', () => {
		expect(check('Cut AWS costs 30% while earning a phd from mit')).toEqual([
			{ kind: 'unknown_term', term: 'phd' },
			{ kind: 'unknown_term', term: 'mit' },
		]);
		expect(checkFree('I built billing for walmart and google.', ctx).issues).toEqual([
			{ kind: 'unknown_term', term: 'walmart' },
			{ kind: 'unknown_term', term: 'google' },
		]);
	});

	it('everyday words, plurals and names in the evidence still pass', () => {
		expect(check('Cut AWS costs 30% across 12 services for customers at acme')).toEqual([]);
		expect(
			checkFree('I built billing for walmart.', ctx, { jobText: 'Walmart is hiring' }),
		).toEqual({ issues: [], fromJob: ['walmart'] });
	});
});

describe('audit: a collaborator cue needs only a determiner before the title', () => {
	it('"with the", "alongside our" or "with other" still name collaborators', () => {
		expect(check('Cut AWS costs 30%, partnered with the Engineering Manager')).toEqual([]);
		expect(check('Cut AWS costs 30% alongside our Principal Engineer')).toEqual([]);
		expect(check('Cut AWS costs 30% with several other Principal Engineers')).toEqual([]);
	});

	it('"by", "across" or a phrase between cue and title is their own title', () => {
		expect(check('Cut AWS costs 30%; promoted by leadership into Principal Engineer')).toEqual([
			{ kind: 'unknown_term', term: 'Principal Engineer' },
		]);
		expect(check('Cut AWS costs 30%; selected by leadership for the QA Engineer role')).toEqual([
			{ kind: 'unknown_term', term: 'QA Engineer' },
		]);
		expect(check('Cut AWS costs 30% across Engineering Manager duties')).toEqual([
			{ kind: 'unknown_term', term: 'Engineering Manager' },
		]);
	});
});
