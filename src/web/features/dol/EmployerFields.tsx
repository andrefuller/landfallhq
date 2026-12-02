import { useEffect, useId, useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import type { ContactListItem, DolRow, JobListItem } from '../../../shared/api';
import { RESULT_CHOICES } from '../../../shared/ws5';
import { contactFor, personLabel } from '../contacts/people';

type Values = Pick<
	DolRow,
	'employer' | 'employerAddress' | 'position' | 'personNameTitle' | 'contactInfo' | 'result'
>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const unique = (xs: string[]) => {
	const seen = new Set<string>();
	return xs.filter((x) => {
		const k = x.trim().toLowerCase();
		if (!k || seen.has(k)) return false;
		seen.add(k);
		return true;
	});
};

/** A contact's company: its own text, else a job it's linked to. */
const companiesOf = (c: ContactListItem) => [c.company ?? '', ...c.jobs.map((j) => j.company)];

/** Suggestions for each field from their jobs and contacts, those at `employer` first. */
export function suggestions(employer: string, jobs: JobListItem[], contacts: ContactListItem[]) {
	const atEmployer = (company: string) => employer.trim() !== '' && same(company, employer);
	const first = <T,>(xs: T[], here: (x: T) => boolean) => [
		...xs.filter(here),
		...xs.filter((x) => !here(x)),
	];
	return {
		employers: unique([...jobs.map((j) => j.company.name), ...contacts.flatMap(companiesOf)]).sort(
			(a, b) => a.localeCompare(b),
		),
		positions: unique(first(jobs, (j) => atEmployer(j.company.name)).map((j) => j.title)),
		people: first(contacts, (c) => companiesOf(c).some(atEmployer)),
	};
}

/** What goes in Contact info for a contact: email, then phone, then LinkedIn. */
const reachOf = (c: ContactListItem) =>
	[c.email, c.phone, c.linkedinUrl].filter((x): x is string => !!x?.trim());

/** The contact a "Name, Title" picks, with all its details. */
const pickedBy = (label: string, contacts: ContactListItem[]) => {
	const hit = label.trim() ? contactFor(label, contacts) : undefined;
	return hit ? contacts.find((c) => c.id === hit.id) : undefined;
};

/**
 * Contact info after the person became `label`: the picked contact's email, phone or LinkedIn,
 * unless they typed their own (anything other than what the last pick, `filled`, put there). '' clears
 * what the last pick filled when the new person has no details; null leaves the field alone.
 */
export function autofill(
	label: string,
	info: string,
	filled: string | null,
	contacts: ContactListItem[],
): string | null {
	const mine = info.trim() !== '' && info !== filled;
	if (mine) return null;
	const c = pickedBy(label, contacts);
	const reach = c ? reachOf(c)[0] : undefined;
	if (reach) return reach;
	// The person changed and the new one has nothing: what the last pick put there no longer fits.
	return filled !== null && info === filled ? '' : null;
}

/** Their jobs, loaded once; empty until they arrive or when they can't be read. */
export function useJobList(): JobListItem[] {
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	useEffect(() => {
		let live = true;
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			(r) => live && setJobs(r.jobs ?? []),
			() => {},
		);
		return () => {
			live = false;
		};
	}, []);
	return jobs;
}

/**
 * The four suggestion lists for one set of employer fields, as `${prefix}-employer`, `-position`,
 * `-person` and `-reach`: what they have, the employer's first, and the picked person's details.
 */
export function SuggestionLists({
	prefix,
	employer,
	person,
	jobs,
	contacts,
}: {
	prefix: string;
	employer: string;
	person: string;
	jobs: JobListItem[];
	contacts: ContactListItem[];
}) {
	const s = suggestions(employer, jobs, contacts);
	const picked = pickedBy(person, contacts);
	const options = (id: string, xs: string[]) => (
		<datalist id={`${prefix}-${id}`}>
			{xs.map((x) => (
				<option key={x} value={x} />
			))}
		</datalist>
	);
	return (
		<>
			{options('employer', s.employers)}
			{options('position', s.positions)}
			{options('person', unique(s.people.map(personLabel)))}
			{options('reach', picked ? reachOf(picked) : [])}
		</>
	);
}

/**
 * The WS5 employer-contact fields. Each suggests what they already have (companies, job titles,
 * contacts and their details), "From a job" fills the employer and position, and picking a contact
 * fills Contact info (see `autofill`). All of it stays free text: the WS5 record is what they type.
 */
export function EmployerFields({
	row,
	contacts,
}: {
	row: Values | null;
	contacts: ContactListItem[];
}) {
	const ids = { list: useId(), job: useId() };
	const jobs = useJobList();
	const [v, setV] = useState<Values>({
		employer: row?.employer ?? '',
		employerAddress: row?.employerAddress ?? '',
		position: row?.position ?? '',
		personNameTitle: row?.personNameTitle ?? '',
		contactInfo: row?.contactInfo ?? '',
		result: row?.result ?? '',
	});
	// What the last contact pick put in Contact info: a later pick may replace that, never their own text.
	const [filled, setFilled] = useState<string | null>(null);
	const set = (k: keyof Values) => (e: React.ChangeEvent<HTMLInputElement>) => {
		const value = e.target.value;
		const next = { ...v, [k]: value };
		if (k === 'personNameTitle') {
			const info = autofill(value, v.contactInfo, filled, contacts);
			if (info !== null) {
				next.contactInfo = info;
				setFilled(info);
			}
		}
		setV(next);
	};
	const list = (k: string) => `${ids.list}-${k}`;
	const field = (
		k: keyof Values,
		label: string,
		extra: Partial<React.ComponentProps<'input'>> = {},
	) => (
		<Field
			label={label}
			id={`dol-${k}`}
			name={k}
			maxLength={500}
			value={v[k]}
			onChange={set(k)}
			{...extra}
		/>
	);

	return (
		<>
			{jobs.length > 0 && (
				<div className="grid gap-g8">
					<Label htmlFor={ids.job}>From a job</Label>
					<select
						id={ids.job}
						className={selectCls}
						value=""
						onChange={(e) => {
							const j = jobs.find((x) => x.id === Number(e.target.value));
							if (j) setV((old) => ({ ...old, employer: j.company.name, position: j.title }));
						}}
					>
						<option value="">Fill employer and position from a job…</option>
						{jobs.map((j) => (
							<option key={j.id} value={j.id}>
								{j.company.name} · {j.title}
							</option>
						))}
					</select>
				</div>
			)}
			{field('employer', 'Employer', { required: true, list: list('employer') })}
			{field('employerAddress', 'Employer address (optional)', {
				placeholder: 'The DOL asks for it; the name alone is accepted',
			})}
			{field('position', 'Position applied for', { list: list('position') })}
			{field('personNameTitle', 'Person contacted (name, title)', { list: list('person') })}
			{field('contactInfo', 'Contact info', { list: list('reach') })}
			{field('result', 'Result', { list: list('result') })}
			{/* The WS 5 (11/26) result choices; any other text is filed as "Other". */}
			<datalist id={list('result')}>
				{RESULT_CHOICES.application
					.filter((r) => r !== 'Other')
					.map((r) => (
						<option key={r} value={r} />
					))}
			</datalist>
			<SuggestionLists
				prefix={ids.list}
				employer={v.employer}
				person={v.personNameTitle}
				jobs={jobs}
				contacts={contacts}
			/>
		</>
	);
}
