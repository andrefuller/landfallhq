import { useState } from 'react';
import { Link } from 'react-router';
import { ActionMenu } from '@/components/action-menu';
import { CopyButton } from '@/components/copy-button';
import { NewTabNote } from '@/components/new-tab';
import { SectionCard } from '@/components/section-card';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { WorkingBanner } from '@/components/working-banner';
import { WorkingLabel, WorkingNote } from '@/components/working-label';
import { ApiError, api } from '@/lib/api';
import type {
	AnswerSet,
	AnswersResponse,
	AnswersReview,
	AnswersView,
	FactualAnswer,
	WrittenAnswer,
} from '../../../shared/answers';
import type { NotClaim } from '../../../shared/not-claims';
import type { CheckIssue, VersionSummary } from '../../../shared/resume';
import { SaveBar } from './DocBar';
import {
	btn,
	IssueFix,
	LastError,
	Marked,
	mini,
	SavedOnlyNote,
	SCROLL,
	splitKept,
	TEXT_MAX,
	toggleKept,
	viewingNote,
} from './shared';
import { useDocTab } from './use-doc-tab';
import { VersionsList, versionLabel } from './VersionsList';

const QUESTIONS_MAX = 20000;
/** A text link: a 44px target below md. */
const textLink = 'inline-flex min-h-11 items-center text-body underline md:min-h-0';
const KIND = { about_me: 'About you', why_here: 'Why here' } as const;

/** A written answer on screen. `ref` points at the reviewed entry it was checked as. */
type Row = WrittenAnswer & { ref: number };
type Reviewed = { text: string; issues: CheckIssue[]; fromJob: string[] };
type Draft = { factual: FactualAnswer[]; written: Row[]; notClaims?: NotClaim[] };

const rowsOf = (c: AnswerSet): Row[] => c.written.map((w, ref) => ({ ...w, ref }));
const reviewedOf = (c: AnswerSet, r: AnswersReview): Reviewed[] =>
	c.written.map((w, i) => ({
		text: w.text,
		issues: r.written[i]?.issues ?? [],
		fromJob: r.written[i]?.fromJob ?? [],
	}));
const contentOf = (d: Draft): AnswerSet => ({
	factual: d.factual,
	written: d.written.map(({ ref: _r, ...w }) => w),
	...(d.notClaims && { notClaims: d.notClaims }),
});

/**
 * Screening answers (spec M3 §10): their stored factual answers, editable for this job, and written
 * answers the AI drafts from pasted questions. Their edits stay local until they save or approve;
 * the server is the gate on approval.
 */
export function AnswersTab({
	jobId,
	timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
	onDirty,
}: {
	jobId: number;
	timeZone?: string;
	/** Told when the draft gains or loses unsaved edits. */
	onDirty?: (dirty: boolean) => void;
}) {
	const url = `/api/jobs/${jobId}/answers`;
	/** What the server found for each text it checked; a row they have changed shows none until rechecked. */
	const [reviewed, setReviewed] = useState<Reviewed[]>([]);
	const [questions, setQuestions] = useState('');
	const [needStandard, setNeedStandard] = useState(false);
	const tab = useDocTab<AnswersView, AnswersResponse, Draft>({
		url,
		what: 'the answers',
		toDraft: (v) => ({
			factual: structuredClone(v.content.factual),
			written: rowsOf(v.content),
			notClaims: v.content.notClaims,
		}),
		toContent: contentOf,
		onShow: (v) => setReviewed(reviewedOf(v.content, v.review)),
		onEmpty: (r) => ({ factual: structuredClone(r.standard), written: [] }),
		onDirty,
	});
	const {
		data,
		setData,
		view,
		draft,
		edit,
		opened,
		setOpened,
		showVersions,
		setShowVersions,
		busy,
		setBusy,
		notice,
		setNotice,
		problem,
		setProblem,
		loadError,
		startedAt,
		working,
		dirty,
		versions,
	} = tab;
	const check = (r: Row) => {
		const c = reviewed[r.ref];
		return c && c.text === r.text ? c : undefined;
	};
	const split = (r: Row) => splitKept(check(r)?.issues ?? [], r.text, draft?.notClaims);
	const blocking = draft?.written.reduce((n, r) => n + split(r).active.length, 0) ?? 0;
	/** Keeps (or stops keeping) `term` on the answer whose text is `text`. */
	const keep = (text: string, on: boolean) => (term: string) =>
		edit((d) => {
			d.notClaims = toggleKept(d.notClaims, text, term, on);
		});

	function startDraft() {
		if (!questions.trim()) {
			setNotice('');
			setProblem('Paste the questions to draft answers to first.');
			return;
		}
		void tab.startDraft({ questions }, () => setNeedStandard(false));
	}

	async function addStandard() {
		setBusy('draft');
		setProblem('');
		setNeedStandard(false);
		try {
			tab.landed(
				await api.send<AnswersView>('POST', `${url}/standard`, {}),
				'Added your standard answers',
			);
		} catch (err) {
			const code = err instanceof ApiError ? err.code : null;
			if (code === 'no_standard_answers') setNeedStandard(true);
			// An AI draft is running (another tab started it): show it, and its version when it lands.
			else if (code === 'conflict') setData((d) => d && { ...d, generating: true });
			else setProblem("Couldn't add your standard answers. Try again.");
		}
		setBusy(null);
	}

	function approve() {
		if (!draft) return;
		// Where each row was in what was sent: the server's review comes back in that order.
		const sentRefs = draft.written.map((r) => r.ref);
		void tab.approve((review, sent) => {
			// The server checked again: its review is for the content that was sent, in that order.
			// Rows point at their place in it; edits made meanwhile stay, unchecked until saved.
			setReviewed(reviewedOf(sent as AnswerSet, review as AnswersReview));
			tab.setDraft(
				(d) =>
					d && {
						...d,
						written: d.written.map((r) => ({ ...r, ref: sentRefs.indexOf(r.ref) })),
					},
			);
			return true;
		});
	}

	const itsTrue = (i: number) =>
		void tab.itsTrue(draft?.written[i]?.text, (d, id) => {
			const w = d.written[i];
			if (w) w.factIds = [id];
		});

	if (data?.noProfile)
		return (
			<div className={SCROLL}>
				<Link to="/profile" className="block text-body underline">
					Import your resume first
				</Link>
			</div>
		);

	const readOnly = opened;
	const editing = !showVersions && !readOnly;
	const summary: VersionSummary | null = view;
	return (
		<>
			<div className={SCROLL}>
				{working && (
					<WorkingBanner
						title="Drafting your answers…"
						label="Drafting the answers"
						startedAt={startedAt}
						detail="The AI is writing from your profile and this job, which usually takes 30 to 60 seconds. You can close this; the draft is saved when it's ready."
					/>
				)}
				{notice && (
					<p role="status" className="text-ok text-body">
						{notice}
					</p>
				)}
				{problem && (
					<p role="alert" className="text-destructive text-body">
						{problem}
					</p>
				)}
				{loadError && (
					<p role="alert" className="text-destructive text-body">
						{loadError}
					</p>
				)}
				{!working && <LastError error={data?.error ?? null} />}
				{!data && !problem && !loadError && (
					<p className="text-muted-foreground text-body">Loading…</p>
				)}

				{view && summary && draft && (
					<>
						<div className="flex flex-wrap items-center gap-g8">
							<p className="min-w-0 flex-1 text-body">
								{versionLabel(summary)} ·{' '}
								{blocking > 0 ? (
									<span className="text-warn">{`${blocking} ${blocking === 1 ? 'issue' : 'issues'} to resolve`}</span>
								) : view.approvedAt !== null && !dirty ? (
									<span className="text-ok">Approved</span>
								) : (
									'Ready to approve'
								)}
							</p>
							<a
								href={`/api/versions/${view.id}/print`}
								target="_blank"
								rel="noopener noreferrer"
								className={textLink}
							>
								Open print page
								<NewTabNote />
							</a>
							{dirty && (
								<div className="basis-full">
									<SavedOnlyNote what="The print page shows" />
								</div>
							)}
						</div>
						<div className="flex flex-wrap gap-g8">
							<Button
								type="button"
								variant="outline"
								className={btn}
								aria-pressed={showVersions || !!readOnly}
								onClick={() => {
									setOpened(null);
									setShowVersions((s) => !s);
								}}
							>
								{`Versions (${versions.length})`}
							</Button>
							<Button
								type="button"
								className={btn}
								disabled={
									blocking > 0 ||
									busy !== null ||
									working ||
									!!readOnly ||
									(view.approvedAt !== null && !dirty)
								}
								onClick={approve}
							>
								Approve answers
							</Button>
							{readOnly && (
								<p className="basis-full text-muted-foreground text-small">
									{viewingNote(readOnly, view)}
								</p>
							)}
						</div>
					</>
				)}

				{showVersions && !readOnly && (
					<VersionsList
						versions={versions}
						currentId={view?.id ?? null}
						timeZone={timeZone}
						onOpen={(id) => void tab.openVersion(id)}
					/>
				)}
				{readOnly && (
					<div className="space-y-g13">
						<div className="flex flex-wrap items-center gap-g8">
							<p className="min-w-0 flex-1 font-medium text-body">
								{`${versionLabel(readOnly)} · read-only`}
							</p>
							<Button
								type="button"
								variant="outline"
								className={btn}
								onClick={() => setOpened(null)}
							>
								Back
							</Button>
							<Button
								type="button"
								className={btn}
								disabled={busy !== null}
								onClick={() => void tab.restore(readOnly.id)}
							>
								Restore
							</Button>
						</div>
						<div className="space-y-g13 rounded-xl border border-border bg-card p-g21 text-body leading-relaxed">
							{readOnly.content.factual.map((f) => (
								<p key={f.key}>{`${f.label}: ${f.text}`}</p>
							))}
							{readOnly.content.written.map((w, i) => (
								// Two answers may read the same; the read-only list is never reordered.
								// biome-ignore lint/suspicious/noArrayIndexKey: read-only, never reordered
								<div key={i}>
									<p className="font-medium">{w.question}</p>
									<p>{w.text}</p>
								</div>
							))}
						</div>
					</div>
				)}

				{editing && draft && (
					<>
						<SectionCard title="Standard answers">
							<div className="space-y-g13 p-g21">
								{draft.factual.map((f, i) => (
									<div key={f.key} className="space-y-g5">
										{view ? (
											<>
												<label htmlFor={`factual-${f.key}`} className="font-medium text-body">
													{f.label}
												</label>
												<Textarea
													id={`factual-${f.key}`}
													rows={2}
													maxLength={TEXT_MAX}
													value={f.text}
													onChange={(e) =>
														edit((d) => {
															const x = d.factual[i];
															if (x) x.text = e.target.value;
														})
													}
												/>
											</>
										) : (
											<>
												<p className="font-medium text-body">{f.label}</p>
												<p className="whitespace-pre-wrap text-body">{f.text}</p>
											</>
										)}
										<CopyButton text={f.text} label={f.label} />
									</div>
								))}
								<p className="text-muted-foreground text-small">
									{view
										? 'Edits here apply to this job only.'
										: 'Draft answers or use your standard answers to edit them for this job'}{' '}
									<Link to="/settings/answers" className={textLink}>
										Edit standard answers
									</Link>
								</p>
								{needStandard && (
									<p role="alert" className="text-warn text-body">
										Add your standard answers in Settings first
									</p>
								)}
							</div>
						</SectionCard>

						<SectionCard title="Questions">
							<div className="space-y-g8 p-g21">
								<Textarea
									aria-label="Questions"
									rows={4}
									maxLength={QUESTIONS_MAX}
									placeholder="Paste the application's questions here"
									value={questions}
									onChange={(e) => setQuestions(e.target.value)}
								/>
								<div className="flex flex-wrap items-center gap-g8">
									<Button
										type="button"
										className={btn}
										disabled={!questions.trim() || busy !== null || working}
										onClick={startDraft}
									>
										{working ? <WorkingLabel>Drafting answers…</WorkingLabel> : 'Draft answers'}
									</Button>
									{!view && !questions.trim() && (data?.standard.length ?? 0) > 0 && !working && (
										<Button
											type="button"
											variant="outline"
											className={btn}
											disabled={busy !== null}
											onClick={() => void addStandard()}
										>
											Use standard answers only
										</Button>
									)}
									{view && working && <WorkingNote>Drafting…</WorkingNote>}
									{view && !working && (
										<ActionMenu
											label="More answers actions"
											groups={[
												{
													items: [
														{
															label: 'Draft again',
															onSelect: startDraft,
														},
													],
												},
											]}
										/>
									)}
								</div>
							</div>
						</SectionCard>

						{draft.written.map((r, i) => {
							const c = check(r);
							const { active: issues, kept } = split(r);
							const free = r.kind === 'why_here';
							return (
								<SectionCard key={r.ref} title={`Answer ${i + 1}`}>
									<div
										className={`space-y-g8 p-g21 ${issues.length > 0 ? 'border-l-2 border-l-warn bg-warn/5' : ''}`}
									>
										<div className="flex flex-wrap items-center gap-g8">
											<span className="rounded-full border border-border px-g8 py-g3 text-muted-foreground text-small">
												{KIND[r.kind]}
											</span>
											<p className="min-w-0 flex-1 font-medium text-body">{r.question}</p>
										</div>
										<Textarea
											aria-label={`Answer ${i + 1}`}
											rows={4}
											maxLength={TEXT_MAX}
											value={r.text}
											onChange={(e) =>
												edit((d) => {
													const w = d.written[i];
													if (w) w.text = e.target.value;
												})
											}
										/>
										{c && c.fromJob.length > 0 && (
											<p className="flex items-start gap-g5 text-muted-foreground text-body leading-relaxed">
												{/* A marked copy of the box above: screen readers have the box. */}
												<span aria-hidden="true" className="min-w-0 flex-1 pt-g13 md:pt-g3">
													<Marked text={r.text} terms={c.fromJob} />
												</span>
												<InfoTip label="About the job marker">From the job</InfoTip>
											</p>
										)}
										<IssueFix
											issues={issues}
											kept={kept}
											free={free}
											ways={{ edit: 'box', remove: true, add: true }}
											onKeep={keep(r.text, true)}
											onUndo={keep(r.text, false)}
										/>
										<div className="flex flex-wrap gap-g8">
											{issues.length > 0 && (
												<>
													<Button
														type="button"
														variant="outline"
														className={mini}
														onClick={() =>
															edit((d) => {
																d.written.splice(i, 1);
															})
														}
													>
														Remove
													</Button>
													<Button
														type="button"
														variant="outline"
														className={mini}
														disabled={busy !== null}
														onClick={() => itsTrue(i)}
													>
														It's true, add to profile
													</Button>
												</>
											)}
											<CopyButton text={r.text} label={`answer ${i + 1}`} />
										</div>
									</div>
								</SectionCard>
							);
						})}
					</>
				)}
			</div>
			{view && dirty && editing && (
				<SaveBar busy={busy !== null} onDiscard={tab.discard} onSave={() => void tab.save()} />
			)}
		</>
	);
}
