import { describe, expect, it } from 'vitest';
import { locationFit } from './location-fit.js';

const ctx = { locations: ['New York', 'Brooklyn'], remoteOk: true };
type W = 'remote' | 'hybrid' | 'onsite' | undefined;

describe('locationFit', () => {
	it.each<[string | undefined, W, string]>([
		['Remote (US)', undefined, 'Remote (US)'],
		['Remote - US', undefined, 'Remote (US)'],
		['US Remote', undefined, 'Remote (US)'],
		['Remote, United States', undefined, 'Remote (US)'],
		['Anywhere in the U.S.', undefined, 'Remote (US)'],
		['New York, NY or Remote', undefined, 'Remote (US)'],
		['Remote', undefined, 'Remote, region not stated'],
		[undefined, 'remote', 'Remote, region not stated'],
		['Remote - Canada', undefined, 'Remote outside the US'],
		['Remote - Latin America', undefined, 'Remote outside the US'],
		['Remote, South America', undefined, 'Remote outside the US'],
		['Remote (Central America)', undefined, 'Remote outside the US'],
		['Remote (EMEA)', undefined, 'Remote outside the US'],
		['San Francisco, CA', undefined, 'Not remote, not one of your places'],
		['New York, NY', undefined, 'In New York, NY'],
		['Hybrid - Brooklyn, NY', 'hybrid', 'In Hybrid - Brooklyn, NY'],
		['', undefined, 'Location unknown'],
		['Multiple locations', undefined, 'Location unknown'],
	])('%s (%s) → %s', (location, workplace, note) => {
		expect(locationFit(location, workplace, ctx).note).toBe(note);
	});

	it('matches whole words only, so NY is not Sunnyvale or Berlin', () => {
		const ny = { locations: ['NY'], remoteOk: true };
		expect(locationFit('Berlin, Germany', undefined, ny).note).toBe(
			'Not remote, not one of your places',
		);
		expect(locationFit('Sunnyvale, CA', undefined, ny).note).toBe(
			'Not remote, not one of your places',
		);
		expect(locationFit('Dallas, TX', undefined, { locations: ['LA'], remoteOk: true }).status).toBe(
			'outside',
		);
		expect(locationFit('New York, NY', undefined, ny).note).toBe('In New York, NY');
		expect(
			locationFit('New York, NY', undefined, { locations: ['New York'], remoteOk: true }),
		).toMatchObject({
			points: 20,
			note: 'In New York, NY',
		});
	});

	it('scores 20 for a fit, 0 for unknown, and sets the status', () => {
		expect(locationFit('New York, NY', undefined, ctx)).toMatchObject({
			points: 20,
			max: 20,
			status: 'ok',
		});
		expect(locationFit('Remote - Canada', undefined, ctx)).toMatchObject({
			points: 0,
			status: 'outside',
		});
		expect(locationFit('', undefined, ctx)).toMatchObject({ points: 0, status: 'unknown' });
	});

	it('with no locations set: an on-site role is outside, a remote one still scores', () => {
		const none = { locations: [], remoteOk: true };
		expect(locationFit('Chicago, IL', undefined, none)).toMatchObject({
			points: 0,
			status: 'outside',
			note: 'No locations set',
		});
		expect(locationFit('Remote', undefined, none).points).toBe(20);
	});

	it("ignores a remote role when they aren't open to remote", () => {
		expect(
			locationFit('Remote', undefined, { locations: ['New York'], remoteOk: false }).status,
		).toBe('outside');
	});
});
