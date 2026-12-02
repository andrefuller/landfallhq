import { describe, expect, it } from 'vitest';
import {
	ACTIVITY_DESCRIPTION,
	ACTIVITY_TYPE,
	certifyFields,
	defaultSection,
	methodFits,
	methodFor,
	otherFits,
	plainText,
	resultFor,
	resultText,
	sectionOf,
	siteMethod,
	weekMet,
} from './ws5';

describe('plainText', () => {
	it('keeps only letters, numbers and spaces, the way Unemployment Services asks', () => {
		expect(plainText('M&T Bank')).toBe('M and T Bank');
		expect(plainText("Macy's, Inc.")).toBe('Macys Inc');
		expect(plainText('Sr. Engineer - Platform/Infra #2')).toBe('Sr Engineer Platform Infra 2');
		expect(plainText('  C++   dev @ Acme  ')).toBe('C plus plus dev at Acme');
		expect(plainText('Société Générale')).toBe('Societe Generale');
		expect(plainText('—')).toBe('');
	});
});

describe('sections', () => {
	const row = { type: 'employer_contact' as const, origin: 'manual', method: 'Email' };
	it('defaults by where the row came from', () => {
		expect(defaultSection({ ...row, origin: 'interview' })).toBe('interview');
		expect(defaultSection({ ...row, origin: 'application' })).toBe('application');
		expect(defaultSection({ ...row, method: 'Web site' })).toBe('application');
		expect(defaultSection(row)).toBe('other');
		expect(defaultSection({ ...row, type: 'other' })).toBe('job_search');
	});
	it('a chosen section of the right kind wins; anything else falls back to the default', () => {
		expect(sectionOf({ ...row, section: 'interview' })).toBe('interview');
		expect(sectionOf({ ...row, section: 'agency' })).toBe('other');
		expect(sectionOf({ ...row, section: 'nonsense' })).toBe('other');
		expect(sectionOf({ ...row, section: null })).toBe('other');
	});
});

describe('methodFor', () => {
	it("maps the app's methods to the form's choices for the section", () => {
		expect(methodFor('interview', 'Zoom')).toBe('Virtual Meeting');
		expect(methodFor('interview', 'Microsoft Teams')).toBe('Virtual Meeting');
		expect(methodFor('interview', 'Phone')).toBe('Phone');
		// An interview by email isn't one of the interview choices.
		expect(methodFor('interview', 'Email')).toBe('');
		expect(methodFor('other', 'Web site')).toBe('Company Website');
		expect(methodFor('other', 'Social media')).toBe('Social Media Website');
		expect(methodFor('other', 'Other')).toBe('');
		// Applications have no method on the form.
		expect(methodFor('application', 'Web site')).toBe('');
	});
});

describe('resultFor', () => {
	it('picks the form choice the text means', () => {
		expect(resultFor('application', 'Waiting for response')).toEqual({
			choice: 'Waiting for a response',
			explain: '',
		});
		expect(resultFor('application', 'Applied')).toMatchObject({ choice: 'Waiting for a response' });
		expect(resultFor('other', 'Interview scheduled')).toMatchObject({
			choice: 'Interviewed or scheduled interview',
		});
		expect(resultFor('application', 'Rejected')).toMatchObject({ choice: 'Not Hired' });
		expect(resultFor('application', 'Not hired')).toMatchObject({ choice: 'Not Hired' });
		expect(resultFor('application', 'Hired!')).toMatchObject({ choice: 'Hired' });
		expect(resultFor('application', 'Position filled')).toMatchObject({
			choice: 'Position filled',
		});
		expect(resultFor('other', 'No openings right now')).toMatchObject({
			choice: 'No job openings',
		});
		expect(resultFor('application', 'Coding assessment sent')).toMatchObject({
			choice: 'Prescreening test scheduled',
		});
	});
	it('an interview row waits rather than "interviewed", and other text is Other, explained', () => {
		expect(resultFor('interview', 'Interview; thank-you sent')).toMatchObject({
			choice: 'Waiting for a response',
		});
		expect(resultFor('interview', 'Position filled')).toEqual({
			choice: 'Other',
			explain: 'Position filled',
		});
		const other = resultFor('other', 'Referred me to the hiring manager');
		expect(other).toEqual({ choice: 'Other', explain: 'Referred me to the hiring manager' });
		expect(resultText(other)).toBe('Other: Referred me to the hiring manager');
	});
	it('an empty result stays empty: nothing is guessed', () => {
		expect(resultFor('application', '  ')).toEqual({ choice: '', explain: '' });
	});
});

describe('weekMet', () => {
	it('counts reported work as one, but still needs two days of job search activities', () => {
		expect(weekMet(['2026-11-16', '2026-11-17'], 3, true)).toEqual({ met: true, sameDay: false });
		expect(weekMet(['2026-11-16', '2026-11-16'], 3, true)).toEqual({ met: false, sameDay: true });
		expect(weekMet(['2026-11-16'], 3, true)).toEqual({ met: false, sameDay: false });
	});
	it('needs the count, and at least two days when two or more are required', () => {
		expect(weekMet(['2026-11-16', '2026-11-16', '2026-11-16'], 3)).toEqual({
			met: false,
			sameDay: true,
		});
		expect(weekMet(['2026-11-16', '2026-11-16', '2026-11-17'], 3)).toEqual({
			met: true,
			sameDay: false,
		});
		expect(weekMet(['2026-11-16'], 3)).toEqual({ met: false, sameDay: false });
		expect(weekMet(['2026-11-16'], 1)).toEqual({ met: true, sameDay: false });
	});
});

describe('certifyFields', () => {
	const base = {
		date: '2026-11-17',
		position: '',
		employer: '',
		employerAddress: '',
		personNameTitle: '',
		method: '',
		result: '',
		activity: '',
		choice: '',
		testActivity: '',
	};
	const NAME_ADDRESS = 'Business/Employer name and address';
	const RESULT = 'Choose the Result of your contact';
	const METHOD = 'Choose a Method of contact';

	it('an application: position, one name and address box, then the result to pick', () => {
		expect(
			certifyFields({
				...base,
				section: 'application',
				position: 'Sr. Engineer',
				employer: 'M&T Bank',
				employerAddress: "1 St. Paul's Pl",
				method: 'Web site',
				result: 'Waiting for response',
			}),
		).toEqual([
			{ label: 'Date of Activity', value: '11/17/2026' },
			{ label: 'Position Applied for', value: 'Sr Engineer' },
			{ label: NAME_ADDRESS, value: 'M and T Bank 1 St Pauls Pl' },
			{ label: RESULT, value: 'Waiting for a response', pick: true },
		]);
	});

	it('an interview asks the method before the business', () => {
		expect(
			certifyFields({
				...base,
				section: 'interview',
				position: 'Designer',
				employer: 'Globex',
				method: 'Zoom',
				result: 'Waiting',
			}).map((f) => f.label),
		).toEqual(['Date of Activity', 'Position Applied for', METHOD, NAME_ADDRESS, RESULT]);
	});

	it('another employer contact: described, the closest method the site has, Other explained', () => {
		expect(
			certifyFields({
				...base,
				section: 'other',
				employer: 'Globex',
				personNameTitle: 'Sam Lee, Recruiter',
				method: 'Email',
				result: 'Referred me on',
			}),
		).toEqual([
			{ label: 'Date of Activity', value: '11/17/2026' },
			{ label: 'Describe your activity', value: 'Contacted Sam Lee Recruiter' },
			{ label: METHOD, value: 'Virtual Meeting', pick: true, note: 'Closest to Email' },
			{ label: NAME_ADDRESS, value: 'Globex' },
			{ label: RESULT, value: 'Other', pick: true },
			{
				label: 'Please provide the details of the result of the contact',
				value: 'Referred me on',
			},
		]);
	});

	it("a method the site can't take says it's needed, rather than leaving it blank or guessing", () => {
		const needed = {
			label: METHOD,
			value: 'Method needed: edit this entry',
			pick: true,
			missing: true,
		};
		expect(
			certifyFields({ ...base, section: 'interview', employer: 'Globex', method: 'Email' }),
		).toContainEqual(needed);
		expect(
			certifyFields({ ...base, section: 'other', employer: 'Globex', method: 'Other' }),
		).toContainEqual(needed);
		// An application isn't asked for a method at all.
		expect(
			certifyFields({ ...base, section: 'application', employer: 'Globex' }).map((f) => f.label),
		).not.toContain(METHOD);
	});

	it('a career center: its name, the resource used, and the explanation only for Other', () => {
		expect(
			certifyFields({
				...base,
				section: 'career_center',
				employer: 'Brooklyn Career Center',
				choice: 'Met with advisor',
				activity: 'ignored',
			}),
		).toEqual([
			{ label: 'Date of Activity', value: '11/17/2026' },
			{ label: 'Local Career Center Name', value: 'Brooklyn Career Center' },
			{ label: 'Resources Used', value: 'Met with advisor', pick: true },
		]);
		// A row from before the choice: its text explains Other.
		expect(
			certifyFields({ ...base, section: 'career_center', activity: 'Resume review' }).slice(1),
		).toEqual([
			{ label: 'Resources Used', value: 'Other, Please explain', pick: true },
			{ label: 'Other, please explain', value: 'Resume review' },
		]);
	});

	it("a job fair, an agency, a search and a test, in the site's words", () => {
		expect(
			certifyFields({
				...base,
				section: 'job_fair',
				activity: 'Tech fair',
				employer: 'Javits Center',
				choice: 'Yes',
			}).slice(1),
		).toEqual([
			{ label: 'Activity Name or Description', value: 'Tech fair' },
			{ label: 'Activity Location', value: 'Javits Center' },
			{ label: 'Did you apply for or submit your resume for any jobs?', value: 'Yes', pick: true },
		]);
		expect(certifyFields({ ...base, section: 'agency', employer: 'Robert Half' }).slice(1)).toEqual(
			[
				{
					label:
						'Name of Agency, Placement Service, Union, School, College or University, and or Professional Organization',
					value: 'Robert Half',
				},
			],
		);
		expect(
			certifyFields({ ...base, section: 'job_search', activity: 'Searched LinkedIn' }).slice(1),
		).toEqual([{ label: 'Describe your activity', value: 'Searched LinkedIn' }]);
		expect(
			certifyFields({
				...base,
				section: 'test',
				choice: 'Civil service exam',
				testActivity: 'Took the exam',
				activity: 'NYC Exam 1234',
			}).slice(1),
		).toEqual([
			{ label: 'Type of Test/exam', value: 'Civil service exam', pick: true },
			{ label: 'Test/exam activity', value: 'Took the exam', pick: true },
			{ label: 'Name or description of test/exam', value: 'NYC Exam 1234' },
		]);
	});
});

describe('siteMethod', () => {
	it('maps another contact to In Person, Phone or Virtual Meeting, naming what it stands in for', () => {
		expect(siteMethod('other', 'In person')).toEqual({ choice: 'In Person', closestTo: '' });
		expect(siteMethod('other', 'Google Meet')).toEqual({
			choice: 'Virtual Meeting',
			closestTo: '',
		});
		expect(siteMethod('other', 'Web site')).toEqual({
			choice: 'Virtual Meeting',
			closestTo: 'Web site',
		});
		expect(siteMethod('other', 'Fax')).toEqual({ choice: 'Phone', closestTo: 'Fax' });
		expect(siteMethod('other', 'Other')).toEqual({ choice: '', closestTo: '' });
	});
	it("takes only an interview's real method, never a closest one", () => {
		expect(siteMethod('interview', 'Phone')).toEqual({ choice: 'Phone', closestTo: '' });
		expect(siteMethod('interview', 'Zoom')).toEqual({ choice: 'Virtual Meeting', closestTo: '' });
		expect(siteMethod('interview', 'Email')).toEqual({ choice: '', closestTo: '' });
		expect(siteMethod('interview', '')).toEqual({ choice: '', closestTo: '' });
	});
});

describe('methodFits', () => {
	it('an interview only in person, by phone or on a video service; nothing is blank or Other', () => {
		for (const m of ['In person', 'Phone', 'Zoom', 'Google Meet', 'Microsoft Teams'])
			expect(methodFits('interview', m)).toBe(true);
		for (const m of ['Email', 'Web site', 'Other', ''])
			expect(methodFits('interview', m)).toBe(false);
		expect(methodFits('other', 'Email')).toBe(true);
		expect(methodFits('other', 'Other')).toBe(false);
		expect(methodFits('other', '')).toBe(false);
	});
});

describe('otherFits', () => {
	const r = { activity: 'x', employer: '', choice: '', testActivity: '' };
	it("needs something named, and only its own section's choices", () => {
		expect(otherFits({ ...r, section: 'job_search' })).toBe(true);
		expect(otherFits({ ...r, activity: '', section: 'job_search' })).toBe(false);
		expect(otherFits({ ...r, activity: '', employer: 'Robert Half', section: 'agency' })).toBe(
			true,
		);
		expect(otherFits({ ...r, section: 'job_fair', choice: 'Yes' })).toBe(true);
		expect(otherFits({ ...r, section: 'job_fair', choice: 'Met with advisor' })).toBe(false);
		expect(
			otherFits({ ...r, section: 'test', choice: 'Pre hire', testActivity: 'Took the exam' }),
		).toBe(true);
		expect(otherFits({ ...r, section: 'job_search', testActivity: 'Took the exam' })).toBe(false);
	});
});

describe("the site's Type of Activity and Activity Description", () => {
	it("puts each job search section under the site's type, and leaves work out", () => {
		expect(ACTIVITY_TYPE.job_search).toBe('WORK SEARCH PREPARATION ACTIVITY');
		expect(ACTIVITY_TYPE.application).toBe('EMPLOYER CONTACT');
		expect(ACTIVITY_TYPE.interview).toBe('EMPLOYER CONTACT');
		expect(ACTIVITY_TYPE.other).toBe('OTHER');
		expect(ACTIVITY_TYPE).not.toHaveProperty('work');
		expect(ACTIVITY_DESCRIPTION).not.toHaveProperty('work');
		// Work isn't a work search activity: a row still saved as one reads as its type's default.
		expect(sectionOf({ type: 'other', section: 'work', origin: 'manual', method: '' })).toBe(
			'job_search',
		);
		for (const d of Object.values(ACTIVITY_DESCRIPTION)) expect(d).not.toMatch(/\.$/);
	});
});
