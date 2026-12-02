import { PDFDocument, type PDFTextField, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { Ws5Row } from '../../shared/api.js';
import { fillWs5, type Ws5Input } from './ws5.js';

const ws5 = (over: Partial<Ws5Row> = {}): Ws5Row => ({
	section: 'application',
	date: '2026-11-03',
	position: '',
	employer: '',
	employerAddress: '',
	personNameTitle: '',
	method: '',
	contactInfo: '',
	result: '',
	activity: '',
	choice: '',
	testActivity: '',
	...over,
});
const app = (n: number, over: Partial<Ws5Row> = {}) =>
	ws5({ position: `Engineer ${n}`, employer: `Employer ${n}`, ...over });

const base: Ws5Input = {
	weekEnd: '2026-11-08',
	firstName: 'Rae',
	lastName: 'Ellis',
	idKind: 'none',
	rows: [],
};

/** Fills without flattening; `text(name, copy)` reads a field (copy 1 keeps the form's names). */
async function filled(input: Partial<Ws5Input>) {
	const doc = await PDFDocument.load(await fillWs5({ ...base, ...input }, { flatten: false }));
	const form = doc.getForm();
	const field = (name: string, copy = 1): PDFTextField =>
		form.getTextField(copy === 1 ? name : `${name}_s${copy}`);
	const text = (name: string, copy = 1) => field(name, copy).getText() ?? '';
	const fontSize = (name: string) =>
		Number(/([\d.]+)\s+Tf/.exec(field(name).acroField.getDefaultAppearance() ?? '')?.[1]);
	return { doc, form, field, text, fontSize };
}

describe('fillWs5 (WS 5 11/26)', () => {
	it('fills the career center resource, the job fair Yes or No, and the test columns', async () => {
		const { form, text } = await filled({
			rows: [
				ws5({
					section: 'career_center',
					date: '2026-11-03',
					employer: 'Brooklyn',
					choice: 'Met with advisor',
				}),
				ws5({
					section: 'career_center',
					date: '2026-11-04',
					choice: 'Other, Please explain',
					activity: 'Resume review',
				}),
				ws5({ section: 'career_center', date: '2026-11-05', activity: 'Older row' }),
				ws5({ section: 'job_fair', activity: 'Tech fair', choice: 'Yes' }),
				ws5({ section: 'job_fair', activity: 'Expo', choice: 'No' }),
				ws5({ section: 'job_fair', activity: 'Meetup' }),
				ws5({
					section: 'test',
					activity: 'NYC Exam 1234',
					choice: 'Civil service exam',
					testActivity: 'Took the exam',
				}),
			],
		});
		expect(text('Resources used row 1')).toBe('Met with advisor');
		expect(text('Resources used row 2')).toBe('Other: Resume review');
		expect(text('Resources used row 3')).toBe('Older row');
		const applied = (n: number) =>
			form
				.getRadioGroup(`Did you apply for or submit your resume for any jobs? row ${n}`)
				.getSelected();
		// Yes is the form's left option (Choice1), No its right.
		expect([applied(4), applied(5), applied(6)]).toEqual(['Choice1', 'Choice2', undefined]);
		expect(text('Type of test exam row 13')).toBe('Civil service exam');
		expect(text('Test Exam activity row 13')).toBe('Took the exam');
		expect(text('Name or description of test exam row 13')).toBe('NYC Exam 1234');
	});

	it('fills the header on both pages: name, claimant ID and the week ending date', async () => {
		const { text, doc } = await filled({ idKind: 'nys_id', nysId: '123456789' });
		expect(doc.getPageCount()).toBe(2);
		expect(text('Claimant name')).toBe('Rae Ellis');
		expect(text('Claimant ID#')).toBe('123456789');
		expect(text('Date')).toBe('11/08/2026');
	});

	it('the claimant ID: last 4 of the SSN written as such; nothing for none or a bad value', async () => {
		expect((await filled({ idKind: 'ssn_last4', ssnLast4: '4321' })).text('Claimant ID#')).toBe(
			'XXX-XX-4321',
		);
		expect((await filled({ idKind: 'none', nysId: '123456789' })).text('Claimant ID#')).toBe('');
		expect((await filled({ idKind: 'nys_id', nysId: '12345' })).text('Claimant ID#')).toBe('');
	});

	it('keeps the accent in a name, and the flattened form still builds', async () => {
		const { text } = await filled({ firstName: 'Renée' });
		expect(text('Claimant name')).toBe('Renée Ellis');
		await expect(fillWs5({ ...base, firstName: 'Renée' })).resolves.toBeInstanceOf(Uint8Array);
	});

	it('each section fills its own rows, with the form choices for method and result', async () => {
		const { text } = await filled({
			rows: [
				ws5({ section: 'career_center', activity: 'Met with advisor', employer: 'Brooklyn' }),
				ws5({ section: 'job_fair', activity: 'Tech fair', employer: 'Javits Center' }),
				ws5({ section: 'agency', employer: 'Robert Half', activity: 'Registered' }),
				ws5({ section: 'job_search', activity: 'Searched LinkedIn' }),
				ws5({ section: 'test', activity: 'Civil service exam' }),
				app(1, { employerAddress: '1 Main St', result: 'Waiting for response' }),
				ws5({
					section: 'interview',
					date: '2026-11-05',
					position: 'Staff Engineer',
					employer: 'Globex',
					method: 'Zoom',
					result: 'Interview; thank-you sent',
				}),
				ws5({
					section: 'other',
					employer: 'Initech',
					personNameTitle: 'Sam Lee',
					method: 'Web site',
					result: 'Referred me on',
				}),
			],
		});
		expect(text('Date of activity - row 1_af_date')).toBe('11/03/2026');
		expect(text('Resources used row 1')).toBe('Met with advisor');
		expect(text('Local Career Center name row 1')).toBe('Brooklyn');
		expect(text('Activity Name or Description row 4')).toBe('Tech fair');
		expect(text('Activity location row 4')).toBe('Javits Center');
		expect(
			text(
				'Name of Agency, Placement Service. Union, School, College or University, and or Professional Organization row 7',
			),
		).toBe('Robert Half: Registered');
		expect(text('Describe your activity row 10')).toBe('Searched LinkedIn');
		expect(text('Name or description of test exam row 13')).toBe('Civil service exam');
		expect(text('Date of contact - row 16_af_date')).toBe('11/03/2026');
		expect(text('Position applied for row 16')).toBe('Engineer 1');
		expect(text('Business/Employer name and address row 16')).toBe('Employer 1, 1 Main St');
		// The form names row 16's result box after the test column; it sits in the result column.
		expect(text('Name or description of test/exam row 16')).toBe('Waiting for a response');
		expect(text('Date of contact - row 19_af_date')).toBe('11/05/2026');
		expect(text('Choose a Method of Contact row 19')).toBe('Virtual Meeting');
		expect(text('Business Employer name and address row 19')).toBe('Globex');
		expect(text('Choose the result of your contact row 19')).toBe('Waiting for a response');
		expect(text('Describe the activity row 22')).toBe('Contacted Sam Lee');
		expect(text('Choose a Method of Contact row 22')).toBe('Company Website');
		expect(text('Choose the result of your contact row 22')).toBe('Other: Referred me on');
	});

	it('the third application uses row 18, whose result box has its proper name', async () => {
		const { text } = await filled({ rows: [app(1), app(2), app(3, { result: 'Rejected' })] });
		expect(text('Position applied for row 18')).toBe('Engineer 3');
		expect(text('Choose the result of your contact row 18')).toBe('Not Hired');
	});

	it('a 4th row in a section starts a second copy, with only the page that has rows', async () => {
		const { doc, text } = await filled({
			rows: [app(1), app(2), app(3), app(4), app(5), ws5({ section: 'job_search', activity: 'x' })],
		});
		// Copy 1: both pages; copy 2: page 2 only (applications 4 and 5).
		expect(doc.getPageCount()).toBe(3);
		expect(text('Position applied for row 16', 2)).toBe('Engineer 4');
		expect(text('Position applied for row 17', 2)).toBe('Engineer 5');
		expect(text('Position applied for row 18', 2)).toBe('');
		expect(text('Claimant name', 2)).toBe('Rae Ellis');
	});

	it('a long value wraps in its box and shrinks, ending with … only when it still does not fit', async () => {
		const { text, fontSize } = await filled({
			rows: [ws5({ section: 'job_search', activity: 'Searched job boards '.repeat(40) })],
		});
		const shown = text('Describe your activity row 10');
		expect(shown.split('\n').length).toBeGreaterThan(1);
		expect(shown.endsWith('…')).toBe(true);
		expect(fontSize('Describe your activity row 10')).toBe(5);
	});

	it('unknown values render as empty fields, never "undefined"/"null"', async () => {
		const ragged = {
			section: 'other',
			date: undefined,
			position: null,
			employer: 'Acme',
			personNameTitle: undefined,
			method: null,
			result: null,
		} as unknown as Ws5Row;
		const { form } = await filled({
			firstName: undefined as unknown as string,
			lastName: null as unknown as string,
			rows: [ragged],
		});
		const values = form.getFields().map((f) => (f as PDFTextField).getText?.() ?? '');
		expect(values.filter((v) => /undefined|null|NaN/.test(v))).toEqual([]);
		expect(values).toContain('Acme');
	});

	it('replaces characters Helvetica cannot encode with ? instead of throwing', async () => {
		const { text } = await filled({
			lastName: 'Füller 王',
			rows: [app(1, { employer: 'Acme 🚀', result: 'line one\nline two' })],
		});
		expect(text('Claimant name')).toBe('Rae Füller ?');
		expect(text('Business/Employer name and address row 16')).toBe('Acme ?');
		const pdf = await fillWs5({ ...base, lastName: '🚀🚀', rows: [app(1, { employer: '王' })] });
		expect(pdf.byteLength).toBeGreaterThan(1000);
	});

	it('flattens by default: the output has no form fields', async () => {
		const doc = await PDFDocument.load(await fillWs5({ ...base, rows: [app(1)] }));
		expect(doc.getForm().getFields()).toEqual([]);
		expect(doc.getPageCount()).toBe(2);
		// The template's own fonts aren't needed: Helvetica is embedded for the filled text.
		expect(await doc.embedFont(StandardFonts.Helvetica)).toBeTruthy();
	});
});
