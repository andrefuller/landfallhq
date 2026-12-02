import { readFileSync } from 'node:fs';
import {
	type PDFDocument as Doc,
	PDFDict,
	PDFDocument,
	type PDFFont,
	PDFName,
	PDFRef,
	type PDFTextField,
	StandardFonts,
} from 'pdf-lib';
import type { Settings, Ws5Row } from '../../shared/api.js';
import {
	describe,
	methodFor,
	OTHER_RESOURCE,
	resultFor,
	resultText,
	usDate,
	type Ws5Section,
} from '../../shared/ws5.js';

// Official NY DOL WS 5 (11/26), the form that matches Unemployment Services' weekly certification.
// Two pages of sections, three rows each (forms.labor.ny.gov/DEWS/WS5.pdf).
const TEMPLATE = new URL('./assets/ws5-1126.pdf', import.meta.url);
let templateBytes: Uint8Array | undefined;
const template = () => {
	templateBytes ??= readFileSync(TEMPLATE);
	return templateBytes;
};

export type Ws5Input = {
	/** Week-ending date, YYYY-MM-DD. */
	weekEnd: string;
	firstName: string;
	lastName: string;
	idKind: Settings['dol']['idKind'];
	nysId?: string | null;
	ssnLast4?: string | null;
	/** The week's counted activities (WeekSummary.ws5Rows). */
	rows: Ws5Row[];
};

const ROWS_PER_SECTION = 3;
/** The form's 6–8pt rows shrink to 5pt at most (its own smallest size) before truncating. */
const MIN_SIZE = 5;
const STEP = 0.5;

/** Employer name, then the address when there is one: the form's "name and address" box. */
const nameAndAddress = (r: Ws5Row) =>
	[r.employer.trim(), r.employerAddress.trim()].filter(Boolean).join(', ');

type Cells = Array<[field: string, value: string]>;

const TEXT_FIELDS = [
	'date',
	'position',
	'employer',
	'employerAddress',
	'personNameTitle',
	'method',
	'contactInfo',
	'result',
	'activity',
	'choice',
	'testActivity',
] as const;

/** The row with every text field a string: a missing value is '', never "undefined". */
const strings = (r: Ws5Row): Ws5Row => ({
	...r,
	...Object.fromEntries(TEXT_FIELDS.map((k) => [k, typeof r[k] === 'string' ? r[k] : ''])),
});

/**
 * Each section's first row number on the form and the cells of one of its rows (`n` is the form's
 * row number). The form's field names are its own, typos included: the results of application rows
 * 16 and 17 are named "Name or description of test/exam" (they sit in the result column).
 */

/** Resources used: the choice, or the explanation for Other (a row from before the choice: its text). */
const resourcesUsed = (r: Ws5Row) =>
	r.choice && r.choice !== OTHER_RESOURCE
		? r.choice
		: [r.choice ? 'Other' : '', r.activity.trim()].filter(Boolean).join(': ');

/** The job fair's Yes / No: the form's radio options, Yes on the left. */
const YES_NO: Record<string, string> = { Yes: 'Choice1', No: 'Choice2' };

const SECTIONS: Record<
	Ws5Section,
	{
		page: 1 | 2;
		first: number;
		cells: (r: Ws5Row, n: number) => Cells;
		radios?: (r: Ws5Row, n: number) => Cells;
	}
> = {
	career_center: {
		page: 1,
		first: 1,
		cells: (r, n) => [
			[`Date of activity - row ${n}_af_date`, usDate(r.date)],
			[`Resources used row ${n}`, resourcesUsed(r)],
			[`Local Career Center name row ${n}`, r.employer],
		],
	},
	job_fair: {
		page: 1,
		first: 4,
		cells: (r, n) => [
			[`Date of activity - row ${n}_af_date`, usDate(r.date)],
			[`Activity Name or Description row ${n}`, r.activity],
			[`Activity location row ${n}`, r.employer],
		],
		radios: (r, n) => [
			[`Did you apply for or submit your resume for any jobs? row ${n}`, YES_NO[r.choice] ?? ''],
		],
	},
	agency: {
		page: 1,
		first: 7,
		cells: (r, n) => [
			[`Date of activity - row ${n}_af_date`, usDate(r.date)],
			[
				`Name of Agency, Placement Service. Union, School, College or University, and or Professional Organization row ${n}`,
				[r.employer.trim(), r.activity.trim()].filter(Boolean).join(': '),
			],
		],
	},
	job_search: {
		page: 1,
		first: 10,
		cells: (r, n) => [
			[`Date of activity - row ${n}_af_date`, usDate(r.date)],
			[`Describe your activity row ${n}`, r.activity],
		],
	},
	test: {
		page: 2,
		first: 13,
		cells: (r, n) => [
			[`Date of activity - row ${n}_af_date`, usDate(r.date)],
			[`Type of test exam row ${n}`, r.choice],
			[`Test Exam activity row ${n}`, r.testActivity],
			[`Name or description of test exam row ${n}`, r.activity],
		],
	},
	application: {
		page: 2,
		first: 16,
		cells: (r, n) => [
			[`Date of contact - row ${n}_af_date`, usDate(r.date)],
			[`Position applied for row ${n}`, r.position],
			[`Business/Employer name and address row ${n}`, nameAndAddress(r)],
			[
				n === 18
					? 'Choose the result of your contact row 18'
					: `Name or description of test/exam row ${n}`,
				resultText(resultFor('application', r.result)),
			],
		],
	},
	interview: {
		page: 2,
		first: 19,
		cells: (r, n) => [
			[`Date of contact - row ${n}_af_date`, usDate(r.date)],
			[`Position applied for row ${n}`, r.position],
			[`Choose a Method of Contact row ${n}`, methodFor('interview', r.method)],
			[`Business Employer name and address row ${n}`, nameAndAddress(r)],
			[`Choose the result of your contact row ${n}`, resultText(resultFor('interview', r.result))],
		],
	},
	other: {
		page: 2,
		first: 22,
		cells: (r, n) => [
			[`Other - row ${n}_af_date`, usDate(r.date)],
			[`Describe the activity row ${n}`, describe({ type: 'employer_contact', ...r })],
			[`Choose a Method of Contact row ${n}`, methodFor('other', r.method)],
			[`BusinessEmployer name and address row ${n}`, nameAndAddress(r)],
			[`Choose the result of your contact row ${n}`, resultText(resultFor('other', r.result))],
		],
	},
};

/** The claimant ID box: the NYS ID, or the SSN's last 4 written as such; nothing otherwise. */
function claimantId(input: Ws5Input): string {
	if (input.idKind === 'nys_id' && /^\d{9}$/.test(input.nysId ?? '')) return input.nysId as string;
	if (input.idKind === 'ssn_last4' && /^\d{4}$/.test(input.ssnLast4 ?? ''))
		return `XXX-XX-${input.ssnLast4}`;
	return '';
}

/** One line of text the font can draw: non-strings are empty, whitespace runs become one space,
 * and characters outside the font's encoding (emoji, CJK…) become '?'. */
const clean = (value: unknown, charset: Set<number>) =>
	Array.from(typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '')
		.map((ch) => (charset.has(ch.codePointAt(0) ?? -1) ? ch : '?'))
		.join('');

/** The usable box and starting size of a field, as pdf-lib will lay its text out. */
function boxOf(field: PDFTextField, font: PDFFont) {
	const [widget] = field.acroField.getWidgets();
	const border = widget?.getBorderStyle()?.getWidth() ?? 0;
	const rect = widget?.getRectangle() ?? { width: 0, height: 0 };
	// pdf-lib insets text by border + 1pt on each side; the extra 2pt keeps it off the table rule,
	// which sits right at the box edge on this form.
	const room = rect.width - (border + 1) * 2 - 2;
	const da = /([\d.]+)\s+Tf/.exec(field.acroField.getDefaultAppearance() ?? '');
	return {
		size: Number(da?.[1] ?? 9),
		fits: (t: string, size: number) => font.widthOfTextAtSize(t, size) <= room,
		height: rect.height - (border + 1) * 2,
	};
}

/** Cuts `text` until `text…` fits. */
const ellipsis = (text: string, fits: (t: string) => boolean) => {
	let shown = text;
	while (shown && !fits(`${shown}…`)) shown = shown.slice(0, -1);
	return `${shown.trimEnd()}…`;
};

/** Greedy word wrap at one size; a word wider than a whole line breaks between characters. */
function wrap(text: string, fits: (t: string) => boolean): string[] {
	const lines: string[] = [];
	let line = '';
	for (const word of text.split(' ')) {
		const joined = line ? `${line} ${word}` : word;
		if (fits(joined)) {
			line = joined;
			continue;
		}
		if (line) lines.push(line);
		let rest = word;
		while (rest.length > 1 && !fits(rest)) {
			let n = rest.length - 1;
			while (n > 1 && !fits(rest.slice(0, n))) n--;
			lines.push(rest.slice(0, n));
			rest = rest.slice(n);
		}
		line = rest;
	}
	if (line) lines.push(line);
	return lines;
}

/** Sets the text at the template's size (9pt in the rows), shrinking 0.5pt at a time down to 6pt
 * until it fits the box width, then truncating with '…'. */
function fitText(field: PDFTextField, text: string, font: PDFFont) {
	const box = boxOf(field, font);
	let size = box.size;
	while (size > MIN_SIZE && !box.fits(text, size)) size -= STEP;
	const fits = (t: string) => box.fits(t, size);
	field.disableMultiline();
	field.setFontSize(size);
	field.setText(fits(text) ? text : ellipsis(text, fits));
}

/** Like fitText, but wraps onto up to `maxLines` lines first; shrinks only when they aren't
 * enough, and truncates the last line with '…' only at 6pt. pdf-lib's multiline layout uses a line
 * height of 1.2 × the font height, from the top of the box. */
function fitWrapped(field: PDFTextField, text: string, font: PDFFont, maxLines: number) {
	const box = boxOf(field, font);
	const tooTall = (lines: number, size: number) =>
		lines * font.heightAtSize(size) * 1.2 > box.height;
	let size = box.size;
	let lines = wrap(text, (t) => box.fits(t, size));
	while (size > MIN_SIZE && (lines.length > maxLines || tooTall(lines.length, size))) {
		size -= STEP;
		lines = wrap(text, (t) => box.fits(t, size));
	}
	if (lines.length > maxLines) {
		lines = lines.slice(0, maxLines);
		lines[maxLines - 1] = ellipsis(lines[maxLines - 1] ?? '', (t) => box.fits(t, size));
	}
	// One line keeps single-line layout, which pdf-lib centres vertically like the rest of the row.
	if (lines.length > 1) field.enableMultiline();
	else field.disableMultiline();
	field.setFontSize(size);
	field.setText(lines.join('\n'));
}

/** One filled copy of the form for sheet `sheet` (0-based): rows 3·sheet…3·sheet+2 of each section. */
async function sheet(
	input: Ws5Input,
	bySection: Map<Ws5Section, Ws5Row[]>,
	index: number,
	flatten: boolean,
): Promise<Doc> {
	const doc = await PDFDocument.load(template());
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const charset = new Set(font.getCharacterSet());
	const form = doc.getForm();
	const set = (name: string, value: unknown) => {
		const field = form.getTextField(name);
		const text = clean(value, charset);
		const box = boxOf(field, font);
		const lines = Math.max(1, Math.floor(box.height / (font.heightAtSize(box.size) * 1.2)));
		if (lines > 1) fitWrapped(field, text, font, lines);
		else fitText(field, text, font);
	};

	set(
		'Claimant name',
		[input.firstName, input.lastName]
			.map((x) => (typeof x === 'string' ? x.trim() : ''))
			.filter(Boolean)
			.join(' '),
	);
	set('Claimant ID#', claimantId(input));
	set('Date', usDate(input.weekEnd));
	for (const [section, spec] of Object.entries(SECTIONS) as [
		Ws5Section,
		(typeof SECTIONS)[Ws5Section],
	][]) {
		const rows = bySection.get(section) ?? [];
		for (let i = 0; i < ROWS_PER_SECTION; i++) {
			const row = rows[index * ROWS_PER_SECTION + i];
			if (!row) continue;
			const n = spec.first + i;
			for (const [name, value] of spec.cells(strings(row), n)) set(name, value);
			for (const [name, option] of spec.radios?.(strings(row), n) ?? [])
				if (option) form.getRadioGroup(name).select(option);
		}
	}

	form.updateFieldAppearances(font);
	if (flatten) form.flatten({ updateFieldAppearances: false });
	else if (index > 0)
		for (const f of form.getFields()) f.acroField.setPartialName(`${f.getName()}_s${index + 1}`);
	return doc;
}

/** Adds the form fields on a copied page to `out`'s AcroForm (unflattened output only). `seen`
 *  spans the document: the header fields are shared by both pages of a copy. */
function registerFields(out: Doc, pageIndex: number, seen: Set<string>) {
	const acroForm = out.getForm().acroForm;
	for (const ref of out.getPage(pageIndex).node.Annots()?.asArray() ?? []) {
		// The field at the top of the widget's chain: a field may sit under a parent field (this
		// form's agency rows do, and take their type from it), which carries the full name.
		let field: unknown = ref;
		for (;;) {
			const parent = out.context.lookup(field as PDFRef, PDFDict).get(PDFName.of('Parent'));
			if (!(parent instanceof PDFRef)) break;
			field = parent;
		}
		if (!(field instanceof PDFRef) || seen.has(field.toString())) continue;
		if (!out.context.lookup(field, PDFDict).has(PDFName.of('T'))) continue;
		seen.add(field.toString());
		acroForm.addField(field);
	}
}

/**
 * The official WS 5 (11/26) for one week. Each section has three rows; a section with more starts
 * another copy of the form, and a copy carries only the pages that have rows (the first copy
 * always both). Flattened unless a test asks to read the fields back (then copy n > 1 has its
 * fields renamed `<name>_s<n>`).
 */
export async function fillWs5(input: Ws5Input, { flatten = true } = {}): Promise<Uint8Array> {
	const bySection = new Map<Ws5Section, Ws5Row[]>();
	for (const r of input.rows) {
		const key = r.section;
		bySection.set(key, [...(bySection.get(key) ?? []), r]);
	}
	const sheets = Math.max(
		1,
		...[...bySection.values()].map((rows) => Math.ceil(rows.length / ROWS_PER_SECTION)),
	);
	const out = await PDFDocument.create();
	out.setTitle('Work Search Record Form (WS 5)');
	const seen = new Set<string>();
	for (let k = 0; k < sheets; k++) {
		const used = (page: 1 | 2) =>
			k === 0 ||
			(Object.entries(SECTIONS) as [Ws5Section, { page: 1 | 2 }][]).some(
				([section, spec]) =>
					spec.page === page && (bySection.get(section)?.length ?? 0) > k * ROWS_PER_SECTION,
			);
		const pages = ([1, 2] as const).filter(used).map((p) => p - 1);
		const copied = await out.copyPages(await sheet(input, bySection, k, flatten), pages);
		for (const page of copied) {
			out.addPage(page);
			if (!flatten) registerFields(out, out.getPageCount() - 1, seen);
		}
	}
	return out.save();
}
