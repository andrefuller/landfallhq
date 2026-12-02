import type { OfferItem, OffersResponse } from '../../../shared/api';

export const TODAY = '2026-11-12';

const offer = (over: Partial<OfferItem>): OfferItem => ({
	id: 1,
	kind: 'offer',
	jobId: 1,
	label: null,
	baseSalary: null,
	signingBonus: null,
	bonusTargetPct: null,
	equityGrant: null,
	vestYears: 4,
	cliffMonths: 12,
	matchPct: null,
	matchCap: null,
	healthPremiumMonthly: null,
	ptoDays: null,
	workMode: null,
	workNote: null,
	startDate: null,
	answerBy: null,
	notes: null,
	createdAt: 0,
	updatedAt: 0,
	job: null,
	...over,
});

const job = (id: number, company: string, title: string, past = false) => ({
	id,
	title,
	company,
	logoUrl: null,
	statusLabel: past ? 'Withdrawn' : 'Offer',
	past,
});

/** First year $352,740, average year $327,740. */
export const northwind = offer({
	id: 1,
	jobId: 1,
	job: job(1, 'Northwind', 'Staff Engineer'),
	baseSalary: 210000,
	signingBonus: 25000,
	bonusTargetPct: 15,
	equityGrant: 320000,
	matchPct: 4,
	healthPremiumMonthly: 180,
	ptoDays: 20,
	workMode: 'hybrid',
	workNote: '3 days in NYC',
	startDate: '2027-01-05',
	answerBy: '2026-11-20',
});

/** First year $319,860, average year $309,860. */
export const ridgeline = offer({
	id: 2,
	jobId: 2,
	job: job(2, 'Ridgeline', 'Principal Engineer'),
	baseSalary: 225000,
	signingBonus: 10000,
	bonusTargetPct: 10,
	equityGrant: 200000,
	matchPct: 6,
	healthPremiumMonthly: 95,
	ptoDays: 25,
	workMode: 'remote',
	startDate: '2027-01-19',
	answerBy: '2026-11-25',
});

/** First year and average year both $216,000. */
export const currentJob = offer({
	id: 3,
	kind: 'baseline',
	jobId: null,
	label: 'Current job',
	baseSalary: 200000,
	bonusTargetPct: 4,
	matchPct: 4,
	healthPremiumMonthly: 0,
	ptoDays: 30,
});

/** Better than both on every line, but withdrawn: it must never be green. */
export const initech = offer({
	id: 4,
	jobId: 4,
	job: job(4, 'Initech', 'Distinguished Engineer', true),
	baseSalary: 400000,
	signingBonus: 50000,
	bonusTargetPct: 20,
	equityGrant: 800000,
	matchPct: 6,
	healthPremiumMonthly: 10,
	ptoDays: 40,
});

export const response = (over: Partial<OffersResponse> = {}): OffersResponse => ({
	today: TODAY,
	offers: [northwind, ridgeline],
	baseline: null,
	weigh: null,
	...over,
});
