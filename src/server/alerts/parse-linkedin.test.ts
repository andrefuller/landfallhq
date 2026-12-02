import { describe, expect, it } from 'vitest';
import { fixture, mailOf, stripJobs } from '../test/eml.js';
import { parseLinkedIn } from './parse-linkedin.js';

const view = (id: string) => `https://www.linkedin.com/jobs/view/${id}`;
const li = (title: string, company: string, location: string, id: string) => ({
	title,
	company,
	location,
	url: view(id),
	boardId: id,
	source: 'linkedin',
});

describe('parseLinkedIn', () => {
	it('parses a single-job alert into every posting it lists', () => {
		expect(parseLinkedIn(mailOf(fixture('linkedin-confido.eml')))).toEqual([
			li('Staff Software Engineer', 'Confido', 'New York, NY', '4438514005'),
			li('Principal Engineer', 'Condé Nast', 'New York, NY', '4447187042'),
			li('Senior / Staff Software Engineer — Platform', 'Snorkel AI', 'New York, NY', '4454134656'),
			li('Staff Software Engineer', 'kadence', 'New York City Metropolitan Area', '4471173089'),
			li('Senior Founding Engineer', 'noto', 'New York, NY', '4483507909'),
			li('Senior Principal Software Engineer (REMOTE)', 'Fanatics', 'New York, NY', '4481409022'),
		]);
	});

	it('parses a digest whose header runs straight into the first job', () => {
		const p = parseLinkedIn(mailOf(fixture('linkedin-digest.eml')));
		expect(p).toHaveLength(6);
		expect(p?.[0]).toEqual(li('Tech Lead', 'Rain', 'New York, NY', '4484265222'));
		expect(p?.[5]).toEqual(
			li('Feature Lead - Technology', 'Bank of America', 'Jersey City, NJ', '4437831405'),
		);
	});

	it('parses the "You may be a fit" alerts', () => {
		const fonzi = parseLinkedIn(mailOf(fixture('linkedin-fonzi.eml')));
		expect(fonzi?.[0]).toEqual(
			li(
				'Staff Engineer (Former Eng Manager)',
				'Fonzi AI',
				'New York City Metropolitan Area',
				'4487649601',
			),
		);
		expect(fonzi?.[3]).toEqual(
			li('Staff Full-Stack Engineer', 'Granite Bank', 'New York, NY', '4472011718'),
		);
		const tono = parseLinkedIn(mailOf(fixture('linkedin-tono.eml')));
		expect(tono?.map((p) => p.boardId)).toEqual([
			'4482254119',
			'4484092135',
			'4483804727',
			'4483803766',
			'4458241034',
			'4482246843',
		]);
		expect(tono?.[1]?.title).toBe('Staff Software Engineer - $200K - $300K');
	});

	it('stores links without tracking parameters', () => {
		for (const f of ['linkedin-confido.eml', 'linkedin-digest.eml', 'linkedin-tono.eml']) {
			for (const p of parseLinkedIn(mailOf(fixture(f))) ?? []) {
				expect(p.url).toMatch(/^https:\/\/www\.linkedin\.com\/jobs\/view\/\d+$/);
			}
		}
	});

	it('returns null, never [], when the job list is gone (Review Focus 2)', () => {
		expect(parseLinkedIn(mailOf(stripJobs(fixture('linkedin-digest.eml'))))).toBeNull();
		expect(parseLinkedIn(mailOf(stripJobs(fixture('linkedin-confido.eml'))))).toBeNull();
	});

	it('returns null for a block it cannot read', () => {
		const m = mailOf(fixture('linkedin-confido.eml'));
		const broken = m.text.replace('Principal Engineer\nCondé Nast\nNew York, NY\n', '');
		expect(parseLinkedIn({ ...m, text: broken })).toBeNull();
		expect(parseLinkedIn({ ...m, text: 'Hello there' })).toBeNull();
	});

	it('leaves the location out when the block has none', () => {
		const m = mailOf(fixture('linkedin-confido.eml'));
		const text = m.text.replace('noto\nNew York, NY\n', 'noto\n');
		expect(parseLinkedIn({ ...m, text })?.[4]).toEqual({
			title: 'Senior Founding Engineer',
			company: 'noto',
			url: view('4483507909'),
			boardId: '4483507909',
			source: 'linkedin',
		});
	});
});
