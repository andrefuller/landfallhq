import { PencilIcon, PlusIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ActionMenu } from '@/components/action-menu';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { pulseClass, useFold, usePulses } from '@/lib/fold';
import type {
	ContactImport,
	FactDraft,
	FactKind,
	FactRow,
	ImportSource,
	ProfileResponse,
	ResumeCompanyRow,
} from '../../shared/api';
import { ContactCard } from '../features/profile/ContactCard';
import { ExperienceCard } from '../features/profile/ExperienceCard';
import { FactDialog } from '../features/profile/FactDialog';
import { FactRowsCard } from '../features/profile/FactRowsCard';
import { FactMotion } from '../features/profile/fact-card-parts';
import { type CompanyPick, ImportReviewSheet, type Picked } from '../features/profile/ImportReview';
import { ImportBanner } from '../features/profile/ImportStatus';
import { type ImportError, useImportJob } from '../features/profile/import-job';
import { SkillsCard } from '../features/profile/SkillsCard';

type Dialog =
	| { mode: 'add'; kind: FactKind }
	| { mode: 'bullet'; role: FactRow }
	| { mode: 'edit'; fact: FactRow }
	| null;

export function Profile() {
	const [facts, setFacts] = useState<FactRow[] | null>(null);
	const [companies, setCompanies] = useState<ResumeCompanyRow[]>([]);
	const [contactLoads, setContactLoads] = useState(0);
	const [loadFailed, setLoadFailed] = useState(false);
	const [about, setAbout] = useState('');
	const [editingAbout, setEditingAbout] = useState(false);
	const [dialog, setDialog] = useState<Dialog>(null);
	const [importError, setImportError] = useState<ImportError | null>(null);
	const [applyError, setApplyError] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [savingAbout, setSavingAbout] = useState(false);
	// Facts being deleted fold away at once; saved ones (and About me) flash once.
	const { leaving, fold, unfold, still } = useFold<number>();
	const { pulses, pulsing, pulse } = usePulses<number | 'about'>();
	const motion = useMemo(
		() => ({ leaving, pulsing: (id: number) => pulses.has(id), still }),
		[leaving, pulses, still],
	);
	const resumeInput = useRef<HTMLInputElement>(null);
	const linkedinInput = useRef<HTMLInputElement>(null);
	// The import lives in the app shell, so it survives leaving this page mid-read.
	const { job, start, dismiss } = useImportJob();
	const reading = job?.phase === 'reading';
	const ready = job?.phase === 'ready' ? job : null;

	// A failed import shows its message here, like any other error on this page, and is then
	// forgotten so the "Import failed" notice elsewhere goes away.
	useEffect(() => {
		if (job?.phase !== 'failed') return;
		setImportError(job.error);
		dismiss();
	}, [job, dismiss]);

	const load = useCallback((r: { facts: FactRow[]; companies?: ResumeCompanyRow[] }) => {
		setFacts(r.facts);
		setCompanies(r.companies ?? []);
		// `about` is the open editor's text, seeded when it opens: a reload never writes over it.
	}, []);

	const refresh = useCallback(
		async () => load(await api.get<ProfileResponse>('/api/profile')),
		[load],
	);
	// The first load, and Try again after a failed one.
	const retry = useCallback(
		() =>
			refresh().then(
				() => setLoadFailed(false),
				() => setLoadFailed(true),
			),
		[refresh],
	);

	useEffect(() => {
		void retry();
	}, [retry]);

	async function save(draft: FactDraft) {
		let id: number;
		if (dialog?.mode === 'edit') {
			await api.send('PATCH', `/api/profile/facts/${dialog.fact.id}`, { draft });
			id = dialog.fact.id;
		} else {
			const parentId = dialog?.mode === 'bullet' ? dialog.role.id : undefined;
			id = (await api.send<FactRow>('POST', '/api/profile/facts', { draft, parentId })).id;
		}
		setDialog(null);
		await retry();
		pulse(id);
	}

	async function move(bullet: FactRow, parentId: number) {
		setError('');
		try {
			await api.send('PATCH', `/api/profile/facts/${bullet.id}`, {
				draft: { kind: 'bullet', text: bullet.text ?? '' },
				parentId,
			});
			await refresh();
			pulse(bullet.id);
		} catch {
			setError("Couldn't move that bullet.");
		}
	}

	async function chooseForResumes(fact: FactRow) {
		setError('');
		try {
			await api.send('POST', `/api/profile/facts/${fact.id}/use-on-resumes`);
			await refresh();
			pulse(fact.id);
		} catch {
			setError("Couldn't change which one is on resumes.");
		}
	}

	/** Folds the fact away now; it comes back if the server says no. */
	async function remove(fact: FactRow) {
		setError('');
		fold(fact.id);
		try {
			await api.send('DELETE', `/api/profile/facts/${fact.id}`);
		} catch {
			unfold(fact.id);
			setError("Couldn't delete that.");
			return;
		}
		await refresh().catch(() => {});
	}

	async function saveCompany(name: string, location: string, positioning: string) {
		load(
			await api.send<ProfileResponse>('PUT', '/api/profile/companies', {
				name,
				location,
				positioning,
			}),
		);
	}

	async function saveAbout() {
		setError('');
		setSavingAbout(true);
		try {
			load(await api.send<ProfileResponse>('PUT', '/api/profile/about', { text: about }));
			setEditingAbout(false);
			pulse('about');
		} catch {
			setError("Couldn't save About me.");
		} finally {
			setSavingAbout(false);
		}
	}

	function choose(endpoint: 'resume' | 'linkedin', e: React.ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		e.target.value = '';
		if (!file) return;
		setImportError(null);
		setApplyError('');
		start(endpoint, file);
	}

	function closeReview() {
		dismiss();
		setApplyError('');
	}

	async function apply(
		source: ImportSource,
		picked: Picked[],
		companies: CompanyPick[],
		contact?: ContactImport,
	) {
		setBusy(true);
		setApplyError('');
		try {
			const items = picked.map(({ item, choice, ...parent }) => ({
				key: item.key,
				parentKey: item.parentKey,
				...parent,
				draft: item.draft,
				existingId: item.existing?.id ?? null,
				choice,
			}));
			load(
				await api.send<ProfileResponse>('POST', '/api/profile/import/apply', {
					source,
					items,
					companies,
					...(contact && { contact }),
				}),
			);
			// Contact details live in Settings: the card reads them again.
			if (contact) setContactLoads((n) => n + 1);
			closeReview();
		} catch {
			setApplyError("Couldn't save the import. Try again.");
		} finally {
			setBusy(false);
		}
	}

	const inputs = (
		<>
			<input
				ref={resumeInput}
				type="file"
				accept=".pdf,application/pdf"
				aria-label="Import resume PDF file"
				hidden
				onChange={(e) => choose('resume', e)}
			/>
			<input
				ref={linkedinInput}
				type="file"
				accept=".zip,application/zip"
				aria-label="Import LinkedIn export file"
				hidden
				onChange={(e) => choose('linkedin', e)}
			/>
		</>
	);

	const importMenu = (name?: string) => (
		<ActionMenu
			label="Import"
			trigger={
				<Button variant="outline" className="h-11 md:h-9" aria-label={name} disabled={reading}>
					Import
				</Button>
			}
			groups={[
				{
					items: [
						// gesture: a file picker opens only inside the tap.
						{ label: 'Resume PDF', gesture: true, onSelect: () => resumeInput.current?.click() },
						{
							label: 'LinkedIn export',
							gesture: true,
							onSelect: () => linkedinInput.current?.click(),
						},
					],
				},
			]}
		/>
	);

	const nonAbout = facts?.filter((f) => f.kind !== 'about') ?? [];
	const of = (kind: FactKind) => nonAbout.filter((f) => f.kind === kind);
	const empty = nonAbout.length === 0;
	const cardActions = {
		onEdit: (fact: FactRow) => setDialog({ mode: 'edit', fact }),
		onDelete: (f: FactRow) => void remove(f),
	};
	const add = (kind: FactKind) => () => setDialog({ mode: 'add', kind });
	// Kinds whose card is not showing; the header Add menu is how to make them.
	const hiddenKinds = (['skill', 'education', 'project', 'summary', 'headline'] as const).filter(
		(k) => of(k).length === 0 && (empty || (k !== 'skill' && k !== 'education')),
	);
	const titled = (k: FactKind) => k.charAt(0).toUpperCase() + k.slice(1);
	const aboutText = facts?.find((f) => f.kind === 'about')?.text ?? '';
	const summaries = [...of('summary'), ...of('headline')];

	return (
		<section className="mx-auto max-w-3xl">
			<div className="flex items-center justify-between gap-g13">
				<h1 className="text-heading font-semibold">Profile</h1>
				{(facts || loadFailed) && (
					<div className="flex items-center gap-g8">
						{hiddenKinds.length > 0 && (
							<ActionMenu
								label="Add"
								trigger={
									<Button variant="outline" className="h-11 md:h-9">
										<PlusIcon aria-hidden /> Add
									</Button>
								}
								groups={[
									{
										items: hiddenKinds.map((k) => ({ label: titled(k), onSelect: add(k) })),
									},
								]}
							/>
						)}
						{importMenu()}
					</div>
				)}
			</div>
			{inputs}
			{loadFailed && (
				<div className="mt-g13">
					<LoadError what="your profile" onRetry={() => void retry()} />
				</div>
			)}
			{!facts && !loadFailed && (
				<div className="mt-g21">
					<Loading />
				</div>
			)}
			<ImportBanner />
			{importError && (
				<p role="alert" className="mt-g13 text-body text-destructive">
					{importError.settingsLink ? (
						<Link to="/settings/ai" className="underline">
							{importError.text}
						</Link>
					) : (
						importError.text
					)}
				</p>
			)}
			{error && (
				<p role="alert" className="mt-g13 text-body text-destructive">
					{error}
				</p>
			)}
			{facts && (
				<FactMotion.Provider value={motion}>
					<div className="mt-g21 grid gap-g21">
						<ContactCard key={contactLoads} />
						<SectionCard
							title="About me"
							info="Used by fit scores and prep briefs, alongside your experience."
							infoLabel="What About me is used for"
							actions={
								!editingAbout && (
									<Button
										variant="ghost"
										size="icon"
										className="size-11 md:size-8"
										aria-label="Edit About me"
										onClick={() => {
											setAbout(aboutText);
											setEditingAbout(true);
										}}
									>
										<PencilIcon aria-hidden />
									</Button>
								)
							}
							footer={
								editingAbout && (
									<div className="flex gap-g8">
										<Button
											className="h-11 md:h-9"
											disabled={savingAbout}
											onClick={() => void saveAbout()}
										>
											{savingAbout ? 'Saving…' : 'Save'}
										</Button>
										<Button
											variant="ghost"
											className="h-11 md:h-9"
											onClick={() => setEditingAbout(false)}
										>
											Cancel
										</Button>
									</div>
								)
							}
						>
							<div className="px-g21 py-g13 text-body">
								{editingAbout ? (
									<Textarea
										aria-label="About me"
										rows={5}
										value={about}
										onChange={(e) => setAbout(e.target.value)}
									/>
								) : aboutText ? (
									<p
										data-pulse={pulsing('about') ? 'ok' : undefined}
										className={`line-clamp-2 whitespace-pre-line rounded-md md:line-clamp-none ${pulsing('about') ? pulseClass : ''}`}
									>
										{aboutText}
									</p>
								) : (
									<p className="text-muted-foreground">Not written yet</p>
								)}
							</div>
						</SectionCard>
						<ExperienceCard
							facts={nonAbout.filter((f) => f.kind === 'role' || f.kind === 'bullet')}
							empty={empty}
							companies={companies}
							onSaveCompany={saveCompany}
							importMenu={importMenu('Import your profile')}
							onAddRole={add('role')}
							onMove={(b, roleId) => void move(b, roleId)}
							onAddBullet={(role) => setDialog({ mode: 'bullet', role })}
							{...cardActions}
						/>
						{!empty && <SkillsCard skills={of('skill')} onAdd={add('skill')} {...cardActions} />}
						{!empty && (
							<FactRowsCard
								title="Education"
								rows={of('education')}
								addLabel="Add education"
								onAdd={add('education')}
								{...cardActions}
							/>
						)}
						{of('project').length > 0 && (
							<FactRowsCard
								title="Projects"
								rows={of('project')}
								addLabel="Add project"
								onAdd={add('project')}
								{...cardActions}
							/>
						)}
						{summaries.length > 0 && (
							<FactRowsCard
								title="Summary and headline"
								rows={summaries}
								showKind
								menu={
									<ActionMenu
										label="Add summary or headline"
										trigger={
											<Button
												variant="outline"
												size="sm"
												className="h-11 max-md:w-11 max-md:px-0 md:h-8"
												aria-label="Add summary or headline"
											>
												<PlusIcon aria-hidden />
												<span className="hidden md:inline">Add</span>
											</Button>
										}
										groups={[
											{
												items: [
													{ label: 'Summary', onSelect: add('summary') },
													{ label: 'Headline', onSelect: add('headline') },
												],
											},
										]}
									/>
								}
								{...cardActions}
								onUseOnResumes={(f) => void chooseForResumes(f)}
							/>
						)}
					</div>
				</FactMotion.Provider>
			)}
			{dialog && (
				<FactDialog
					title={
						dialog.mode === 'edit'
							? 'Edit fact'
							: dialog.mode === 'bullet'
								? 'Add bullet'
								: `Add ${dialog.kind}`
					}
					initial={dialog.mode === 'edit' ? dialog.fact : null}
					groupLabels={[
						...new Set(of('skill').flatMap((f) => (f.groupLabel ? [f.groupLabel] : []))),
					]}
					kind={
						dialog.mode === 'bullet'
							? 'bullet'
							: dialog.mode === 'add'
								? dialog.kind
								: dialog.fact.kind
					}
					onSave={save}
					onClose={() => setDialog(null)}
				/>
			)}
			{ready && (
				<ImportReviewSheet
					review={ready.review}
					fileName={ready.fileName}
					roles={facts?.filter((f) => f.kind === 'role') ?? []}
					busy={busy}
					error={applyError}
					onApply={(picked, companies, contact) =>
						void apply(ready.review.source, picked, companies, contact)
					}
					onClose={closeReview}
				/>
			)}
		</section>
	);
}
