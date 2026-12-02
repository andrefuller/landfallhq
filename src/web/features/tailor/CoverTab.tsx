import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { SectionCard } from '@/components/section-card';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { WorkingBanner } from '@/components/working-banner';
import { WorkingLabel } from '@/components/working-label';
import type {
	CoverLetter,
	CoverProof,
	CoverResponse,
	CoverReview,
	CoverView,
} from '../../../shared/cover';
import { DocBar, SaveBar } from './DocBar';
import { PreviewTab } from './PreviewTab';
import { RedraftDialog } from './RedraftDialog';
import {
	btn,
	IssueFix,
	LastError,
	Marked,
	mini,
	SCROLL,
	StaleIssues,
	same,
	splitKept,
	TEXT_MAX,
	toggleKept,
	useShowNext,
} from './shared';
import { useDocTab } from './use-doc-tab';
import { VersionsList, versionLabel } from './VersionsList';

const words = (c: CoverLetter) =>
	[c.opening, ...c.proofs.map((p) => p.text), c.close].join(' ').split(/\s+/).filter(Boolean)
		.length;

/**
 * The cover letter (spec M3 §9): an opening, up to two proof points that cite their facts, and a
 * close. Their edits stay local until they save or approve; the server is the gate on approval.
 */
export function CoverTab({
	jobId,
	timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
	onDirty,
	colorOn,
}: {
	jobId: number;
	timeZone?: string;
	/** Tailor's "Use {company}'s color" switch: a change reads the letter again (its stale state). */
	colorOn?: boolean;
	/** Told when the draft gains or loses unsaved edits. */
	onDirty?: (dirty: boolean) => void;
}) {
	/** The review on screen (per part, it applies only to text they have not changed since). */
	const [review, setReview] = useState<CoverReview | null>(null);
	const tab = useDocTab<CoverView, CoverResponse, CoverLetter>({
		url: `/api/jobs/${jobId}/cover`,
		what: 'the cover letter',
		toDraft: (v) => structuredClone(v.content),
		toContent: (d) => d,
		onShow: (v) => setReview(v.review),
		onDirty,
	});
	const { reload } = tab;
	const firstColor = useRef(colorOn);
	useEffect(() => {
		if (colorOn === firstColor.current) return;
		firstColor.current = colorOn;
		void reload();
	}, [colorOn, reload]);
	const {
		data,
		view,
		draft,
		edit,
		opened,
		setOpened,
		showVersions,
		setShowVersions,
		busy,
		notice,
		problem,
		loadError,
		startedAt,
		working,
		dirty,
		versions,
	} = tab;
	/** Issues the server found for this exact text; a part they have changed shows none until rechecked. */
	const proofReview = (p: CoverProof) =>
		review?.proofs.find((r) => r.text === p.text && same(r.factIds, p.factIds));
	const kept = draft?.notClaims;
	const opening = splitKept(
		review && draft?.opening === review.opening.text ? review.opening.issues : [],
		draft?.opening ?? '',
		kept,
	);
	const closing = splitKept(
		review && draft?.close === review.close.text ? review.close.issues : [],
		draft?.close ?? '',
		kept,
	);
	const proofIssues = (p: CoverProof) => splitKept(proofReview(p)?.issues ?? [], p.text, kept);
	const openingIssues = opening.active;
	const closeIssues = closing.active;
	/** Keeps (or stops keeping) `term` on the part whose text is `text`. */
	const keep = (text: string, on: boolean) => (term: string) =>
		edit((d) => {
			d.notClaims = toggleKept(d.notClaims, text, term, on);
		});
	// Issues of a part they have edited since: shown crossed out until a save checks it again.
	const staleOpening =
		review && draft && draft.opening !== review.opening.text ? review.opening.issues : [];
	const staleClose =
		review && draft && draft.close !== review.close.text ? review.close.issues : [];
	/** The saved proof at the same place, while no proof has been added or removed. */
	const staleProof = (p: CoverProof, i: number) => {
		if (proofReview(p) || !view || !review) return [];
		if (draft?.proofs.length !== view.content.proofs.length) return [];
		return review.proofs[i]?.issues ?? [];
	};
	const shown = useShowNext();
	const blocking =
		openingIssues.length +
		closeIssues.length +
		(draft?.proofs.reduce((n, p) => n + proofIssues(p).active.length, 0) ?? 0);

	const startDraft = () => void tab.startDraft({});
	const [redraft, setRedraft] = useState(false);
	const approve = () =>
		void tab.approve((r) => {
			// The server checked again: show its review for what was sent.
			setReview(r as CoverReview);
			return true;
		});
	const itsTrue = (i: number) =>
		void tab.itsTrue(draft?.proofs[i]?.text, (d, id) => {
			const p = d.proofs[i];
			if (p) p.factIds = [id];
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
	return (
		<>
			<div ref={shown.ref} className={SCROLL}>
				{redraft && (
					<RedraftDialog
						title="Draft the cover letter again"
						action="Draft again"
						placeholder="Lead with the MediaMath team, and keep it under 200 words."
						onClose={() => setRedraft(false)}
						onStart={(instructions) => void tab.startDraft(instructions ? { instructions } : {})}
					/>
				)}
				{working && (
					<WorkingBanner
						title="Drafting your cover letter…"
						label="Drafting the cover letter"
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
				{data && !data.latest && (
					<div className="grid justify-items-start gap-g8">
						<p className="text-muted-foreground text-body">
							No cover letter yet. The AI drafts an opening, up to two proof points from your
							profile and a close; you review every line.
						</p>
						<Button type="button" className={btn} disabled={working} onClick={startDraft}>
							{working ? <WorkingLabel>Drafting cover letter…</WorkingLabel> : 'Draft cover letter'}
						</Button>
					</div>
				)}

				{view && draft && (
					<DocBar
						view={view}
						opened={readOnly}
						what="cover letter"
						blocking={blocking}
						dirty={dirty}
						busy={busy !== null}
						working={working}
						versions={versions.length}
						versionsOpen={showVersions || !!readOnly}
						onNext={shown.next}
						onRedraft={() => setRedraft(true)}
						onVersions={() => {
							setOpened(null);
							setShowVersions((s) => !s);
						}}
						onApprove={approve}
					/>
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
						<ReadOnlyPart title="Opening" text={readOnly.content.opening} />
						{readOnly.content.proofs.map((p, i) => (
							// Two proofs may read the same; the read-only list is never reordered.
							// biome-ignore lint/suspicious/noArrayIndexKey: read-only, never reordered
							<ReadOnlyPart key={i} title={`Proof point ${i + 1}`} text={p.text} />
						))}
						<ReadOnlyPart title="Close" text={readOnly.content.close} />
					</div>
				)}

				{view && draft && !showVersions && !readOnly && (
					<>
						<SectionCard title="Opening">
							<div
								{...(openingIssues.length > 0 && { 'data-blocked': 'Opening', tabIndex: -1 })}
								className={`scroll-mt-4 space-y-g8 p-g21 outline-none ${openingIssues.length > 0 ? 'border-l-2 border-l-warn bg-warn/5' : ''}`}
							>
								<Textarea
									aria-label="Opening"
									rows={3}
									maxLength={TEXT_MAX}
									value={draft.opening}
									onChange={(e) =>
										edit((d) => {
											d.opening = e.target.value;
										})
									}
								/>
								{review && review.opening.fromJob.length > 0 && (
									<p className="flex items-start gap-g5 text-muted-foreground text-body leading-relaxed">
										{/* A marked copy of the box above: screen readers have the box. */}
										<span aria-hidden="true" className="min-w-0 flex-1 pt-g13 md:pt-g3">
											<Marked text={draft.opening} terms={review.opening.fromJob} />
										</span>
										<InfoTip label="About the job marker">From the job</InfoTip>
									</p>
								)}
								<IssueFix
									issues={openingIssues}
									kept={opening.kept}
									free
									ways={{ edit: 'box', remove: false, add: false }}
									onKeep={keep(draft.opening, true)}
									onUndo={keep(draft.opening, false)}
								/>
								<StaleIssues issues={staleOpening} free />
							</div>
						</SectionCard>

						{draft.proofs.map((p, i) => {
							const r = proofReview(p);
							const split = proofIssues(p);
							const issues = split.active;
							const stale = staleProof(p, i);
							return (
								// biome-ignore lint/suspicious/noArrayIndexKey: proofs have no id; at most two, edited in place
								<SectionCard key={i} title={`Proof point ${i + 1}`}>
									<div
										{...(issues.length > 0 && {
											'data-blocked': `Proof point ${i + 1}`,
											tabIndex: -1,
										})}
										className={`scroll-mt-4 space-y-g8 p-g21 outline-none ${issues.length > 0 ? 'border-l-2 border-l-warn bg-warn/5' : ''}`}
									>
										<Textarea
											aria-label={`Proof point ${i + 1}`}
											rows={3}
											maxLength={TEXT_MAX}
											value={p.text}
											onChange={(e) =>
												edit((d) => {
													const p = d.proofs[i];
													if (p) p.text = e.target.value;
												})
											}
										/>
										{r?.cited.map((c) => (
											<p key={c.factId} className="text-muted-foreground text-small">
												{`Cites: ${c.text}`}
											</p>
										))}
										<IssueFix
											issues={issues}
											kept={split.kept}
											ways={{ edit: 'box', remove: true, add: true }}
											onKeep={keep(p.text, true)}
											onUndo={keep(p.text, false)}
										>
											<div className="flex flex-wrap gap-g8">
												<Button
													type="button"
													variant="outline"
													className={mini}
													onClick={() =>
														edit((d) => {
															d.proofs.splice(i, 1);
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
											</div>
										</IssueFix>
										<StaleIssues issues={stale} />
									</div>
								</SectionCard>
							);
						})}

						<SectionCard title="Close">
							<div
								{...(closeIssues.length > 0 && { 'data-blocked': 'Close', tabIndex: -1 })}
								className={`scroll-mt-4 space-y-g8 p-g21 outline-none ${closeIssues.length > 0 ? 'border-l-2 border-l-warn bg-warn/5' : ''}`}
							>
								<Textarea
									aria-label="Close"
									rows={2}
									maxLength={TEXT_MAX}
									value={draft.close}
									onChange={(e) =>
										edit((d) => {
											d.close = e.target.value;
										})
									}
								/>
								{review && review.close.fromJob.length > 0 && (
									<p className="flex items-start gap-g5 text-muted-foreground text-body leading-relaxed">
										<span aria-hidden="true" className="min-w-0 flex-1 pt-g13 md:pt-g3">
											<Marked text={draft.close} terms={review.close.fromJob} />
										</span>
										<InfoTip label="About the job marker in the close">From the job</InfoTip>
									</p>
								)}
								<IssueFix
									issues={closeIssues}
									kept={closing.kept}
									free
									ways={{ edit: 'box', remove: false, add: false }}
									onKeep={keep(draft.close, true)}
									onUndo={keep(draft.close, false)}
								/>
								<StaleIssues issues={staleClose} free />
							</div>
						</SectionCard>

						<p className="flex items-center gap-g5 text-muted-foreground text-body">
							{`${words(draft)} words`}
							<InfoTip label="About the word count">About 250</InfoTip>
						</p>

						{/* Every version: before approval, its print page and how to make the PDF. */}
						<SectionCard title="PDF">
							<div className="space-y-g13 p-g21">
								<PreviewTab
									key={view.id}
									view={view}
									onChange={tab.pdfLanded}
									saveFirst={dirty ? tab.save : undefined}
									docLabel="cover letter"
									where="the Cover letter tab"
								/>
							</div>
						</SectionCard>
					</>
				)}
			</div>
			{view && dirty && !showVersions && !readOnly && (
				<SaveBar busy={busy !== null} onDiscard={tab.discard} onSave={() => void tab.save()} />
			)}
		</>
	);
}

/** A part of an older version, laid out as in the editor. */
function ReadOnlyPart({ title, text }: { title: string; text: string }) {
	return (
		<SectionCard title={title}>
			<p className="p-g21 text-body leading-relaxed">{text}</p>
		</SectionCard>
	);
}
