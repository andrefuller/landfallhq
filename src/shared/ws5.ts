import { INTERVIEW_METHODS, WS5_METHODS } from './api-values.js';

/**
 * The sections of NY DOL's WS 5 (11/26) Work Search Record Form, which the weekly certification in
 * Unemployment Services follows. Five are work search preparation activities (the app's `other`
 * rows), three are employer contacts.
 */
export const WS5_SECTIONS = [
	'career_center',
	'job_fair',
	'agency',
	'job_search',
	'test',
	'application',
	'interview',
	'other',
] as const;
export type Ws5Section = (typeof WS5_SECTIONS)[number];
// No zod in this file: the browser imports it (the schema is api.ts's ws5Section).
const isSection = (s: unknown): s is Ws5Section =>
	typeof s === 'string' && (WS5_SECTIONS as readonly string[]).includes(s);

type RowType = 'employer_contact' | 'other';

/** Which kind of DOL row each section holds. */
export const SECTION_TYPE: Record<Ws5Section, RowType> = {
	career_center: 'other',
	job_fair: 'other',
	agency: 'other',
	job_search: 'other',
	test: 'other',
	application: 'employer_contact',
	interview: 'employer_contact',
	other: 'employer_contact',
};

/** Short names for the app. */
export const SECTION_LABEL: Record<Ws5Section, string> = {
	career_center: 'Career center',
	job_fair: 'Job fair, workshop or seminar',
	agency: 'Agency, union, school or organization',
	job_search: 'Searched for jobs',
	test: 'Job test or exam',
	application: 'Applied or sent a resume',
	interview: 'Interviewed',
	other: 'Other employer contact',
};

const PREPARATION = 'WORK SEARCH PREPARATION ACTIVITY';
/**
 * Unemployment Services' Type of Activity for each section: the first choice on its Work Search
 * Activity Details screen.
 */
export const ACTIVITY_TYPE: Record<Ws5Section, string> = {
	career_center: PREPARATION,
	job_fair: PREPARATION,
	agency: PREPARATION,
	job_search: PREPARATION,
	test: PREPARATION,
	application: 'EMPLOYER CONTACT',
	interview: 'EMPLOYER CONTACT',
	other: 'OTHER',
};

/** Its Activity Description for each section, the second choice, in the site's own words. */
export const ACTIVITY_DESCRIPTION: Record<Ws5Section, string> = {
	career_center: 'Used employment resources at local career center',
	job_fair:
		'Attended job fair, job search or career networking related workshop, seminar or meeting',
	agency:
		'Registered or checked in with private employment agency, placement service, union, placement office of a school, college or university, and/or professional organization',
	job_search:
		'Used the telephone, business directories, internet, social media, or online job matching systems to search for jobs, get leads, request referrals, or make appointments for job interviews',
	test: 'Registered, applied, or took job-related or pre-hire test for a public or private employer, including civil service examinations',
	application:
		'Submitted a job or application and/or resume to employer or former employer who may reasonably be expected to have openings',
	interview: 'Interviewed with employer',
	other: 'Conducted any other reasonable activity that may assist you in obtaining employment',
};

export const sectionsFor = (type: RowType): Ws5Section[] =>
	WS5_SECTIONS.filter((s) => SECTION_TYPE[s] === type);

type SectionSource = {
	type: RowType;
	section?: string | null;
	origin: string;
	method: string;
};

/** The section a row goes in when none was chosen: what the app knows about where it came from. */
export function defaultSection(row: Omit<SectionSource, 'section'>): Ws5Section {
	if (row.type === 'other') return 'job_search';
	if (row.origin === 'interview') return 'interview';
	if (row.origin === 'application') return 'application';
	// A manual employer contact made on a company's web site is an application.
	if (row.origin === 'manual' && row.method === 'Web site') return 'application';
	return 'other';
}

/** The row's chosen section, if it fits the row's type; otherwise the default. */
export function sectionOf(row: SectionSource): Ws5Section {
	const chosen = row.section;
	return isSection(chosen) && SECTION_TYPE[chosen] === row.type ? chosen : defaultSection(row);
}

/** The form's method choices, per section that asks for one. */
export const METHOD_CHOICES = {
	interview: ['In person', 'Virtual Meeting', 'Phone'],
	other: [
		'In person',
		'Mail',
		'Email',
		'Virtual Meeting',
		'Phone',
		'Fax',
		'Company Website',
		'Social Media Website',
	],
} as const;

const METHOD_MAP: Record<string, string> = {
	'In person': 'In person',
	Phone: 'Phone',
	Email: 'Email',
	Mail: 'Mail',
	Fax: 'Fax',
	'Web site': 'Company Website',
	'Social media': 'Social Media Website',
	Zoom: 'Virtual Meeting',
	'Google Meet': 'Virtual Meeting',
	'Microsoft Teams': 'Virtual Meeting',
};

/** The app's method as one of the section's choices, or '' when it has none (or isn't one). */
export function methodFor(section: Ws5Section, method: string): string {
	if (section !== 'interview' && section !== 'other') return '';
	const choice = METHOD_MAP[method.trim()] ?? '';
	return (METHOD_CHOICES[section] as readonly string[]).includes(choice) ? choice : '';
}

const ALL_RESULTS = [
	'Interviewed or scheduled interview',
	'Prescreening test scheduled',
	'Position filled',
	'Hired',
	'Not Hired',
	'No job openings',
	'Waiting for a response',
	'Other',
] as const;
export type Ws5Result = (typeof ALL_RESULTS)[number];

/** The form's result choices, per employer contact section. */
export const RESULT_CHOICES: Record<'application' | 'interview' | 'other', readonly Ws5Result[]> = {
	application: ALL_RESULTS,
	interview: [
		'Prescreening test scheduled',
		'Hired',
		'Not Hired',
		'Waiting for a response',
		'Other',
	],
	other: ALL_RESULTS,
};

// First match wins; the order puts "not hired" before "hired" and "no openings" before the rest.
const RESULT_RULES: [RegExp, Ws5Result][] = [
	[
		/not hired|reject|declin|not (moving|move) forward|turned down|no longer (being )?considered/i,
		'Not Hired',
	],
	[/\bhired\b|accepted (the |an |their )?offer|offer accepted/i, 'Hired'],
	[/(position|role|job) (was |has been )?filled|\bfilled\b/i, 'Position filled'],
	[/no (job )?openings?|not hiring|no (open )?roles?/i, 'No job openings'],
	[
		/pre-?screen|assessment|pre-?hire test|screening test|coding (test|challenge)|take-?home/i,
		'Prescreening test scheduled',
	],
	[/interview/i, 'Interviewed or scheduled interview'],
	[/wait|await|pending|no (reply|response)|applied|submitted|sent/i, 'Waiting for a response'],
];

/**
 * The result as one of the section's choices. Free text that matches none is "Other", explained by
 * the text itself. An empty result stays empty: the app never guesses one.
 */
export function resultFor(
	section: Ws5Section,
	result: string,
): { choice: Ws5Result | ''; explain: string } {
	const text = result.trim();
	if (!text || (section !== 'application' && section !== 'interview' && section !== 'other'))
		return { choice: '', explain: '' };
	let choice = RESULT_RULES.find(([re]) => re.test(text))?.[1] ?? 'Other';
	// An interview's own result can't be "interviewed": it waits for what comes next.
	if (section === 'interview' && choice === 'Interviewed or scheduled interview')
		choice = 'Waiting for a response';
	if (!RESULT_CHOICES[section].includes(choice)) choice = 'Other';
	return { choice, explain: choice === 'Other' ? text : '' };
}

/** "Other: why" for the form; the choice alone otherwise. */
export const resultText = (r: { choice: string; explain: string }) =>
	r.choice === 'Other' && r.explain ? `Other: ${r.explain}` : r.choice;

/**
 * Text Unemployment Services accepts: only plain letters, numbers and spaces (its help page: no
 * apostrophes, ampersands, periods, commas, slashes, hyphens or number signs; "M and T", not
 * "M&T"). Accents are dropped, & and @ and + become words, apostrophes vanish ("Macy's" →
 * "Macys"), and any other run of symbols becomes one space.
 */
export function plainText(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/&/g, ' and ')
		.replace(/@/g, ' at ')
		.replace(/\+/g, ' plus ')
		.replace(/['’‘`ʼ]/g, '')
		.replace(/[^A-Za-z0-9]+/g, ' ')
		.trim();
}

/** What a row did, for sections that ask to describe it. */
export function describe(row: {
	type: RowType;
	activity: string;
	personNameTitle: string;
}): string {
	if (row.type === 'other') return row.activity.trim();
	const who = row.personNameTitle.trim();
	return who ? `Contacted ${who}` : 'Contacted the employer';
}

/**
 * At least `required` activities, and (from 2 up) not all on one day (WS 5 11/26). Work reported
 * on the certification counts as one activity, regardless of hours or days, but has no day of its
 * own: the dated job search activities still need two different days.
 */
export function weekMet(
	dates: string[],
	required: number,
	worked = false,
): { met: boolean; sameDay: boolean } {
	const enough = dates.length + (worked ? 1 : 0) >= required;
	const sameDay = required >= 2 && enough && new Set(dates).size < 2;
	return { met: enough && !sameDay, sameDay };
}

/** MM/DD/YYYY of a YYYY-MM-DD date. */
export const usDate = (date: string) => {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	return m ? `${m[2]}/${m[3]}/${m[1]}` : date;
};

/** The methods an entry in `section` can have: an interview only its real ones. */
export const methodsFor = (section: Ws5Section): readonly string[] =>
	section === 'interview' ? INTERVIEW_METHODS : WS5_METHODS;

/** `method` is one the section allows. Blank (not known yet) never is. */
export const methodFits = (section: Ws5Section, method: string) =>
	methodsFor(section).includes(method);

/** The site's method choices for Interviewed with employer and Other. */
export const SITE_METHODS = ['In Person', 'Phone', 'Virtual Meeting'] as const;

const SITE_METHOD_MAP: Record<string, (typeof SITE_METHODS)[number]> = {
	'In person': 'In Person',
	Phone: 'Phone',
	Zoom: 'Virtual Meeting',
	'Google Meet': 'Virtual Meeting',
	'Microsoft Teams': 'Virtual Meeting',
	// Not choices on the site: the closest one (CLOSEST_ONLY), so the dropdown has an answer.
	Email: 'Virtual Meeting',
	'Web site': 'Virtual Meeting',
	'Social media': 'Virtual Meeting',
	Fax: 'Phone',
	Mail: 'Phone',
};

const CLOSEST_ONLY = new Set(['Email', 'Web site', 'Social media', 'Fax', 'Mail']);

/**
 * The app's method as one of the site's three choices. For another employer contact, `closestTo`
 * names the app's method when the site has no such choice (email, the web, mail, fax). An interview
 * takes only its real method; anything else, or none, has no choice: the entry needs one.
 */
export function siteMethod(
	section: Ws5Section,
	method: string,
): { choice: string; closestTo: string } {
	const m = method.trim();
	if (section === 'interview' && !methodFits('interview', m)) return { choice: '', closestTo: '' };
	const choice = SITE_METHOD_MAP[m] ?? '';
	return { choice, closestTo: choice && CLOSEST_ONLY.has(m) ? m : '' };
}

/** Career center: the site's Resources Used choices. */
export const RESOURCES_USED = [
	'Met with advisor',
	'Received job market information for available jobs',
	'Participated in skills assessment',
	'Participated in workshops',
	'Obtained job referral or followed up on job referral',
	'Used Resource Room',
	'Other, Please explain',
] as const;
export const OTHER_RESOURCE = 'Other, Please explain';

/** Job fair: "Did you apply for or submit your resume for any jobs?" */
export const APPLIED_AT_EVENT = ['Yes', 'No'] as const;

/** Job test: the site's Type of Test/exam and Test/exam activity choices. */
export const TEST_TYPES = ['Job Related', 'Pre hire', 'Civil service exam'] as const;
export const TEST_ACTIVITIES = [
	'Registered for an exam',
	'Applied for an exam',
	'Took the exam',
] as const;

/** The section's own choices for `choice` (and, for a test, `testActivity`). */
export const CHOICES: Partial<Record<Ws5Section, readonly string[]>> = {
	career_center: RESOURCES_USED,
	job_fair: APPLIED_AT_EVENT,
	test: TEST_TYPES,
};

/**
 * An other activity says what it was (or, for an agency, names it), and its picks are its
 * section's own choices.
 */
export function otherFits(r: {
	section: Ws5Section;
	activity: string;
	employer: string;
	choice: string;
	testActivity: string;
}): boolean {
	if (!r.activity.trim() && !r.employer.trim()) return false;
	if (r.choice && !CHOICES[r.section]?.includes(r.choice)) return false;
	return (
		!r.testActivity ||
		(r.section === 'test' && (TEST_ACTIVITIES as readonly string[]).includes(r.testActivity))
	);
}

type CertifyRow = {
	section: Ws5Section;
	date: string;
	position: string;
	employer: string;
	employerAddress: string;
	personNameTitle: string;
	method: string;
	result: string;
	activity: string;
	choice: string;
	testActivity: string;
};

/**
 * One field to enter. `pick`: a dropdown or Yes/No on the site, chosen rather than typed (no
 * Copy). `note`: why it reads as it does (a method the site has no choice for).
 */
export type CertifyField = {
	label: string;
	value: string;
	pick?: boolean;
	note?: string;
	/** Nothing to pick yet: the entry has to be fixed first. */
	missing?: boolean;
};

const NAME_AND_ADDRESS = 'Business/Employer name and address';

/**
 * One activity as Unemployment Services' Work Search Activity Details screen takes it: each field
 * its Activity Description asks for, in the site's order and words. Typed fields are plain text
 * (letters, numbers and spaces); dropdowns are the site's own choices. Empty fields are left out.
 */
export function certifyFields(row: CertifyRow): CertifyField[] {
	const s = row.section;
	const out: CertifyField[] = [{ label: 'Date of Activity', value: usDate(row.date) }];
	const add = (label: string, value: string) => {
		const plain = plainText(value);
		if (plain) out.push({ label, value: plain });
	};
	const pick = (label: string, value: string, note?: string) => {
		if (value) out.push({ label, value, pick: true, ...(note ? { note } : {}) });
	};
	const listed = (list: readonly string[] | undefined, value: string) =>
		list?.includes(value.trim()) ? value.trim() : '';
	switch (s) {
		case 'career_center': {
			add('Local Career Center Name', row.employer);
			// A row from before the choice existed keeps its text as the explanation.
			const used =
				listed(RESOURCES_USED, row.choice) || (row.activity.trim() ? OTHER_RESOURCE : '');
			pick('Resources Used', used);
			if (used === OTHER_RESOURCE) add('Other, please explain', row.activity);
			return out;
		}
		case 'job_fair':
			add('Activity Name or Description', row.activity);
			add('Activity Location', row.employer);
			pick(
				'Did you apply for or submit your resume for any jobs?',
				listed(APPLIED_AT_EVENT, row.choice),
			);
			return out;
		case 'agency':
			add(
				'Name of Agency, Placement Service, Union, School, College or University, and or Professional Organization',
				row.employer.trim() || row.activity,
			);
			return out;
		case 'job_search':
			add('Describe your activity', row.activity);
			return out;
		case 'test':
			pick('Type of Test/exam', listed(TEST_TYPES, row.choice));
			pick('Test/exam activity', listed(TEST_ACTIVITIES, row.testActivity));
			add('Name or description of test/exam', row.activity);
			return out;
	}
	const nameAddress = [row.employer.trim(), row.employerAddress.trim()].filter(Boolean).join(' ');
	if (s === 'other') add('Describe your activity', describe({ type: 'employer_contact', ...row }));
	else add('Position Applied for', row.position);
	// Interviewed and Other ask the method before the business; an application doesn't ask it.
	// The site won't take it blank, so a missing one says so instead of guessing.
	if (s !== 'application') {
		const method = siteMethod(s, row.method);
		if (method.choice)
			pick(
				'Choose a Method of contact',
				method.choice,
				method.closestTo && `Closest to ${method.closestTo}`,
			);
		else
			out.push({
				label: 'Choose a Method of contact',
				value: 'Method needed: edit this entry',
				pick: true,
				missing: true,
			});
	}
	add(NAME_AND_ADDRESS, nameAddress);
	const result = resultFor(s, row.result);
	pick('Choose the Result of your contact', result.choice);
	if (result.explain)
		add('Please provide the details of the result of the contact', result.explain);
	return out;
}
