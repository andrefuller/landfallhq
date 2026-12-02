import { Segmented } from '@/components/segmented';
import type {
	ContactImport,
	FactDraft,
	ImportItem,
	ImportReview as Review,
} from '../../../shared/api';
import { factLabel } from './fact-label';

const show = (d: Record<string, unknown> | null, field: keyof FactDraft) => {
	const v = d?.[field];
	return v === undefined || v === null || v === '' ? '(empty)' : String(v);
};

/** The companies whose layout details the import would save, each with its own tick. */
export function ImportCompanies({
	companies,
	skipped,
	onSkippedChange,
}: {
	companies: NonNullable<Review['companies']>;
	skipped: Set<string>;
	onSkippedChange: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
	return (
		<section id="review-companies" className="scroll-mt-4">
			<h3 className="mb-g8 font-medium text-body">Company details</h3>
			<ul className="grid gap-g5 rounded-lg border border-border bg-card">
				{companies.map((c) => (
					<li key={c.name} className="px-g13">
						<label className="flex min-h-11 items-start gap-g8 py-g8 text-body md:min-h-9">
							<input
								type="checkbox"
								className="mt-g3 size-4 shrink-0"
								checked={!skipped.has(c.name)}
								onChange={(e) =>
									onSkippedChange((s) => {
										const next = new Set(s);
										if (e.target.checked) next.delete(c.name);
										else next.add(c.name);
										return next;
									})
								}
							/>
							<span>
								<b className="font-semibold">{c.name}</b>
								{[c.location, c.positioning].filter(Boolean).map((t) => (
									<span key={t} className="block text-muted-foreground">
										{t}
									</span>
								))}
							</span>
						</label>
					</li>
				))}
			</ul>
		</section>
	);
}

const CONTACT_LABELS: [keyof ContactImport, string][] = [
	['name', 'Name'],
	['location', 'Location'],
	['email', 'Email'],
	['phone', 'Phone'],
	['website', 'Website'],
	['websiteUrl', 'Website URL'],
	['linkedin', 'LinkedIn'],
	['linkedinUrl', 'LinkedIn URL'],
	['github', 'GitHub'],
	['githubUrl', 'GitHub URL'],
];

/**
 * Contact details the resume shows for fields still empty in Settings. Unticked by default: they
 * are filled in only when they tick it, and never over a saved value.
 */
export function ImportContact({
	contact,
	on,
	onChange,
}: {
	contact: ContactImport;
	on: boolean;
	onChange: (on: boolean) => void;
}) {
	return (
		<section id="review-contact" className="scroll-mt-4">
			<h3 className="mb-g8 font-medium text-body">Contact details from the resume</h3>
			<div className="rounded-lg border border-border bg-card px-g13">
				<label className="flex min-h-11 items-start gap-g8 py-g8 text-body md:min-h-9">
					<input
						type="checkbox"
						className="mt-g3 size-4 shrink-0"
						checked={on}
						onChange={(e) => onChange(e.target.checked)}
					/>
					<span>
						<b className="font-semibold">Fill in empty contact details</b>
						<span className="block text-muted-foreground">
							Only fields you haven't filled in. Saved ones stay.
						</span>
					</span>
				</label>
				<dl className="grid grid-cols-[auto_1fr] gap-x-g13 gap-y-g5 pb-g8 pl-g21 text-body">
					{CONTACT_LABELS.filter(([k]) => contact[k]).map(([k, label]) => (
						<div key={k} className="contents">
							<dt className="text-muted-foreground">{label}</dt>
							<dd className="min-w-0 break-words">{contact[k]}</dd>
						</div>
					))}
				</dl>
			</div>
		</section>
	);
}

/** Facts the import would change, each with Keep mine or Use imported. */
export function ImportConflicts({
	conflicts,
	pick,
	onPick,
}: {
	conflicts: ImportItem[];
	pick: (i: ImportItem) => 'incoming' | 'existing';
	onPick: (i: ImportItem, v: 'incoming' | 'existing') => void;
}) {
	return (
		<section id="review-changed" className="scroll-mt-4">
			<h3 className="mb-g8 font-medium text-body">Changed</h3>
			<ul className="grid gap-g13">
				{conflicts.map((i) => {
					const name = factLabel(i.existing ?? i.draft);
					return (
						<li key={i.key} className="rounded-lg border border-border bg-card p-g13 text-body">
							<div className="flex flex-wrap items-center justify-between gap-g8">
								<b className="font-semibold">{name}</b>
								<Segmented
									label={`Choice for ${name}`}
									value={pick(i)}
									options={[
										{ value: 'existing', label: 'Keep mine' },
										{ value: 'incoming', label: 'Use imported' },
									]}
									onChange={(v) => onPick(i, v)}
									className="w-full *:flex-1 sm:w-auto sm:*:flex-none"
								/>
							</div>
							{i.conflicts.map((f) => (
								<p key={f} className="mt-g8">
									<span className="text-muted-foreground">{f}: </span>
									<span className="sr-only">before </span>
									<del className="text-destructive">{show(i.existing, f)}</del>
									<span aria-hidden> → </span>
									<span className="sr-only"> after </span>
									<ins className="text-ok no-underline">{show(i.draft, f)}</ins>
								</p>
							))}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
