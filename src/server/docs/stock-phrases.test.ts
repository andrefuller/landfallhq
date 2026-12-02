import { describe, expect, it } from 'vitest';
import { STOCK_PHRASES, stockPhrases } from './stock-phrases.js';

describe('stockPhrases', () => {
	it("treats I'm as I am", () => {
		expect(stockPhrases("I'm writing to express my interest in…")).toEqual([
			'I am writing to express my interest',
		]);
	});

	it('treats a curly apostrophe like a straight one', () => {
		expect(stockPhrases('I’m thrilled to join')).toEqual(['I am thrilled to']);
	});

	it('ignores case and returns phrases in list order', () => {
		expect(stockPhrases('A TEAM PLAYER and passionate about it')).toEqual([
			'team player',
			'passionate about',
		]);
		expect(stockPhrases('passionate about it, a team player')).toEqual([
			'team player',
			'passionate about',
		]);
	});

	it('matches whole phrases only', () => {
		expect(stockPhrases('teamplayers')).toEqual([]);
		expect(stockPhrases('team players')).toEqual([]);
		expect(stockPhrases('a dispassionate about-face')).toEqual([]);
	});

	it('finds every listed phrase in itself', () => {
		for (const p of STOCK_PHRASES) expect(stockPhrases(`So, ${p}.`)).toEqual([p]);
	});

	it('plain text has none', () => {
		expect(stockPhrases('I led billing at Acme.')).toEqual([]);
	});

	it('a hyphen, a space or a non-breaking hyphen are the same', () => {
		expect(stockPhrases('A results driven leader')).toEqual(['results-driven']);
		expect(stockPhrases('A results\u2011driven, detail\u2010oriented leader')).toEqual([
			'results-driven',
			'detail-oriented',
		]);
		expect(stockPhrases('A team-player')).toEqual(['team player']);
	});
});
