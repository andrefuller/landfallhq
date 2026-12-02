import { useState } from 'react';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import type { OfferPatch, OfferRow } from '../../../shared/api';
import { parseDollars, parsePercent } from './parse';

type Kind = 'money' | 'percent' | 'days' | 'years' | 'months' | 'mode' | 'text' | 'date' | 'notes';
type Key = Exclude<keyof OfferPatch, 'label'>;
type Def = { key: Key; label: string; kind: Kind; hint?: string };

const GROUPS: { title: string; fields: Def[] }[] = [
	{
		title: 'Cash',
		fields: [
			{ key: 'baseSalary', label: 'Base salary, per year', kind: 'money' },
			{ key: 'signingBonus', label: 'Signing bonus', kind: 'money' },
			{ key: 'bonusTargetPct', label: 'Bonus target, % of base', kind: 'percent' },
		],
	},
	{
		title: 'Equity',
		fields: [
			{ key: 'equityGrant', label: 'Equity grant, total value', kind: 'money' },
			{ key: 'vestYears', label: 'Vests over (years)', kind: 'years' },
			{ key: 'cliffMonths', label: 'Cliff (months)', kind: 'months' },
		],
	},
	{
		title: 'Benefits',
		fields: [
			{ key: 'matchPct', label: '401(k) match, % of pay', kind: 'percent' },
			{ key: 'matchCap', label: '401(k) match cap, per year', kind: 'money' },
			{ key: 'healthPremiumMonthly', label: 'Health premium, per month', kind: 'money' },
			{ key: 'ptoDays', label: 'PTO (days)', kind: 'days' },
		],
	},
	{
		title: 'Other',
		fields: [
			{ key: 'workMode', label: 'Work mode', kind: 'mode' },
			{ key: 'workNote', label: 'Where (note)', kind: 'text' },
			{ key: 'startDate', label: 'Start date', kind: 'date' },
			{ key: 'answerBy', label: 'Answer by', kind: 'date' },
			{ key: 'notes', label: 'Notes', kind: 'notes' },
		],
	},
];

const MESSAGES: Partial<Record<Kind, string>> = {
	money: 'Enter an amount like 210,000 or $210k',
	percent: 'Enter a percent from 0 to 100',
	days: 'Enter a whole number of days',
	years: 'Enter a whole number from 1 to 10',
	months: 'Enter a whole number from 0 to 60',
};

const whole = (s: string, min: number, max: number): number | null | 'invalid' => {
	const t = s.trim();
	if (t === '') return null;
	const n = Number(t);
	return /^\d+$/.test(t) && n >= min && n <= max ? n : 'invalid';
};

type Parsed = string | number | null | 'invalid';
function parseField(kind: Kind, s: string): Parsed {
	switch (kind) {
		case 'money':
			return parseDollars(s);
		case 'percent':
			return parsePercent(s);
		case 'days':
			return whole(s, 0, 10000);
		case 'years':
			return whole(s, 1, 10);
		case 'months':
			return whole(s, 0, 60);
		default:
			return s.trim() === '' ? null : s.trim();
	}
}

/** The text a stored value shows as when the form opens. */
function show(kind: Kind, v: unknown): string {
	if (v == null) return '';
	return kind === 'money' && typeof v === 'number' ? v.toLocaleString('en-US') : String(v);
}

/** The message a failed save shows. */
export function offerSaveError(err: unknown, mode: 'offer' | 'baseline'): Error {
	if (err instanceof ApiError && err.body?.error === 'exists')
		return new Error(
			mode === 'offer' ? 'That job already has an offer.' : "There's already a baseline.",
		);
	return new Error("Couldn't save that. Try again.");
}

const btn = 'h-11 md:h-9';

/**
 * One offer, or the baseline, as a form in a dialog. Editing sends only what changed (a cleared
 * field is null); adding sends what was filled in.
 */
export function OfferForm({
	mode,
	initial,
	jobLabel,
	onSave,
	onCancel,
}: {
	mode: 'offer' | 'baseline';
	initial?: OfferRow;
	jobLabel?: string;
	onSave: (body: OfferPatch) => Promise<void>;
	onCancel: () => void;
}) {
	const baseline = mode === 'baseline';
	const groups = GROUPS.map((g) => ({
		...g,
		fields: g.fields
			.filter((f) => !(baseline && (f.key === 'startDate' || f.key === 'answerBy')))
			.map((f) => (baseline && f.key === 'baseSalary' ? { ...f, hint: HINT } : f)),
	}));
	const all = groups.flatMap((g) => g.fields);
	const [text, setText] = useState<Record<string, string>>(() => {
		const t: Record<string, string> = { label: initial?.label ?? '' };
		for (const f of all) {
			const v = initial
				? initial[f.key]
				: f.key === 'vestYears'
					? 4
					: f.key === 'cliffMonths'
						? 12
						: null;
			t[f.key] = show(f.kind, v);
		}
		return t;
	});
	const [touched, setTouched] = useState<Record<string, boolean>>({});
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	const parsed = (f: Def): Parsed => parseField(f.kind, text[f.key] ?? '');
	const problem = (f: Def): string => {
		const v = parsed(f);
		if (v === 'invalid') return MESSAGES[f.kind] ?? '';
		// The equity terms are required; the server never stores null for them.
		if (v === null && (f.key === 'vestYears' || f.key === 'cliffMonths'))
			return MESSAGES[f.kind] ?? '';
		return '';
	};
	const labelProblem = baseline && !(text.label ?? '').trim() ? 'Give the baseline a name' : '';
	const bad = all.some((f) => problem(f)) || labelProblem !== '';
	const set = (key: string, value: string) => setText((t) => ({ ...t, [key]: value }));
	const seen = (key: string) => submitted || touched[key] === true;

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setSubmitted(true);
		if (bad || busy) return;
		const body: Record<string, unknown> = {};
		for (const f of all) {
			const v = parsed(f);
			if (initial ? v !== (initial[f.key] ?? null) : v !== null) body[f.key] = v;
		}
		const label = (text.label ?? '').trim();
		if (baseline && label !== (initial?.label ?? '')) body.label = label;
		if (initial && Object.keys(body).length === 0) return onCancel();
		setBusy(true);
		setError('');
		try {
			await onSave(body as OfferPatch);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
		} finally {
			setBusy(false);
		}
	}

	const title = baseline
		? initial
			? 'Edit baseline'
			: 'Set baseline'
		: initial
			? 'Edit offer'
			: 'Add offer';

	return (
		<Dialog open onOpenChange={(o) => !o && !busy && onCancel()}>
			<DialogContent onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						{baseline
							? 'What you earn now, to compare offers against.'
							: (jobLabel ?? 'Leave out anything you don’t know yet.')}
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} noValidate className="grid gap-g21">
					{baseline && (
						<Row
							id="offer-label"
							label="Label"
							error={seen('label') ? labelProblem : ''}
							input={
								<Input
									id="offer-label"
									className="h-11 md:h-9"
									maxLength={80}
									placeholder="Current job"
									value={text.label ?? ''}
									onChange={(e) => set('label', e.target.value)}
									onBlur={() => setTouched((t) => ({ ...t, label: true }))}
								/>
							}
						/>
					)}
					{groups.map((g) => (
						<fieldset key={g.title} className="grid gap-g13">
							<legend className="mb-g5 font-medium text-body">{g.title}</legend>
							{g.fields.map((f) => {
								const id = `offer-${f.key}`;
								const value = text[f.key] ?? '';
								const onBlur = () => setTouched((t) => ({ ...t, [f.key]: true }));
								let input: React.ReactNode;
								if (f.kind === 'mode')
									input = (
										<select
											id={id}
											className={selectCls}
											value={value}
											onChange={(e) => set(f.key, e.target.value)}
										>
											<option value="">Not set</option>
											<option value="remote">Remote</option>
											<option value="hybrid">Hybrid</option>
											<option value="onsite">On-site</option>
										</select>
									);
								else if (f.kind === 'notes')
									input = (
										<Textarea
											id={id}
											maxLength={5000}
											value={value}
											onChange={(e) => set(f.key, e.target.value)}
										/>
									);
								else
									input = (
										<Input
											id={id}
											className="h-11 md:h-9"
											type={f.kind === 'date' ? 'date' : 'text'}
											inputMode={f.kind === 'text' || f.kind === 'date' ? undefined : 'decimal'}
											maxLength={f.kind === 'text' ? 200 : undefined}
											aria-invalid={seen(f.key) && problem(f) ? true : undefined}
											value={value}
											onChange={(e) => set(f.key, e.target.value)}
											onBlur={onBlur}
										/>
									);
								return (
									<Row
										key={f.key}
										id={id}
										label={f.label}
										hint={f.hint}
										error={seen(f.key) ? problem(f) : ''}
										input={input}
									/>
								);
							})}
						</fieldset>
					))}
					{error && (
						<p role="alert" className="text-destructive text-body">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							className={btn}
							disabled={busy}
							onClick={onCancel}
						>
							Cancel
						</Button>
						<Button type="submit" className={btn} disabled={busy}>
							{busy ? 'Saving…' : 'Save'}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

const HINT = 'For unemployment, the yearly equivalent.';

function Row({
	id,
	label,
	hint,
	error,
	input,
}: {
	id: string;
	label: string;
	hint?: string;
	error: string;
	input: React.ReactNode;
}) {
	return (
		<div className="grid gap-g5">
			<Label htmlFor={id}>{label}</Label>
			{input}
			{hint && <p className="text-muted-foreground text-small">{hint}</p>}
			{error && (
				<p role="alert" className="text-destructive text-small">
					{error}
				</p>
			)}
		</div>
	);
}
