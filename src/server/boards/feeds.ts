import { z } from 'zod';
import type { BoardKind } from '../../shared/matches.js';
import { pageText } from '../net/html.js';
import { BoardFeedError } from './fetch.js';

export type BoardRole = {
	boardId: string;
	title: string;
	location?: string;
	workplace?: 'remote' | 'hybrid' | 'onsite';
	url: string;
	postedAt: number | null;
	pay: string | null;
	description: string;
};

const str = z.string();
const id = z.union([z.string(), z.number()]).transform(String);

const greenhouse = z.object({
	jobs: z.array(
		z.object({
			id,
			title: str,
			location: z.object({ name: str.nullish() }).nullish(),
			absolute_url: str,
			updated_at: str.nullish(),
			first_published: str.nullish(),
			content: str.nullish(),
		}),
	),
});

const lever = z.array(
	z.object({
		id,
		text: str,
		categories: z.object({ location: str.nullish() }).nullish(),
		workplaceType: str.nullish(),
		hostedUrl: str,
		createdAt: z.number().nullish(),
		descriptionPlain: str.nullish(),
		additionalPlain: str.nullish(),
		salaryRange: z
			.object({ min: z.number().nullish(), max: z.number().nullish(), currency: str.nullish() })
			.nullish(),
	}),
);

const ashby = z.object({
	jobs: z.array(
		z.object({
			id,
			title: str,
			location: str.nullish(),
			isRemote: z.boolean().nullish(),
			workplaceType: str.nullish(),
			publishedAt: str.nullish(),
			jobUrl: str,
			descriptionPlain: str.nullish(),
			isListed: z.boolean().nullish(),
			compensation: z.object({ compensationTierSummary: str.nullish() }).nullish(),
		}),
	),
});

const time = (s: string | null | undefined): number | null => {
	const t = s ? Date.parse(s) : Number.NaN;
	return Number.isNaN(t) ? null : t;
};
const clean = (s: string | null | undefined): string | undefined => s?.trim() || undefined;

const unescapeHtml = (s: string) =>
	s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;/g, "'")
		.replace(/&amp;/g, '&');

const SYMBOL: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' };
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
function leverPay(
	r: { min?: number | null; max?: number | null; currency?: string | null } | null | undefined,
) {
	if (!r || r.min == null || r.max == null) return null;
	const cur = r.currency?.toUpperCase();
	const sym = cur ? (SYMBOL[cur] ?? `${cur} `) : '';
	return `${sym}${k(r.min)}–${k(r.max)}`;
}

function workplaceOf(v: string | null | undefined): BoardRole['workplace'] {
	const s = v?.toLowerCase().replace(/[^a-z]/g, '');
	if (s === 'remote' || s === 'hybrid') return s;
	if (s === 'onsite') return 'onsite';
	return undefined;
}

export function parseFeed(kind: BoardKind, json: unknown): BoardRole[] {
	if (kind === 'greenhouse') {
		const p = greenhouse.safeParse(json);
		if (!p.success) throw new BoardFeedError('bad_shape');
		return p.data.jobs.map((j) => ({
			boardId: j.id,
			title: j.title,
			location: clean(j.location?.name),
			url: j.absolute_url,
			postedAt: time(j.first_published) ?? time(j.updated_at),
			pay: null,
			description: pageText(unescapeHtml(j.content ?? '')),
		}));
	}
	if (kind === 'lever') {
		const p = lever.safeParse(json);
		if (!p.success) throw new BoardFeedError('bad_shape');
		return p.data.map((j) => ({
			boardId: j.id,
			title: j.text,
			location: clean(j.categories?.location),
			workplace: workplaceOf(j.workplaceType),
			url: j.hostedUrl,
			postedAt: j.createdAt ?? null,
			pay: leverPay(j.salaryRange),
			description: [j.descriptionPlain, j.additionalPlain]
				.map((x) => x?.trim())
				.filter(Boolean)
				.join('\n'),
		}));
	}
	const p = ashby.safeParse(json);
	if (!p.success) throw new BoardFeedError('bad_shape');
	return p.data.jobs
		.filter((j) => j.isListed !== false)
		.map((j) => ({
			boardId: j.id,
			title: j.title,
			location: clean(j.location),
			workplace: workplaceOf(j.workplaceType) ?? (j.isRemote ? 'remote' : undefined),
			url: j.jobUrl,
			postedAt: time(j.publishedAt),
			pay: clean(j.compensation?.compensationTierSummary) ?? null,
			description: j.descriptionPlain?.trim() ?? '',
		}));
}

/** Greenhouse gives the board's name (`GET /v1/boards/<slug>`); Lever and Ashby fall back to the slug in title case. */
export function boardCompany(kind: BoardKind, slug: string, json?: unknown): string {
	if (kind === 'greenhouse') {
		const p = z.object({ name: str.min(1) }).safeParse(json);
		if (p.success) return p.data.name.trim();
	}
	return slug
		.split(/[-_]+/)
		.filter(Boolean)
		.map((w) => w[0]?.toUpperCase() + w.slice(1))
		.join(' ');
}
