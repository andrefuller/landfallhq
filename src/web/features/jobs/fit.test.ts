import { describe, expect, it } from 'vitest';
import type { FitBreakdown } from '../../../shared/api';
import { fitCounts, fitGaps, requirementRows } from './fit';

const req = (
	text: string,
	kind: 'must' | 'nice',
	result: 'met' | 'partial' | 'missing',
): FitBreakdown['requirements'][number] => ({
	text,
	kind,
	result,
	factIds: [],
	note: '',
	downgraded: false,
});

describe('requirementRows', () => {
	it('marks each line of the lists with its score, ignoring case, spaces and a full stop', () => {
		const b = {
			requirements: [req('typescript ', 'must', 'met'), req('Rust.', 'nice', 'missing')],
		};
		const rows = requirementRows({ mustHaves: ['TypeScript'], niceToHaves: ['Rust'] }, b);
		expect(rows.map((r) => [r.kind, r.text, r.index, r.scored?.result])).toEqual([
			['must', 'TypeScript', 0, 'met'],
			['nice', 'Rust', 0, 'missing'],
		]);
	});

	it('leaves a line added since unmarked, and adds what only the scoring found', () => {
		const b = { requirements: [req('Go', 'must', 'partial'), req('On-call', 'must', 'missing')] };
		const rows = requirementRows({ mustHaves: ['Go', 'Kafka'], niceToHaves: [] }, b);
		expect(rows.map((r) => [r.text, r.index, r.scored?.result])).toEqual([
			['Go', 0, 'partial'],
			['Kafka', 1, undefined],
			['On-call', null, 'missing'],
		]);
	});

	it('matches a line the scoring put under the other kind, and each score once', () => {
		const b = { requirements: [req('SQL', 'nice', 'met')] };
		const rows = requirementRows({ mustHaves: ['SQL', 'SQL'], niceToHaves: [] }, b);
		expect(rows.map((r) => r.scored?.result)).toEqual(['met', undefined]);
	});

	it('without a score, is just the lists', () => {
		expect(requirementRows({ mustHaves: ['A'], niceToHaves: ['B'] }, null)).toEqual([
			{ kind: 'must', text: 'A', index: 0, scored: undefined },
			{ kind: 'nice', text: 'B', index: 0, scored: undefined },
		]);
	});
});

describe('fitCounts and fitGaps', () => {
	const b = {
		requirements: [
			req('a', 'nice', 'missing'),
			req('b', 'must', 'met'),
			req('c', 'must', 'partial'),
			req('d', 'must', 'missing'),
			req('e', 'nice', 'met'),
		],
	};
	it('counts met and partly met for each kind', () => {
		expect(fitCounts(b)).toEqual({
			must: { total: 3, met: 1, partial: 1 },
			nice: { total: 2, met: 1, partial: 0 },
		});
	});
	it('lists what is missing, must-haves first', () => {
		expect(fitGaps(b).map((r) => r.text)).toEqual(['d', 'a']);
	});
});
