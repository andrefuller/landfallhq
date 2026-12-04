import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { capitalize } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { Segmented } from '@/components/segmented';
import { TitleRow } from '@/components/title-row';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { ApiError, api } from '@/lib/api';
import { useFold, usePulses } from '@/lib/fold';
import { getSettings, lastSettings } from '@/lib/settings';
import type { DolLoggedRow, DolRow, DolWeekResponse } from '../../shared/api';
import { todayIn } from '../../shared/dates';
import { AuditView } from '../features/audit/AuditView';
import { CertifyView } from '../features/dol/CertifyView';
import { DolEntryForm, type EntryMode } from '../features/dol/DolEntryForm';
import { EmployerList } from '../features/dol/EmployerList';
import { ExportMenu } from '../features/dol/ExportMenu';
import { OtherList } from '../features/dol/OtherList';
import { rowName } from '../features/dol/RowActions';
import { SuggestionCard } from '../features/dol/SuggestionCard';
import { WeekHeader } from '../features/dol/WeekHeader';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Suggestions still waiting from weeks before this one, e.g. a weekend interview. */
function EarlierNote({ data, onOpen }: { data: DolWeekResponse; onOpen: (date: string) => void }) {
	const { count, latest } = data.earlier;
	if (count === 0 || !latest) return null;
	return (
		<div
			role="status"
			aria-label="Earlier suggestions"
			className="flex flex-wrap items-center justify-between gap-g8 rounded-xl border border-warn/50 bg-warn/5 p-g13 text-body"
		>
			<span>{count} unconfirmed from earlier weeks</span>
			<Button variant="outline" className="h-11 md:h-8" onClick={() => onOpen(latest)}>
				Review
			</Button>
		</div>
	);
}

/** Employer contacts logged without an employer (a contact with no company); the WS5 needs one. */
function MissingEmployerNote({ rows }: { rows: DolLoggedRow[] }) {
	const n = rows.filter((r) => !r.employer.trim()).length;
	if (n === 0) return null;
	return (
		<p
			role="status"
			aria-label="Missing employers"
			className="rounded-xl border border-warn/50 bg-warn/5 p-g13 text-body"
		>
			{n === 1
				? '1 employer contact has no employer. Edit it to add one before you file this week.'
				: `${n} employer contacts have no employer. Edit them to add one before you file this week.`}
		</p>
	);
}

function RepeatsBanner({
	data,
	onToggle,
}: {
	data: DolWeekResponse;
	onToggle: (collapse: boolean) => void;
}) {
	const { repeats } = data.summary;
	if (repeats.length === 0) return null;
	return (
		<div className="grid gap-g8 rounded-xl border border-warn/50 bg-warn/5 p-g13 text-body">
			{repeats.map((r) => (
				<p key={r.employer}>
					{r.count} of your activities this week are with {r.employer}.
				</p>
			))}
			<label className="flex min-h-11 items-center gap-g13 md:min-h-8">
				<input
					type="checkbox"
					role="switch"
					aria-checked={data.collapseRepeats}
					className="size-4 accent-primary"
					checked={data.collapseRepeats}
					onChange={(e) => onToggle(e.target.checked)}
				/>
				<span className="font-medium">Collapse repeats for this week</span>
			</label>
			<p className="text-small text-muted-foreground">
				Merges each employer's rows into one on the WS5 and in the weekly count. This changes
				counting and export only; your records are untouched.
			</p>
		</div>
	);
}

/** Below the weekly count, suggestions for employers with nothing logged this week come first. */
function suggestionsInOrder(data: DolWeekResponse) {
	if (data.summary.met) return data.suggested;
	const logged = new Set(data.rows.map((r) => r.employer.trim().toLowerCase()));
	const isNew = (r: DolRow) => !logged.has(r.employer.trim().toLowerCase());
	return [...data.suggested.filter(isNew), ...data.suggested.filter((r) => !isNew(r))];
}

const sectionHead =
	'flex min-h-g55 items-center gap-g8 border-b border-border px-g21 text-body font-semibold';

/** How many entries a section holds; screen readers hear the list's own count instead. */
const Count = ({ n }: { n: number }) => (
	<span aria-hidden className="text-small font-normal text-muted-foreground">
		{n}
	</span>
);

export function Dol() {
	const [data, setData] = useState<DolWeekResponse | null>(null);
	const [required, setRequired] = useState(3);
	const [loadError, setLoadError] = useState(false);
	const [actionError, setActionError] = useState('');
	const [entry, setEntry] = useState<EntryMode | null>(null);
	const [deleting, setDeleting] = useState<DolLoggedRow | null>(null);
	// A deleted entry folds away before the server answers; a logged or saved one flashes once in.
	const { leaving, fold, unfold, still } = useFold<number>();
	const { pulsing, pulse } = usePulses<number>();
	// The date last asked for; reloads ask for the same one. A ref, so a reload started before
	// navigating still reloads the week shown now.
	const anchor = useRef<string | null>(null);
	// Only the latest request's answer is shown.
	const latest = useRef(0);
	// Links (e.g. from Today) may name a week: /dol?date=2026-10-30.
	const [params, setParams] = useSearchParams();
	const asked = params.get('date');
	// Week | Audit (spec §9); /dol?view=audit opens the audit.
	const view = params.get('view') === 'audit' ? 'audit' : 'week';
	const setView = (v: 'week' | 'audit') =>
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				if (v === 'audit') next.set('view', 'audit');
				else next.delete('view');
				return next;
			},
			{ replace: true },
		);

	// The date of the week on screen; a failed load goes back to it.
	const shown = useRef<string | null>(null);
	const load = useCallback(async (date: string) => {
		anchor.current = date;
		const mine = ++latest.current;
		try {
			const next = await api.get<DolWeekResponse>(`/api/dol/weeks/${date}`);
			if (latest.current !== mine) return;
			shown.current = date;
			setData(next);
			setLoadError(false);
		} catch {
			if (latest.current !== mine) return;
			anchor.current = shown.current ?? date;
			setLoadError(true);
		}
	}, []);

	// The DOL time zone, once settings load (or as last read); the week shown follows ?date, or
	// today there. A ?date week loads at once, alongside settings rather than after them.
	const [timeZone, setTimeZone] = useState(() => lastSettings()?.dol.timeZone ?? null);
	const loadSettings = useCallback(
		() =>
			getSettings().then(
				(s) => {
					setRequired(s.dol.required);
					setTimeZone(s.dol.timeZone);
				},
				() => setLoadError(true),
			),
		[],
	);
	useEffect(() => {
		void loadSettings();
	}, [loadSettings]);
	const week = asked && ISO_DATE.test(asked) ? asked : timeZone ? todayIn(timeZone) : null;
	useEffect(() => {
		if (week) void load(week);
	}, [load, week]);

	const reload = useCallback(
		() => (anchor.current ? load(anchor.current) : Promise.resolve()),
		[load],
	);
	// Reloads the week, then flashes the entry that just went in.
	const landed = (id: number) => void reload().then(() => pulse(id));
	// Try again: settings if they never loaded, and the week if one was asked for.
	const retry = () => {
		if (!timeZone) void loadSettings();
		void reload();
	};

	// Another week goes in ?date, so reopening the page stays on it. `certify` opens its Certify.
	const goWeek = (date: string, certify = false) => {
		if (date === asked && !certify) return void reload();
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.set('date', date);
				if (certify) next.set('certify', '1');
				else next.delete('certify');
				return next;
			},
			{ replace: true },
		);
	};
	const certifying = params.get('certify') === '1';
	const doneCertifying = () =>
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.delete('certify');
				return next;
			},
			{ replace: true },
		);

	// Back after a while (e.g. the app left open overnight): reload, so `today` is current.
	useEffect(() => {
		const onVisible = () => {
			if (!document.hidden) void reload();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	}, [reload]);

	async function setCollapse(collapse: boolean) {
		if (!data) return;
		setActionError('');
		try {
			await api.send('PUT', `/api/dol/weeks/${data.week.start}/collapse`, { collapse });
		} catch {
			setActionError("Couldn't change that setting.");
		}
		void reload();
	}

	async function setWorked(worked: boolean) {
		if (!data) return;
		setActionError('');
		try {
			await api.send('PUT', `/api/dol/weeks/${data.week.start}/work`, { worked });
		} catch {
			setActionError("Couldn't change that setting.");
		}
		void reload();
	}

	async function remove(row: DolLoggedRow) {
		setDeleting(null);
		setActionError('');
		fold(row.id);
		try {
			await api.send('DELETE', `/api/dol/${row.id}`);
		} catch (err) {
			unfold(row.id);
			setActionError(
				err instanceof ApiError && err.status === 409
					? 'This entry has proof attached. Remove its proof files first.'
					: "Couldn't delete that entry.",
			);
		}
		void reload();
	}

	const handlers = {
		onEdit: (row: DolLoggedRow) => setEntry({ kind: 'edit', row }),
		onDelete: setDeleting,
		onChanged: () => void reload(),
		onError: setActionError,
		motion: { leaving, pulsing, still },
	};
	const employerRows = data?.rows.filter((r) => r.type === 'employer_contact') ?? [];
	const otherRows = data?.rows.filter((r) => r.type === 'other') ?? [];

	return (
		<section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-g21">
			<div>
				<TitleRow title="DOL work search">
					<Segmented
						label="View"
						value={view}
						options={[
							{ value: 'week', label: 'Week' },
							{ value: 'audit', label: 'Audit' },
						]}
						onChange={setView}
					/>
				</TitleRow>
				<p className="text-body text-muted-foreground">
					Entries only come from things you did and confirmed. Unknown fields stay blank.
				</p>
			</div>
			{view === 'audit' && <AuditView />}
			{view === 'week' && loadError && <LoadError what="this week" onRetry={retry} />}
			{view === 'week' && !data && !loadError && <Loading />}
			{view === 'week' && actionError && (
				<p role="alert" className="text-body text-destructive">
					{actionError}
				</p>
			)}
			{view === 'week' && data && (
				<>
					<WeekHeader data={data} required={required} onWeek={goWeek} />
					{data.summary.sameDay && (
						<p
							role="status"
							aria-label="All on one day"
							className="rounded-xl border border-warn/50 bg-warn/5 p-g13 text-body"
						>
							All {data.summary.ws5Rows.length} activities this week are on one day
							{data.summary.reportedWork ? " (the work you reported doesn't count as a day)" : ''}.
							The DOL doesn't count a week like that: log one more on another day.
						</p>
					)}
					<EarlierNote data={data} onOpen={goWeek} />
					<RepeatsBanner data={data} onToggle={(c) => void setCollapse(c)} />
					<MissingEmployerNote rows={employerRows} />
					{data.suggested.length > 0 && !data.summary.met && required > data.summary.count && (
						<p className="text-body font-medium">
							{required - data.summary.count} more needed this week
						</p>
					)}
					{suggestionsInOrder(data).map((s) => (
						<SuggestionCard
							key={s.id}
							row={s}
							onEdit={(row) => setEntry({ kind: 'confirm', row })}
							onChanged={(id) => (id === undefined ? void reload() : landed(id))}
							onError={setActionError}
						/>
					))}
					<section
						aria-labelledby="dol-employers"
						className="overflow-hidden rounded-xl border border-border bg-card"
					>
						<h2 id="dol-employers" className={sectionHead}>
							Businesses / employers contacted
							{employerRows.length > 0 && <Count n={employerRows.length} />}
						</h2>
						<EmployerList rows={employerRows} {...handlers} />
					</section>
					<section
						aria-labelledby="dol-other"
						className="overflow-hidden rounded-xl border border-border bg-card"
					>
						<h2 id="dol-other" className={sectionHead}>
							Other work search activities
							{otherRows.length > 0 && <Count n={otherRows.length} />}
						</h2>
						<OtherList rows={otherRows} {...handlers} />
					</section>
					<div className="flex flex-wrap gap-g8">
						<Button
							className="h-11 md:h-9"
							onClick={() => setEntry({ kind: 'new', type: 'employer_contact' })}
						>
							+ Employer contact
						</Button>
						<Button
							variant="outline"
							className="h-11 md:h-9"
							onClick={() => setEntry({ kind: 'new', type: 'other' })}
						>
							+ Other activity
						</Button>
					</div>
					<div className="grid gap-g5 rounded-xl border border-border bg-card p-g13">
						<label className="flex min-h-11 items-center gap-g13 md:min-h-8">
							<input
								type="checkbox"
								role="switch"
								aria-checked={data.summary.reportedWork}
								className="size-4 accent-primary"
								checked={data.summary.reportedWork}
								onChange={(e) => void setWorked(e.target.checked)}
							/>
							<span className="font-medium">I reported work this week</span>
						</label>
						<p className="text-small text-muted-foreground">
							Turn on if you answered Yes to "Did you work" on this week's certification. As the WS5
							says, it counts as one activity however many hours or days you worked. It isn't a log
							entry or a WS5 row.
						</p>
					</div>
					<p className="text-small text-muted-foreground">
						Background job searches and alert emails are never logged. Nothing here is deleted
						automatically, and every edit or delete is recorded.
					</p>
					<CertifyView
						// Its own key: ExportMenu beside it is keyed by the week too, and siblings
						// sharing a key leave each old week's Certify on the page.
						key={`certify-${data.week.start}`}
						summary={data.summary}
						required={required}
						week={data.week}
						today={data.today}
						refusedOffers={data.refusedOffers}
						// Only the week it was asked for: not the one still shown while it loads.
						openOnLoad={certifying && asked === data.week.start}
						onCertifyWeek={(start) => goWeek(start, true)}
						onClosed={certifying ? doneCertifying : undefined}
					/>
					<ExportMenu key={data.week.start} week={data.week} />
				</>
			)}

			{entry && data && (
				<DolEntryForm
					mode={entry}
					today={data.today}
					onClose={() => setEntry(null)}
					onSaved={(id) => {
						setEntry(null);
						landed(id);
					}}
				/>
			)}
			<Dialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Delete this DOL entry?</DialogTitle>
						<DialogDescription>
							{deleting && capitalize(rowName(deleting))}. The deleted entry is kept in the audit
							log.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" className="h-11 md:h-9" onClick={() => setDeleting(null)}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							className="h-11 md:h-9"
							onClick={() => deleting && void remove(deleting)}
						>
							Delete
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}
